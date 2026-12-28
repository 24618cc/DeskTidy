use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};

/// 进程监听轮询间隔（毫秒），由性能模式设置改写
pub static POLL_MS: AtomicU64 = AtomicU64::new(3000);

pub fn set_poll_ms(ms: u64) {
    POLL_MS.store(ms.max(500), Ordering::Relaxed);
}
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// 某项的累计次数与最后一次时间戳（毫秒）
#[derive(Serialize, Deserialize, Clone, Copy, Default)]
pub struct Count {
    pub count: u64,
    pub last: u64,
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

#[derive(Serialize, Deserialize, Default, Clone)]
pub struct Store {
    /// exe 路径（小写）→ 启动次数（全系统进程监听）
    #[serde(default)]
    pub launches: HashMap<String, Count>,
    /// 面板内点击启动 → 点击次数
    #[serde(default)]
    pub clicks: HashMap<String, Count>,
    /// 首次运行时从 UserAssist 读到的历史次数（按文件名小写）
    #[serde(default)]
    pub history: HashMap<String, u64>,
}

/// 频率统计：常驻进程监听 + 面板点击 + 一次性历史种子
pub struct Usage {
    path: PathBuf,
    store: Mutex<Store>,
    tracked: Mutex<HashSet<String>>,
    pending: Mutex<HashMap<String, Instant>>,
}

impl Usage {
    pub fn load(dir: &Path) -> Self {
        let path = dir.join("usage.json");
        let store = fs::read_to_string(&path)
            .ok()
            .and_then(|s| serde_json::from_str::<Store>(&s).ok())
            .unwrap_or_default();
        Usage {
            path,
            store: Mutex::new(store),
            tracked: Mutex::new(HashSet::new()),
            pending: Mutex::new(HashMap::new()),
        }
    }

    fn save_locked(&self, store: &Store) {
        if let Ok(text) = serde_json::to_string(store) {
            let _ = fs::write(&self.path, text);
        }
    }

    /// 面板列出的项目里可被进程监听识别的 exe 集合
    pub fn set_tracked(&self, exes: HashSet<String>) {
        *self.tracked.lock().unwrap() = exes;
    }

    /// 面板点击：计一次点击，并让进程监听在 20 秒内忽略同名 exe，避免重复计数
    pub fn bump_click(&self, item_path: &str, exe: Option<&str>) {
        let mut store = self.store.lock().unwrap();
        let e = store.clicks.entry(item_path.to_lowercase()).or_default();
        e.count += 1;
        e.last = now_ms();
        self.save_locked(&store);
        drop(store);
        if let Some(exe) = exe {
            self.pending
                .lock()
                .unwrap()
                .insert(exe.to_lowercase(), Instant::now());
        }
    }

    /// 进程监听发现新进程，若命中当前桌面项目的 exe 且不是面板点击引起的，则记一次启动
    pub fn note_launch(&self, exe: &str) -> bool {
        let key = exe.to_lowercase();
        if !self.tracked.lock().unwrap().contains(&key) {
            return false;
        }
        {
            let mut pending = self.pending.lock().unwrap();
            if let Some(t) = pending.get(&key) {
                if t.elapsed() < Duration::from_secs(20) {
                    pending.remove(&key);
                    return false;
                }
                pending.remove(&key);
            }
        }
        let mut store = self.store.lock().unwrap();
        let e = store.launches.entry(key).or_default();
        e.count += 1;
        e.last = now_ms();
        self.save_locked(&store);
        true
    }

    /// 首次运行：把 UserAssist 历史写入种子（只写一次）
    pub fn seed_history(&self, history: HashMap<String, u64>) {
        let mut store = self.store.lock().unwrap();
        if !store.history.is_empty() || history.is_empty() {
            return;
        }
        store.history = history;
        self.save_locked(&store);
    }

    /// 计算某项目的总次数（面板点击 + 全系统启动 + 历史种子）
    pub fn total(&self, item_path: &str, exe: Option<&str>, bases: &[String]) -> (u64, u64) {
        let store = self.store.lock().unwrap();
        let mut count = 0u64;
        let mut last = 0u64;
        if let Some(c) = store.clicks.get(&item_path.to_lowercase()) {
            count += c.count;
            last = last.max(c.last);
        }
        if let Some(exe) = exe {
            if let Some(c) = store.launches.get(&exe.to_lowercase()) {
                count += c.count;
                last = last.max(c.last);
            }
        }
        for b in bases {
            if let Some(v) = store.history.get(&b.to_lowercase()) {
                count += *v;
            }
        }
        (count, last)
    }
}

/// UserAssist 是 Windows 记录「程序被用户启动过多少次」的注册表区（ROT13 编码）。
/// 新版系统上可能为空（隐私设置或未累积），读不到就返回空，不影响实时统计。
pub fn read_user_assist() -> HashMap<String, u64> {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;

    let mut out: HashMap<String, u64> = HashMap::new();
    let base = match RegKey::predef(HKEY_CURRENT_USER)
        .open_subkey(r"Software\Microsoft\Windows\CurrentVersion\Explorer\UserAssist")
    {
        Ok(k) => k,
        Err(_) => return out,
    };
    for guid in base.enum_keys().flatten() {
        let count_key = match base.open_subkey(format!(r"{}\Count", guid)) {
            Ok(k) => k,
            Err(_) => continue,
        };
        for (name, value) in count_key.enum_values().flatten() {
            let decoded = rot13(&name);
            let base_name = decoded
                .rsplit(['\\', '/'])
                .next()
                .unwrap_or(&decoded)
                .to_lowercase();
            let bytes = value.bytes;
            if bytes.len() >= 68 {
                let count =
                    u32::from_le_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]) as u64;
                if count > 0 {
                    let slot = out.entry(base_name).or_insert(0);
                    *slot = (*slot).max(count);
                }
            }
        }
    }
    out
}

fn rot13(s: &str) -> String {
    s.chars()
        .map(|c| match c {
            'a'..='z' => (((c as u8 - b'a' + 13) % 26) + b'a') as char,
            'A'..='Z' => (((c as u8 - b'A' + 13) % 26) + b'A') as char,
            _ => c,
        })
        .collect()
}

mod win {
    use super::*;
    use windows::Win32::Foundation::CloseHandle;
    use windows::core::BOOL;
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };
    use windows::Win32::System::Threading::{
        OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
        PROCESS_QUERY_LIMITED_INFORMATION,
    };
    use windows::core::PWSTR;

    fn snapshot_pids() -> HashSet<u32> {
        let mut pids = HashSet::new();
        unsafe {
            let snap = match CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) {
                Ok(h) => h,
                Err(_) => return pids,
            };
            let mut entry = PROCESSENTRY32W {
                dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
                ..Default::default()
            };
            if Process32FirstW(snap, &mut entry).is_ok() {
                loop {
                    pids.insert(entry.th32ProcessID);
                    if Process32NextW(snap, &mut entry).is_err() {
                        break;
                    }
                }
            }
            let _ = CloseHandle(snap);
        }
        pids
    }

    fn exe_of(pid: u32) -> Option<String> {
        unsafe {
            let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid).ok()?;
            let mut buf = [0u16; 1024];
            let mut len = buf.len() as u32;
            let ok = QueryFullProcessImageNameW(
                handle,
                PROCESS_NAME_WIN32,
                PWSTR(buf.as_mut_ptr()),
                &mut len,
            )
            .is_ok();
            let _ = CloseHandle(handle);
            if !ok || len == 0 {
                return None;
            }
            Some(String::from_utf16_lossy(&buf[..len as usize]))
        }
    }

    /// 低频轮询（默认 3 秒）对比运行中 exe 的集合：只有某 exe 从「未运行」变成「运行中」才算一次启动。
    /// 只对新出现的 PID 查一次映像路径并缓存，CPU 开销极小；多进程程序（QQ/Chrome）不会重复计数。
    pub fn watch_launches(usage: Arc<Usage>, app: tauri::AppHandle) {
        std::thread::spawn(move || {
            let own = std::process::id();
            let mut pid_exe: HashMap<u32, String> = HashMap::new();
            let mut exe_procs: HashMap<String, u32> = HashMap::new();
            let mut ticks: u64 = 0;

            // 启动时先填一遍，已有进程不计数
            for pid in snapshot_pids() {
                if pid <= 4 || pid == own {
                    continue;
                }
                if let Some(exe) = exe_of(pid) {
                    let key = exe.to_lowercase();
                    *exe_procs.entry(key.clone()).or_insert(0) += 1;
                    pid_exe.insert(pid, key);
                }
            }

            loop {
                let ms = POLL_MS.load(Ordering::Relaxed).max(500);
                std::thread::sleep(Duration::from_millis(ms));
                let now_pids = snapshot_pids();

                // 清掉已退出的
                pid_exe.retain(|pid, exe| {
                    if now_pids.contains(pid) {
                        true
                    } else {
                        if let Some(c) = exe_procs.get_mut(exe) {
                            *c = c.saturating_sub(1);
                            if *c == 0 {
                                exe_procs.remove(exe);
                            }
                        }
                        false
                    }
                });

                // 新出现的 PID：查 exe 并缓存，exe 从 0 → 1 才算启动
                for pid in now_pids {
                    if pid <= 4 || pid == own || pid_exe.contains_key(&pid) {
                        continue;
                    }
                    if let Some(exe) = exe_of(pid) {
                        let key = exe.to_lowercase();
                        let prev = exe_procs.get(&key).copied().unwrap_or(0);
                        *exe_procs.entry(key.clone()).or_insert(0) += 1;
                        pid_exe.insert(pid, key.clone());
                        if prev == 0 && usage.note_launch(&key) {
                            let _ = tauri::Emitter::emit(&app, "launched", key.clone());
                            let _ = tauri::Emitter::emit(&app, "usage-changed", ());
                        }
                    }
                }

                ticks += 1;
                // 每 10 分钟清一次 pending 残留
                if ticks % 200 == 0 {
                    usage.pending.lock().unwrap().clear();
                }
            }
        });
    }

    /// 隐藏/恢复桌面图标：直接操作桌面图标列表窗口（SHELLDLL_DefView 下的 SysListView32）
    pub fn set_desktop_icons_visible(visible: bool) -> bool {
        use windows::Win32::UI::WindowsAndMessaging::{IsWindowVisible, ShowWindow, SW_HIDE, SW_SHOW};
        match listview() {
            Some(hwnd) => unsafe {
                let _ = ShowWindow(hwnd, if visible { SW_SHOW } else { SW_HIDE });
                IsWindowVisible(hwnd).as_bool()
            },
            None => !visible,
        }
    }

    pub fn desktop_icons_visible() -> bool {
        use windows::Win32::UI::WindowsAndMessaging::IsWindowVisible;
        match listview() {
            Some(hwnd) => unsafe { IsWindowVisible(hwnd).as_bool() },
            None => true,
        }
    }

    fn listview() -> Option<windows::Win32::Foundation::HWND> {
        use windows::Win32::UI::WindowsAndMessaging::{FindWindowExW, FindWindowW};
        use windows::core::{w, PCWSTR};
        unsafe {
            let defview = find_defview()?;
            let lv = FindWindowExW(
                Some(defview),
                None,
                w!("SysListView32"),
                w!("FolderView"),
            )
            .ok()?;
            if lv.is_invalid() {
                None
            } else {
                Some(lv)
            }
            .or_else(|| {
                let _ = FindWindowW(w!("Progman"), PCWSTR::null());
                None
            })
        }
    }

    fn find_defview() -> Option<windows::Win32::Foundation::HWND> {
        use windows::Win32::Foundation::{HWND, LPARAM};
        use windows::Win32::UI::WindowsAndMessaging::{
            EnumWindows, FindWindowExW, FindWindowW,
        };
        use windows::core::{w, PCWSTR};

        unsafe extern "system" fn cb(hwnd: HWND, lparam: LPARAM) -> BOOL {
            let out = &mut *(lparam.0 as *mut Option<HWND>);
            if let Ok(v) = FindWindowExW(Some(hwnd), None, w!("SHELLDLL_DefView"), PCWSTR::null()) {
                if !v.is_invalid() {
                    *out = Some(v);
                    return BOOL(0);
                }
            }
            BOOL(1)
        }

        unsafe {
            // 常见情况：Progman 下挂 SHELLDLL_DefView
            if let Ok(progman) = FindWindowW(w!("Progman"), PCWSTR::null()) {
                if !progman.is_invalid() {
                    if let Ok(v) =
                        FindWindowExW(Some(progman), None, w!("SHELLDLL_DefView"), PCWSTR::null())
                    {
                        if !v.is_invalid() {
                            return Some(v);
                        }
                    }
                }
            }
            // 动态壁纸等场景会挪到 WorkerW 下，枚举顶层窗口兜底
            let mut found: Option<HWND> = None;
            let _ = EnumWindows(
                Some(cb),
                LPARAM(&mut found as *mut Option<HWND> as isize),
            );
            found
        }
    }
}

pub use win::{desktop_icons_visible, set_desktop_icons_visible, watch_launches};

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn counts_add_up_and_sort_key() {
        let dir = std::env::temp_dir().join("desktidy-usage-test");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let u = Usage::load(&dir);
        u.set_tracked(HashSet::from([
            r"D:\QQ\qq.exe".to_lowercase(),
            r"C:\Program Files\Google\Chrome\chrome.exe".to_lowercase(),
        ]));

        // 模拟面板点击 2 次 + 外部启动 3 次 + 历史 10 次
        u.bump_click(r"C:\Users\x\Desktop\QQ.lnk", Some(r"D:\QQ\qq.exe"));
        u.bump_click(r"C:\Users\x\Desktop\QQ.lnk", Some(r"D:\QQ\qq.exe"));
        // 面板点击触发的进程启动应被忽略（在 pending 窗口内）
        assert!(!u.note_launch(r"D:\QQ\qq.exe"));
        // 外部启动（不受 pending 影响）
        assert!(u.note_launch(r"C:\Program Files\Google\Chrome\chrome.exe"));
        assert!(u.note_launch(r"C:\Program Files\Google\Chrome\chrome.exe"));

        u.seed_history(HashMap::from([("qq.exe".to_string(), 10u64)]));
        // 二次 seed 不覆盖
        u.seed_history(HashMap::from([("qq.exe".to_string(), 99u64)]));

        let (c, _) = u.total(r"C:\Users\x\Desktop\QQ.lnk", Some(r"D:\QQ\qq.exe"), &["QQ".into(), "qq.exe".into()]);
        assert_eq!(c, 2 + 10);
        let (c2, _) = u.total(r"C:\Users\x\Desktop\Chrome.lnk", Some(r"C:\Program Files\Google\Chrome\chrome.exe"), &["Google Chrome".into()]);
        assert_eq!(c2, 2);

        // 重启后数据仍在
        let u2 = Usage::load(&dir);
        let (c3, last) = u2.total(r"C:\Users\x\Desktop\QQ.lnk", Some(r"D:\QQ\qq.exe"), &["qq.exe".into()]);
        assert_eq!(c3, 12);
        assert!(last > 0);
    }

    #[test]
    fn desktop_icons_toggle_and_restore() {
        let before = desktop_icons_visible();
        let hidden = set_desktop_icons_visible(false);
        assert!(!hidden, "隐藏后应为不可见");
        let back = set_desktop_icons_visible(true);
        assert!(back, "恢复后应可见");
        assert_eq!(desktop_icons_visible(), before);
    }
}
