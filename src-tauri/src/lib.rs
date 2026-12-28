mod desktop;
mod files;
mod hotkey;
mod usage;

use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::Duration;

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

/// 设置面板外观：圆角 + 深浅色 + 材质（none / blur / acrylic / mica）
#[tauri::command]
fn set_appearance(window: WebviewWindow, material: String, dark: bool) {
    #[cfg(target_os = "windows")]
    {
        // 用 DWM 自己画圆角，避免透明窗口在 CSS 圆角外露出一圈方形背景
        if let Ok(hwnd) = window.hwnd() {
            use windows::Win32::Graphics::Dwm::{
                DwmSetWindowAttribute, DWMWA_USE_IMMERSIVE_DARK_MODE,
                DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_ROUND,
            };
            unsafe {
                let round = DWMWCP_ROUND;
                let _ = DwmSetWindowAttribute(
                    hwnd,
                    DWMWA_WINDOW_CORNER_PREFERENCE,
                    &round as *const _ as *const _,
                    std::mem::size_of::<i32>() as u32,
                );
                let mode: i32 = if dark { 1 } else { 0 };
                let _ = DwmSetWindowAttribute(
                    hwnd,
                    DWMWA_USE_IMMERSIVE_DARK_MODE,
                    &mode as *const _ as *const _,
                    std::mem::size_of::<i32>() as u32,
                );
            }
        }

        let tint: Option<window_vibrancy::Color> = if dark {
            Some((18, 20, 26, 160))
        } else {
            Some((245, 247, 250, 160))
        };
        match material.as_str() {
            "mica" => {
                let _ = window_vibrancy::clear_acrylic(&window);
                let _ = window_vibrancy::apply_mica(&window, Some(dark));
            }
            "acrylic" => {
                let _ = window_vibrancy::apply_acrylic(&window, tint);
            }
            "blur" => {
                let _ = window_vibrancy::apply_blur(&window, tint);
            }
            _ => {
                let _ = window_vibrancy::clear_acrylic(&window);
                let _ = window_vibrancy::clear_mica(&window);
                let _ = window_vibrancy::clear_blur(&window);
            }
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

            // 亚克力背景（Win11 走 DWM backdrop）
            #[cfg(target_os = "windows")]
            {
                let _ = window_vibrancy::apply_acrylic(&window, Some((18, 20, 26, 180)));
            }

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

            usage::watch_launches(
                usage.clone(),
                app.handle().clone(),
                Duration::from_secs(3),
            );

            app.manage(AppState { usage });

            // 全局快捷键：读上次保存的组合并注册
            let saved = load_settings(&data_dir);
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
            open_external
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
