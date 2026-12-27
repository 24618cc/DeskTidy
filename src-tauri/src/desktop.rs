use base64::Engine as _;
use serde::Serialize;
use std::collections::HashSet;
use std::path::{Path, PathBuf};
use windows::core::{Interface, PCWSTR};
use windows::Win32::Foundation::SIZE;
use windows::Win32::Graphics::Gdi::{
    DeleteObject, GetDC, GetDIBits, ReleaseDC, BITMAPINFO, BITMAPINFOHEADER, BI_RGB, DIB_RGB_COLORS,
    HGDIOBJ,
};
use windows::Win32::System::Com::{
    CoCreateInstance, CoInitializeEx, CoTaskMemFree, IPersistFile, CLSCTX_INPROC_SERVER,
    COINIT_APARTMENTTHREADED, STGM_READ,
};
use windows::Win32::UI::Shell::{
    IShellItemImageFactory, IShellLinkW, SHCreateItemFromParsingName, SHGetKnownFolderPath,
    ShellExecuteW, ShellLink, FOLDERID_Desktop, FOLDERID_PublicDesktop, KF_FLAG_DEFAULT, SIIGBF,
    SIIGBF_BIGGERSIZEOK, SIIGBF_ICONONLY,
};
use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;

use crate::usage::Usage;

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Item {
    pub path: String,
    pub name: String,
    /// shortcut | folder | file
    pub kind: String,
    /// 快捷方式解析出的目标（exe 路径或文件夹），非快捷方式为 None
    pub target: Option<String>,
    /// data:image/png;base64,... 取不到为 None
    pub icon: Option<String>,
    pub count: u64,
    pub last: u64,
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

fn com_init() {
    unsafe {
        let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
    }
}

fn com_exit() {
    unsafe {
        windows::Win32::System::Com::CoUninitialize();
    }
}

fn known_folder(id: &windows::core::GUID) -> Option<PathBuf> {
    unsafe {
        let p = SHGetKnownFolderPath(id, KF_FLAG_DEFAULT, None).ok()?;
        let s = p.to_string().ok();
        CoTaskMemFree(Some(p.0 as *const _));
        s.map(PathBuf::from)
    }
}

pub fn desktop_dirs() -> Vec<PathBuf> {
    let mut dirs = Vec::new();
    if let Some(p) = known_folder(&FOLDERID_Desktop) {
        dirs.push(p);
    }
    if let Some(p) = known_folder(&FOLDERID_PublicDesktop) {
        dirs.push(p);
    }
    dirs
}

/// 解析 .lnk 目标路径
fn resolve_lnk(path: &Path) -> Option<String> {
    let w = wide(&path.to_string_lossy());
    unsafe {
        let link: IShellLinkW =
            CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).ok()?;
        let pf: IPersistFile = link.cast().ok()?;
        pf.Load(PCWSTR(w.as_ptr()), STGM_READ).ok()?;
        let mut buf = [0u16; 1024];
        link.GetPath(&mut buf, std::ptr::null_mut(), 0).ok()?;
        let end = buf.iter().position(|&c| c == 0).unwrap_or(buf.len());
        if end == 0 {
            return None;
        }
        Some(String::from_utf16_lossy(&buf[..end]))
    }
}

/// 用 Shell 的缩略图/图标服务取 48px 图标，压成 PNG data URL
fn icon_data_url(path: &Path) -> Result<String, String> {
    let w = wide(&path.to_string_lossy());
    unsafe {
        let factory: IShellItemImageFactory =
            SHCreateItemFromParsingName(PCWSTR(w.as_ptr()), None::<&windows::Win32::System::Com::IBindCtx>)
                .map_err(|e| format!("SHCreateItem: {e}"))?;
        let hbm = factory
            .GetImage(
                SIZE { cx: 48, cy: 48 },
                SIIGBF(SIIGBF_ICONONLY.0 | SIIGBF_BIGGERSIZEOK.0),
            )
            .map_err(|e| format!("GetImage: {e}"))?;

        // 用 GetObjectW 取位图尺寸（比 GetDIBits 的两次调用更可靠）
        let mut bm = windows::Win32::Graphics::Gdi::BITMAP::default();
        let got = windows::Win32::Graphics::Gdi::GetObjectW(
            HGDIOBJ(hbm.0),
            std::mem::size_of::<windows::Win32::Graphics::Gdi::BITMAP>() as i32,
            Some(&mut bm as *mut _ as *mut _),
        );
        if got == 0 || bm.bmWidth <= 0 || bm.bmHeight <= 0 {
            let _ = DeleteObject(HGDIOBJ(hbm.0));
            return Err(format!("GetObjectW got={got} w={} h={}", bm.bmWidth, bm.bmHeight));
        }
        let width = bm.bmWidth as u32;
        let height = bm.bmHeight as u32;
        if width > 512 || height > 512 {
            let _ = DeleteObject(HGDIOBJ(hbm.0));
            return Err(format!("bad size w={width} h={height}"));
        }

        let hdc = GetDC(None);
        let mut bmi = BITMAPINFO::default();
        bmi.bmiHeader = BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: width as i32,
            biHeight: -(height as i32), // 负数 = 自上而下
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        };
        let mut buf = vec![0u8; (width * height * 4) as usize];
        let ok = GetDIBits(
            hdc,
            hbm,
            0,
            height,
            Some(buf.as_mut_ptr() as *mut _),
            &mut bmi,
            DIB_RGB_COLORS,
        );
        let _ = ReleaseDC(None, hdc);
        let _ = DeleteObject(HGDIOBJ(hbm.0));
        if ok == 0 {
            return Err(format!("GetDIBits pixels ok=0 w={width} h={height}"));
        }

        // BGRA -> RGBA；若整张图 alpha 全 0 则认为没有透明通道
        let mut has_alpha = false;
        for px in buf.chunks_exact_mut(4) {
            px.swap(0, 2);
            if px[3] != 0 {
                has_alpha = true;
            }
        }
        if !has_alpha {
            for px in buf.chunks_exact_mut(4) {
                px[3] = 255;
            }
        }

        let mut png_bytes: Vec<u8> = Vec::new();
        {
            let mut enc = png::Encoder::new(&mut png_bytes, width, height);
            enc.set_color(png::ColorType::Rgba);
            enc.set_depth(png::BitDepth::Eight);
            let mut writer = enc.write_header().map_err(|e| format!("png header: {e}"))?;
            writer.write_image_data(&buf).map_err(|e| format!("png data: {e}"))?;
            writer.finish().map_err(|e| format!("png finish: {e}"))?;
        }
        Ok(format!(
            "data:image/png;base64,{}",
            base64::engine::general_purpose::STANDARD.encode(png_bytes)
        ))
    }
}

fn kind_of(path: &Path) -> &'static str {
    if path.is_dir() {
        return "folder";
    }
    match path
        .extension()
        .and_then(|e| e.to_str())
        .map(|e| e.to_ascii_lowercase())
        .as_deref()
    {
        Some("lnk") | Some("url") => "shortcut",
        _ => "file",
    }
}

fn display_name(path: &Path) -> String {
    let file = path
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_default();
    if let Some(stem) = file.strip_suffix(".lnk").or_else(|| file.strip_suffix(".url")) {
        return stem.to_string();
    }
    file
}

/// 枚举桌面（用户 + 公共）的全部项目，带图标与频率
pub fn list_items(usage: &Usage) -> Vec<Item> {
    com_init();
    let mut items: Vec<Item> = Vec::new();
    let mut seen: HashSet<String> = HashSet::new();
    let mut tracked_exes: HashSet<String> = HashSet::new();

    for dir in desktop_dirs() {
        let rd = match std::fs::read_dir(&dir) {
            Ok(rd) => rd,
            Err(_) => continue,
        };
        for entry in rd.flatten() {
            let path = entry.path();
            let fname = entry.file_name().to_string_lossy().to_string();
            if fname.eq_ignore_ascii_case("desktop.ini") || fname.starts_with('.') {
                continue;
            }
            let key = fname.to_lowercase();
            if !seen.insert(key) {
                continue;
            }

            let kind = kind_of(&path);
            let target = if kind == "shortcut" {
                resolve_lnk(&path)
            } else {
                None
            };

            let exe: Option<String> = target
                .as_deref()
                .filter(|t| t.to_ascii_lowercase().ends_with(".exe"))
                .map(|t| t.to_string());
            if let Some(ref e) = exe {
                tracked_exes.insert(e.to_lowercase());
            }

            let mut bases = vec![display_name(&path)];
            if let Some(ref t) = exe {
                if let Some(f) = Path::new(t).file_name() {
                    bases.push(f.to_string_lossy().to_string());
                }
            }
            let (count, last) = usage.total(&path.to_string_lossy(), exe.as_deref(), &bases);

            items.push(Item {
                path: path.to_string_lossy().to_string(),
                name: display_name(&path),
                kind: kind.to_string(),
                target,
                icon: match icon_data_url(&path) {
                    Ok(u) => Some(u),
                    Err(e) => {
                        eprintln!("[icon] {} -> {e}", path.display());
                        None
                    }
                },
                count,
                last,
            });
        }
    }

    usage.set_tracked(tracked_exes);
    com_exit();

    // 按打开次数降序，次数相同按名字
    items.sort_by(|a, b| b.count.cmp(&a.count).then_with(|| a.name.cmp(&b.name)));
    items
}

/// 用系统关联打开项目（.lnk 会启动其目标）
pub fn open_path(path: &str) -> Result<(), String> {
    let w = wide(path);
    let op = wide("open");
    unsafe {
        let r = ShellExecuteW(
            None,
            PCWSTR(op.as_ptr()),
            PCWSTR(w.as_ptr()),
            PCWSTR::null(),
            PCWSTR::null(),
            SW_SHOWNORMAL,
        );
        if r.0 as isize > 32 {
            Ok(())
        } else {
            Err(format!("打开失败（ShellExecute={}）", r.0 as isize))
        }
    }
}

/// 供前端区分：exe 目标用于频率监听
pub fn exe_target_of(path: &str) -> Option<String> {
    if path.to_ascii_lowercase().ends_with(".lnk") {
        com_init();
        let t = resolve_lnk(Path::new(path));
        com_exit();
        return t.filter(|s| s.to_ascii_lowercase().ends_with(".exe"));
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn list_smoke() {
        let dir = std::env::temp_dir().join("desktidy-test");
        std::fs::create_dir_all(&dir).unwrap();
        let u = crate::usage::Usage::load(&dir);
        let items = list_items(&u);
        for it in &items {
            eprintln!("{} kind={} count={} icon={}", it.name, it.kind, it.count, it.icon.as_ref().map(|s| s.len()).unwrap_or(0));
        }
        assert!(!items.is_empty());
    }
}
