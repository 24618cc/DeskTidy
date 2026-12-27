use serde::Serialize;
use std::path::Path;
use std::time::Instant;
use walkdir::WalkDir;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CategoryStat {
    category: String,
    count: u64,
    bytes: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EntryItem {
    name: String,
    path: String,
    is_dir: bool,
    bytes: u64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ScanResult {
    root: String,
    total_files: u64,
    total_bytes: u64,
    total_dirs: u64,
    categories: Vec<CategoryStat>,
    top_entries: Vec<EntryItem>,
    elapsed_ms: u64,
}

/// 把扩展名粗分成几大类（原型阶段够用，后续交给规则引擎）
fn categorize(ext: &str) -> &'static str {
    match ext {
        "jpg" | "jpeg" | "png" | "gif" | "webp" | "bmp" | "svg" | "heic" | "raw" => "图片",
        "mp4" | "mkv" | "avi" | "mov" | "wmv" | "flv" | "webm" => "视频",
        "mp3" | "wav" | "flac" | "aac" | "m4a" | "ogg" => "音频",
        "doc" | "docx" | "xls" | "xlsx" | "ppt" | "pptx" | "pdf" | "txt" | "md" | "csv" => "文档",
        "zip" | "rar" | "7z" | "tar" | "gz" | "iso" => "压缩包",
        "exe" | "msi" | "dll" | "bat" | "cmd" | "ps1" => "程序",
        "js" | "ts" | "tsx" | "py" | "rs" | "go" | "java" | "c" | "cpp" | "h" | "json" | "html" | "css" => "代码",
        "" => "无扩展名",
        _ => "其他",
    }
}

/// 只读扫描：统计文件数量/大小/类型分布，不改动任何东西
#[tauri::command]
fn scan_dir(path: String) -> Result<ScanResult, String> {
    let root = Path::new(&path);
    if !root.exists() {
        return Err(format!("路径不存在：{}", path));
    }
    if !root.is_dir() {
        return Err("请选择一个文件夹".into());
    }

    let started = Instant::now();
    let mut total_files: u64 = 0;
    let mut total_bytes: u64 = 0;
    let mut total_dirs: u64 = 0;
    let mut buckets: std::collections::HashMap<&'static str, (u64, u64)> = std::collections::HashMap::new();
    let mut top: Vec<EntryItem> = Vec::new();

    // 一级条目大小（用于 Top 10）
    if let Ok(rd) = std::fs::read_dir(root) {
        for entry in rd.flatten() {
            let p = entry.path();
            let is_dir = p.is_dir();
            let mut bytes = 0u64;
            if is_dir {
                for e in WalkDir::new(&p).into_iter().flatten() {
                    if e.file_type().is_file() {
                        bytes += e.metadata().map(|m| m.len()).unwrap_or(0);
                    }
                }
            } else {
                bytes = entry.metadata().map(|m| m.len()).unwrap_or(0);
            }
            top.push(EntryItem {
                name: entry.file_name().to_string_lossy().to_string(),
                path: p.to_string_lossy().to_string(),
                is_dir,
                bytes,
            });
        }
        top.sort_by(|a, b| b.bytes.cmp(&a.bytes));
        top.truncate(10);
    }

    for e in WalkDir::new(root).into_iter().flatten() {
        if e.file_type().is_dir() {
            total_dirs += 1;
        } else if e.file_type().is_file() {
            total_files += 1;
            let len = e.metadata().map(|m| m.len()).unwrap_or(0);
            total_bytes += len;
            let ext = e
                .path()
                .extension()
                .and_then(|s| s.to_str())
                .map(|s| s.to_ascii_lowercase())
                .unwrap_or_default();
            let slot = buckets.entry(categorize(&ext)).or_insert((0, 0));
            slot.0 += 1;
            slot.1 += len;
        }
    }

    let mut categories: Vec<CategoryStat> = buckets
        .into_iter()
        .map(|(k, (count, bytes))| CategoryStat {
            category: k.to_string(),
            count,
            bytes,
        })
        .collect();
    categories.sort_by(|a, b| b.bytes.cmp(&a.bytes));

    Ok(ScanResult {
        root: path,
        total_files,
        total_bytes,
        total_dirs,
        categories,
        top_entries: top,
        elapsed_ms: started.elapsed().as_millis() as u64,
    })
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .invoke_handler(tauri::generate_handler![scan_dir])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
