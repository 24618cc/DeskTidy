//! 桌面上的文件操作：新建文件夹/文本文档/Word/Excel、打开所在位置、删除到回收站
//! + 一个够用的最小 ZIP 写入器（STORE 不压缩），用来生成最小可用的 .docx / .xlsx

use std::fs;
use std::path::{Path, PathBuf};

fn unique_path(dir: &Path, base: &str, ext: &str) -> PathBuf {
    let with_ext = |stem: &str| -> PathBuf {
        if ext.is_empty() {
            dir.join(stem)
        } else {
            dir.join(format!("{stem}.{ext}"))
        }
    };
    let first = with_ext(base);
    if !first.exists() {
        return first;
    }
    for i in 2..1000 {
        let p = with_ext(&format!("{base} ({i})"));
        if !p.exists() {
            return p;
        }
    }
    with_ext(&format!("{base} ({})", std::process::id()))
}

/// 新建：folder / txt / docx / xlsx（都建在桌面上，重名自动加 (2)(3)…）
pub fn new_item(kind: &str) -> Result<String, String> {
    let desktop = super::desktop::desktop_dirs()
        .into_iter()
        .next()
        .ok_or("找不到桌面目录")?;
    let path = match kind {
        "folder" => {
            let p = unique_path(&desktop, "新建文件夹", "");
            fs::create_dir(&p).map_err(|e| e.to_string())?;
            p
        }
        "txt" => {
            let p = unique_path(&desktop, "新建文本文档", "txt");
            fs::write(&p, b"").map_err(|e| e.to_string())?;
            p
        }
        "docx" => {
            let p = unique_path(&desktop, "新建 Word 文档", "docx");
            match shellnew_template(".docx") {
                Some(tpl) => {
                    fs::copy(&tpl, &p).map_err(|e| e.to_string())?;
                }
                None => {
                    let bytes = minimal_docx();
                    fs::write(&p, bytes).map_err(|e| e.to_string())?;
                }
            }
            p
        }
        "xlsx" => {
            let p = unique_path(&desktop, "新建 Excel 工作表", "xlsx");
            match shellnew_template(".xlsx") {
                Some(tpl) => {
                    fs::copy(&tpl, &p).map_err(|e| e.to_string())?;
                }
                None => {
                    let bytes = minimal_xlsx();
                    fs::write(&p, bytes).map_err(|e| e.to_string())?;
                }
            }
            p
        }
        _ => return Err(format!("不支持的新建类型：{kind}")),
    };
    Ok(path.to_string_lossy().to_string())
}

/// 从注册表找系统「新建」模板（HKCR\.ext → ProgID → ShellNew\FileName），文件必须存在且非空
fn shellnew_template(ext: &str) -> Option<PathBuf> {
    use winreg::enums::HKEY_CLASSES_ROOT;
    use winreg::RegKey;
    let hkcr = RegKey::predef(HKEY_CLASSES_ROOT);
    let ext_key = hkcr.open_subkey(ext.trim_start_matches('.')).ok()?;
    let prog_id: String = ext_key.get_value("").ok()?;
    let sn = hkcr.open_subkey(format!(r"{}\ShellNew", prog_id)).ok()?;
    let file: String = sn.get_value("FileName").ok()?;
    let p = PathBuf::from(file.replace("\\\\", "\\"));
    let ok = fs::metadata(&p).map(|m| m.len() > 0).unwrap_or(false);
    if ok {
        Some(p)
    } else {
        None
    }
}

/// 真正改磁盘文件名（只改文件名主体，保留扩展名）；用于面板里刚新建的项目
pub fn rename_path(old: &str, new_stem: &str) -> Result<String, String> {
    let name = new_stem.trim();
    if name.is_empty() {
        return Err("名字不能为空".into());
    }
    if name
        .chars()
        .any(|c| matches!(c, '\\' | '/' | ':' | '*' | '?' | '"' | '<' | '>' | '|'))
    {
        return Err("名字里有非法字符".into());
    }
    let p = PathBuf::from(old);
    let parent = p.parent().ok_or("路径无效")?;
    let ext = p.extension().and_then(|e| e.to_str()).unwrap_or("");
    let mut np = parent.join(name);
    if !ext.is_empty() && Path::new(name).extension().is_none() {
        np.set_extension(ext);
    }
    if np == p {
        return Ok(old.to_string());
    }
    if np.exists() {
        return Err("已有同名项目".into());
    }
    fs::rename(&p, &np).map_err(|e| e.to_string())?;
    Ok(np.to_string_lossy().to_string())
}

/// 在资源管理器里定位并选中
pub fn reveal(path: &str) -> Result<(), String> {
    let arg = if Path::new(path).is_dir() {
        path.to_string()
    } else {
        format!("/select,\"{}\"", path)
    };
    std::process::Command::new("explorer.exe")
        .arg(arg)
        .spawn()
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// 删除到回收站（可恢复）
pub fn recycle(path: &str) -> Result<(), String> {
    use windows::core::PCWSTR;
    use windows::Win32::UI::Shell::{
        SHFileOperationW, SHFILEOPSTRUCTW, FOF_ALLOWUNDO, FOF_NOERRORUI, FOF_NOCONFIRMATION,
        FOF_SILENT, FO_DELETE,
    };
    if !Path::new(path).exists() {
        return Err("文件不存在".into());
    }
    let mut w: Vec<u16> = path.encode_utf16().collect();
    w.push(0);
    w.push(0); // pFrom 以双 0 结尾
    let mut op = SHFILEOPSTRUCTW::default();
    op.wFunc = FO_DELETE;
    op.pFrom = PCWSTR(w.as_ptr());
    op.fFlags = (FOF_ALLOWUNDO.0 | FOF_NOCONFIRMATION.0 | FOF_NOERRORUI.0 | FOF_SILENT.0) as u16;
    let rc = unsafe { SHFileOperationW(&mut op) };
    if rc != 0 {
        return Err(format!("删除失败（code {rc}）"));
    }
    Ok(())
}

// ---------------- 最小 ZIP（STORE） ----------------
fn crc32(data: &[u8]) -> u32 {
    let mut h = crc32fast::Hasher::new();
    h.update(data);
    h.finalize()
}

fn zip_store(entries: &[(&str, &[u8])]) -> Vec<u8> {
    let mut out: Vec<u8> = Vec::new();
    let mut central: Vec<u8> = Vec::new();
    let dos_time: u16 = 0;
    let dos_date: u16 = ((2026 - 1980) << 9) | (1 << 5) | 1;
    for (name, data) in entries {
        let name_b = name.as_bytes();
        let crc = crc32(data);
        let offset = out.len() as u32;
        // local file header
        out.extend_from_slice(&0x04034b50u32.to_le_bytes());
        out.extend_from_slice(&20u16.to_le_bytes()); // version needed
        out.extend_from_slice(&0u16.to_le_bytes()); // flags
        out.extend_from_slice(&0u16.to_le_bytes()); // method: store
        out.extend_from_slice(&dos_time.to_le_bytes());
        out.extend_from_slice(&dos_date.to_le_bytes());
        out.extend_from_slice(&crc.to_le_bytes());
        out.extend_from_slice(&(data.len() as u32).to_le_bytes());
        out.extend_from_slice(&(data.len() as u32).to_le_bytes());
        out.extend_from_slice(&(name_b.len() as u16).to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(name_b);
        out.extend_from_slice(data);
        // central directory entry
        central.extend_from_slice(&0x02014b50u32.to_le_bytes());
        central.extend_from_slice(&20u16.to_le_bytes()); // version made by
        central.extend_from_slice(&20u16.to_le_bytes()); // version needed
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&dos_time.to_le_bytes());
        central.extend_from_slice(&dos_date.to_le_bytes());
        central.extend_from_slice(&crc.to_le_bytes());
        central.extend_from_slice(&(data.len() as u32).to_le_bytes());
        central.extend_from_slice(&(data.len() as u32).to_le_bytes());
        central.extend_from_slice(&(name_b.len() as u16).to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes()); // extra
        central.extend_from_slice(&0u16.to_le_bytes()); // comment
        central.extend_from_slice(&0u16.to_le_bytes()); // disk start
        central.extend_from_slice(&0u16.to_le_bytes()); // internal attr
        central.extend_from_slice(&0u32.to_le_bytes()); // external attr
        central.extend_from_slice(&offset.to_le_bytes());
        central.extend_from_slice(name_b);
    }
    let cd_offset = out.len() as u32;
    let cd_size = central.len() as u32;
    out.extend_from_slice(&central);
    out.extend_from_slice(&0x06054b50u32.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
    out.extend_from_slice(&(entries.len() as u16).to_le_bytes());
    out.extend_from_slice(&cd_size.to_le_bytes());
    out.extend_from_slice(&cd_offset.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out
}

fn minimal_docx() -> Vec<u8> {
    let ct = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>"#;
    let rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>"#;
    let doc = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p/></w:body></w:document>"#;
    zip_store(&[
        ("[Content_Types].xml", ct.as_bytes()),
        ("_rels/.rels", rels.as_bytes()),
        ("word/document.xml", doc.as_bytes()),
    ])
}

fn minimal_xlsx() -> Vec<u8> {
    let ct = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>"#;
    let rels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>"#;
    let wb = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>"#;
    let wbrels = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>"#;
    let sheet = r#"<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData/></worksheet>"#;
    zip_store(&[
        ("[Content_Types].xml", ct.as_bytes()),
        ("_rels/.rels", rels.as_bytes()),
        ("xl/workbook.xml", wb.as_bytes()),
        ("xl/_rels/workbook.xml.rels", wbrels.as_bytes()),
        ("xl/worksheets/sheet1.xml", sheet.as_bytes()),
    ])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zip_is_wellformed() {
        let z = minimal_docx();
        assert_eq!(&z[0..4], &[0x50, 0x4b, 0x03, 0x04]);
        // 末尾能找到 EOCD 签名
        let sig = [0x50u8, 0x4b, 0x05, 0x06];
        assert!(z.windows(4).any(|w| w == sig));
        let x = minimal_xlsx();
        assert!(x.len() > 400);
    }

    #[test]
    fn template_lookup_does_not_panic() {
        let _ = shellnew_template(".docx");
        let _ = shellnew_template(".nonexistent_ext");
    }
}
