# DeskTidy

Windows 桌面收纳面板 · Tauri 2 + React + TypeScript + Rust

> v0.4：一个常驻桌面的小面板，把桌面上的快捷方式 / 文件 / 文件夹汇总成图标网格，按打开频率排序，点一下即启动；右键可新建/重命名/删到回收站；可一键隐藏/恢复桌面图标，带全局唤出快捷键。

## 系统要求

- **Windows 11（22H2+）**：全部材质（云母 / 亚克力 / 模糊）+ DWM 圆角
- **Windows 10（19041+）**：可用；没有云母和 DWM 圆角，材质自动降级为亚克力/模糊，界面直角
- **Windows 7/8**：不支持（微软已停 WebView2 运行时支持）

## 功能

- **面板**：图标网格 + 搜索 + 4 种排序（频率 / A-Z / Z-A / 最近）+ 右键菜单（重命名 F2 / 打开位置 / 删除到回收站 / 新建文件）
- **常规设置**：显示语言（简体中文 / English）、开机自动启动、启动时隐藏（静默启动）、性能模式（节省资源 6s / 均衡 3s / 高性能 1.2s 的进程监听间隔）、重看新手指引
- **外观设置**：颜色主题（深色 / 浅色 / 跟随系统）、圆角与边框（标准 8px / 小 4px / 直角）、显示密度（标准 / 紧凑）、显示动画（淡入 / 无）、打开次数角标开关
- **窗口与交互**：全局快捷键（RegisterHotKey）、面板层级（动态 / 始终置顶 / 始终底层）、胶囊模式（关闭 / 悬停展开 / 点击展开，点面板外自动收回）、隐藏桌面图标开关、显示在任务栏、吸附屏幕边缘（24px）、标题栏按钮开关、多屏移到下一块屏幕
- **已移除**：文件与整理、功能格子、全局搜索、数据与备份、关于；材质功能（云母/亚克力/模糊）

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
