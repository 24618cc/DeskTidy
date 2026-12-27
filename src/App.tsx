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

const GUIDE: { title: string; body: string }[] = [
  { title: "你的桌面收纳面板", body: "桌面上的快捷方式、文件、文件夹都会以图标网格出现在这里。拖标题栏可以移动面板。" },
  { title: "单击打开 · 自动记次数", body: "单击图标即打开，面板会自动统计每个程序被打开的次数。切到「频率」排序即可按常用程度排列；鼠标悬停能看到已打开多少次。" },
  { title: "右键菜单", body: "右键图标：重命名（也可以鼠标悬停后按 F2）、打开所在位置、删除到回收站。右键空白处：新建文件夹、文本文档、Word 文档、Excel 表格。" },
  { title: "置顶与设置", body: "右上角 📌 可以把面板钉在最上层；⚙ 设置里能改名称、材质、颜色主题、任务栏显示、隐藏桌面图标、全局快捷键。这个指引以后可在设置里重新查看。" },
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

/** 把键盘事件转成 "Ctrl+Alt+D" 这类组合键字符串；不支持的键返回 null，只按修饰键返回空串 */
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
    name = /[a-z0-9]/i.test(k) ? k.toUpperCase() : k;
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
  const [showBadge, setShowBadge] = useState(() => load<string>("dt.badge", "0") === "1");
  const [taskbar, setTaskbar] = useState(() => load<string>("dt.taskbar", "0") === "1");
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
  const [sessionOpened, setSessionOpened] = useState<Record<string, number>>({});
  const [hoverPath, setHoverPath] = useState<string | null>(null);
  const [ctxMenu, setCtxMenu] = useState<{ x: number; y: number; item: DesktopItem | null } | null>(null);
  const [pendingDelete, setPendingDelete] = useState<DesktopItem | null>(null);
  const [guide, setGuide] = useState<number | null>(null);
  const [osBuild, setOsBuild] = useState<number | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const itemsRef = useRef<DesktopItem[]>([]);
  const refreshTimer = useRef<number | null>(null);
  const toastTimer = useRef<number | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const freshRef = useRef<Set<string>>(new Set()); // 刚新建的文件，改名 = 真改磁盘名
  const cancelRef = useRef(false);
  const committingRef = useRef(false);

  itemsRef.current = items;
  const dark = theme === "system" ? systemDark : theme === "dark";
  const micaOk = osBuild === null || osBuild >= 22000;

  const showToast = useCallback((msg: string) => {
    setToast(msg);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2600);
  }, []);

  const refresh = useCallback(async (): Promise<DesktopItem[]> => {
    try {
      const list = await invoke<DesktopItem[]>("list_items");
      setItems(list);
      setError(null);
      return list;
    } catch (e) {
      setError(String(e));
      return [];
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
    invoke<number>("get_os_build").then(setOsBuild).catch(() => {});
    if (!localStorage.getItem("dt.guideDone")) setGuide(0);

    const un1 = listen("usage-changed", () => {
      if (refreshTimer.current) window.clearTimeout(refreshTimer.current);
      refreshTimer.current = window.setTimeout(() => refresh(), 800);
    });
    const un2 = listen("icons-changed", () => {
      invoke<boolean>("desktop_icons_visible").then(setIconsVisible).catch(() => {});
    });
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
    // 拖动/缩放期间临时铺不透明底，避免半透明材质闪出壁纸
    let resizeTimer: number | undefined;
    const opaqueFor = (ms: number) => {
      document.documentElement.classList.add("opaque");
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => document.documentElement.classList.remove("opaque"), ms);
    };
    const un4 = win.onResized(() => opaqueFor(240));
    const un5 = win.onMoved(() => opaqueFor(240));
    const onMouseUp = () => opaqueFor(200);
    window.addEventListener("mouseup", onMouseUp);
    const mq = window.matchMedia?.("(prefers-color-scheme: dark)");
    const onScheme = (e: MediaQueryListEvent) => setSystemDark(e.matches);
    mq?.addEventListener("change", onScheme);
    return () => {
      mq?.removeEventListener("change", onScheme);
      window.removeEventListener("mouseup", onMouseUp);
      un1.then((f) => f());
      un2.then((f) => f());
      un3.then((f) => f());
      un4.then((f) => f());
      un5.then((f) => f());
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

  useEffect(() => {
    localStorage.setItem("dt.badge", showBadge ? "1" : "0");
  }, [showBadge]);

  useEffect(() => {
    localStorage.setItem("dt.taskbar", taskbar ? "1" : "0");
    invoke("set_taskbar", { show: taskbar }).catch(() => {});
  }, [taskbar]);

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
      if (accel === "") return;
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

  // Esc / F2
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (editing || recording || guide !== null || pendingDelete) return;
        if (ctxMenu) {
          setCtxMenu(null);
          return;
        }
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
      }
      if (e.key === "F2" && !editing && hoverPath) {
        const it = itemsRef.current.find((x) => x.path === hoverPath);
        if (it) {
          e.preventDefault();
          startRename(it);
        }
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [query, editing, settingsOpen, recording, ctxMenu, hoverPath, guide, pendingDelete]);

  const displayName = useCallback(
    (it: DesktopItem) => aliases[it.path] || it.name,
    [aliases]
  );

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
    if (e.key === "Enter") {
      e.preventDefault();
      e.currentTarget.blur(); // 回车 = 确认搜索
    }
  }

  // 重命名：普通项目 = 改面板显示名；刚新建的项目 = 真改磁盘名
  function startRename(it: DesktopItem) {
    setCtxMenu(null);
    cancelRef.current = false;
    setEditing(it.path);
    setEditValue(displayName(it));
  }

  async function commitRename() {
    if (!editing || committingRef.current) return;
    if (cancelRef.current) {
      cancelRef.current = false;
      setEditing(null);
      return;
    }
    committingRef.current = true;
    const path = editing;
    const value = editValue.trim();
    setEditing(null);
    try {
      if (freshRef.current.has(path)) {
        freshRef.current.delete(path);
        if (value) {
          try {
            await invoke<string>("rename_path", { oldPath: path, newName: value });
          } catch (e) {
            showToast(String(e));
          }
          await refresh();
        }
        return;
      }
      setAliases((prev) => {
        const next = { ...prev };
        const item = items.find((it) => it.path === path);
        if (!value || (item && value === item.name)) {
          delete next[path];
        } else {
          next[path] = value;
        }
        return next;
      });
    } finally {
      committingRef.current = false;
    }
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

  async function createNew(kind: string) {
    setCtxMenu(null);
    try {
      const p = await invoke<string>("new_item", { kind });
      freshRef.current.add(p);
      const list = await refresh();
      const it = list.find((x) => x.path === p);
      if (it) startRename(it);
    } catch (e) {
      showToast(String(e));
    }
  }

  async function doDelete() {
    const it = pendingDelete;
    setPendingDelete(null);
    if (!it) return;
    try {
      await invoke("recycle_path", { path: it.path });
      await refresh();
      showToast("已移到回收站");
    } catch (e) {
      showToast(String(e));
    }
  }

  function finishGuide() {
    localStorage.setItem("dt.guideDone", "1");
    setGuide(null);
  }

  function onHeaderMouseDown(e: React.MouseEvent) {
    if ((e.target as HTMLElement).closest("button")) return;
    if (e.button === 0) {
      // 拖动期间直接铺不透明底，避免半透明材质闪出壁纸
      document.documentElement.classList.add("opaque");
      win.startDragging().catch(() => {});
    }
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
            title="设置"
            className={settingsOpen ? "active" : ""}
            onClick={() => setSettingsOpen((v) => !v)}
          >
            ⚙
          </button>
          <button title="刷新" onClick={() => refresh()}>⟳</button>
          <button title="收起" onClick={() => win.hide()}>—</button>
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
            <span className="set-label">材质{micaOk ? "" : "（此系统不支持云母）"}</span>
            <div className="set-pills">
              {MATERIALS.filter((m) => m.key !== "mica" || micaOk).map((m) => (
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
            <span className="set-label">显示</span>
            <label className="switch-row">
              <input type="checkbox" className="switch-input" checked={!iconsVisible} onChange={toggleIcons} />
              <span className="switch" aria-hidden="true" />
              <span className="switch-text">隐藏桌面图标</span>
            </label>
            <label className="switch-row">
              <input type="checkbox" className="switch-input" checked={taskbar} onChange={(e) => setTaskbar(e.target.checked)} />
              <span className="switch" aria-hidden="true" />
              <span className="switch-text">显示在任务栏</span>
            </label>
            <label className="switch-row">
              <input type="checkbox" className="switch-input" checked={showBadge} onChange={(e) => setShowBadge(e.target.checked)} />
              <span className="switch" aria-hidden="true" />
              <span className="switch-text">显示打开次数角标</span>
            </label>
          </div>

          <div className="set-row">
            <span className="set-label">全局快捷键（显示/隐藏面板）</span>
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
              <span className="set-warn">注册失败：可能被占用，换一个组合</span>
            )}
            {hotkeyMsg && <span className="set-tip">{hotkeyMsg}</span>}
          </div>

          <div className="set-row">
            <button
              className="sort"
              onClick={() => {
                setSettingsOpen(false);
                setGuide(0);
              }}
            >
              重新查看新手指引
            </button>
          </div>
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
              placeholder="搜索"
              spellCheck={false}
              autoFocus
            />
            {query && (
              <button
                className="search-clear"
                title="清空"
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
                ? `${shown.length} / ${recentCount}`
                : query.trim()
                ? `${shown.length} / ${items.length}`
                : `${items.length} 项`}
            </span>
          </div>

          <div
            className="body"
            onContextMenu={(e) => {
              if ((e.target as HTMLElement).closest("li")) return;
              e.preventDefault();
              setCtxMenu({ x: e.clientX, y: e.clientY, item: null });
            }}
          >
            {loading ? (
              <div className="empty">正在读取桌面…</div>
            ) : items.length === 0 ? (
              <div className="empty">桌面上没有项目</div>
            ) : sort === "recent" && recentCount === 0 ? (
              <div className="empty">本次运行还没打开过任何程序</div>
            ) : shown.length === 0 ? (
              <div className="empty">
                {query.trim() ? `没找到「${query.trim()}」` : "暂无内容"}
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
                          onFocus={(e) => e.currentTarget.select()}
                          onBlur={commitRename}
                          onKeyDown={(e) => {
                            e.stopPropagation();
                            if (e.key === "Enter") {
                              e.currentTarget.blur();
                            } else if (e.key === "Escape") {
                              cancelRef.current = true;
                              e.currentTarget.blur();
                            }
                          }}
                        />
                      </div>
                    ) : (
                      <button
                        className="tile"
                        onClick={() => {
                          setCtxMenu(null);
                          openItem(it);
                        }}
                        onMouseEnter={() => setHoverPath(it.path)}
                        onMouseLeave={() => setHoverPath((p) => (p === it.path ? null : p))}
                        onContextMenu={(e) => {
                          e.preventDefault();
                          e.stopPropagation();
                          setCtxMenu({ x: e.clientX, y: e.clientY, item: it });
                        }}
                        title={
                          (aliases[it.path] ? `原名：${it.name}\n` : "") +
                          `已打开 ${it.count} 次\n右键：重命名 / 打开位置 / 删除`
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
                        {showBadge && sort === "freq" && it.count > 0 && (
                          <span className="badge">{it.count}</span>
                        )}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </>
      )}

      {/* 右键菜单 */}
      {ctxMenu && (
        <div
          className="ctx-backdrop"
          onMouseDown={() => setCtxMenu(null)}
          onContextMenu={(e) => {
            e.preventDefault();
            setCtxMenu(null);
          }}
        >
          <div
            className="ctx"
            style={{
              left: Math.min(ctxMenu.x, window.innerWidth - 170),
              top: Math.min(ctxMenu.y, window.innerHeight - 230),
            }}
            onMouseDown={(e) => e.stopPropagation()}
          >
            {ctxMenu.item ? (
              <>
                <button className="ctx-item" onClick={() => { const it = ctxMenu.item!; setCtxMenu(null); openItem(it); }}>打开</button>
                <button className="ctx-item" onClick={() => { const it = ctxMenu.item!; startRename(it); }}>重命名 <span className="ctx-key">F2</span></button>
                <button className="ctx-item" onClick={() => { const it = ctxMenu.item!; setCtxMenu(null); invoke("reveal_path", { path: it.path }).catch((e) => showToast(String(e))); }}>打开所在位置</button>
                <div className="ctx-sep" />
                <button className="ctx-item danger" onClick={() => { const it = ctxMenu.item!; setCtxMenu(null); setPendingDelete(it); }}>删除到回收站</button>
              </>
            ) : (
              <>
                <div className="ctx-title">新建</div>
                <button className="ctx-item" onClick={() => createNew("folder")}>文件夹</button>
                <button className="ctx-item" onClick={() => createNew("txt")}>文本文档</button>
                <button className="ctx-item" onClick={() => createNew("docx")}>Word 文档</button>
                <button className="ctx-item" onClick={() => createNew("xlsx")}>Excel 工作表</button>
                <div className="ctx-sep" />
                <button className="ctx-item" onClick={() => { setCtxMenu(null); refresh(); }}>刷新</button>
                <button className="ctx-item" onClick={() => { setCtxMenu(null); toggleIcons(); }}>
                  {iconsVisible ? "隐藏桌面图标" : "恢复桌面图标"}
                </button>
                <button className="ctx-item" onClick={() => { setCtxMenu(null); setSettingsOpen(true); }}>设置…</button>
              </>
            )}
          </div>
        </div>
      )}

      {/* 删除确认 */}
      {pendingDelete && (
        <div className="modal-backdrop">
          <div className="modal">
            <div className="modal-title">删除到回收站？</div>
            <div className="modal-body">「{displayName(pendingDelete)}」会被移到回收站，可以再恢复。</div>
            <div className="modal-actions">
              <button className="sort" onClick={() => setPendingDelete(null)}>取消</button>
              <button className="sort danger" onClick={doDelete}>删除</button>
            </div>
          </div>
        </div>
      )}

      {/* 新手指引 */}
      {guide !== null && (
        <div className="modal-backdrop">
          <div className="modal guide">
            <div className="guide-step">{guide + 1} / {GUIDE.length}</div>
            <div className="modal-title">{GUIDE[guide].title}</div>
            <div className="modal-body">{GUIDE[guide].body}</div>
            <div className="modal-actions">
              <button className="sort" onClick={finishGuide}>跳过</button>
              {guide < GUIDE.length - 1 ? (
                <button className="sort on" onClick={() => setGuide(guide + 1)}>下一步</button>
              ) : (
                <button className="sort on" onClick={finishGuide}>开始使用</button>
              )}
            </div>
          </div>
        </div>
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
