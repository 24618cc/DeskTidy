import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { DesktopItem } from "./types";

const win = getCurrentWindow();

export default function App() {
  const [items, setItems] = useState<DesktopItem[]>([]);
  const [iconsVisible, setIconsVisible] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const refreshTimer = useRef<number | null>(null);

  const refresh = useCallback(async () => {
    try {
      const list = await invoke<DesktopItem[]>("list_items");
      setItems(list);
      setError(null);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, []);

  // 首次加载 + 订阅后台事件
  useEffect(() => {
    refresh();
    invoke<boolean>("desktop_icons_visible").then(setIconsVisible).catch(() => {});
    const un1 = listen("usage-changed", () => {
      // 后台进程启动后刷新频率排序（防抖 800ms）
      if (refreshTimer.current) window.clearTimeout(refreshTimer.current);
      refreshTimer.current = window.setTimeout(() => refresh(), 800);
    });
    const un2 = listen("icons-changed", () => {
      invoke<boolean>("desktop_icons_visible").then(setIconsVisible).catch(() => {});
    });
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") win.hide().catch(() => {});
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      un1.then((f) => f());
      un2.then((f) => f());
    };
  }, [refresh]);

  async function openItem(item: DesktopItem) {
    try {
      await invoke("open_item", { path: item.path });
      // 本地立刻 +1 并重排，后台稍后再校准
      setItems((prev) =>
        [...prev]
          .map((it) =>
            it.path === item.path
              ? { ...it, count: it.count + 1, last: Date.now() }
              : it
          )
          .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
      );
    } catch (e) {
      setError(String(e));
    }
  }

  async function toggleIcons() {
    const next = await invoke<boolean>("set_desktop_icons_visible", {
      visible: !iconsVisible,
    });
    setIconsVisible(next);
  }

  function onHeaderMouseDown(e: React.MouseEvent) {
    if ((e.target as HTMLElement).closest("button")) return;
    if (e.button === 0) win.startDragging().catch(() => {});
  }

  if (error) {
    return (
      <div className="panel">
        <div className="body">
          <div className="error">出错了：{error}</div>
        </div>
      </div>
    );
  }

  return (
    <div className="panel">
      <header className="head" onMouseDown={onHeaderMouseDown}>
        <div className="title">
          <span className="dot" />
          DeskTidy
          <span className="hint">拖动 · 按打开频率排序</span>
        </div>
        <div className="tools">
          <button title="刷新桌面列表" onClick={refresh}>⟳</button>
          <button title="收起到托盘（Esc）" onClick={() => win.hide()}>—</button>
        </div>
      </header>

      <div className="bar">
        <button
          className={iconsVisible ? "toggle" : "toggle on"}
          onClick={toggleIcons}
          title={iconsVisible ? "隐藏桌面上的所有图标" : "恢复显示桌面图标"}
        >
          {iconsVisible ? "隐藏桌面图标" : "恢复桌面图标"}
        </button>
        <span className="count">{items.length} 项</span>
      </div>

      <div className="body">
        {loading ? (
          <div className="empty">正在读取桌面…</div>
        ) : items.length === 0 ? (
          <div className="empty">桌面上没有项目</div>
        ) : (
          <ul className="grid">
            {items.map((it) => (
              <li key={it.path}>
                <button
                  className="tile"
                  onClick={() => openItem(it)}
                  title={it.target ? `${it.path}\n→ ${it.target}` : it.path}
                >
                  <span className="ico">
                    {it.icon ? (
                      <img src={it.icon} alt="" draggable={false} />
                    ) : (
                      <span className="fallback">{it.kind === "folder" ? "📁" : it.kind === "shortcut" ? "🔗" : "📄"}</span>
                    )}
                  </span>
                  <span className="name">{it.name}</span>
                  {it.count > 0 && <span className="badge">{it.count}</span>}
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
