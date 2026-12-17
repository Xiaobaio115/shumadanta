use std::fs::File;
use std::io::{self, Read, Write};
use std::net::TcpStream;
use std::path::{Path, PathBuf};
use std::time::Duration;

const ALLOWED_EXTENSIONS: &[&str] = &[
    "jpg", "jpeg", "png", "dng", "cr2", "cr3", "nef", "nrw", "arw", "srf", "sr2", "raf",
    "rw2", "orf", "pef", "srw", "raw",
];
const MAX_FILES: usize = 20;
const MAX_FILE_BYTES: u64 = 100 * 1024 * 1024;

pub fn healthy(port: u16) -> bool {
    match get_json(port, "/api/v1/system/health") {
        Ok((200, value)) => value
            .pointer("/data/databaseVersion")
            .and_then(|v| v.as_i64())
            .is_some(),
        _ => false,
    }
}

fn connect(port: u16, timeout: Duration) -> io::Result<TcpStream> {
    let stream = TcpStream::connect(("127.0.0.1", port))?;
    stream.set_read_timeout(Some(timeout))?;
    stream.set_write_timeout(Some(timeout))?;
    stream.set_nodelay(true)?;
    Ok(stream)
}

fn read_response(mut stream: TcpStream) -> io::Result<(u16, Vec<u8>)> {
    let mut raw = Vec::new();
    stream.read_to_end(&mut raw)?;
    let split = find(&raw, b"\r\n\r\n")
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "本机服务返回了不完整的 HTTP 响应"))?;
    let head = String::from_utf8_lossy(&raw[..split]).to_string();
    let status = head
        .lines()
        .next()
        .and_then(|line| line.split_whitespace().nth(1))
        .and_then(|value| value.parse::<u16>().ok())
        .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "本机服务返回了无效状态码"))?;
    let mut body = raw[split + 4..].to_vec();
    if head.to_ascii_lowercase().contains("transfer-encoding: chunked") {
        body = decode_chunked(&body)?;
    }
    Ok((status, body))
}

fn get_raw(port: u16, path: &str) -> io::Result<(u16, Vec<u8>)> {
    let mut stream = connect(port, Duration::from_secs(15))?;
    write!(
        stream,
        "GET {} HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAccept: application/json\r\nConnection: close\r\n\r\n",
        path, port
    )?;
    stream.flush()?;
    read_response(stream)
}

fn get_json(port: u16, path: &str) -> io::Result<(u16, serde_json::Value)> {
    let (status, body) = get_raw(port, path)?;
    let value = serde_json::from_slice(&body)
        .map_err(|error| io::Error::new(io::ErrorKind::InvalidData, error.to_string()))?;
    Ok((status, value))
}

fn bootstrap_nonce(port: u16) -> Result<String, String> {
    let (status, value) = get_json(port, "/api/v1/system/bootstrap")
        .map_err(|error| format!("无法连接本机服务：{error}"))?;
    if status != 200 {
        return Err(extract_error(status, &value));
    }
    value
        .pointer("/data/nonce")
        .and_then(|v| v.as_str())
        .map(str::to_string)
        .ok_or_else(|| "本机服务没有返回会话凭据".to_string())
}

pub fn import_files(
    port: u16,
    project_id: &str,
    paths: &[PathBuf],
    group: &str,
    idempotency_key: &str,
) -> Result<serde_json::Value, String> {
    if project_id.is_empty()
        || !project_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err("项目标识无效".to_string());
    }
    if paths.is_empty() || paths.len() > MAX_FILES {
        return Err(format!("每次请选择 1–{} 张照片。", MAX_FILES));
    }
    let nonce = bootstrap_nonce(port)?;
    let boundary = format!("----DigitalTart{}", uuid::Uuid::new_v4().simple());

    struct Part {
        path: PathBuf,
        header: String,
        size: u64,
    }
    let mut parts = Vec::with_capacity(paths.len());
    let mut body_len: u64 = 0;
    let group_header = format!(
        "--{}\r\nContent-Disposition: form-data; name=\"groupName\"\r\n\r\n{}\r\n",
        boundary, group
    );
    body_len += group_header.as_bytes().len() as u64;
    for path in paths {
        let extension = path
            .extension()
            .and_then(|value| value.to_str())
            .unwrap_or("")
            .to_ascii_lowercase();
        if !ALLOWED_EXTENSIONS.contains(&extension.as_str()) {
            return Err(format!(
                "{} 不是支持的 JPEG、PNG 或 RAW 照片。",
                path.file_name().unwrap_or_default().to_string_lossy()
            ));
        }
        let metadata = std::fs::metadata(path).map_err(|error| format!("无法读取 {}：{error}", path.display()))?;
        if !metadata.is_file() || metadata.len() == 0 || metadata.len() > MAX_FILE_BYTES {
            return Err(format!(
                "{} 不是有效的照片，或超过 100 MB。",
                path.file_name().unwrap_or_default().to_string_lossy()
            ));
        }
        let name = path.file_name().unwrap_or_default().to_string_lossy().to_string();
        let safe_name = name.replace(['"', '\\', '\r', '\n'], "_");
        let encoded = percent_encode(&name);
        let content_type = content_type(&extension);
        let header = format!(
            "--{}\r\nContent-Disposition: form-data; name=\"files\"; filename=\"{}\"; filename*=UTF-8''{}\r\nContent-Type: {}\r\n\r\n",
            boundary, safe_name, encoded, content_type
        );
        body_len += header.as_bytes().len() as u64 + metadata.len() + 2;
        parts.push(Part { path: path.clone(), header, size: metadata.len() });
    }
    let tail = format!("\r\n--{}--\r\n", boundary);
    body_len += tail.as_bytes().len() as u64;

    let mut stream = connect(port, Duration::from_secs(600)).map_err(|error| format!("无法连接本机服务：{error}"))?;
    write!(
        stream,
        "POST /api/v1/projects/{}/imports HTTP/1.1\r\nHost: 127.0.0.1:{}\r\nAccept: application/json\r\nContent-Type: multipart/form-data; boundary={}\r\nContent-Length: {}\r\nX-Studio-Nonce: {}\r\nIdempotency-Key: {}\r\nConnection: close\r\n\r\n",
        project_id, port, boundary, body_len, nonce, idempotency_key
    )
    .map_err(|error| error.to_string())?;
    stream.write_all(group_header.as_bytes()).map_err(|error| error.to_string())?;
    let mut buffer = vec![0u8; 256 * 1024];
    for part in &parts {
        stream.write_all(part.header.as_bytes()).map_err(|error| error.to_string())?;
        let mut file = File::open(&part.path).map_err(|error| format!("无法读取 {}：{error}", part.path.display()))?;
        let mut written = 0u64;
        loop {
            let read = file.read(&mut buffer).map_err(|error| error.to_string())?;
            if read == 0 {
                break;
            }
            stream.write_all(&buffer[..read]).map_err(|error| error.to_string())?;
            written += read as u64;
        }
        if written != part.size {
            return Err(format!("{} 在导入过程中发生变化，请重试。", part.path.display()));
        }
        stream.write_all(b"\r\n").map_err(|error| error.to_string())?;
    }
    stream.write_all(tail.as_bytes()).map_err(|error| error.to_string())?;
    stream.flush().map_err(|error| error.to_string())?;
    let (status, body) = read_response(stream).map_err(|error| format!("导入响应读取失败：{error}"))?;
    let value: serde_json::Value = serde_json::from_slice(&body)
        .map_err(|_| format!("本机服务返回了无法识别的导入结果（HTTP {status}）"))?;
    if !(200..300).contains(&status) {
        return Err(extract_error(status, &value));
    }
    value
        .get("data")
        .cloned()
        .ok_or_else(|| "本机服务没有返回导入结果".to_string())
}

fn extract_error(status: u16, value: &serde_json::Value) -> String {
    value
        .pointer("/error/message")
        .and_then(|v| v.as_str())
        .map(str::to_string)
        .unwrap_or_else(|| format!("本机服务返回 HTTP {status}"))
}

fn content_type(extension: &str) -> &'static str {
    match extension {
        "jpg" | "jpeg" => "image/jpeg",
        "png" => "image/png",
        _ => "application/octet-stream",
    }
}

fn percent_encode(value: &str) -> String {
    let mut out = String::new();
    for byte in value.as_bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            out.push(*byte as char);
        } else {
            out.push_str(&format!("%{:02X}", byte));
        }
    }
    out
}

fn find(haystack: &[u8], needle: &[u8]) -> Option<usize> {
    haystack.windows(needle.len()).position(|window| window == needle)
}

fn decode_chunked(body: &[u8]) -> io::Result<Vec<u8>> {
    let mut out = Vec::new();
    let mut index = 0;
    loop {
        let line_end = find(&body[index..], b"\r\n")
            .map(|position| index + position)
            .ok_or_else(|| io::Error::new(io::ErrorKind::InvalidData, "分块响应不完整"))?;
        let size_text = String::from_utf8_lossy(&body[index..line_end]);
        let size = usize::from_str_radix(size_text.split(';').next().unwrap_or("").trim(), 16)
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "分块大小无效"))?;
        index = line_end + 2;
        if size == 0 {
            break;
        }
        if index + size > body.len() {
            return Err(io::Error::new(io::ErrorKind::InvalidData, "分块响应被截断"));
        }
        out.extend_from_slice(&body[index..index + size]);
        index += size + 2;
    }
    Ok(out)
}

#[allow(dead_code)]
pub fn path_exists(path: &Path) -> bool {
    path.is_file()
}
