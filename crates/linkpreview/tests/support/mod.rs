//! A raw HTTP/1.1 server on 127.0.0.1 for the fetcher tests. Responses are written by hand, so a
//! test can send anything, including bodies that never end and servers that never answer.

use std::net::SocketAddr;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::task::JoinHandle;
use url::Url;

/// A request the server received.
#[derive(Clone, Debug)]
pub struct Request {
    pub path: String,
    /// Header names lowercased, in the order received.
    pub headers: Vec<(String, String)>,
    /// The server's own address, for absolute redirects back to it.
    pub local: SocketAddr,
}

impl Request {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(key, _)| key == name)
            .map(|(_, value)| value.as_str())
    }
}

pub enum Reply {
    /// A whole response, with `Content-Length`.
    Full {
        status: u16,
        headers: Vec<(String, String)>,
        body: Vec<u8>,
    },
    /// `prefix`, then chunks of filler until the client goes away.
    Endless {
        content_type: String,
        prefix: Vec<u8>,
    },
    /// The headers and `prefix`, then nothing more for a minute.
    Stall {
        content_type: String,
        prefix: Vec<u8>,
    },
    /// No answer at all for a minute.
    Hang,
}

impl Reply {
    pub fn ok(content_type: &str, body: impl Into<Vec<u8>>) -> Reply {
        Reply::Full {
            status: 200,
            headers: vec![("Content-Type".into(), content_type.into())],
            body: body.into(),
        }
    }

    pub fn html(body: &str) -> Reply {
        Reply::ok("text/html; charset=utf-8", body)
    }

    pub fn redirect(location: &str) -> Reply {
        Reply::Full {
            status: 302,
            headers: vec![("Location".into(), location.into())],
            body: Vec::new(),
        }
    }

    pub fn status(status: u16) -> Reply {
        Reply::Full {
            status,
            headers: vec![("Content-Type".into(), "text/html".into())],
            body: b"<title>Error page</title>".to_vec(),
        }
    }

    /// A body without a `Content-Type` header.
    pub fn untyped(body: impl Into<Vec<u8>>) -> Reply {
        Reply::Full {
            status: 200,
            headers: Vec::new(),
            body: body.into(),
        }
    }
}

pub struct Server {
    pub addr: SocketAddr,
    requests: Arc<Mutex<Vec<Request>>>,
    /// Body bytes written by `Reply::Endless` replies.
    pub endless_bytes: Arc<AtomicUsize>,
    task: JoinHandle<()>,
}

type Handler = Arc<dyn Fn(&Request) -> Reply + Send + Sync>;

impl Server {
    pub async fn start(handler: impl Fn(&Request) -> Reply + Send + Sync + 'static) -> Server {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let requests = Arc::new(Mutex::new(Vec::new()));
        let endless_bytes = Arc::new(AtomicUsize::new(0));
        let handler: Handler = Arc::new(handler);
        let task = tokio::spawn({
            let requests = requests.clone();
            let endless_bytes = endless_bytes.clone();
            async move {
                while let Ok((stream, _)) = listener.accept().await {
                    tokio::spawn(serve(
                        stream,
                        addr,
                        handler.clone(),
                        requests.clone(),
                        endless_bytes.clone(),
                    ));
                }
            }
        });
        Server {
            addr,
            requests,
            endless_bytes,
            task,
        }
    }

    pub fn url(&self, path: &str) -> Url {
        Url::parse(&format!("http://{}{path}", self.addr)).unwrap()
    }

    pub fn requests(&self) -> Vec<Request> {
        self.requests.lock().unwrap().clone()
    }

    pub fn paths(&self) -> Vec<String> {
        self.requests()
            .into_iter()
            .map(|request| request.path)
            .collect()
    }
}

impl Drop for Server {
    fn drop(&mut self) {
        self.task.abort();
    }
}

async fn serve(
    mut stream: TcpStream,
    local: SocketAddr,
    handler: Handler,
    requests: Arc<Mutex<Vec<Request>>>,
    endless_bytes: Arc<AtomicUsize>,
) {
    let Some(request) = read_request(&mut stream, local).await else {
        return;
    };
    requests.lock().unwrap().push(request.clone());
    match handler(&request) {
        Reply::Full {
            status,
            headers,
            body,
        } => {
            let mut head = format!(
                "HTTP/1.1 {status} {}\r\nContent-Length: {}\r\nConnection: close\r\n",
                reason(status),
                body.len()
            );
            for (name, value) in headers {
                head.push_str(&format!("{name}: {value}\r\n"));
            }
            head.push_str("\r\n");
            let _ = stream.write_all(head.as_bytes()).await;
            let _ = stream.write_all(&body).await;
            let _ = stream.shutdown().await;
        }
        Reply::Endless {
            content_type,
            prefix,
        } => {
            if write_chunked_head(&mut stream, &content_type, &prefix)
                .await
                .is_err()
            {
                return;
            }
            let filler = vec![b'x'; 16 * 1024];
            while write_chunk(&mut stream, &filler).await.is_ok() {
                endless_bytes.fetch_add(filler.len(), Ordering::Relaxed);
            }
        }
        Reply::Stall {
            content_type,
            prefix,
        } => {
            let _ = write_chunked_head(&mut stream, &content_type, &prefix).await;
            tokio::time::sleep(Duration::from_secs(60)).await;
        }
        Reply::Hang => tokio::time::sleep(Duration::from_secs(60)).await,
    }
}

async fn read_request(stream: &mut TcpStream, local: SocketAddr) -> Option<Request> {
    let mut buffer = Vec::new();
    let mut chunk = [0; 4096];
    while !buffer.windows(4).any(|window| window == b"\r\n\r\n") {
        let read = stream.read(&mut chunk).await.ok()?;
        if read == 0 || buffer.len() > 64 * 1024 {
            return None;
        }
        buffer.extend_from_slice(&chunk[..read]);
    }
    let text = String::from_utf8_lossy(&buffer);
    let mut lines = text.split("\r\n");
    let path = lines.next()?.split(' ').nth(1)?.to_owned();
    let headers = lines
        .take_while(|line| !line.is_empty())
        .filter_map(|line| line.split_once(':'))
        .map(|(name, value)| (name.trim().to_ascii_lowercase(), value.trim().to_owned()))
        .collect();
    Some(Request {
        path,
        headers,
        local,
    })
}

async fn write_chunked_head(
    stream: &mut TcpStream,
    content_type: &str,
    prefix: &[u8],
) -> std::io::Result<()> {
    let head = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: {content_type}\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n"
    );
    stream.write_all(head.as_bytes()).await?;
    write_chunk(stream, prefix).await
}

async fn write_chunk(stream: &mut TcpStream, data: &[u8]) -> std::io::Result<()> {
    stream
        .write_all(format!("{:x}\r\n", data.len()).as_bytes())
        .await?;
    stream.write_all(data).await?;
    stream.write_all(b"\r\n").await?;
    stream.flush().await
}

fn reason(status: u16) -> &'static str {
    match status {
        200 => "OK",
        301 => "Moved Permanently",
        302 => "Found",
        404 => "Not Found",
        500 => "Internal Server Error",
        _ => "Whatever",
    }
}

/// The first bytes of each accepted image format, padded to `size` bytes.
pub fn png(size: usize) -> Vec<u8> {
    padded(b"\x89PNG\r\n\x1a\n\x00\x00\x00\x0dIHDR", size)
}

pub fn jpeg(size: usize) -> Vec<u8> {
    padded(b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01", size)
}

pub fn gif(size: usize) -> Vec<u8> {
    padded(b"GIF89a\x01\x00\x01\x00\x80\x00\x00", size)
}

pub fn webp(size: usize) -> Vec<u8> {
    padded(b"RIFF\x24\x00\x00\x00WEBPVP8 ", size)
}

fn padded(magic: &[u8], size: usize) -> Vec<u8> {
    let mut bytes = magic.to_vec();
    bytes.resize(size.max(magic.len()), 0);
    bytes
}
