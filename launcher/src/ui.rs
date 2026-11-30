// The launcher window: a borderless layered window drawn by hand (tiny-skia + fontdue),
// Material 3 Expressive look: rounded card with a soft shadow, the logo, a linear progress bar.
// Colours: the app's own theme when it saved one (%APPDATA%\<app>\launcher-colors.txt),
// otherwise the default Z Admin palette in the Windows light/dark mode.

use std::sync::atomic::{AtomicBool, AtomicPtr, AtomicU32, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Instant;

use fontdue::{Font, FontSettings};
use tiny_skia::{Color, FillRule, FilterQuality, LineCap, Paint, PathBuilder, Pixmap, PixmapPaint, Stroke, Transform};
use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, SIZE, WPARAM};
use windows_sys::Win32::Graphics::Gdi::*;
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::System::Registry::{RegGetValueW, HKEY_CURRENT_USER, RRF_RT_REG_DWORD};
use windows_sys::Win32::UI::HiDpi::{GetDpiForSystem, SetProcessDpiAwarenessContext, DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{ReleaseCapture, TrackMouseEvent, TME_LEAVE, TRACKMOUSEEVENT, VK_ESCAPE};
use windows_sys::Win32::UI::WindowsAndMessaging::*;

use crate::{wide, Info};

pub const WORKING: u32 = 0;
pub const DONE: u32 = 1;
pub const FAILED: u32 = 2;
pub const CANCELLED: u32 = 3;

#[derive(Default)]
pub struct Progress {
    pub done: AtomicU64,
    pub state: AtomicU32,
    pub cancel: AtomicBool,
}

struct Colors {
    surface: Color,
    outline: Color,
    text: Color,
    text2: Color,
    primary: Color,
    track: Color,
    hover: Color,
}

fn hex(s: &str) -> Option<Color> {
    let s = s.trim().trim_start_matches('#');
    if s.len() != 6 {
        return None;
    }
    let v = u32::from_str_radix(s, 16).ok()?;
    Some(Color::from_rgba8((v >> 16) as u8, (v >> 8) as u8, v as u8, 255))
}

fn system_dark() -> bool {
    let key = wide("Software\\Microsoft\\Windows\\CurrentVersion\\Themes\\Personalize");
    let name = wide("AppsUseLightTheme");
    let mut v: u32 = 1;
    let mut n: u32 = 4;
    let r = unsafe {
        RegGetValueW(HKEY_CURRENT_USER, key.as_ptr(), name.as_ptr(), RRF_RT_REG_DWORD, std::ptr::null_mut(), &mut v as *mut u32 as *mut _, &mut n)
    };
    r == 0 && v == 0
}

fn colors(info: &Info) -> Colors {
    // M3 baseline (#6750A4), the default Z Admin theme
    let dark = system_dark();
    let mut c = if dark {
        Colors {
            surface: hex("#211F26").unwrap(),
            outline: hex("#49454F").unwrap(),
            text: hex("#E6E0E9").unwrap(),
            text2: hex("#CAC4D0").unwrap(),
            primary: hex("#D0BCFF").unwrap(),
            track: hex("#4A4458").unwrap(),
            hover: hex("#36343B").unwrap(),
        }
    } else {
        Colors {
            surface: hex("#F3EDF7").unwrap(),
            outline: hex("#CAC4D0").unwrap(),
            text: hex("#1D1B20").unwrap(),
            text2: hex("#49454F").unwrap(),
            primary: hex("#6750A4").unwrap(),
            track: hex("#E8DEF8").unwrap(),
            hover: hex("#E6E0E9").unwrap(),
        }
    };
    if let Ok(appdata) = std::env::var("APPDATA") {
        let f = std::path::Path::new(&appdata).join(&info.appdata).join("launcher-colors.txt");
        if let Ok(t) = std::fs::read_to_string(f) {
            for line in t.lines() {
                let Some((k, v)) = line.split_once('=') else { continue };
                let Some(col) = hex(v) else { continue };
                match k.trim() {
                    "surface" => c.surface = col,
                    "outline" => c.outline = col,
                    "text" => c.text = col,
                    "text2" => c.text2 = col,
                    "primary" => c.primary = col,
                    "track" => c.track = col,
                    "hover" => c.hover = col,
                    _ => {}
                }
            }
        }
    }
    c
}

fn load_font(names: &[&str]) -> Option<Font> {
    let win = std::env::var("SystemRoot").unwrap_or_else(|_| "C:\\Windows".into());
    for n in names {
        if let Ok(b) = std::fs::read(std::path::Path::new(&win).join("Fonts").join(n)) {
            if let Ok(f) = Font::from_bytes(b, FontSettings::default()) {
                return Some(f);
            }
        }
    }
    None
}

// ---------------- drawing helpers ----------------

fn rrect(x: f32, y: f32, w: f32, h: f32, r: f32) -> tiny_skia::Path {
    let k = 0.5523 * r;
    let mut pb = PathBuilder::new();
    pb.move_to(x + r, y);
    pb.line_to(x + w - r, y);
    pb.cubic_to(x + w - r + k, y, x + w, y + r - k, x + w, y + r);
    pb.line_to(x + w, y + h - r);
    pb.cubic_to(x + w, y + h - r + k, x + w - r + k, y + h, x + w - r, y + h);
    pb.line_to(x + r, y + h);
    pb.cubic_to(x + r - k, y + h, x, y + h - r + k, x, y + h - r);
    pb.line_to(x, y + r);
    pb.cubic_to(x, y + r - k, x + r - k, y, x + r, y);
    pb.close();
    pb.finish().unwrap()
}

fn paint(c: Color) -> Paint<'static> {
    let mut p = Paint::default();
    p.set_color(c);
    p.anti_alias = true;
    p
}

fn with_alpha(mut c: Color, a: f32) -> Color {
    c.set_alpha((c.alpha() * a).clamp(0.0, 1.0));
    c
}

fn text_width(font: &Font, s: &str, px: f32) -> f32 {
    s.chars().map(|ch| font.metrics(ch, px).advance_width).sum()
}

/// Draws text with its baseline at `y`, blending glyph coverage into the premultiplied pixmap.
fn text(pix: &mut Pixmap, font: &Font, s: &str, px: f32, mut x: f32, y: f32, c: Color) {
    let (w, h) = (pix.width() as i32, pix.height() as i32);
    let data = pix.data_mut();
    for ch in s.chars() {
        let (m, bmp) = font.rasterize(ch, px);
        let gx = (x + m.xmin as f32).round() as i32;
        let gy = (y - m.height as f32 - m.ymin as f32).round() as i32;
        for row in 0..m.height as i32 {
            let py = gy + row;
            if py < 0 || py >= h {
                continue;
            }
            for col in 0..m.width as i32 {
                let px_ = gx + col;
                if px_ < 0 || px_ >= w {
                    continue;
                }
                let cov = bmp[(row * m.width as i32 + col) as usize] as f32 / 255.0;
                if cov <= 0.0 {
                    continue;
                }
                let a = cov * c.alpha();
                let i = ((py * w + px_) * 4) as usize;
                let inv = 1.0 - a;
                data[i] = (c.red() * a * 255.0 + data[i] as f32 * inv).round() as u8;
                data[i + 1] = (c.green() * a * 255.0 + data[i + 1] as f32 * inv).round() as u8;
                data[i + 2] = (c.blue() * a * 255.0 + data[i + 2] as f32 * inv).round() as u8;
                data[i + 3] = (a * 255.0 + data[i + 3] as f32 * inv).round() as u8;
            }
        }
        x += m.advance_width;
    }
}

// ---------------- window ----------------

struct Ui {
    hwnd: HWND,
    s: f32,
    w: i32,
    h: i32,
    pix: Pixmap,
    regular: Option<Font>,
    semibold: Option<Font>,
    logo: Option<Pixmap>,
    col: Colors,
    prog: Arc<Progress>,
    total: u64,
    title: String,
    shown: f32,
    phase: f32,
    t0: Instant,
    last: Instant,
    alpha: f32,
    hover: bool,
    tracking: bool,
    done_at: Option<Instant>,
    closing: bool,
    memdc: HDC,
    bits: *mut u8,
}

static UI: AtomicPtr<Ui> = AtomicPtr::new(std::ptr::null_mut());

// layout in DIP (multiplied by the DPI scale)
const M: f32 = 22.0; // room for the shadow
const CW: f32 = 432.0;
const CH: f32 = 156.0;

impl Ui {
    fn close_center(&self) -> (f32, f32) {
        ((M + CW - 30.0) * self.s, (M + 30.0) * self.s)
    }

    fn over_close(&self, x: i32, y: i32) -> bool {
        let (cx, cy) = self.close_center();
        let (dx, dy) = (x as f32 - cx, y as f32 - cy);
        dx * dx + dy * dy <= (16.0 * self.s).powi(2)
    }

    fn render(&mut self) {
        let s = self.s;
        let c = &self.col;
        self.pix.fill(Color::TRANSPARENT);
        let (x, y, w, h, r) = (M * s, M * s, CW * s, CH * s, 28.0 * s);

        // soft shadow: a few widening translucent rounded rects
        for i in (1..=10).rev() {
            let g = i as f32 * 1.6 * s;
            let a = 0.018 * (1.0 - i as f32 / 11.0) + 0.004;
            self.pix.fill_path(&rrect(x - g, y - g + 3.0 * s, w + 2.0 * g, h + 2.0 * g, r + g), &paint(Color::from_rgba(0.0, 0.0, 0.0, a).unwrap()), FillRule::Winding, Transform::identity(), None);
        }
        let card = rrect(x, y, w, h, r);
        self.pix.fill_path(&card, &paint(c.surface), FillRule::Winding, Transform::identity(), None);
        let edge = Stroke { width: 1.0 * s, ..Default::default() };
        self.pix.stroke_path(&card, &paint(with_alpha(c.outline, 0.7)), &edge, Transform::identity(), None);

        // logo
        if let Some(logo) = &self.logo {
            let size = 60.0 * s;
            let k = size / logo.width() as f32;
            let pp = PixmapPaint { quality: FilterQuality::Bicubic, ..Default::default() };
            self.pix.draw_pixmap(0, 0, logo.as_ref(), &pp, Transform::from_row(k, 0.0, 0.0, k, x + 24.0 * s, y + 22.0 * s), None);
        }

        // close button
        let (cx, cy) = self.close_center();
        if self.hover {
            let mut pb = PathBuilder::new();
            pb.push_circle(cx, cy, 16.0 * s);
            self.pix.fill_path(&pb.finish().unwrap(), &paint(c.hover), FillRule::Winding, Transform::identity(), None);
        }
        let mut pb = PathBuilder::new();
        let d = 5.0 * s;
        pb.move_to(cx - d, cy - d);
        pb.line_to(cx + d, cy + d);
        pb.move_to(cx + d, cy - d);
        pb.line_to(cx - d, cy + d);
        let st = Stroke { width: 1.6 * s, line_cap: LineCap::Round, ..Default::default() };
        self.pix.stroke_path(&pb.finish().unwrap(), &paint(c.text2), &st, Transform::identity(), None);

        let state = self.prog.state.load(Ordering::Relaxed);
        let mb_done = (self.shown * self.total as f32 / 1_048_576.0).round() as u64;
        let mb_total = (self.total as f32 / 1_048_576.0).round() as u64;
        let pct = (self.shown * 100.0).floor() as u32;
        let sub = if state == DONE && self.shown > 0.995 { "Запускаем…".to_string() } else { "Первый запуск: распаковываем программу".to_string() };
        let tx = x + 100.0 * s;
        if let Some(f) = &self.semibold {
            text(&mut self.pix, f, &self.title, 22.0 * s, tx, y + 50.0 * s, c.text);
        }
        if let Some(f) = &self.regular {
            text(&mut self.pix, f, &sub, 14.0 * s, tx, y + 74.0 * s, c.text2);
        }

        // M3 linear progress: filled part, gap, track, stop dot at the end of the track
        let (x0, x1, by) = (x + 26.0 * s, x + w - 26.0 * s, y + 110.0 * s);
        let bh = 6.0 * s;
        let br = bh / 2.0;
        let xp = x0 + (x1 - x0) * self.shown.clamp(0.0, 1.0);
        let gap = 4.0 * s;
        let active_w = xp - x0;
        if active_w > 0.5 {
            let aw = active_w.max(bh); // never thinner than round
            self.pix.fill_path(&rrect(x0, by - br, aw, bh, br.min(aw / 2.0)), &paint(c.primary), FillRule::Winding, Transform::identity(), None);
        }
        let track_from = if active_w > 0.5 { x0 + active_w.max(bh) + gap } else { x0 };
        if track_from + bh < x1 {
            self.pix.fill_path(&rrect(track_from, by - br, x1 - track_from, bh, br), &paint(c.track), FillRule::Winding, Transform::identity(), None);
            let mut dot = PathBuilder::new();
            dot.push_circle(x1 - br, by, 2.0 * s);
            self.pix.fill_path(&dot.finish().unwrap(), &paint(c.primary), FillRule::Winding, Transform::identity(), None);
        }

        if let Some(f) = &self.regular {
            text(&mut self.pix, f, &format!("{mb_done} из {mb_total} МБ"), 13.0 * s, x0, y + 138.0 * s, c.text2);
        }
        if let Some(f) = &self.semibold {
            let t = format!("{pct} %");
            let tw = text_width(f, &t, 14.0 * s);
            text(&mut self.pix, f, &t, 14.0 * s, x1 - tw, y + 138.0 * s, c.primary);
        }
    }

    fn present(&mut self) {
        // RGBA premultiplied -> BGRA premultiplied for the DIB
        let src = self.pix.data();
        let n = (self.w * self.h) as usize;
        let dst = unsafe { std::slice::from_raw_parts_mut(self.bits, n * 4) };
        for i in 0..n {
            let j = i * 4;
            dst[j] = src[j + 2];
            dst[j + 1] = src[j + 1];
            dst[j + 2] = src[j];
            dst[j + 3] = src[j + 3];
        }
        let mut wr: RECT = unsafe { std::mem::zeroed() };
        unsafe { GetWindowRect(self.hwnd, &mut wr) };
        let pos = POINT { x: wr.left, y: wr.top };
        let size = SIZE { cx: self.w, cy: self.h };
        let zero = POINT { x: 0, y: 0 };
        let blend = BLENDFUNCTION { BlendOp: AC_SRC_OVER as u8, BlendFlags: 0, SourceConstantAlpha: (self.alpha.clamp(0.0, 1.0) * 255.0) as u8, AlphaFormat: AC_SRC_ALPHA as u8 };
        unsafe { UpdateLayeredWindow(self.hwnd, std::ptr::null_mut(), &pos, &size, self.memdc, &zero, 0, &blend, ULW_ALPHA) };
    }

    /// One animation step. Returns false when the window should go away.
    fn tick(&mut self) -> bool {
        let now = Instant::now();
        let dt = (now - self.last).as_secs_f32().min(0.1);
        self.last = now;
        let state = self.prog.state.load(Ordering::Relaxed);
        if state == FAILED || state == CANCELLED || self.closing {
            return false;
        }
        let target = if state == DONE { 1.0 } else if self.total > 0 { self.prog.done.load(Ordering::Relaxed) as f32 / self.total as f32 } else { 0.0 };
        // smooth, never backwards
        let k = 1.0 - (-dt * if state == DONE { 14.0 } else { 9.0 }).exp();
        self.shown = (self.shown + (target - self.shown) * k).max(self.shown).min(1.0);
        if state == DONE && 1.0 - self.shown < 0.002 {
            self.shown = 1.0;
        }
        self.phase -= dt * 6.0;
        let since = (now - self.t0).as_secs_f32();
        self.alpha = (since / 0.18).min(1.0);
        if state == DONE && self.shown >= 1.0 {
            let at = *self.done_at.get_or_insert(now);
            let after = (now - at).as_secs_f32();
            // stay a moment on "Запускаем…", then fade while the app opens its own window
            if after > 0.45 {
                self.alpha = (1.0 - (after - 0.45) / 0.22).max(0.0);
                if self.alpha <= 0.0 {
                    return false;
                }
            }
        }
        self.render();
        self.present();
        true
    }
}

fn lparam_xy(l: LPARAM) -> (i32, i32) {
    ((l & 0xffff) as i16 as i32, ((l >> 16) & 0xffff) as i16 as i32)
}

const WM_MOUSELEAVE: u32 = 0x02A3;

unsafe extern "system" fn wndproc(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    let p = UI.load(Ordering::Relaxed);
    if p.is_null() {
        if msg == WM_DESTROY {
            PostQuitMessage(0);
            return 0;
        }
        return DefWindowProcW(hwnd, msg, wp, lp);
    }
    let ui = &mut *p;
    match msg {
        WM_TIMER => {
            if !ui.tick() {
                KillTimer(hwnd, 1);
                DestroyWindow(hwnd);
            }
            0
        }
        WM_MOUSEMOVE => {
            let (x, y) = lparam_xy(lp);
            ui.hover = ui.over_close(x, y);
            if !ui.tracking {
                let mut t = TRACKMOUSEEVENT { cbSize: std::mem::size_of::<TRACKMOUSEEVENT>() as u32, dwFlags: TME_LEAVE, hwndTrack: hwnd, dwHoverTime: 0 };
                TrackMouseEvent(&mut t);
                ui.tracking = true;
            }
            0
        }
        WM_MOUSELEAVE => {
            ui.hover = false;
            ui.tracking = false;
            0
        }
        WM_LBUTTONDOWN => {
            let (x, y) = lparam_xy(lp);
            if ui.over_close(x, y) {
                ui.prog.cancel.store(true, Ordering::SeqCst);
                ui.closing = true;
            } else {
                // drag the window by any other place
                ReleaseCapture();
                SendMessageW(hwnd, WM_NCLBUTTONDOWN, HTCAPTION as usize, 0);
            }
            0
        }
        WM_KEYDOWN if wp == VK_ESCAPE as usize => {
            ui.prog.cancel.store(true, Ordering::SeqCst);
            ui.closing = true;
            0
        }
        WM_CLOSE => {
            ui.prog.cancel.store(true, Ordering::SeqCst);
            ui.closing = true;
            0
        }
        WM_DESTROY => {
            PostQuitMessage(0);
            0
        }
        _ => DefWindowProcW(hwnd, msg, wp, lp),
    }
}

/// HICON from the logo for the taskbar button and Alt+Tab.
unsafe fn icon_from(p: &Pixmap, size: u32) -> HICON {
    let Some(mut small) = Pixmap::new(size, size) else { return std::ptr::null_mut() };
    let k = size as f32 / p.width() as f32;
    small.draw_pixmap(0, 0, p.as_ref(), &PixmapPaint { quality: FilterQuality::Bicubic, ..Default::default() }, Transform::from_scale(k, k), None);
    let mut bi: BITMAPINFO = std::mem::zeroed();
    bi.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
    bi.bmiHeader.biWidth = size as i32;
    bi.bmiHeader.biHeight = -(size as i32);
    bi.bmiHeader.biPlanes = 1;
    bi.bmiHeader.biBitCount = 32;
    let mut bits: *mut core::ffi::c_void = std::ptr::null_mut();
    let color = CreateDIBSection(std::ptr::null_mut(), &bi, DIB_RGB_COLORS, &mut bits, std::ptr::null_mut(), 0);
    if color.is_null() || bits.is_null() {
        return std::ptr::null_mut();
    }
    let dst = std::slice::from_raw_parts_mut(bits as *mut u8, (size * size * 4) as usize);
    for (i, px) in small.pixels().iter().enumerate() {
        let c = px.demultiply();
        dst[i * 4] = c.blue();
        dst[i * 4 + 1] = c.green();
        dst[i * 4 + 2] = c.red();
        dst[i * 4 + 3] = c.alpha();
    }
    let mask = CreateBitmap(size as i32, size as i32, 1, 1, std::ptr::null());
    let ii = ICONINFO { fIcon: 1, xHotspot: 0, yHotspot: 0, hbmMask: mask, hbmColor: color };
    let ic = CreateIconIndirect(&ii);
    DeleteObject(mask);
    DeleteObject(color);
    ic
}

pub fn run(info: &Info, prog: Arc<Progress>) {
    unsafe {
        SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
        let s = (GetDpiForSystem().max(96) as f32) / 96.0;
        let (w, h) = (((CW + 2.0 * M) * s).ceil() as i32, ((CH + 2.0 * M) * s).ceil() as i32);
        // the logo in the user's theme colours (saved by the app), or the default one
        let themed = std::env::var("APPDATA").ok().and_then(|a| std::fs::read(std::path::Path::new(&a).join(&info.appdata).join("launcher-logo.png")).ok());
        let logo = themed
            .and_then(|b| Pixmap::decode_png(&b).ok())
            .filter(|p| p.width() >= 32 && p.width() <= 512 && p.width() == p.height())
            .or_else(|| Pixmap::decode_png(include_bytes!("../../assets/icon.png")).ok());

        let hinst = GetModuleHandleW(std::ptr::null());
        let class = wide("ZAdminLauncher");
        let big = logo.as_ref().map(|l| icon_from(l, (32.0 * s) as u32)).unwrap_or(std::ptr::null_mut());
        let small = logo.as_ref().map(|l| icon_from(l, (16.0 * s) as u32)).unwrap_or(std::ptr::null_mut());
        let wc = WNDCLASSEXW {
            cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
            style: 0,
            lpfnWndProc: Some(wndproc),
            cbClsExtra: 0,
            cbWndExtra: 0,
            hInstance: hinst,
            hIcon: big,
            hCursor: LoadCursorW(std::ptr::null_mut(), IDC_ARROW),
            hbrBackground: std::ptr::null_mut(),
            lpszMenuName: std::ptr::null(),
            lpszClassName: class.as_ptr(),
            hIconSm: small,
        };
        RegisterClassExW(&wc);

        let mut wa: RECT = std::mem::zeroed();
        SystemParametersInfoW(SPI_GETWORKAREA, 0, &mut wa as *mut RECT as *mut _, 0);
        let x = wa.left + (wa.right - wa.left - w) / 2;
        let y = wa.top + (wa.bottom - wa.top - h) / 2;
        let title = wide(&info.title);
        let hwnd = CreateWindowExW(WS_EX_LAYERED | WS_EX_APPWINDOW, class.as_ptr(), title.as_ptr(), WS_POPUP, x, y, w, h, std::ptr::null_mut(), std::ptr::null_mut(), hinst, std::ptr::null());
        if hwnd.is_null() {
            return;
        }

        let screen = GetDC(std::ptr::null_mut());
        let memdc = CreateCompatibleDC(screen);
        ReleaseDC(std::ptr::null_mut(), screen);
        let mut bi: BITMAPINFO = std::mem::zeroed();
        bi.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
        bi.bmiHeader.biWidth = w;
        bi.bmiHeader.biHeight = -h;
        bi.bmiHeader.biPlanes = 1;
        bi.bmiHeader.biBitCount = 32;
        let mut bits: *mut core::ffi::c_void = std::ptr::null_mut();
        let dib = CreateDIBSection(memdc, &bi, DIB_RGB_COLORS, &mut bits, std::ptr::null_mut(), 0);
        let old = SelectObject(memdc, dib);

        let now = Instant::now();
        let ui = Box::new(Ui {
            hwnd,
            s,
            w,
            h,
            pix: Pixmap::new(w as u32, h as u32).unwrap(),
            regular: load_font(&["segoeui.ttf", "arial.ttf"]),
            semibold: load_font(&["seguisb.ttf", "segoeuib.ttf", "arialbd.ttf"]),
            logo,
            col: colors(info),
            prog,
            total: info.raw_total,
            title: info.title.clone(),
            shown: 0.0,
            phase: 0.0,
            t0: now,
            last: now,
            alpha: 0.0,
            hover: false,
            tracking: false,
            done_at: None,
            closing: false,
            memdc,
            bits: bits as *mut u8,
        });
        let raw = Box::into_raw(ui);
        UI.store(raw, Ordering::SeqCst);
        (*raw).tick();
        ShowWindow(hwnd, SW_SHOWNOACTIVATE);
        SetTimer(hwnd, 1, 15, None);

        let mut msg: MSG = std::mem::zeroed();
        while GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0) > 0 {
            TranslateMessage(&msg);
            DispatchMessageW(&msg);
        }

        UI.store(std::ptr::null_mut(), Ordering::SeqCst);
        drop(Box::from_raw(raw));
        SelectObject(memdc, old);
        DeleteObject(dib);
        DeleteDC(memdc);
    }
}
