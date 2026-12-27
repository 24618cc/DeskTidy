import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { DesktopItem } from "./types";

const win = getCurrentWindow();

type SortKey = "freq" | "az" | "za" | "recent";
type Material = "none" | "blur" | "acrylic" | "mica";
type Theme = "dark" | "light" | "system";

const SORTS: { key: SortKey; label: string; title: string }[] = [
  { key: "freq", label: "频率", title: "按打开次数：多 → 少" },
  { key: "az", label: "A-Z", title: "按字母正序" },
  { key: "za", label: "Z-A", title: "按字母倒序" },
  { key: "recent", label: "最近", title: "本次运行后打开过的：最近在前" },
];

const MATERIALS: { key: Material; label: string }[] = [
  { key: "mica", label: "云母 Mica" },
  { key: "acrylic", label: "亚克力 Acrylic" },
  { key: "blur", label: "模糊 Blur" },
  { key: "none", label: "无（纯色）" },
];

const THEMES: { key: Theme; label: string }[] = [
  { key: "dark", label: "深色" },
  { key: "light", label: "浅色" },
  { key: "system", label: "跟随系统" },
];

// ---- 本地持久化（WebView 的 localStorage）----
function load<T extends string>(key: string, fallback: T): T {
  const v = localStorage.getItem(key);
  return (v as T) ?? fallback;
}
function loadAliases(): Record<string, string> {
  try {
    return JSON.parse(localStorage.getItem("dt.aliases") || "{}");
  } catch {
    return {};
  }
}

/** 把键盘事件转成 "Ctrl+Alt+D" 这类组合键字符串；不支持的键返回 null */
function accelFromEvent(e: KeyboardEvent): string | null {
  const mods: string[] = [];
  if (e.ctrlKey) mods.push("Ctrl");
  if (e.altKey) mods.push("Alt");
  if (e.shiftKey) mods.push("Shift");
  if (e.metaKey) mods.push("Win");
  const k = e.key;
  if (["Control", "Alt", "Shift", "Meta"].includes(k)) return "";
  let name = "";
  if (k.length === 1) {
    if (/[a-z0-9]/i.test(k)) name = k.toUpperCase();
    else name = k; // 符号键
  } else if (/^F([1-9]|1\d|2[0-4])$/.test(k)) {
    name = k;
  } else if (k === " ") {
    name = "Space";
  } else if (["Tab", "Insert", "Delete", "Home", "End", "PageUp", "PageDown", "ArrowUp", "ArrowDown", "ArrowLeft", "ArrowRight"].includes(k)) {
    name = k === "ArrowUp" ? "Up" : k === "ArrowDown" ? "Down" : k === "ArrowLeft" ? "Left" : k === "ArrowRight" ? "Right" : k;
  } else {
    return null;
  }
  return [...mods, name].join("+");
}

export default function App() {
  const [items, setItems] = useState<DesktopItem[]>([]);
  const [iconsVisible, setIconsVisible] = useState(true);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [sort, setSort] = useState<SortKey>("freq");
  const [appName, setAppName] = useState<string>(() => load<string>("dt.name", "DeskTidy"));
  const [material, setMaterial] = useState<Material>(() => load<Material>("dt.material", "acrylic"));
  const [theme, setTheme] = useState<Theme>(() => load<Theme>("dt.theme", "dark"));
  const [systemDark, setSystemDark] = useState(
    () => window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? true
  );
  const [aliases, setAliases] = useState<Record<string, string>>(loadAliases);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const [editValue, setEditValue] = useState("");
  const [pinned, setPinned] = useState(false);
  const [hotkey, setHotkey] = useState<string | null>(null);
  const [hotkeyActive, setHotkeyActive] = useState(false);
  const [recording, setRecording] = useState(false);
  const [hotkeyMsg, setHotkeyMsg] = useState<string | null>(null);
  // 本次运行以来打开过的项：path → 时间戳
  const [sessionOpened, setSessionOpened] = useState<Record<string, number>>({});
  const itemsRef = useRef<DesktopItem[]>([]);
  const refreshTimer = useRef<number | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);

  itemsRef.current = items;
  const dark = theme === "system" ? systemDark : theme === "dark";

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
    invoke<[string | null, boolean]>("get_hotkey")
      .then(([accel, active]) => {
        setHotkey(accel);
        setHotkeyActive(active);
      })
      .catch(() => {});

    const un1 = listen("usage-changed", () => {
      if (refreshTimer.current) window.clearTimeout(refreshTimer.current);
      refreshTimer.current = window.setTimeout(() => refresh(), 800);
    });
    const un2 = listen("icons-changed", () => {
      invoke<boolean>("desktop_icons_visible").then(setIconsVisible).catch(() => {});
    });
    // 后台监听发现外部启动：命中的项目计入「最近」
    const un3 = listen<string>("launched", (ev) => {
      const exe = String(ev.payload || "").toLowerCase();
      const hits = itemsRef.current.filter((it) => (it.target || "").toLowerCase() === exe);
      if (hits.length === 0) return;
      const ts = Date.now();
      setSessionOpened((prev) => {
        const next = { ...prev };
        for (const h of hits) next[h.path] = ts;
        return next;
      });
    });
    // 拖动/缩放窗口期间临时铺不透明底，避免浅色材质露出壁纸
    let resizeTimer: number | undefined;
    const un4 = win.onResized(() => {
      document.documentElement.classList.add("resizing");
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        document.documentElement.classList.remove("resizing");
      }, 220);
    });
    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    const onScheme = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq?.addEventListener("change", onScheme);
    return () => {
      mq?.removeEventListener("change", onScheme);
      un1.then((f) => f());
      un2.then((f) => f());
      un3.then((f) => f());
      un4.then((f) => f());
    };
  }, [refresh]);

  useEffect(() => {
    document.title = appName || "DeskTidy";
    localStorage.setItem("dt.name", appName);
  }, [appName]);

  useEffect(() => {
    localStorage.setItem("dt.theme", theme);
    localStorage.setItem("dt.material", material);
    invoke("set_appearance", { material, dark }).catch(() => {});
  }, [material, theme, dark]);

  useEffect(() => {
    localStorage.setItem("dt.aliases", JSON.stringify(aliases));
  }, [aliases]);

  // 快捷键录制
  useEffect(() => {
    if (!recording) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      if (e.key === "Escape") {
        setRecording(false);
        setHotkeyMsg(null);
        return;
      }
      const accel = accelFromEvent(e);
      if (accel === "") return; // 只按了修饰键
      if (accel === null) {
        setHotkeyMsg("这个键不支持，换一个");
        return;
      }
      if (!/[+]/.test(accel) && !/^F\d+$/.test(accel)) {
        setHotkeyMsg("单按普通键容易误触，请加 Ctrl / Alt / Shift");
        return;
      }
      setRecording(false);
      setHotkeyMsg(null);
      invoke<boolean>("set_hotkey", { accel })
        .then((ok) => {
          if (ok) {
            setHotkey(accel);
            setHotkeyActive(true);
            setHotkeyMsg(`已设为 ${accel}`);
          } else {
            setHotkey(null);
            setHotkeyActive(false);
            setHotkeyMsg(`${accel} 注册失败，可能被其他软件占用`);
          }
        })
        .catch((err) => setHotkeyMsg(String(err)));
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [recording]);

  // Esc：改名中 / 录制中不处理；设置打开 → 关闭；有搜索词 → 清空；否则收起
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (editing || recording) return;
      if (settingsOpen) {
        setSettingsOpen(false);
        return;
      }
      if (query) {
        setQuery("");
        inputRef.current?.focus();
      } else {
        win.hide().catch(() => {});
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [query, editing, settingsOpen, recording]);

  const displayName = useCallback(
    (it: DesktopItem) => aliases[it.path] || it.name,
    [aliases]
  );

  /** 「最近」里可见的项：本次运行后打开过的 */
  const recentCount = Object.keys(sessionOpened).filter((p) =>
    items.some((it) => it.path === p)
  ).length;

  const shown = useMemo(() => {
    const q = query.trim().toLowerCase();
    let base = items;
    if (sort === "recent") {
      base = base.filter((it) => sessionOpened[it.path]);
    }
    const filtered = q
      ? base.filter((it) => {
          if (displayName(it).toLowerCase().includes(q)) return true;
          if (it.name.toLowerCase().includes(q)) return true;
          if (it.kind === "shortcut") {
            const t = (it.target ?? "").toLowerCase();
            const file = t.split(/[\\/]/).pop() ?? "";
            if (file.includes(q)) return true;
          }
          return false;
        })
      : base;

    const sorted = [...filtered];
    const byName = (a: DesktopItem, b: DesktopItem) =>
      displayName(a).localeCompare(displayName(b), "zh-CN");
    if (sort === "freq") {
      sorted.sort((a, b) => b.count - a.count || byName(a, b));
    } else if (sort === "az") {
      sorted.sort(byName);
    } else if (sort === "za") {
      sorted.sort((a, b) => byName(b, a));
    } else {
      sorted.sort((a, b) => (sessionOpened[b.path] || 0) - (sessionOpened[a.path] || 0) || byName(a, b));
    }
    return sorted;
  }, [items, query, sort, displayName, sessionOpened]);

  async function openItem(item: DesktopItem) {
    try {
      await invoke("open_item", { path: item.path });
      const ts = Date.now();
      setSessionOpened((prev) => ({ ...prev, [item.path]: ts }));
      setItems((prev) =>
        prev.map((it) =>
          it.path === item.path ? { ...it, count: it.count + 1, last: ts } : it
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

  // 右键重命名：空名 = 恢复原名
  function startRename(it: DesktopItem) {
    setEditing(it.path);
    setEditValue(displayName(it));
  }

  function commitRename() {
    if (!editing) return;
    const value = editValue.trim();
    setAliases((prev) => {
      const next = { ...prev };
      const item = items.find((it) => it.path === editing);
      if (!value || (item && value === item.name)) {
        delete next[editing];
      } else {
        next[editing] = value;
      }
      return next;
    });
    setEditing(null);
  }

  async function toggleIcons() {
    const next = await invoke<boolean>("set_desktop_icons_visible", {
      visible: iconsVisible,
    });
    setIconsVisible(next);
  }

  async function togglePin() {
    const next = !pinned;
    setPinned(next);
    await invoke("set_pinned", { pinned: next }).catch(() => {});
  }

  async function clearHotkey() {
    await invoke<boolean>("set_hotkey", { accel: null }).catch(() => {});
    setHotkey(null);
    setHotkeyActive(false);
    setHotkeyMsg("已清除快捷键");
  }

  function onHeaderMouseDown(e: React.MouseEvent) {
    if ((e.target as HTMLElement).closest("button")) return;
    if (e.button === 0) win.startDragging().catch(() => {});
  }

  if (error) {
    return (
      <div className={`panel ${dark ? "theme-dark" : "theme-light"} mat-${material}`}>
        <div className="body">
          <div className="error">出错了：{error}</div>
        </div>
      </div>
    );
  }

  return (
    <div className={`panel ${dark ? "theme-dark" : "theme-light"} mat-${material}`}>
      <header className="head" onMouseDown={onHeaderMouseDown}>
        <div className="title">
          <span className="dot" />
          <span className="app-name">{appName || "DeskTidy"}</span>
          {!settingsOpen && <span className="hint">拖动 · 打字即搜</span>}
        </div>
        <div className="tools">
          <button
            title={pinned ? "取消置顶" : "钉在顶层"}
            className={pinned ? "pin active" : "pin"}
            onClick={togglePin}
          >
            📌
          </button>
          <button
            title={settingsOpen ? "返回面板" : "设置"}
            className={settingsOpen ? "active" : ""}
            onClick={() => setSettingsOpen((v) => !v)}
          >
            ⚙
          </button>
          <button title="刷新桌面列表" onClick={refresh}>⟳</button>
          <button title="收起到托盘（Esc）" onClick={() => win.hide()}>—</button>
        </div>
      </header>

      {settingsOpen ? (
        <div className="settings">
          <label className="set-row">
            <span className="set-label">面板名称</span>
            <input
              className="set-input"
              value={appName}
              maxLength={20}
              placeholder="DeskTidy"
              onChange={(e) => setAppName(e.target.value)}
            />
          </label>

          <div className="set-row">
            <span className="set-label">材质</span>
            <div className="set-pills">
              {MATERIALS.map((m) => (
                <button
                  key={m.key}
                  className={material === m.key ? "sort on" : "sort"}
                  onClick={() => setMaterial(m.key)}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>

          <div className="set-row">
            <span className="set-label">颜色主题</span>
            <div className="set-pills">
              {THEMES.map((t) => (
                <button
                  key={t.key}
                  className={theme === t.key ? "sort on" : "sort"}
                  onClick={() => setTheme(t.key)}
                >
                  {t.label}
                </button>
              ))}
            </div>
          </div>

          <div className="set-row">
            <span className="set-label">桌面</span>
            <label className="switch-row">
              <input
                type="checkbox"
                className="switch-input"
                checked={!iconsVisible}
                onChange={toggleIcons}
              />
              <span className="switch" aria-hidden="true" />
              <span className="switch-text">隐藏桌面图标</span>
            </label>
          </div>

          <div className="set-row">
            <span className="set-label">唤出 / 隐藏面板的全局快捷键</span>
            <div className="hotkey-row">
              <span className="hotkey-value">
                {recording ? "请按下组合键…（Esc 取消）" : hotkey ? hotkey : "未设置"}
              </span>
              <button
                className={recording ? "sort on" : "sort"}
                onClick={() => {
                  setHotkeyMsg(null);
                  setRecording(true);
                }}
              >
                录制
              </button>
              {hotkey && (
                <button className="sort" onClick={clearHotkey}>
                  清除
                </button>
              )}
            </div>
            {hotkey && !hotkeyActive && !recording && (
              <span className="set-warn">上次注册失败：可能被占用，换一个组合</span>
            )}
            {hotkeyMsg && <span className="set-tip">{hotkeyMsg}</span>}
          </div>

          <p className="set-tip">
            右键点面板里的图标可改它的显示名（也参与搜索）；清空名字即恢复原名。
          </p>
        </div>
      ) : (
        <>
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
              {sort === "recent"
                ? `${shown.length} / ${recentCount} 个本次打开`
                : query.trim()
                ? `${shown.length} / ${items.length}`
                : `${items.length} 项`}
            </span>
          </div>

          <div className="body">
            {loading ? (
              <div className="empty">正在读取桌面…</div>
            ) : items.length === 0 ? (
              <div className="empty">桌面上没有项目</div>
            ) : sort === "recent" && recentCount === 0 ? (
              <div className="empty">本次运行还没打开过任何程序</div>
            ) : shown.length === 0 ? (
              <div className="empty">
                {query.trim() ? `没找到和「${query.trim()}」匹配的项目` : "暂无内容"}
              </div>
            ) : (
              <ul className="grid">
                {shown.map((it) => (
                  <li key={it.path}>
                    {editing === it.path ? (
                      <div className="tile editing">
                        <span className="ico">
                          {it.icon ? (
                            <img src={it.icon} alt="" draggable={false} />
                          ) : (
                            <span className="fallback">{it.kind === "folder" ? "📁" : it.kind === "shortcut" ? "🔗" : "📄"}</span>
                          )}
                        </span>
                        <input
                          className="rename-input"
                          autoFocus
                          value={editValue}
                          onChange={(e) => setEditValue(e.target.value)}
                          onBlur={commitRename}
                          onKeyDown={(e) => {
                            e.stopPropagation();
                            if (e.key === "Enter") {
                              e.currentTarget.blur();
                            } else if (e.key === "Escape") {
                              setEditing(null);
                            }
                          }}
                          placeholder={it.name}
                        />
                      </div>
                    ) : (
                      <button
                        className="tile"
                        onClick={() => openItem(it)}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          startRename(it);
                        }}
                        title={
                          (aliases[it.path] ? `原名：${it.name}\n` : "") +
                          (it.target ? `${it.path}\n→ ${it.target}` : it.path) +
                          "\n右键重命名"
                        }
                      >
                        <span className="ico">
                          {it.icon ? (
                            <img src={it.icon} alt="" draggable={false} />
                          ) : (
                            <span className="fallback">{it.kind === "folder" ? "📁" : it.kind === "shortcut" ? "🔗" : "📄"}</span>
                          )}
                        </span>
                        <span className="name">{displayName(it)}</span>
                        {sort === "freq" && it.count > 0 && <span className="badge">{it.count}</span>}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}
    </div>
  );
}
