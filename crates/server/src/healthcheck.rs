//! `beacon-server healthcheck`: asks the local server for `/api/health`, so container health
//! checks work in images without curl or wget. Plain HTTP/1.1 over a `TcpStream`.

use std::io::{self, BufRead, BufReader, Read, Write};
use std::net::{IpAddr, Ipv4Addr, SocketAddr, TcpStream};
use std::time::Duration;

/// Applies to connecting, sending and receiving each.
const TIMEOUT: Duration = Duration::from_secs(3);
/// More than enough for a status line such as `HTTP/1.1 200 OK`.
const MAX_STATUS_LINE: u64 = 1024;

/// Why the server isn't healthy.
#[derive(Debug, thiserror::Error)]
pub enum HealthcheckError {
    #[error("can't reach the server at {addr}: {error}")]
    Unreachable { addr: SocketAddr, error: io::Error },
    #[error("the server at {addr} answered {status_line:?} instead of 200")]
    Unhealthy {
        addr: SocketAddr,
        status_line: String,
    },
}

/// The address to probe for a server bound to `bind`: loopback when it listens on all
/// interfaces, otherwise the bound address itself.
pub fn probe_address(bind: SocketAddr) -> SocketAddr {
    if bind.ip().is_unspecified() {
        SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), bind.port())
    } else {
        bind
    }
}

/// What a passing health check prints: whether it ran out of reach of other processes of its user
/// (on Linux, not dumpable; see `beacon_media::worker::shield_server`).
pub fn healthy_line(shielded: bool) -> String {
    format!(
        "healthy; this check's process is {}",
        if shielded {
            "out of media workers' reach"
        } else {
            "not shielded (only Linux can)"
        }
    )
}

/// Sends `GET /api/health` to `addr` and succeeds only on a `200` response.
pub fn check(addr: SocketAddr) -> Result<(), HealthcheckError> {
    let status_line =
        fetch_status_line(addr).map_err(|error| HealthcheckError::Unreachable { addr, error })?;
    if status_code(&status_line) == Some(200) {
        Ok(())
    } else {
        Err(HealthcheckError::Unhealthy { addr, status_line })
    }
}

fn fetch_status_line(addr: SocketAddr) -> io::Result<String> {
    let mut stream = TcpStream::connect_timeout(&addr, TIMEOUT)?;
    stream.set_read_timeout(Some(TIMEOUT))?;
    stream.set_write_timeout(Some(TIMEOUT))?;
    write!(
        stream,
        "GET /api/health HTTP/1.1\r\nHost: {addr}\r\nUser-Agent: beacon-healthcheck\r\n\
         Connection: close\r\n\r\n"
    )?;
    let mut status_line = Vec::new();
    BufReader::new(stream.take(MAX_STATUS_LINE)).read_until(b'\n', &mut status_line)?;
    Ok(String::from_utf8_lossy(&status_line).trim_end().to_owned())
}

/// The status code of a line such as `HTTP/1.1 200 OK`.
fn status_code(status_line: &str) -> Option<u16> {
    let mut parts = status_line.split_whitespace();
    parts
        .next()
        .filter(|version| version.starts_with("HTTP/"))?;
    parts.next()?.parse().ok()
}

#[cfg(test)]
mod tests {
    use std::io::{BufRead, BufReader, Write};
    use std::net::TcpListener;
    use std::thread::{self, JoinHandle};

    use super::*;

    /// Answers one connection with `response` and returns the request line it received.
    fn serve_once(response: &'static str) -> (SocketAddr, JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap();
        let server = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut reader = BufReader::new(stream.try_clone().unwrap());
            let mut request_line = String::new();
            reader.read_line(&mut request_line).unwrap();
            let mut header = String::new();
            while reader.read_line(&mut header).unwrap() > 2 {
                header.clear();
            }
            stream.write_all(response.as_bytes()).unwrap();
            request_line
        });
        (addr, server)
    }

    #[test]
    fn a_passing_check_says_whether_it_ran_out_of_workers_reach() {
        assert_eq!(
            healthy_line(true),
            "healthy; this check's process is out of media workers' reach"
        );
        assert_eq!(
            healthy_line(false),
            "healthy; this check's process is not shielded (only Linux can)"
        );
    }

    #[test]
    fn healthy_when_the_server_answers_200() {
        let (addr, server) = serve_once("HTTP/1.1 200 OK\r\ncontent-length: 2\r\n\r\nok");

        check(addr).unwrap();

        assert_eq!(server.join().unwrap(), "GET /api/health HTTP/1.1\r\n");
    }

    #[test]
    fn unhealthy_on_any_other_status() {
        let (addr, server) =
            serve_once("HTTP/1.1 503 Service Unavailable\r\ncontent-length: 0\r\n\r\n");

        let error = check(addr).unwrap_err();

        assert!(
            matches!(&error, HealthcheckError::Unhealthy { status_line, .. }
                if status_line == "HTTP/1.1 503 Service Unavailable"),
            "{error}"
        );
        server.join().unwrap();
    }

    #[test]
    fn unhealthy_when_the_answer_isnt_http() {
        let (addr, server) = serve_once("SSH-2.0-OpenSSH_9.9\r\n");

        let error = check(addr).unwrap_err();

        assert!(
            matches!(error, HealthcheckError::Unhealthy { .. }),
            "{error}"
        );
        server.join().unwrap();
    }

    #[test]
    fn unreachable_when_nothing_listens() {
        // Bind to get a free port, then close it again.
        let addr = TcpListener::bind("127.0.0.1:0")
            .unwrap()
            .local_addr()
            .unwrap();

        let error = check(addr).unwrap_err();

        assert!(
            matches!(error, HealthcheckError::Unreachable { .. }),
            "{error}"
        );
    }

    #[test]
    fn probes_loopback_when_listening_on_all_interfaces() {
        let probe = |bind: &str| probe_address(bind.parse().unwrap()).to_string();

        assert_eq!(probe("0.0.0.0:8080"), "127.0.0.1:8080");
        assert_eq!(probe("[::]:8080"), "127.0.0.1:8080");
        assert_eq!(probe("127.0.0.1:9000"), "127.0.0.1:9000");
        assert_eq!(probe("[::1]:9000"), "[::1]:9000");
    }
}
