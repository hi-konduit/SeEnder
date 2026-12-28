//! With SEENDER_GAME_CHECK set, this app sends at most 1500 KB/s to a server outside the home network while a game runs.
//! The page cannot ask the game check itself (it may send no CORS header), so it is asked from here.
use std::io::{Read, Write};
use std::net::{IpAddr, TcpStream, ToSocketAddrs};
use std::time::Duration;

const SLOW: u64 = 1500 * 1000;

fn home(ip: IpAddr) -> bool {
    match ip.to_canonical() {
        IpAddr::V4(a) => a.is_loopback() || a.is_private(),
        IpAddr::V6(a) => a.is_loopback() || (a.segments()[0] & 0xfe00) == 0xfc00,
    }
}

/// "host", "port" and "path" of an http or https address.
fn parts(url: &str) -> Option<(&str, u16, &str)> {
    let (scheme, rest) = url.split_once("://")?;
    let (at, path) = rest.find('/').map_or((rest, "/"), |i| rest.split_at(i));
    let default = if scheme == "https" { 443 } else { 80 };
    // A colon inside [ ] belongs to an IPv6 address, one after it starts the port.
    let (host, port) = match at.rsplit_once(':') {
        Some((h, p)) if !p.ends_with(']') => (h, p.parse().ok()?),
        _ => (at, default),
    };
    Some((host.trim_start_matches('[').trim_end_matches(']'), port, path))
}

/// True only for an answer of "0": anything else, or no answer, means slow down.
fn free(check: &str) -> bool {
    let ask = || -> Option<String> {
        let (host, port, path) = parts(check)?;
        let wait = Duration::from_millis(500);
        let address = (host, port).to_socket_addrs().ok()?.next()?;
        let mut socket = TcpStream::connect_timeout(&address, wait).ok()?;
        socket.set_read_timeout(Some(wait)).ok()?;
        socket.set_write_timeout(Some(wait)).ok()?;
        // In one piece: a server that answers after the first piece closes the line on the rest, and its answer is lost.
        socket.write_all(format!("GET {path} HTTP/1.0\r\nHost: {host}\r\nConnection: close\r\n\r\n").as_bytes()).ok()?;
        let mut answer = String::new();
        // A server that keeps the line open ends in a timeout; what it sent is still there.
        let _ = socket.take(4096).read_to_string(&mut answer);
        let (head, body) = answer.split_once("\r\n\r\n")?;
        head.split_whitespace().nth(1).filter(|s| *s == "200")?;
        Some(body.trim().to_string())
    };
    ask().as_deref() == Some("0")
}

fn limit(server: &str, check: &str) -> u64 {
    if check.is_empty() {
        return 0;
    }
    let inside = parts(server)
        .and_then(|(host, port, _)| (host, port).to_socket_addrs().ok())
        .is_some_and(|mut all| all.all(|a| home(a.ip())));
    if inside || free(check) { 0 } else { SLOW }
}

/// Bytes a second this app may send to that server; 0 is no limit. Without SEENDER_GAME_CHECK there is no check and no limit.
#[tauri::command]
pub async fn upload_limit(server: String) -> u64 {
    let check = std::env::var("SEENDER_GAME_CHECK").unwrap_or_default();
    tauri::async_runtime::spawn_blocking(move || limit(&server, &check)).await.unwrap_or(SLOW)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    fn check(answer: &'static str) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/mc", listener.local_addr().unwrap());
        std::thread::spawn(move || {
            for mut s in listener.incoming().flatten() {
                let _ = s.read(&mut [0; 1024]);
                let _ = write!(s, "HTTP/1.0 200 OK\r\n\r\n{answer}");
            }
        });
        url
    }

    #[test]
    fn slow_only_outside_home_and_while_playing() {
        let (playing, idle) = (check("1\n"), check("0\n"));
        assert_eq!(limit("https://8.8.8.8", &playing), SLOW);
        assert_eq!(limit("https://8.8.8.8", &idle), 0);
        assert_eq!(limit("http://8.8.8.8:8787", "http://127.0.0.1:1/mc"), SLOW);
        assert_eq!(limit("https://8.8.8.8", ""), 0);
        for server in ["http://127.0.0.1:8787", "http://192.168.1.5", "http://[::1]:8787", "http://10.0.0.2:80", "http://172.20.1.1"] {
            assert_eq!(limit(server, &playing), 0, "{server}");
        }
    }

    #[test]
    fn addresses() {
        assert_eq!(parts("http://192.168.1.20:19199/mc"), Some(("192.168.1.20", 19199, "/mc")));
        assert_eq!(parts("https://example.org"), Some(("example.org", 443, "/")));
        assert_eq!(parts("http://[::1]:8787"), Some(("::1", 8787, "/")));
        assert_eq!(parts("http://[fd00::2]"), Some(("fd00::2", 80, "/")));
    }
}
