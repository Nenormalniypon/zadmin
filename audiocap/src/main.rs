// Z Admin: the computer's sound for the operator, WITHOUT the sound of Z Admin itself.
//
// Chromium's desktop audio capture takes everything the speakers play, so the operator's own voice
// (played here by Z Admin) went back to the operator inside "computer sound": they heard themselves.
// Windows 10 2004+ can capture "every process except this tree" (process loopback). This helper
// does that for the process tree of Z Admin's main process and writes the sound to stdout.
//
// Usage: zaudiocap <pid of Z Admin's main process>
// stdout: "ZAC1" once the capture runs, then raw PCM: 48000 Hz, 2 channels, 32-bit float, little endian.
// Ends when stdin closes (Z Admin quit or stopped it) or stdout can't be written.
#![windows_subsystem = "windows"]

use std::collections::VecDeque;
use std::io::{Read, Write};
use wasapi::*;

fn run(pid: u32) -> Result<(), Box<dyn std::error::Error>> {
    initialize_mta().ok()?;
    let format = WaveFormat::new(32, 32, &SampleType::Float, 48000, 2, None);
    let mut client = AudioClient::new_application_loopback_client(pid, false)?; // false: EXCLUDE this tree
    let mode = StreamMode::EventsShared { autoconvert: true, buffer_duration_hns: 0 };
    client.initialize_client(&format, &Direction::Capture, &mode)?;
    let event = client.set_get_eventhandle()?;
    let capture = client.get_audiocaptureclient()?;
    client.start_stream()?;

    let mut out = std::io::stdout().lock();
    out.write_all(b"ZAC1")?;
    out.flush()?;
    let mut queue: VecDeque<u8> = VecDeque::new();
    let mut buf: Vec<u8> = Vec::new();
    loop {
        // nothing plays: Windows sends nothing, the event just times out
        let _ = event.wait_for_event(200);
        loop {
            let frames = capture.get_next_packet_size()?.unwrap_or(0);
            if frames == 0 { break; }
            capture.read_from_device_to_deque(&mut queue)?;
        }
        if !queue.is_empty() {
            buf.clear();
            buf.extend(queue.drain(..));
            out.write_all(&buf)?;
            out.flush()?;
        }
    }
}

fn main() {
    let pid: u32 = match std::env::args().nth(1).and_then(|a| a.parse().ok()) {
        Some(p) => p,
        None => std::process::exit(2),
    };
    // Z Admin closes stdin (or dies): stop
    std::thread::spawn(|| {
        let mut sink = [0u8; 64];
        let mut input = std::io::stdin();
        while let Ok(n) = input.read(&mut sink) { if n == 0 { break; } }
        std::process::exit(0);
    });
    if let Err(e) = run(pid) {
        eprintln!("zaudiocap: {e}");
        std::process::exit(1);
    }
}
