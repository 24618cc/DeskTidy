# DeskTidy

Windows 桌面收纳面板 · Tauri 2 + React + TypeScript + Rust

> v0.4：一个常驻桌面的小面板，把桌面上的快捷方式 / 文件 / 文件夹汇总成图标网格，按打开频率排序，点一下即启动；右键可新建/重命名/删到回收站；可一键隐藏/恢复桌面图标，带全局唤出快捷键。

## 系统要求

- **Windows 11（22H2+）**：全部材质（云母 / 亚克力 / 模糊）+ DWM 圆角
- **Windows 10（19041+）**：可用；没有云母和 DWM 圆角，材质自动降级为亚克力/模糊，界面直角
- **Windows 7/8**：不支持（微软已停 WebView2 运行时支持）

## 功能

- **图标面板**：列出用户桌面 + 公共桌面全部项目，真实图标、名称、可右键重命名（别名参与搜索，清空恢复原名）
- **搜索**：打字即筛（别名 / 原名 / 快捷方式目标 exe 名），回车确认搜索，Esc 先清空再收起
- **右键菜单**：空白处右键 → 新建文件夹 / 文本文档 / Word 文档 / Excel 工作表、刷新、隐藏桌面图标、设置；图标右键 → 打开、重命名(F2)、打开所在位置、删除到回收站（带确认）；鼠标悬停图标后按 F2 也能重命名
- **新手指引**：首次运行自动弹出 4 步指引，设置里可「重新查看新手指引」
- **次数角标**：默认隐藏，鼠标悬停图标提示「已打开 N 次」；设置里可打开常驻角标（仅「频率」排序显示）
- **任务栏**：设置里「显示在任务栏」开关，默认不显示
- **排序**：频率（多→少）/ A-Z / Z-A / 最近（只含本次运行后打开的，重启清零）
- **打开频率**：面板点击 + 后台监听全系统进程启动（每 3 秒对比运行中的 exe 集合，只对新 PID 查路径并缓存），数据存 `%APPDATA%\com.xiaodi.desktidy\usage.json`；次数角标只在「频率」排序里显示
- **隐藏桌面图标**：设置里的开关（ShowWindow 桌面列表窗口，不改注册表）；托盘右键菜单也可切换
- **设置面板**（右上角 ⚙）：面板名称、材质（云母 Mica / 亚克力 Acrylic / 模糊 Blur / 无）、颜色主题（深色 / 浅色 / 跟随系统）、隐藏桌面图标开关、显示在任务栏开关、显示打开次数角标开关、全局快捷键录制、重新查看新手指引
- **材质功能已移除**（v0.6.0）：面板固定纯色底，只保留深色/浅色主题与 DWM 圆角
- **窗口层级**：默认普通层（点面板置前、点别的窗口被盖住）；标题栏 📌 图钉可一直置顶；不进任务栏
- **全局快捷键**：Win32 RegisterHotKey（独立消息线程，0 轮询），默认不设，设置里「录制」后按组合键保存；实测 Ctrl+Alt+D 可切换显示/隐藏
- **圆角**：DWM 圆角裁剪（`DWMWA_WINDOW_CORNER_PREFERENCE=ROUND`）
- **拖拽/缩放**：拖动标题栏或缩放窗口期间面板临时铺不透明纯色底，松手恢复材质（减少浅色材质闪壁纸）
- **托盘常驻**：左键显示面板；右键菜单显示/隐藏、切换桌面图标、退出；关闭按钮 = 收进托盘

## 开发环境

- Windows 11 x64、WebView2 Runtime（系统自带）
- bun（已装）
- Rust（stable-msvc）+ VS 2022 生成工具（C++ 工作负载）
- 国内镜像：npm 走 `bunfig.toml` 里的 npmmirror，cargo 走 `%USERPROFILE%\.cargo\config.toml` 里的 rsproxy

## 常用命令

```powershell
bun install          # 装前端依赖
bun scripts/make-icon.mjs   # 重新生成 assets/icon-source.png
bun run tauri icon assets/icon-source.png   # 从源图生成全套图标（含 icon.ico）
bun run tauri dev    # 开发模式
cargo test --manifest-path src-tauri/Cargo.toml --lib   # Rust 单元测试
bun run tauri build  # 打 NSIS 安装包 → src-tauri/target/release/bundle/nsis/
```

## 结构

```
src/App.tsx                  面板前端：图标网格、搜索、排序、设置、改名、图钉
src-tauri/src/lib.rs         入口：窗口层级、托盘、命令注册、设置持久化
src-tauri/src/desktop.rs     桌面枚举 / .lnk 解析 / Shell 图标 / 打开
src-tauri/src/usage.rs       打开频率（点击 + 进程监听 + UserAssist）、桌面图标显隐
src-tauri/src/hotkey.rs      全局快捷键（RegisterHotKey + 消息循环线程）
src-tauri/src/files.rs       新建文件夹/txt/Word/Excel（含最小 ZIP 生成）、定位、回收站删除、真改名
src-tauri/capabilities/default.json  权限白名单
assets/icon-source.png       图标源图（蓝紫渐变圆角底 + 四块归位白块）
```

## 已知限制

- 仅 Windows 11
- 频率统计按「exe 从没运行 → 运行中」计一次；开机常驻程序从面板点开时由点击计数补上
- `.url`（Steam 游戏等）快捷方式没有 exe 目标，外部启动统计不到，只能靠面板点击
- 未做开机自启；安装包未签名

## 变更记录

- **v0.4**：搜索回车=确认；角标默认隐藏+悬停显示次数；任务栏显示开关；材质透明度重调更接近系统云母/亚克力；右键菜单（新建/重命名 F2/打开位置/回收站）；新手指引；Win10 降级兼容
- **v0.3**：设置面板（名称/材质/主题）、DWM 圆角、右键重命名、搜索即筛、4 种排序、本次运行「最近」、角标仅频率、隐藏桌面图标开关、全局快捷键、图钉置顶、普通窗口层级、缩放防闪底
- **v0.2**：桌面收纳面板（桌面枚举 + 真图标 + 频率排序 + 隐藏桌面图标 + 托盘）
- **v0.1**：只读体检原型（已被 v0.2 移除）
