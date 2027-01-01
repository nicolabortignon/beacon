//! Uploading and fetching media in tests: multipart bodies, and small files of each kind.

use axum::http::StatusCode;
use serde_json::Value;

use super::accounts::{Call, TestApp};
use super::groups::{Person, answer};

/// The boundary of test multipart bodies.
pub const BOUNDARY: &str = "beacon-test-7MA4YWxkTrZu0gW";

/// A small PDF.
pub const PDF: &[u8] =
    b"%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n";
/// An SVG with a script in it.
pub const SVG: &[u8] =
    b"<svg xmlns=\"http://www.w3.org/2000/svg\"><script>alert(document.cookie)</script></svg>";
/// An HTML page with a script in it.
pub const HTML: &[u8] =
    b"<!doctype html><html><body><script>alert(document.cookie)</script></body></html>";

/// One part of a multipart body.
#[derive(Debug, Clone, Copy)]
pub struct Part<'a> {
    pub name: &'a str,
    pub file_name: Option<&'a str>,
    pub content_type: Option<&'a str>,
    pub bytes: &'a [u8],
}

impl<'a> Part<'a> {
    /// The `file` part of an upload, sent as a browser sends a file it can't type.
    pub fn file(file_name: &'a str, bytes: &'a [u8]) -> Self {
        Self {
            name: "file",
            file_name: Some(file_name),
            content_type: Some("application/octet-stream"),
            bytes,
        }
    }
}

/// `multipart/form-data` with [`BOUNDARY`].
pub fn multipart_content_type() -> String {
    format!("multipart/form-data; boundary={BOUNDARY}")
}

/// A multipart body holding `parts`.
pub fn multipart_body(parts: &[Part]) -> Vec<u8> {
    let mut body = Vec::new();
    for part in parts {
        body.extend_from_slice(format!("--{BOUNDARY}\r\n").as_bytes());
        let mut disposition = format!("Content-Disposition: form-data; name=\"{}\"", part.name);
        if let Some(file_name) = part.file_name {
            disposition.push_str(&format!("; filename=\"{file_name}\""));
        }
        body.extend_from_slice(disposition.as_bytes());
        body.extend_from_slice(b"\r\n");
        if let Some(content_type) = part.content_type {
            body.extend_from_slice(format!("Content-Type: {content_type}\r\n").as_bytes());
        }
        body.extend_from_slice(b"\r\n");
        body.extend_from_slice(part.bytes);
        body.extend_from_slice(b"\r\n");
    }
    body.extend_from_slice(format!("--{BOUNDARY}--\r\n").as_bytes());
    body
}

impl Call {
    /// Sends `parts` as `multipart/form-data`.
    pub fn multipart(self, parts: &[Part]) -> Self {
        self.bytes(&multipart_content_type(), multipart_body(parts))
    }
}

impl Person {
    /// `POST /uploads` with one file.
    pub fn upload(&self, file_name: &str, bytes: &[u8]) -> Call {
        self.post("/api/v1/uploads")
            .multipart(&[Part::file(file_name, bytes)])
    }
}

impl TestApp {
    /// Uploads a file as `by`, returning the upload.
    pub async fn upload(&self, by: &Person, file_name: &str, bytes: &[u8]) -> Value {
        let (status, upload) = answer(self.send(by.upload(file_name, bytes)).await).await;
        assert_eq!(
            status,
            StatusCode::CREATED,
            "uploading {file_name}: {upload}"
        );
        upload
    }
}

/// `/api/v1/media/{id}/{variant}` for an upload or attachment.
pub fn media_uri(upload: &Value, variant: &str) -> String {
    format!("/api/v1/media/{}/{variant}", upload["id"].as_str().unwrap())
}
