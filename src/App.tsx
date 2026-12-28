import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { DesktopItem } from "./types";
import { makeT, type Lang } from "./i18n";

const win = getCurrentWindow();
const APP_VERSION = "0.5.1";
const REPO_URL = "https://github.com/24618cc/DeskTidy";

type SortKey = "freq" | "az" | "za" | "recent";
type Material = "none" | "blur" | "acrylic" | "mica";
type Theme = "dark" | "light" | "system";
type SettingsTab = "general" | "appearance" | "interaction" | "about";
type CapsuleMode = "off" | "hover" | "click";

const SORTS: { key: SortKey; label: "sort.freq" | "sort.az" | "sort.za" | "sort.recent"; tip: "sort.freq.tip" | "sort.az.tip" | "sort.za.tip" | "sort.recent.tip" }[] = [
  { key: "freq", label: "sort.freq", tip: "sort.freq.tip" },
  { key: "az", label: "sort.az", tip: "sort.az.tip" },
  { key: "za", label: "sort.za", tip: "sort.za.tip" },
  { key: "recent", label: "sort.recent", tip: "sort.recent.tip" },
];

const MATERIALS: { key: Material; label: "mat.mica" | "mat.acrylic" | "mat.blur" | "mat.none" }[] = [
  { key: "mica", label: "mat.mica" },
  { key: "acrylic", label: "mat.acrylic" },
  { key: "blur", label: "mat.blur" },
  { key: "none", label: "mat.none" },
];

const THEMES: { key: Theme; label: "theme.dark" | "theme.light" | "theme.system" }[] = [
  { key: "dark", label: "theme.dark" },
  { key: "light", label: "theme.light" },
  { key: "system", label: "theme.system" },
];

const CAPSULES: { key: CapsuleMode; label: "capsule.off" | "capsule.hover" | "capsule.click" }[] = [
  { key: "off", label: "capsule.off" },
  { key: "hover", label: "capsule.hover" },
  { key: "click", label: "capsule.click" },
];

const TABS: { key: SettingsTab; icon: string; label: "nav.general" | "nav.appearance" | "nav.interaction" | "nav.about" }[] = [
  { key: "general", icon: "🏠", label: "nav.general" },
  { key: "appearance", icon: "🎨", label: "nav.appearance" },
  { key: "interaction", icon: "🪟", label: "nav.interaction" },
  { key: "about", icon: "ℹ", label: "nav.about" },
];

const GUIDE_KEYS = [
  ["guide.0.title", "guide.0.body"],
  ["guide.1.title", "guide.1.body"],
  ["guide.2.title", "guide.2.body"],
  ["guide.3.title", "guide.3.body"],
] as const;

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
  const [lang, setLang] = useState<Lang>(() => load<string>("dt.lang", "zh") as Lang);
  const [appName, setAppName] = useState<string>(() => load<string>("dt.name", "DeskTidy"));
  const [material, setMaterial] = useState<Material>(() => load<Material>("dt.material", "acrylic"));
  const [theme, setTheme] = useState<Theme>(() => load<Theme>("dt.theme", "dark"));
  const [showBadge, setShowBadge] = useState(() => load<string>("dt.badge", "0") === "1");
  const [taskbar, setTaskbar] = useState(() => load<string>("dt.taskbar", "0") === "1");
  const [capsuleMode, setCapsuleMode] = useState<CapsuleMode>(() => load<string>("dt.capsule", "off") as CapsuleMode);
  const [capsuleExpanded, setCapsuleExpanded] = useState(() => load<string>("dt.capsule", "off") === "off");
  const [systemDark, setSystemDark] = useState(
    () => window.matchMedia?.("(prefers-color-scheme: dark)").matches ?? true
  );
  const [aliases, setAliases] = useState<Record<string, string>>(loadAliases);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [tab, setTab] = useState<SettingsTab>("general");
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
  const maskRef = useRef(false);
  const capDown = useRef<{ x: number; y: number } | null>(null);
  const capMoved = useRef(false);
  const refreshTimer = useRef<number | null>(null);
  const toastTimer = useRef<number | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const freshRef = useRef<Set<string>>(new Set()); // 刚新建的文件，改名 = 真改磁盘名
  const cancelRef = useRef(false);
  const committingRef = useRef(false);

  itemsRef.current = items;
  const dark = theme === "system" ? systemDark : theme === "dark";
  const micaOk = osBuild === null || osBuild >= 22000;
  const capsuleCollapsed = capsuleMode !== "off" && !capsuleExpanded;
  maskRef.current = !dark && material !== "none";
  const t = makeT(lang);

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
    // 只有「拖动窗口 / 拖动改变大小」时才临时铺不透明底（避免浅色/深色材质在重绘瞬间闪壁纸）
    // 普通点击不再触发，否则深色 + 亚克力等材质每次点空白都会闪一下纯色
    let opaqueTimer: number | undefined;
    const opaqueFor = (ms: number) => {
      if (!maskRef.current) return; // 只有浅色 + 云母/亚克力/模糊 才需要，深色/纯色铺底反而会变颜色
      document.documentElement.classList.add("opaque");
      window.clearTimeout(opaqueTimer);
      opaqueTimer = window.setTimeout(() => document.documentElement.classList.remove("opaque"), ms);
    };
    // 只在「缩放窗口」时铺底；拖动移动窗口不铺底（否则按住左键拖动时整块颜色会变）
    const un4 = win.onResized(() => opaqueFor(220));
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
    localStorage.setItem("dt.lang", lang);
  }, [lang]);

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

  // 胶囊模式：收起/展开时改窗口尺寸 + 根元素 class
  useEffect(() => {
    localStorage.setItem("dt.capsule", capsuleMode);
    document.documentElement.classList.toggle("capsule", capsuleCollapsed);
    invoke("set_capsule_size", { capsule: capsuleCollapsed }).catch(() => {});
  }, [capsuleMode, capsuleCollapsed]);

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
        setHotkeyMsg(t("interaction.hotkey.unsupported"));
        return;
      }
      if (!/[+]/.test(accel) && !/^F\d+$/.test(accel)) {
        setHotkeyMsg(t("interaction.hotkey.modOnly"));
        return;
      }
      setRecording(false);
      setHotkeyMsg(null);
      invoke<boolean>("set_hotkey", { accel })
        .then((ok) => {
          if (ok) {
            setHotkey(accel);
            setHotkeyActive(true);
            setHotkeyMsg(t("interaction.hotkey.ok", { accel }));
          } else {
            setHotkey(null);
            setHotkeyActive(false);
            setHotkeyMsg(t("interaction.hotkey.fail", { accel }));
          }
        })
        .catch((err) => setHotkeyMsg(String(err)));
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recording, lang]);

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
    // eslint-disable-next-line react-hooks/exhaustive-deps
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
            const tg = (it.target ?? "").toLowerCase();
            const file = tg.split(/[\\/]/).pop() ?? "";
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
    // 传入「取反后的目标状态」：后端返回改完之后的实际可见性
    const next = await invoke<boolean>("set_desktop_icons_visible", {
      visible: !iconsVisible,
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
    setHotkeyMsg(t("interaction.hotkey.cleared"));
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
      showToast(t("toast.recycled"));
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
      win.startDragging().catch(() => {});
    }
  }

  // 胶囊模式交互
  function onPanelEnter() {
    if (capsuleMode === "hover" && !capsuleExpanded) setCapsuleExpanded(true);
  }
  function onPanelLeave() {
    if (capsuleMode === "hover" && capsuleExpanded) setCapsuleExpanded(false);
  }
  function pickCapsule(m: CapsuleMode) {
    setCapsuleMode(m);
    setCapsuleExpanded(m === "off");
  }

  if (error) {
    return (
      <div className={`panel ${dark ? "theme-dark" : "theme-light"} mat-${material}`}>
        <div className="body">
          <div className="error">{t("error.prefix")}{error}</div>
        </div>
      </div>
    );
  }

  return (
    <div
      className={`panel ${dark ? "theme-dark" : "theme-light"} mat-${material}`}
      onMouseEnter={onPanelEnter}
      onMouseLeave={onPanelLeave}
    >
      {/* 胶囊条：只在胶囊收起时显示 */}
      <div
        className="capsule-bar"
        onMouseDown={(e) => {
          if ((e.target as HTMLElement).closest("button")) return;
          if (e.button !== 0) return;
          capDown.current = { x: e.clientX, y: e.clientY };
          capMoved.current = false;
        }}
        onMouseMove={(e) => {
          const d = capDown.current;
          if (!d || capMoved.current) return;
          if (Math.hypot(e.clientX - d.x, e.clientY - d.y) > 5) {
            capMoved.current = true; // 超过 5px 才算拖动，避免吞掉点击
            win.startDragging().catch(() => {});
          }
        }}
        onMouseUp={() => { capDown.current = null; }}
        onClick={() => {
          if (capMoved.current) { capMoved.current = false; return; }
          setCapsuleExpanded(true);
        }}
        onContextMenu={(e) => {
          e.preventDefault();
          setCapsuleExpanded(true);
        }}
      >
        <span className="dot" />
        <span className="capsule-name">{appName || "DeskTidy"}</span>
        <span className="capsule-count">{t("count.items", { n: items.length })}</span>
      </div>

      <header className="head" onMouseDown={onHeaderMouseDown}>
        <div className="title">
          <span className="dot" />
          <span className="app-name">{appName || "DeskTidy"}</span>
        </div>
        <div className="tools">
          {capsuleMode !== "off" && capsuleExpanded && (
            <button title={t("title.capsuleCollapse")} onClick={() => setCapsuleExpanded(false)}>
              ▭
            </button>
          )}
          <button
            title={pinned ? t("title.pinned") : t("title.unpinned")}
            className={pinned ? "pin active" : "pin"}
            onClick={togglePin}
          >
            📌
          </button>
          <button
            title={t("title.settings")}
            className={settingsOpen ? "active" : ""}
            onClick={() => setSettingsOpen((v) => !v)}
          >
            ⚙
          </button>
          <button title={t("title.refresh")} onClick={() => refresh()}>⟳</button>
          <button title={t("title.hide")} onClick={() => win.hide()}>—</button>
        </div>
      </header>

      {settingsOpen ? (
        <div className="settings">
          <nav className="set-nav">
            {TABS.map((tb) => (
              <button
                key={tb.key}
                className={"set-nav-item" + (tab === tb.key ? " on" : "")}
                onClick={() => setTab(tb.key)}
              >
                <span className="nav-ico">{tb.icon}</span>
                <span className="nav-text">{t(tb.label)}</span>
              </button>
            ))}
          </nav>

          <div className="set-content">
            {tab === "general" && (
              <>
                <div className="set-row">
                  <span className="set-label">{t("general.name")}</span>
                  <input
                    className="set-input"
                    value={appName}
                    maxLength={20}
                    placeholder="DeskTidy"
                    onChange={(e) => setAppName(e.target.value)}
                  />
                </div>
                <div className="set-row">
                  <span className="set-label">{t("general.language")}</span>
                  <div className="set-pills">
                    <button className={lang === "zh" ? "sort on" : "sort"} onClick={() => setLang("zh")}>
                      简体中文
                    </button>
                    <button className={lang === "en" ? "sort on" : "sort"} onClick={() => setLang("en")}>
                      English
                    </button>
                  </div>
                  <span className="set-tip">{t("general.language.desc")}</span>
                </div>
                <div className="set-row">
                  <button
                    className="sort"
                    onClick={() => {
                      setSettingsOpen(false);
                      setGuide(0);
                    }}
                  >
                    {t("general.guide")}
                  </button>
                </div>
              </>
            )}

            {tab === "appearance" && (
              <>
                <div className="set-row">
                  <span className="set-label">
                    {micaOk ? t("appearance.material") : t("appearance.material.micaOff")}
                  </span>
                  <div className="set-pills">
                    {MATERIALS.filter((m) => m.key !== "mica" || micaOk).map((m) => (
                      <button
                        key={m.key}
                        className={material === m.key ? "sort on" : "sort"}
                        onClick={() => setMaterial(m.key)}
                      >
                        {t(m.label)}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="set-row">
                  <span className="set-label">{t("appearance.theme")}</span>
                  <div className="set-pills">
                    {THEMES.map((th) => (
                      <button
                        key={th.key}
                        className={theme === th.key ? "sort on" : "sort"}
                        onClick={() => setTheme(th.key)}
                      >
                        {t(th.label)}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="set-row">
                  <span className="set-label">{t("appearance.display")}</span>
                  <label className="switch-row">
                    <input
                      type="checkbox"
                      className="switch-input"
                      checked={showBadge}
                      onChange={(e) => setShowBadge(e.target.checked)}
                    />
                    <span className="switch" aria-hidden="true" />
                    <span className="switch-text">{t("appearance.badge")}</span>
                  </label>
                </div>
                <p className="set-tip">{t("appearance.tip")}</p>
              </>
            )}

            {tab === "interaction" && (
              <>
                <div className="set-row">
                  <span className="set-label">{t("interaction.hotkey")}</span>
                  <div className="hotkey-row">
                    <span className="hotkey-value">
                      {recording ? t("interaction.hotkey.recording") : hotkey ? hotkey : t("interaction.hotkey.unset")}
                    </span>
                    <button
                      className={recording ? "sort on" : "sort"}
                      onClick={() => {
                        setHotkeyMsg(null);
                        setRecording(true);
                      }}
                    >
                      {t("interaction.hotkey.record")}
                    </button>
                    {hotkey && (
                      <button className="sort" onClick={clearHotkey}>
                        {t("interaction.hotkey.clear")}
                      </button>
                    )}
                  </div>
                  {hotkey && !hotkeyActive && !recording && (
                    <span className="set-warn">{t("interaction.hotkey.inactive")}</span>
                  )}
                  {hotkeyMsg && <span className="set-tip">{hotkeyMsg}</span>}
                </div>

                <div className="set-row">
                  <span className="set-label">{t("interaction.desktop")}</span>
                  <label className="switch-row">
                    <input
                      type="checkbox"
                      className="switch-input"
                      checked={!iconsVisible}
                      onChange={toggleIcons}
                    />
                    <span className="switch" aria-hidden="true" />
                    <span className="switch-text">{t("interaction.hideIcons")}</span>
                  </label>
                  <label className="switch-row">
                    <input
                      type="checkbox"
                      className="switch-input"
                      checked={taskbar}
                      onChange={(e) => setTaskbar(e.target.checked)}
                    />
                    <span className="switch" aria-hidden="true" />
                    <span className="switch-text">{t("interaction.taskbar")}</span>
                  </label>
                </div>

                <div className="set-row">
                  <span className="set-label">{t("interaction.capsule")}</span>
                  <div className="set-pills">
                    {CAPSULES.map((c) => (
                      <button
                        key={c.key}
                        className={capsuleMode === c.key ? "sort on" : "sort"}
                        onClick={() => pickCapsule(c.key)}
                      >
                        {t(c.label)}
                      </button>
                    ))}
                  </div>
                  <span className="set-tip">{t("interaction.capsule.desc")}</span>
                </div>
              </>
            )}

            {tab === "about" && (
              <>
                <div className="set-row">
                  <span className="set-label">{t("about.version")}</span>
                  <span className="about-value">DeskTidy v{APP_VERSION}</span>
                </div>
                <span className="set-tip">{t("about.tagline")}</span>
                <div className="set-row">
                  <span className="set-label">{t("about.repo")}</span>
                  <span className="about-value about-url">{REPO_URL}</span>
                  <div>
                    <button
                      className="sort"
                      onClick={() => invoke("open_external", { url: REPO_URL }).catch(() => {})}
                    >
                      {t("about.repoOpen")}
                    </button>
                  </div>
                </div>
              </>
            )}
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
              placeholder={t("search.placeholder")}
              spellCheck={false}
              autoFocus
            />
            {query && (
              <button
                className="search-clear"
                title={t("search.clear")}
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
                title={t(s.tip)}
                onClick={() => setSort(s.key)}
              >
                {t(s.label)}
              </button>
            ))}
            <span className="count">
              {sort === "recent"
                ? t("count.recent", { shown: shown.length, recent: recentCount })
                : query.trim()
                ? t("count.recent", { shown: shown.length, recent: items.length })
                : t("count.items", { n: items.length })}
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
              <div className="empty">{t("empty.loading")}</div>
            ) : items.length === 0 ? (
              <div className="empty">{t("empty.noItems")}</div>
            ) : sort === "recent" && recentCount === 0 ? (
              <div className="empty">{t("empty.recent")}</div>
            ) : shown.length === 0 ? (
              <div className="empty">
                {query.trim() ? t("empty.noMatch", { q: query.trim() }) : t("empty.none")}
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
                          (aliases[it.path] ? `${t("tile.origName", { name: it.name })}\n` : "") +
                          `${t("tile.opened", { n: it.count })}\n${t("tile.ctxHint")}`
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
                <button className="ctx-item" onClick={() => { const it = ctxMenu.item!; setCtxMenu(null); openItem(it); }}>{t("ctx.open")}</button>
                <button className="ctx-item" onClick={() => { const it = ctxMenu.item!; startRename(it); }}>{t("ctx.rename")} <span className="ctx-key">F2</span></button>
                <button className="ctx-item" onClick={() => { const it = ctxMenu.item!; setCtxMenu(null); invoke("reveal_path", { path: it.path }).catch((e) => showToast(String(e))); }}>{t("ctx.reveal")}</button>
                <div className="ctx-sep" />
                <button className="ctx-item danger" onClick={() => { const it = ctxMenu.item!; setCtxMenu(null); setPendingDelete(it); }}>{t("ctx.delete")}</button>
              </>
            ) : (
              <>
                <div className="ctx-title">{t("ctx.new")}</div>
                <button className="ctx-item" onClick={() => createNew("folder")}>{t("ctx.folder")}</button>
                <button className="ctx-item" onClick={() => createNew("txt")}>{t("ctx.txt")}</button>
                <button className="ctx-item" onClick={() => createNew("docx")}>{t("ctx.docx")}</button>
                <button className="ctx-item" onClick={() => createNew("xlsx")}>{t("ctx.xlsx")}</button>
                <div className="ctx-sep" />
                <button className="ctx-item" onClick={() => { setCtxMenu(null); refresh(); }}>{t("ctx.refresh")}</button>
                <button className="ctx-item" onClick={() => { setCtxMenu(null); toggleIcons(); }}>
                  {iconsVisible ? t("ctx.hideIcons") : t("ctx.showIcons")}
                </button>
                <button className="ctx-item" onClick={() => { setCtxMenu(null); setSettingsOpen(true); }}>{t("ctx.settings")}</button>
              </>
            )}
          </div>
        </div>
      )}

      {/* 删除确认 */}
      {pendingDelete && (
        <div className="modal-backdrop">
          <div className="modal">
            <div className="modal-title">{t("confirm.title")}</div>
            <div className="modal-body">{t("confirm.body", { name: displayName(pendingDelete) })}</div>
            <div className="modal-actions">
              <button className="sort" onClick={() => setPendingDelete(null)}>{t("confirm.cancel")}</button>
              <button className="sort danger" onClick={doDelete}>{t("confirm.delete")}</button>
            </div>
          </div>
        </div>
      )}

      {/* 新手指引 */}
      {guide !== null && (
        <div className="modal-backdrop">
          <div className="modal guide">
            <div className="guide-step">{guide + 1} / {GUIDE_KEYS.length}</div>
            <div className="modal-title">{t(GUIDE_KEYS[guide][0])}</div>
            <div className="modal-body">{t(GUIDE_KEYS[guide][1])}</div>
            <div className="modal-actions">
              <button className="sort" onClick={finishGuide}>{t("guide.skip")}</button>
              {guide < GUIDE_KEYS.length - 1 ? (
                <button className="sort on" onClick={() => setGuide(guide + 1)}>{t("guide.next")}</button>
              ) : (
                <button className="sort on" onClick={finishGuide}>{t("guide.start")}</button>
              )}
            </div>
          </div>
        </div>
      )}

      {toast && <div className="toast">{toast}</div>}
    </div>
  );
}
