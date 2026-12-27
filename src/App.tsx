import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import type { ScanResult } from "./types";

function human(bytes: number) {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let i = 0;
  let n = bytes;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return n.toFixed(i === 0 ? 0 : 1) + " " + units[i];
}

export default function App() {
  const [scan, setScan] = useState<ScanResult | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function pickAndScan() {
    setError(null);
    try {
      const dir = await open({ directory: true, multiple: false, title: "选择要整理（体检）的文件夹" });
      if (!dir || Array.isArray(dir)) return;
      setBusy(true);
      const res = await invoke<ScanResult>("scan_dir", { path: dir });
      setScan(res);
    } catch (e) {
      setError(String(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="app">
      <header className="head">
        <h1>DeskTidy</h1>
        <p className="sub">先看清楚，再动手 —— 原型 v0.1（只读体检，不做任何改动）</p>
      </header>

      <button className="primary" onClick={pickAndScan} disabled={busy}>
        {busy ? "扫描中…" : "选择一个文件夹开始体检"}
      </button>

      {error && <div className="error">出错了：{error}</div>}

      {scan && (
        <section className="result">
          <div className="cards">
            <Card label="文件" value={scan.totalFiles.toLocaleString()} />
            <Card label="文件夹" value={scan.totalDirs.toLocaleString()} />
            <Card label="总大小" value={human(scan.totalBytes)} />
            <Card label="耗时" value={scan.elapsedMs + " ms"} />
          </div>

          <h2>按类型分布</h2>
          <ul className="bars">
            {scan.categories.map((c) => {
              const pct = scan.totalBytes ? (c.bytes / scan.totalBytes) * 100 : 0;
              return (
                <li key={c.category}>
                  <span className="bar-label">{c.category}</span>
                  <span className="bar-track"><span className="bar-fill" style={{ width: pct.toFixed(1) + "%" }} /></span>
                  <span className="bar-val">{c.count} 个 · {human(c.bytes)}</span>
                </li>
              );
            })}
          </ul>

          <h2>最占地方的条目（Top 10）</h2>
          <table className="tbl">
            <tbody>
              {scan.topEntries.map((e) => (
                <tr key={e.path}>
                  <td className="name">{e.isDir ? "📁 " : "📄 "}{e.name}</td>
                  <td className="size">{human(e.bytes)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </section>
      )}
    </main>
  );
}

function Card({ label, value }: { label: string; value: string }) {
  return (
    <div className="card">
      <div className="card-val">{value}</div>
      <div className="card-label">{label}</div>
    </div>
  );
}
