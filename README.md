# DeskTidy

Windows 桌面收纳面板 · Tauri 2 + React + TypeScript + Rust

> v0.3：一个常驻桌面的小面板，把桌面上的快捷方式 / 文件 / 文件夹汇总成图标网格，按打开频率排序，点一下即启动；可一键隐藏/恢复桌面图标，带全局唤出快捷键。

## 功能

- **图标面板**：列出用户桌面 + 公共桌面全部项目，真实图标、名称、可右键重命名（别名参与搜索，清空恢复原名）
- **搜索**：打字即筛（别名 / 原名 / 快捷方式目标 exe 名），回车打开当前列表第一个，Esc 先清空再收起
- **排序**：频率（多→少）/ A-Z / Z-A / 最近（只含本次运行后打开的，重启清零）
- **打开频率**：面板点击 + 后台监听全系统进程启动（每 3 秒对比运行中的 exe 集合，只对新 PID 查路径并缓存），数据存 `%APPDATA%\com.xiaodi.desktidy\usage.json`；次数角标只在「频率」排序里显示
- **隐藏桌面图标**：设置里的开关（ShowWindow 桌面列表窗口，不改注册表）；托盘右键菜单也可切换
- **设置面板**（右上角 ⚙）：面板名称、材质（云母 Mica / 亚克力 Acrylic / 模糊 Blur / 无）、颜色主题（深色 / 浅色 / 跟随系统）、隐藏桌面图标开关、全局快捷键录制
- **窗口层级**：默认普通层（点面板置前、点别的窗口被盖住）；标题栏 📌 图钉可一直置顶；不进任务栏
- **全局快捷键**：Win32 RegisterHotKey（独立消息线程，0 轮询），默认不设，设置里「录制」后按组合键保存；实测 Ctrl+Alt+D 可切换显示/隐藏
- **圆角**：DWM 圆角裁剪（`DWMWA_WINDOW_CORNER_PREFERENCE=ROUND`）
- **拖拽缩放**：正在缩放时面板临时铺不透明纯色底，松手恢复材质（尝试修复浅色材质下拖动露壁纸）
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
src-tauri/capabilities/default.json  权限白名单
assets/icon-source.png       图标源图（蓝紫渐变圆角底 + 四块归位白块）
```

## 已知限制

- 仅 Windows 11
- 频率统计按「exe 从没运行 → 运行中」计一次；开机常驻程序从面板点开时由点击计数补上
- `.url`（Steam 游戏等）快捷方式没有 exe 目标，外部启动统计不到，只能靠面板点击
- 未做开机自启；安装包未签名

## 变更记录

- **v0.3**：设置面板（名称/材质/主题）、DWM 圆角、右键重命名、搜索即筛、4 种排序、本次运行「最近」、角标仅频率、隐藏桌面图标开关、全局快捷键、图钉置顶、普通窗口层级、缩放防闪底
- **v0.2**：桌面收纳面板（桌面枚举 + 真图标 + 频率排序 + 隐藏桌面图标 + 托盘）
- **v0.1**：只读体检原型（已被 v0.2 移除）
