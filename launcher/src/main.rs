// Z Admin portable launcher.
//
// The exe is this small program with the whole app appended to it:
//   [launcher exe][zstd stream of the app files][256-byte footer]
// First run (or a new build): shows its own window, unpacks into %TEMP%\<cache>\<hash>,
// remembers the folder in current.txt, cleans older copies and starts the app.
// Later runs: the folder is already there, so the app starts at once, no window.
// Same behaviour as the old NSIS launcher (paths with any letters, free space check,
// a busy old folder gets a new name, log in %TEMP%, PORTABLE_EXECUTABLE_* for the updater).

#![windows_subsystem = "windows"]

mod ui;

use std::env;
use std::ffi::OsStr;
use std::fs::{self, File};
use std::io::{self, BufReader, BufWriter, Read, Seek, SeekFrom, Write};
use std::os::windows::ffi::OsStrExt;
use std::path::{Component, Path, PathBuf};
use std::process::Command;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use std::thread;

use windows_sys::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;
use windows_sys::Win32::System::SystemInformation::{GetLocalTime, GetTickCount};
use windows_sys::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_ICONWARNING, MB_OK};

const MAGIC: &[u8; 8] = b"ZALNCH01";
const FOOTER: u64 = 256;

pub struct Info {
    pub payload_off: u64,
    pub payload_len: u64,
    pub raw_total: u64,
    pub key: String,     // "<version>-<sha256 of payload, 12 hex>"
    pub exe: String,     // "Z Admin.exe"
    pub cache: String,   // "zacache" / "zacache-test"
    pub title: String,   // "Z Admin" / "Z Admin Test"
    pub appdata: String, // "z-admin" / "z-admin-test" (%APPDATA% folder: theme colours for the window)
}

fn field(b: &[u8]) -> String {
    let end = b.iter().position(|&c| c == 0).unwrap_or(b.len());
    String::from_utf8_lossy(&b[..end]).into_owned()
}

fn read_footer(exe: &Path) -> io::Result<Info> {
    let mut f = File::open(exe)?;
    let len = f.metadata()?.len();
    if len < FOOTER {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "short"));
    }
    f.seek(SeekFrom::Start(len - FOOTER))?;
    let mut b = [0u8; FOOTER as usize];
    f.read_exact(&mut b)?;
    if &b[0..8] != MAGIC {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "no payload"));
    }
    let u = |o: usize| u64::from_le_bytes(b[o..o + 8].try_into().unwrap());
    let info = Info {
        payload_off: u(8),
        payload_len: u(16),
        raw_total: u(24),
        key: field(&b[40..104]),
        exe: field(&b[104..168]),
        cache: field(&b[168..200]),
        title: field(&b[200..232]),
        appdata: field(&b[232..256]),
    };
    if info.payload_off + info.payload_len > len - FOOTER || info.exe.is_empty() || info.cache.is_empty() {
        return Err(io::Error::new(io::ErrorKind::InvalidData, "bad footer"));
    }
    Ok(info)
}

pub fn wide(s: &str) -> Vec<u16> {
    OsStr::new(s).encode_wide().chain(Some(0)).collect()
}

fn wide_path(p: &Path) -> Vec<u16> {
    p.as_os_str().encode_wide().chain(Some(0)).collect()
}

struct Log(PathBuf);

impl Log {
    fn line(&self, msg: &str) {
        let mut t = unsafe { std::mem::zeroed() };
        unsafe { GetLocalTime(&mut t) };
        if let Ok(mut f) = fs::OpenOptions::new().create(true).append(true).open(&self.0) {
            let _ = writeln!(
                f,
                "{:02}.{:02}.{} {:02}:{:02}:{:02}.{:03} {}",
                t.wDay, t.wMonth, t.wYear, t.wHour, t.wMinute, t.wSecond, t.wMilliseconds, msg
            );
        }
    }
}

fn message(text: &str, title: &str, warn: bool) {
    let t = wide(text);
    let c = wide(title);
    unsafe { MessageBoxW(std::ptr::null_mut(), t.as_ptr(), c.as_ptr(), MB_OK | if warn { MB_ICONWARNING } else { MB_ICONERROR }) };
}

/// The folder of an earlier unpack of exactly this build, if it is complete.
fn cached(root: &Path, info: &Info) -> Option<PathBuf> {
    let sub = fs::read_to_string(root.join("current.txt")).ok()?;
    let sub = sub.trim();
    if sub.is_empty() || sub.contains(['/', '\\', ':']) || sub.contains("..") {
        return None;
    }
    let dir = root.join(sub);
    let ver = fs::read_to_string(dir.join("zacache.version")).ok()?;
    if ver.trim() == info.key && dir.join(&info.exe).is_file() {
        Some(dir)
    } else {
        None
    }
}

fn run_app(dir: &Path, info: &Info, self_exe: &Path) -> io::Result<()> {
    Command::new(dir.join(&info.exe))
        .args(env::args_os().skip(1))
        .current_dir(dir)
        .env("PORTABLE_EXECUTABLE_DIR", self_exe.parent().unwrap_or(Path::new(".")))
        .env("PORTABLE_EXECUTABLE_FILE", self_exe)
        .spawn()
        .map(|_| ())
}

fn free_mb(dir: &Path) -> Option<u64> {
    let p = wide_path(dir);
    let mut free = 0u64;
    let ok = unsafe { GetDiskFreeSpaceExW(p.as_ptr(), &mut free, std::ptr::null_mut(), std::ptr::null_mut()) };
    if ok != 0 {
        Some(free / 1_048_576)
    } else {
        None
    }
}

/// Only plain relative paths inside the target folder.
fn safe_rel(rel: &str) -> Option<PathBuf> {
    if rel.is_empty() || rel.contains(':') || rel.starts_with('/') || rel.starts_with('\\') {
        return None;
    }
    let p = PathBuf::from(rel.replace('/', "\\"));
    if p.components().all(|c| matches!(c, Component::Normal(_))) {
        Some(p)
    } else {
        None
    }
}

fn unpack(self_exe: &Path, info: &Info, dir: &Path, prog: &ui::Progress) -> Result<(), String> {
    let mut f = File::open(self_exe).map_err(|e| format!("не открылся сам exe: {e}"))?;
    f.seek(SeekFrom::Start(info.payload_off)).map_err(|e| e.to_string())?;
    let rd = BufReader::with_capacity(1 << 20, f.take(info.payload_len));
    let mut dec = zstd::stream::read::Decoder::with_buffer(rd).map_err(|e| e.to_string())?;
    dec.window_log_max(31).map_err(|e| e.to_string())?;
    let mut buf = vec![0u8; 1 << 20];
    let mut done = 0u64;
    loop {
        if prog.cancel.load(Ordering::Relaxed) {
            return Err("cancelled".into());
        }
        let mut l = [0u8; 2];
        dec.read_exact(&mut l).map_err(|e| format!("архив повреждён: {e}"))?;
        let n = u16::from_le_bytes(l) as usize;
        if n == 0 {
            break;
        }
        let mut name = vec![0u8; n];
        dec.read_exact(&mut name).map_err(|e| e.to_string())?;
        let name = String::from_utf8(name).map_err(|_| "архив повреждён (имя)".to_string())?;
        let rel = safe_rel(&name).ok_or_else(|| format!("недопустимый путь в архиве: {name}"))?;
        let mut s = [0u8; 8];
        dec.read_exact(&mut s).map_err(|e| e.to_string())?;
        let mut left = u64::from_le_bytes(s);
        let path = dir.join(rel);
        if let Some(parent) = path.parent() {
            fs::create_dir_all(parent).map_err(|e| format!("{}: {e}", parent.display()))?;
        }
        let mut out = BufWriter::with_capacity(1 << 20, File::create(&path).map_err(|e| format!("{}: {e}", path.display()))?);
        while left > 0 {
            if prog.cancel.load(Ordering::Relaxed) {
                return Err("cancelled".into());
            }
            let k = left.min(buf.len() as u64) as usize;
            dec.read_exact(&mut buf[..k]).map_err(|e| format!("архив повреждён: {e}"))?;
            out.write_all(&buf[..k]).map_err(|e| format!("{}: {e}", path.display()))?;
            left -= k as u64;
            done += k as u64;
            prog.done.store(done, Ordering::Relaxed);
        }
        out.flush().map_err(|e| format!("{}: {e}", path.display()))?;
    }
    Ok(())
}

fn main() {
    let self_exe = match env::current_exe() {
        Ok(p) => p,
        Err(e) => return message(&format!("Не удалось определить путь к программе: {e}"), "Z Admin", false),
    };
    let info = match read_footer(&self_exe) {
        Ok(i) => i,
        Err(_) => return message("Файл программы повреждён или скачался не полностью. Скачайте Z Admin заново.", "Z Admin", false),
    };
    let temp = env::temp_dir();
    let root = temp.join(&info.cache);

    // every later run: start at once
    if let Some(dir) = cached(&root, &info) {
        if run_app(&dir, &info, &self_exe).is_ok() {
            return;
        }
    }

    let log = Log(temp.join(format!("zadmin-launcher{}.log", info.cache.strip_prefix("zacache").unwrap_or(""))));
    let _ = fs::remove_file(&log.0);
    log.line(&format!("{} launcher {}, TEMP={}", info.title, info.key, temp.display()));

    let need = info.raw_total / 1_048_576 + 30;
    if let Some(free) = free_mb(&temp) {
        log.line(&format!("free MB: {free}, need: {need}"));
        if free < need {
            return message(
                &format!("На диске не хватает места для {}.\n\nНужно примерно {need} МБ, свободно {free} МБ.\nПапка: {}\n\nОсвободите место и запустите программу снова.", info.title, temp.display()),
                &info.title,
                true,
            );
        }
    }

    if let Err(e) = fs::create_dir_all(&root) {
        return message(&format!("Не удалось создать папку {}: {e}", root.display()), &info.title, false);
    }
    let hash = info.key.rsplit('-').next().unwrap_or("app");
    let mut sub = hash.chars().take(12).collect::<String>();
    let mut dir = root.join(&sub);
    if dir.exists() {
        let _ = fs::remove_dir_all(&dir);
    }
    if dir.exists() {
        sub = format!("{sub}-{}", unsafe { GetTickCount() });
        dir = root.join(&sub);
        log.line(&format!("old folder busy, using {}", dir.display()));
    }
    log.line(&format!("unpacking to {}", dir.display()));

    let prog = Arc::new(ui::Progress::default());
    let worker = {
        let (prog, self_exe, dir, root, sub) = (prog.clone(), self_exe.clone(), dir.clone(), root.clone(), sub.clone());
        let info = Info { key: info.key.clone(), exe: info.exe.clone(), cache: info.cache.clone(), title: info.title.clone(), appdata: info.appdata.clone(), ..info };
        thread::spawn(move || {
            let t0 = std::time::Instant::now();
            let r = unpack(&self_exe, &info, &dir, &prog).and_then(|_| {
                if !dir.join(&info.exe).is_file() {
                    return Err("после распаковки нет exe программы".into());
                }
                fs::write(dir.join("zacache.version"), &info.key).map_err(|e| e.to_string())?;
                fs::write(root.join("current.txt"), &sub).map_err(|e| e.to_string())?;
                // older copies (a busy one stays until it is free)
                if let Ok(rd) = fs::read_dir(&root) {
                    for e in rd.flatten() {
                        let n = e.file_name();
                        if n == OsStr::new(&sub) || n == OsStr::new("current.txt") {
                            continue;
                        }
                        let p = e.path();
                        let _ = if p.is_dir() { fs::remove_dir_all(&p) } else { fs::remove_file(&p) };
                    }
                }
                run_app(&dir, &info, &self_exe).map_err(|e| format!("программа не запустилась: {e}"))
            });
            let ms = t0.elapsed().as_millis();
            match r {
                Ok(()) => {
                    prog.state.store(ui::DONE, Ordering::SeqCst);
                    Ok(ms)
                }
                Err(e) => {
                    let cancelled = e == "cancelled";
                    prog.state.store(if cancelled { ui::CANCELLED } else { ui::FAILED }, Ordering::SeqCst);
                    if cancelled || !dir.join(&info.exe).is_file() {
                        let _ = fs::remove_dir_all(&dir);
                    }
                    Err(e)
                }
            }
        })
    };

    ui::run(&info, prog.clone());
    // window closed by the user: stop unpacking
    if prog.state.load(Ordering::SeqCst) == ui::WORKING {
        prog.cancel.store(true, Ordering::SeqCst);
    }
    match worker.join() {
        Ok(Ok(ms)) => log.line(&format!("unpacked OK in {ms} ms, app started")),
        Ok(Err(e)) if e == "cancelled" => log.line("cancelled by the user"),
        Ok(Err(e)) => {
            log.line(&format!("error: {e}"));
            message(
                &format!("Не удалось распаковать {} в {}\n\n{e}\n\nПроверьте, что на диске есть место и что антивирус не удалил файлы программы. Подробности: {}", info.title, dir.display(), log.0.display()),
                &info.title,
                false,
            );
        }
        Err(_) => log.line("worker panicked"),
    }
}
