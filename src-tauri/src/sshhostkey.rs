use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::time::Duration;

const DISCONNECT: u8 = 1;
const KEXINIT: u8 = 20;
const KEX_ECDH_INIT: u8 = 30;
const KEX_ECDH_REPLY: u8 = 31;

const KEX: &str = "curve25519-sha256,curve25519-sha256@libssh.org";
const KEYS: &str = "ssh-ed25519,ecdsa-sha2-nistp256,ecdsa-sha2-nistp384,ecdsa-sha2-nistp521,rsa-sha2-512,rsa-sha2-256,ssh-rsa";
const CIPHERS: &str = "aes128-ctr,aes256-ctr,chacha20-poly1305@openssh.com,aes128-gcm@openssh.com,aes256-gcm@openssh.com";
const MACS: &str = "hmac-sha2-256,hmac-sha2-512,hmac-sha2-256-etm@openssh.com,hmac-sha1";

fn packet(payload: &[u8]) -> Vec<u8> {
    let mut padding = 8 - (5 + payload.len()) % 8;
    if padding < 4 { padding += 8; }
    let mut out = Vec::with_capacity(5 + payload.len() + padding);
    out.extend(((1 + payload.len() + padding) as u32).to_be_bytes());
    out.push(padding as u8);
    out.extend(payload);
    out.resize(out.len() + padding, 0);
    out
}

fn read_packet(from: &mut impl Read) -> Option<Vec<u8>> {
    let mut head = [0u8; 5];
    from.read_exact(&mut head).ok()?;
    let length = u32::from_be_bytes([head[0], head[1], head[2], head[3]]) as usize;
    let padding = usize::from(head[4]);
    if !(2..=262_144).contains(&length) || padding + 1 > length { return None; }
    let mut rest = vec![0u8; length - 1];
    from.read_exact(&mut rest).ok()?;
    rest.truncate(length - 1 - padding);
    Some(rest)
}

fn greeted(from: &mut impl BufRead) -> Option<()> {
    for _ in 0..32 {
        let mut line = Vec::new();
        (&mut *from).take(1024).read_until(b'\n', &mut line).ok()?;
        if !line.ends_with(b"\n") { return None; }
        if line.starts_with(b"SSH-2.0-") || line.starts_with(b"SSH-1.99-") { return Some(()); }
    }
    None
}

fn random<const N: usize>() -> [u8; N] {
    let mut bytes = [0u8; N];
    let _ = getrandom::fill(&mut bytes);
    bytes
}

fn opening() -> Vec<u8> {
    let mut init = vec![KEXINIT];
    init.extend(random::<16>());
    for names in [KEX, KEYS, CIPHERS, CIPHERS, MACS, MACS, "none", "none", "", ""] {
        init.extend((names.len() as u32).to_be_bytes());
        init.extend(names.as_bytes());
    }
    init.push(0);
    init.extend(0u32.to_be_bytes());
    let mut first = vec![KEX_ECDH_INIT];
    first.extend(32u32.to_be_bytes());
    first.extend(random::<32>());
    let mut out = packet(&init);
    out.extend(packet(&first));
    out
}

fn key_in(reply: &[u8]) -> Option<Vec<u8>> {
    let length = u32::from_be_bytes(reply.get(1..5)?.try_into().ok()?) as usize;
    if !(1..=8192).contains(&length) { return None; }
    reply.get(5..5 + length).map(<[u8]>::to_vec)
}

fn speak<S: Read + Write>(stream: S) -> Option<Vec<u8>> {
    let mut io = BufReader::new(stream);
    io.get_mut().write_all(b"SSH-2.0-SpaleStudio\r\n").ok()?;
    greeted(&mut io)?;
    io.get_mut().write_all(&opening()).ok()?;
    for _ in 0..8 {
        let message = read_packet(&mut io)?;
        match *message.first()? {
            KEX_ECDH_REPLY => return key_in(&message),
            DISCONNECT => return None,
            _ => {}
        }
    }
    None
}

pub fn probe(at: SocketAddr, wait: Duration) -> Option<Option<Vec<u8>>> {
    let stream = TcpStream::connect_timeout(&at, wait).ok()?;
    let _ = stream.set_nodelay(true);
    let timed = stream.set_read_timeout(Some(wait)).is_ok() && stream.set_write_timeout(Some(wait)).is_ok();
    Some(if timed { speak(stream) } else { None })
}

pub fn host_key(at: SocketAddr, wait: Duration) -> Option<Vec<u8>> { probe(at, wait).flatten() }

#[cfg(test)]
mod tests {
    use super::*;
    use std::net::TcpListener;

    fn server(before: &'static [u8], answer: Vec<u8>) -> SocketAddr {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let at = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream.write_all(before).unwrap();
            stream.write_all(b"SSH-2.0-OpenSSH_for_Windows_9.5\r\n").unwrap();
            let mut list = vec![KEXINIT];
            list.extend([7u8; 16]);
            for _ in 0..10 { list.extend(4u32.to_be_bytes()); list.extend(b"none"); }
            list.extend([0u8; 5]);
            stream.write_all(&packet(&list)).unwrap();
            let mut io = BufReader::new(stream.try_clone().unwrap());
            let mut line = Vec::new();
            io.read_until(b'\n', &mut line).unwrap();
            assert_eq!(line, b"SSH-2.0-SpaleStudio\r\n");
            let init = read_packet(&mut io).unwrap();
            assert_eq!(init[0], KEXINIT);
            let first = read_packet(&mut io).unwrap();
            assert_eq!((first[0], first.len()), (KEX_ECDH_INIT, 1 + 4 + 32));
            stream.write_all(&packet(&[2, 0, 0, 0, 0])).unwrap();
            stream.write_all(&packet(&answer)).unwrap();
        });
        at
    }

    fn reply(key: &[u8]) -> Vec<u8> {
        let mut answer = vec![KEX_ECDH_REPLY];
        for part in [key, &[9u8; 32][..], b"signature"] {
            answer.extend((part.len() as u32).to_be_bytes());
            answer.extend(part);
        }
        answer
    }

    #[test]
    fn the_host_key_is_read_from_the_answer_to_the_key_exchange() {
        let key = b"\x00\x00\x00\x0bssh-ed25519\x00\x00\x00\x20................................";
        assert_eq!(host_key(server(b"", reply(key)), Duration::from_secs(3)).as_deref(), Some(&key[..]));
        assert_eq!(host_key(server(b"Welcome\r\nto this computer\r\n", reply(key)), Duration::from_secs(3)).as_deref(), Some(&key[..]));
    }

    #[test]
    fn a_server_that_hangs_up_or_is_not_ssh_has_no_key() {
        assert_eq!(host_key(server(b"", vec![DISCONNECT, 0, 0, 0, 3]), Duration::from_secs(3)), None);
        assert_eq!(host_key(server(b"", vec![KEX_ECDH_REPLY, 0, 0, 0, 0]), Duration::from_secs(3)), None);
        assert_eq!(host_key(server(b"", vec![KEX_ECDH_REPLY, 0, 1, 0, 0]), Duration::from_secs(3)), None);
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let at = listener.local_addr().unwrap();
        std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let _ = stream.write_all(b"HTTP/1.1 400 Bad Request\r\n\r\n");
        });
        assert_eq!(probe(at, Duration::from_secs(3)), Some(None));
        let gone = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap();
        assert_eq!(probe(gone, Duration::from_millis(500)), None);
        assert_eq!(host_key(gone, Duration::from_millis(500)), None);
    }

    #[test]
    fn a_packet_is_framed_as_ssh_frames_it() {
        for size in 0..40 {
            let framed = packet(&vec![1u8; size]);
            assert_eq!(framed.len() % 8, 0, "{size}");
            assert!(framed[4] >= 4, "at least four bytes of padding: {size}");
            assert_eq!(u32::from_be_bytes([framed[0], framed[1], framed[2], framed[3]]) as usize, framed.len() - 4);
            assert_eq!(read_packet(&mut &framed[..]), Some(vec![1u8; size]));
        }
        assert_eq!(read_packet(&mut &[0u8, 0, 0, 1, 9][..]), None, "a length that cannot be");
    }

    #[test]
    #[ignore]
    fn live_host_keys() {
        use base64::Engine;
        let addresses = std::env::var("SPALE_HOST_KEY_AT").unwrap_or_else(|_| "127.0.0.1".into());
        for address in addresses.split(',') {
            let started = std::time::Instant::now();
            let key = host_key(SocketAddr::new(address.trim().parse().unwrap(), 22), Duration::from_secs(4));
            println!("LIVE {address} {} ms {}", started.elapsed().as_millis(),
                key.map_or("no key".to_string(), |key| base64::engine::general_purpose::STANDARD.encode(key)));
        }
    }
}
