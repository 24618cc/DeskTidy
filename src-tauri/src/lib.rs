mod desktop;
mod files;
mod hotkey;
mod usage;

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Emitter, Manager, WebviewWindow};

use desktop::Item;
use usage::Usage;

struct AppState {
    usage: Arc<Usage>,
}

#[tauri::command]
fn list_items(state: tauri::State<'_, AppState>) -> Vec<Item> {
    desktop::list_items(&state.usage)
}

#[tauri::command]
fn open_item(state: tauri::State<'_, AppState>, path: String) -> Result<(), String> {
    let exe = desktop::exe_target_of(&path);
    desktop::open_path(&path)?;
    state.usage.bump_click(&path, exe.as_deref());
    Ok(())
}

#[tauri::command]
fn desktop_icons_visible() -> bool {
    usage::desktop_icons_visible()
}

#[tauri::command]
fn set_desktop_icons_visible(visible: bool) -> bool {
    usage::set_desktop_icons_visible(visible)
}

#[tauri::command]
fn hide_panel(window: WebviewWindow) {
    let _ = window.hide();
}

#[tauri::command]
fn quit_app(app: tauri::AppHandle) {
    app.exit(0);
}

/// 设置面板外观：深浅色（材质已移除；圆角由 set_corners 管）
#[tauri::command]
fn set_appearance(window: WebviewWindow, dark: bool) {
    #[cfg(target_os = "windows")]
    if let Ok(hwnd) = window.hwnd() {
        use windows::Win32::Graphics::Dwm::{DwmSetWindowAttribute, DWMWA_USE_IMMERSIVE_DARK_MODE};
        unsafe {
            let mode: i32 = if dark { 1 } else { 0 };
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_USE_IMMERSIVE_DARK_MODE,
                &mode as *const _ as *const _,
                std::mem::size_of::<i32>() as u32,
            );
        }
    }
}

fn show_panel(window: &WebviewWindow) {
    let _ = window.show();
    let _ = window.set_focus();
}

/// 默认摆到主屏右下角（工作区内，留 24px 边距）
fn place_default(window: &WebviewWindow) {
    if let Ok(Some(monitor)) = window.primary_monitor() {
        let area = monitor.work_area();
        let scale = monitor.scale_factor();
        let size = window
            .outer_size()
            .unwrap_or(tauri::PhysicalSize::new(380, 600));
        // 若拿到的窗口尺寸明显不合理，用配置尺寸 × 缩放兜底
        let (w, h) = if size.width == 0 || size.height == 0 || size.height as f64 > area.size.height as f64 {
            ((380.0 * scale) as u32, (600.0 * scale) as u32)
        } else {
            (size.width, size.height)
        };
        let x = area.position.x + area.size.width as i32 - w as i32 - 24;
        let y = area.position.y + area.size.height as i32 - h as i32 - 24;
        eprintln!(
            "[place] area pos=({},{}) size={}x{} scale={} win={}x{} -> ({},{})",
            area.position.x, area.position.y, area.size.width, area.size.height, scale, w, h, x, y
        );
        let _ = window.set_position(tauri::PhysicalPosition::new(x, y));
    }
}

static CAPSULE_FULL: Mutex<Option<(u32, u32)>> = Mutex::new(None);

/// 胶囊模式：收起成小胶囊 / 恢复成展开尺寸
#[tauri::command]
fn set_capsule_size(window: WebviewWindow, capsule: bool) -> Result<(), String> {
    if capsule {
        if let Ok(sz) = window.outer_size() {
            if sz.width > 0 && sz.height > 0 {
                *CAPSULE_FULL.lock().unwrap() = Some((sz.width, sz.height));
            }
        }
        let scale = window.scale_factor().unwrap_or(1.0);
        window
            .set_size(tauri::PhysicalSize::new((168.0 * scale) as u32, (40.0 * scale) as u32))
            .map_err(|e| e.to_string())?;
    } else {
        let scale = window.scale_factor().unwrap_or(1.0);
        let (w, h) = CAPSULE_FULL
            .lock()
            .unwrap()
            .take()
            .unwrap_or(((380.0 * scale) as u32, (600.0 * scale) as u32));
        window
            .set_size(tauri::PhysicalSize::new(w, h))
            .map_err(|e| e.to_string())?;
    }
    Ok(())
}

#[tauri::command]
fn open_external(url: String) -> Result<(), String> {
    desktop::open_path(&url)
}

#[derive(Serialize, Deserialize, Clone, Default)]
struct Settings {
    #[serde(default)]
    hotkey: Option<String>,
    #[serde(default)]
    silent: bool,
    #[serde(default)]
    power: String,
    #[serde(default)]
    layer: String,
    #[serde(default)]
    corners: String,
}

fn settings_path(data_dir: &PathBuf) -> PathBuf {
    data_dir.join("settings.json")
}

fn load_settings(data_dir: &PathBuf) -> Settings {
    std::fs::read_to_string(settings_path(data_dir))
        .ok()
        .and_then(|s| serde_json::from_str::<Settings>(&s).ok())
        .unwrap_or_default()
}

fn save_settings(data_dir: &PathBuf, s: &Settings) {
    if let Ok(text) = serde_json::to_string_pretty(s) {
        let _ = std::fs::write(settings_path(data_dir), text);
    }
}

#[tauri::command]
fn set_pinned(window: WebviewWindow, pinned: bool) {
    let _ = window.set_always_on_top(pinned);
}

#[tauri::command]
fn get_hotkey(app: tauri::AppHandle) -> (Option<String>, bool) {
    let _ = app;
    (hotkey::current(), hotkey::is_active())
}

#[tauri::command]
fn set_hotkey(app: tauri::AppHandle, accel: Option<String>) -> Result<bool, String> {
    let data_dir = app
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| PathBuf::from("."));
    let _ = std::fs::create_dir_all(&data_dir);
    let ok = hotkey::set(&app, accel.clone())?;
    let mut s = load_settings(&data_dir);
    s.hotkey = if ok { accel } else { None };
    save_settings(&data_dir, &s);
    Ok(ok)
}

#[tauri::command]
fn new_item(kind: String) -> Result<String, String> {
    files::new_item(&kind)
}

#[tauri::command]
fn rename_path(old_path: String, new_name: String) -> Result<String, String> {
    files::rename_path(&old_path, &new_name)
}

#[tauri::command]
fn reveal_path(path: String) -> Result<(), String> {
    files::reveal(&path)
}

#[tauri::command]
fn recycle_path(path: String) -> Result<(), String> {
    files::recycle(&path)
}

/// 是否在任务栏显示（默认不显示）
#[tauri::command]
fn set_taskbar(window: WebviewWindow, show: bool) {
    let _ = window.set_skip_taskbar(!show);
}

/// 当前 Windows 版本号（build，如 26100）；读不到返回 0
#[tauri::command]
fn get_os_build() -> u32 {
    #[cfg(target_os = "windows")]
    {
        use winreg::enums::HKEY_LOCAL_MACHINE;
        use winreg::RegKey;
        if let Ok(k) = RegKey::predef(HKEY_LOCAL_MACHINE)
            .open_subkey(r"SOFTWARE\Microsoft\Windows NT\CurrentVersion")
        {
            if let Ok(b) = k.get_value::<String, _>("CurrentBuildNumber") {
                if let Ok(n) = b.trim().parse::<u32>() {
                    return n;
                }
            }
        }
    }
    0
}

fn app_data(app: &tauri::AppHandle) -> PathBuf {
    let d = app
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| PathBuf::from("."));
    let _ = std::fs::create_dir_all(&d);
    d
}

fn poll_ms(power: &str) -> u64 {
    match power {
        "low" => 6000,
        "high" => 1200,
        _ => 3000,
    }
}

const AUTOSTART_NAME: &str = "DeskTidy";

fn run_key() -> std::io::Result<winreg::RegKey> {
    use winreg::enums::{HKEY_CURRENT_USER, KEY_ALL_ACCESS};
    winreg::RegKey::predef(HKEY_CURRENT_USER).open_subkey_with_flags(
        r"Software\Microsoft\Windows\CurrentVersion\Run",
        KEY_ALL_ACCESS,
    )
}

/// 是否已设置开机自动启动
#[tauri::command]
fn get_autostart() -> bool {
    use winreg::enums::{HKEY_CURRENT_USER, KEY_READ};
    if let Ok(k) = winreg::RegKey::predef(HKEY_CURRENT_USER).open_subkey_with_flags(
        r"Software\Microsoft\Windows\CurrentVersion\Run",
        KEY_READ,
    ) {
        return k.get_value::<String, _>(AUTOSTART_NAME).is_ok();
    }
    false
}

/// 开机自动启动：写/删 HKCU Run 下的 DeskTidy 值（指向当前 exe）
#[tauri::command]
fn set_autostart(enabled: bool) -> Result<bool, String> {
    let k = run_key().map_err(|e| e.to_string())?;
    if enabled {
        let exe = std::env::current_exe().map_err(|e| e.to_string())?;
        let val = format!("\"{}\"", exe.display());
        k.set_value(AUTOSTART_NAME, &val).map_err(|e| e.to_string())?;
    } else {
        let _ = k.delete_value(AUTOSTART_NAME);
    }
    Ok(enabled)
}

#[tauri::command]
fn get_silent(app: tauri::AppHandle) -> bool {
    load_settings(&app_data(&app)).silent
}

#[tauri::command]
fn set_silent(app: tauri::AppHandle, silent: bool) {
    let d = app_data(&app);
    let mut s = load_settings(&d);
    s.silent = silent;
    save_settings(&d, &s);
}

#[tauri::command]
fn get_power_mode(app: tauri::AppHandle) -> String {
    let p = load_settings(&app_data(&app)).power;
    if p.is_empty() { "balanced".into() } else { p }
}

#[tauri::command]
fn set_power_mode(app: tauri::AppHandle, mode: String) {
    let d = app_data(&app);
    let mut s = load_settings(&d);
    s.power = mode.clone();
    save_settings(&d, &s);
    usage::set_poll_ms(poll_ms(&mode));
}

fn apply_layer(window: &WebviewWindow, mode: &str) {
    match mode {
        "top" => {
            let _ = window.set_always_on_bottom(false);
            let _ = window.set_always_on_top(true);
        }
        "bottom" => {
            let _ = window.set_always_on_top(false);
            let _ = window.set_always_on_bottom(true);
        }
        _ => {
            let _ = window.set_always_on_top(false);
            let _ = window.set_always_on_bottom(false);
        }
    }
}

/// 面板层级：dynamic（点它置前）/ top（始终置顶）/ bottom（始终底层）
#[tauri::command]
fn set_layer(window: WebviewWindow, app: tauri::AppHandle, mode: String) {
    apply_layer(&window, &mode);
    let d = app_data(&app);
    let mut s = load_settings(&d);
    s.layer = mode;
    save_settings(&d, &s);
}

fn apply_corners(window: &WebviewWindow, kind: &str) {
    #[cfg(target_os = "windows")]
    if let Ok(hwnd) = window.hwnd() {
        use windows::Win32::Graphics::Dwm::{
            DwmSetWindowAttribute, DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_DONOTROUND, DWMWCP_ROUND,
            DWMWCP_ROUNDSMALL,
        };
        let pref = match kind {
            "small" => DWMWCP_ROUNDSMALL,
            "square" => DWMWCP_DONOTROUND,
            _ => DWMWCP_ROUND,
        };
        unsafe {
            let _ = DwmSetWindowAttribute(
                hwnd,
                DWMWA_WINDOW_CORNER_PREFERENCE,
                &pref as *const _ as *const _,
                std::mem::size_of::<i32>() as u32,
            );
        }
    }
}

/// 圆角：standard（8px）/ small（4px）/ square（直角）
#[tauri::command]
fn set_corners(window: WebviewWindow, app: tauri::AppHandle, kind: String) {
    apply_corners(&window, &kind);
    let d = app_data(&app);
    let mut s = load_settings(&d);
    s.corners = kind;
    save_settings(&d, &s);
}

/// 拖动结束后调用：靠近屏幕边缘 24px 内就吸附过去，并保证不超出工作区
#[tauri::command]
fn snap_window(window: WebviewWindow) {
    let Ok(pos) = window.outer_position() else { return };
    let Ok(size) = window.outer_size() else { return };
    let Ok(Some(mon)) = window.current_monitor() else { return };
    let area = mon.work_area();
    let ax = area.position.x;
    let ay = area.position.y;
    let right = (ax + area.size.width as i32 - size.width as i32).max(ax);
    let bottom = (ay + area.size.height as i32 - size.height as i32).max(ay);
    let gap = 24;
    let mut x = pos.x;
    let mut y = pos.y;
    if (x - ax).abs() <= gap { x = ax; }
    if (right - x).abs() <= gap { x = right; }
    if (y - ay).abs() <= gap { y = ay; }
    if (bottom - y).abs() <= gap { y = bottom; }
    x = x.clamp(ax, right);
    y = y.clamp(ay, bottom);
    if x != pos.x || y != pos.y {
        let _ = window.set_position(tauri::PhysicalPosition::new(x, y));
    }
}

/// 显示器：有几块屏
#[tauri::command]
fn monitor_count(window: WebviewWindow) -> usize {
    window.available_monitors().map(|m| m.len()).unwrap_or(1)
}

/// 把面板移到下一块屏幕的右下角；只有一块屏时返回 false
#[tauri::command]
fn move_to_next_monitor(window: WebviewWindow) -> bool {
    let monitors = window.available_monitors().unwrap_or_default();
    if monitors.len() < 2 { return false; }
    let cur_pos = window.current_monitor().ok().flatten().map(|m| *m.position());
    let idx = monitors.iter().position(|m| Some(*m.position()) == cur_pos).unwrap_or(0);
    let next = &monitors[(idx + 1) % monitors.len()];
    let area = next.work_area();
    let size = window.outer_size().unwrap_or(tauri::PhysicalSize::new(380, 600));
    let x = (area.position.x + area.size.width as i32 - size.width as i32 - 24).max(area.position.x);
    let y = (area.position.y + area.size.height as i32 - size.height as i32 - 24).max(area.position.y);
    let _ = window.set_position(tauri::PhysicalPosition::new(x, y));
    true
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .setup(|app| {
            let window = app
                .get_webview_window("main")
                .expect("main window missing");

            // 面板形态：无边框、透明、不进任务栏；默认普通窗口层级（点它置前，点别的被盖住）
            let _ = window.set_decorations(false);
            let _ = window.set_shadow(false);
            let _ = window.set_skip_taskbar(true);
            let _ = window.set_always_on_bottom(false);
            let _ = window.set_always_on_top(false);
            let _ = window.set_resizable(true);
            place_default(&window);


            let data_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| std::path::PathBuf::from("."));
            let _ = std::fs::create_dir_all(&data_dir);

            let usage = Arc::new(Usage::load(&data_dir));
            let seed = usage::read_user_assist();
            if !seed.is_empty() {
                usage.seed_history(seed);
            }

            usage::watch_launches(usage.clone(), app.handle().clone());

            app.manage(AppState { usage });

            // 读上次保存的设置：静默启动 / 性能模式 / 面板层级 / 圆角 / 全局快捷键
            let saved = load_settings(&data_dir);
            usage::set_poll_ms(poll_ms(&saved.power));
            apply_layer(&window, if saved.layer.is_empty() { "dynamic" } else { &saved.layer });
            apply_corners(&window, if saved.corners.is_empty() { "standard" } else { &saved.corners });
            if saved.silent {
                let _ = window.hide();
            }
            hotkey::start(app.handle().clone());
            if let Some(accel) = saved.hotkey.clone() {
                let _ = hotkey::set(app.handle(), Some(accel));
            }

            // 托盘：面板常驻、可随时召唤
            let show_i = MenuItem::with_id(app, "show", "显示 / 隐藏面板", true, None::<&str>)?;
            let icons_i = CheckMenuItem::with_id(
                app,
                "icons",
                "隐藏桌面图标",
                true,
                !usage::desktop_icons_visible(),
                None::<&str>,
            )?;
            let sep = PredefinedMenuItem::separator(app)?;
            let quit_i = MenuItem::with_id(app, "quit", "退出 DeskTidy", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&show_i, &icons_i, &sep, &quit_i])?;

            let icon = app
                .default_window_icon()
                .cloned()
                .ok_or("no default icon")?;

            TrayIconBuilder::with_id("main-tray")
                .icon(icon)
                .tooltip("DeskTidy")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "show" => {
                        if let Some(w) = app.get_webview_window("main") {
                            if w.is_visible().unwrap_or(true) {
                                let _ = w.hide();
                            } else {
                                show_panel(&w);
                            }
                        }
                    }
                    "icons" => {
                        let hide = !usage::desktop_icons_visible();
                        usage::set_desktop_icons_visible(!hide);
                        let _ = app.emit("icons-changed", ());
                    }
                    "quit" => app.exit(0),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        if let Some(w) = tray.app_handle().get_webview_window("main") {
                            show_panel(&w);
                        }
                    }
                })
                .build(app)?;

            Ok(())
        })
        .on_window_event(|window, event| {
            match event {
                tauri::WindowEvent::CloseRequested { api, .. } => {
                    // 关闭按钮 = 收进托盘，不退出
                    api.prevent_close();
                    let _ = window.hide();
                }
                tauri::WindowEvent::Focused(_) => {
                    // 焦点切换时通知前端短暂铺不透明底（减少材质窗口激活时的闪动）
                    let _ = window.app_handle().emit("window-focus-changed", ());
                }
                _ => {}
            }
        })
        .invoke_handler(tauri::generate_handler![
            list_items,
            open_item,
            desktop_icons_visible,
            set_desktop_icons_visible,
            hide_panel,
            quit_app,
            set_appearance,
            set_pinned,
            get_hotkey,
            set_hotkey,
            new_item,
            reveal_path,
            recycle_path,
            rename_path,
            set_taskbar,
            get_os_build,
            set_capsule_size,
            open_external,
            get_autostart,
            set_autostart,
            get_silent,
            set_silent,
            get_power_mode,
            set_power_mode,
            set_layer,
            set_corners,
            snap_window,
            monitor_count,
            move_to_next_monitor
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
