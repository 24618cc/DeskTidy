//! 全局快捷键：Win32 RegisterHotKey + 专用消息循环线程
//! 按下快捷键 → 切换面板显示/隐藏（面板隐藏时也能用）。不轮询，CPU 占用为 0。

use std::sync::atomic::{AtomicBool, AtomicU32, Ordering};
use std::sync::Mutex;

use tauri::{AppHandle, Manager};
use windows::Win32::Foundation::{LPARAM, WPARAM};
use windows::Win32::System::Threading::GetCurrentThreadId;
use windows::Win32::UI::Input::KeyboardAndMouse::{
    RegisterHotKey, UnregisterHotKey, HOT_KEY_MODIFIERS, MOD_ALT, MOD_CONTROL, MOD_NOREPEAT,
    MOD_SHIFT, MOD_WIN,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetMessageW, PostThreadMessageW, MSG, WM_APP, WM_HOTKEY,
};

const HOTKEY_ID: i32 = 0x4454; // 'DT'
const WM_HOTKEY_CHANGED: u32 = WM_APP + 7;

/// 目标快捷键（mods, vk）；None = 不注册
static DESIRED: Mutex<Option<(u32, u32)>> = Mutex::new(None);
/// 当前是否注册成功
static ACTIVE: AtomicBool = AtomicBool::new(false);
static THREAD_ID: AtomicU32 = AtomicU32::new(0);

/// "Ctrl+Alt+D" → (mods, vk)
pub fn parse(accel: &str) -> Result<(u32, u32), String> {
    let mut mods: u32 = 0;
    let mut key: Option<&str> = None;
    for raw in accel.split('+').map(|s| s.trim()).filter(|s| !s.is_empty()) {
        let lower = raw.to_ascii_lowercase();
        match lower.as_str() {
            "ctrl" | "control" => mods |= MOD_CONTROL.0,
            "alt" => mods |= MOD_ALT.0,
            "shift" => mods |= MOD_SHIFT.0,
            "win" | "super" | "meta" => mods |= MOD_WIN.0,
            _ => {
                if key.is_some() {
                    return Err(format!("无法识别的按键组合：{accel}"));
                }
                key = Some(raw);
            }
        }
    }
    let key = key.ok_or_else(|| format!("缺少主键：{accel}"))?;
    let vk = vk_of(key).ok_or_else(|| format!("不支持的按键：{key}"))?;
    if mods == 0 && !key.to_ascii_uppercase().starts_with('F') {
        // 单键尽量只允许 F1~F24，其余要求带修饰键，避免打字误触
        return Err("单独一个普通键容易误触，请加 Ctrl / Alt / Shift 或改用 F 键".into());
    }
    Ok((mods, vk))
}

fn vk_of(key: &str) -> Option<u32> {
    let up = key.to_ascii_uppercase();
    let bytes = up.as_bytes();
    if bytes.len() == 1 {
        let c = bytes[0];
        if c.is_ascii_uppercase() || c.is_ascii_digit() {
            return Some(c as u32);
        }
    }
    if let Some(n) = up.strip_prefix('F').and_then(|s| s.parse::<u32>().ok()) {
        if (1..=24).contains(&n) {
            return Some(0x70 + n - 1);
        }
    }
    let special = match up.as_str() {
        "SPACE" => 0x20,
        "TAB" => 0x09,
        "ENTER" | "RETURN" => 0x0D,
        "ESC" | "ESCAPE" => 0x1B,
        "INSERT" | "INS" => 0x2D,
        "DELETE" | "DEL" => 0x2E,
        "HOME" => 0x24,
        "END" => 0x23,
        "PAGEUP" | "PGUP" => 0x21,
        "PAGEDOWN" | "PGDN" => 0x22,
        "UP" => 0x26,
        "DOWN" => 0x28,
        "LEFT" => 0x25,
        "RIGHT" => 0x27,
        "`" | "BACKQUOTE" => 0xC0,
        "-" => 0xBD,
        "=" => 0xBB,
        "[" => 0xDB,
        "]" => 0xDD,
        "\\" => 0xDC,
        ";" => 0xBA,
        "'" => 0xDE,
        "," => 0xBC,
        "." => 0xBE,
        "/" => 0xBF,
        _ => 0,
    };
    if special != 0 {
        Some(special)
    } else {
        None
    }
}

/// 启动快捷键线程（在 setup 里调用一次）
pub fn start(app: AppHandle) {
    std::thread::spawn(move || unsafe {
        THREAD_ID.store(GetCurrentThreadId(), Ordering::SeqCst);
        let mut msg = MSG::default();
        // 先注册一次当前目标
        apply_desired();
        while GetMessageW(&mut msg, None, 0, 0).as_bool() {
            if msg.message == WM_HOTKEY && msg.wParam.0 as i32 == HOTKEY_ID {
                toggle_panel(&app);
            } else if msg.message == WM_HOTKEY_CHANGED {
                apply_desired();
            }
        }
    });
}

fn apply_desired() {
    let desired = *DESIRED.lock().unwrap();
    unsafe {
        let _ = UnregisterHotKey(None, HOTKEY_ID);
        match desired {
            Some((mods, vk)) => {
                let ok = RegisterHotKey(
                    None,
                    HOTKEY_ID,
                    HOT_KEY_MODIFIERS(mods | MOD_NOREPEAT.0),
                    vk,
                )
                .is_ok();
                ACTIVE.store(ok, Ordering::SeqCst);
            }
            None => ACTIVE.store(false, Ordering::SeqCst),
        }
    }
}

fn toggle_panel(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let visible = w.is_visible().unwrap_or(false);
        let minimized = w.is_minimized().unwrap_or(false);
        if visible && !minimized {
            let _ = w.hide();
        } else {
            let _ = w.show();
            let _ = w.unminimize();
            let _ = w.set_focus();
        }
    }
}

/// 设置快捷键（None = 取消）。返回是否注册成功（失败多半是被别的程序占用）
pub fn set(app: &AppHandle, accel: Option<String>) -> Result<bool, String> {
    let desired = match accel {
        Some(ref a) if !a.trim().is_empty() => Some(parse(a.trim())?),
        _ => None,
    };
    *DESIRED.lock().unwrap() = desired;
    let tid = THREAD_ID.load(Ordering::SeqCst);
    if tid != 0 {
        unsafe {
            let _ = PostThreadMessageW(tid, WM_HOTKEY_CHANGED, WPARAM(0), LPARAM(0));
        }
        // 消息是异步的，稍等线程处理完
        std::thread::sleep(std::time::Duration::from_millis(120));
    }
    let _ = app;
    Ok(ACTIVE.load(Ordering::SeqCst))
}

pub fn is_active() -> bool {
    ACTIVE.load(Ordering::SeqCst)
}

pub fn current() -> Option<String> {
    let d = *DESIRED.lock().unwrap();
    d.map(|(mods, vk)| format_accel(mods, vk))
}

fn format_accel(mods: u32, vk: u32) -> String {
    let mut parts: Vec<String> = Vec::new();
    if mods & MOD_CONTROL.0 != 0 {
        parts.push("Ctrl".into());
    }
    if mods & MOD_ALT.0 != 0 {
        parts.push("Alt".into());
    }
    if mods & MOD_SHIFT.0 != 0 {
        parts.push("Shift".into());
    }
    if mods & MOD_WIN.0 != 0 {
        parts.push("Win".into());
    }
    let key = if (0x41..=0x5A).contains(&vk) {
        ((vk as u8) as char).to_string()
    } else if (0x30..=0x39).contains(&vk) {
        ((vk as u8) as char).to_string()
    } else if (0x70..=0x87).contains(&vk) {
        format!("F{}", vk - 0x70 + 1)
    } else {
        match vk {
            0x20 => "Space".to_string(),
            0x09 => "Tab".to_string(),
            0x1B => "Esc".to_string(),
            0x2D => "Insert".to_string(),
            0x2E => "Delete".to_string(),
            0x24 => "Home".to_string(),
            0x23 => "End".to_string(),
            0x21 => "PageUp".to_string(),
            0x22 => "PageDown".to_string(),
            0x26 => "Up".to_string(),
            0x28 => "Down".to_string(),
            0x25 => "Left".to_string(),
            0x27 => "Right".to_string(),
            _ => "?".to_string(),
        }
    };
    parts.push(key);
    parts.join("+")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_combos() {
        let (m, vk) = parse("Ctrl+Alt+D").unwrap();
        assert_eq!(m & MOD_CONTROL.0, MOD_CONTROL.0);
        assert_eq!(m & MOD_ALT.0, MOD_ALT.0);
        assert_eq!(vk, 'D' as u32);

        let (m, vk) = parse("F7").unwrap();
        assert_eq!(m, 0);
        assert_eq!(vk, 0x76);

        let (m, vk) = parse("Ctrl+Shift+Space").unwrap();
        assert_eq!(m & MOD_SHIFT.0, MOD_SHIFT.0);
        assert_eq!(vk, 0x20);

        let (_, vk) = parse("win+alt+1").unwrap();
        assert_eq!(vk, '1' as u32);

        // 单独普通键会被拒绝
        assert!(parse("D").is_err());
        // 不存在的键
        assert!(parse("Ctrl+Alt+Foo").is_err());
    }

    #[test]
    fn format_roundtrip() {
        assert_eq!(format_accel(MOD_CONTROL.0 | MOD_ALT.0, 'D' as u32), "Ctrl+Alt+D");
        assert_eq!(format_accel(0, 0x76), "F7");
        assert_eq!(format_accel(MOD_WIN.0, 0x20), "Win+Space");
    }
}
