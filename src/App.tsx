import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { DesktopItem } from "./types";

const win = getCurrentWindow();

type SortKey = "freq" | "az" | "za" | "recent";

const SORTS: { key: SortKey; label: string; title: string }[] = [
  { key: "freq", label: "频率", title: "按打开次数：多 → 少" },
  { key: "az", label: "A-Z", title: "按字母正序" },
  { key: "za", label: "Z-A", title: "按字母倒序" },
  { key: "recent", label: "最近", title: "按最近一次打开时间" },
];

export default function App() {
  const [items, setItems] = useState<DesktopItem[]>([]);
  const [iconsVisible, setIconsVisible] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SortKey>("freq");
  const refreshTimer = useRef<number | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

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
    return () => {
      un1.then((f) => f());
      un2.then((f) => f());
    };
  }, [refresh]);

  // 输入框即输即搜；Esc 先清空搜索，再按一次才收起
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (query) {
        setQuery("");
        inputRef.current?.focus();
      } else {
        win.hide().catch(() => {});
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [query]);

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    const filtered = q
      ? items.filter((it) => {
          if (it.name.toLowerCase().includes(q)) return true;
          if (it.kind === "shortcut") {
            // 也可用快捷方式目标 exe 的文件名搜
            const t = (it.target ?? "").toLowerCase();
            const file = t.split(/[\\/]/).pop() ?? "";
            if (file.includes(q)) return true;
          }
          return false;
        })
      : items;

    const sorted = [...filtered];
    if (sort === "freq") {
      sorted.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, "zh-CN"));
    } else if (sort === "az") {
      sorted.sort((a, b) => a.name.localeCompare(b.name, "zh-CN"));
    } else if (sort === "za") {
      sorted.sort((a, b) => b.name.localeCompare(a.name, "zh-CN"));
    } else {
      sorted.sort((a, b) => b.last - a.last || b.count - a.count || a.name.localeCompare(b.name, "zh-CN"));
    }
    return sorted;
  }, [items, query, sort]);

  async function openItem(item: DesktopItem) {
    try {
      await invoke("open_item", { path: item.path });
      // 本地立刻 +1，列表排序由 shown 的 useMemo 自动重排
      setItems((prev) =>
        prev.map((it) =>
          it.path === item.path ? { ...it, count: it.count + 1, last: Date.now() } : it
        )
      );
    } catch (e) {
      setError(String(e));
    }
  }

  function onSearchKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Enter" && shown.length > 0) {
      e.preventDefault();
      openItem(shown[0]);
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
          <span className="hint">拖动 · 打字即搜</span>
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
      </div>

      <div className="search">
        <span className="search-ico">⌕</span>
        <input
          ref={inputRef}
          className="search-input"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={onSearchKeyDown}
          placeholder="打字即搜，回车打开第一个"
          spellCheck={false}
          autoFocus
        />
        {query && (
          <button
            className="search-clear"
            title="清空搜索（Esc）"
            onClick={() => {
              setQuery("");
              inputRef.current?.focus();
            }}
          >
            ×
          </button>
        )}
      </div>

      <div className="sorts">
        {SORTS.map((s) => (
          <button
            key={s.key}
            className={sort === s.key ? "sort on" : "sort"}
            title={s.title}
            onClick={() => setSort(s.key)}
          >
            {s.label}
          </button>
        ))}
        <span className="count">
          {query.trim() ? `${shown.length} / ${items.length}` : `${items.length} 项`}
        </span>
      </div>

      <div className="body">
        {loading ? (
          <div className="empty">正在读取桌面…</div>
        ) : items.length === 0 ? (
          <div className="empty">桌面上没有项目</div>
        ) : shown.length === 0 ? (
          <div className="empty">没找到和「{query.trim()}」匹配的项目</div>
        ) : (
          <ul className="grid">
            {shown.map((it) => (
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
