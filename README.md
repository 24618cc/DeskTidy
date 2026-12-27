# DeskTidy（工作名）

桌面收纳面板 · Windows · Tauri 2 + React + TypeScript + Rust

> 原型 v0.2：像桌面小组件一样常驻桌面（置底、无边框、半透明、不进任务栏）。
> 把桌面上的快捷方式 / 文件 / 文件夹汇总成一个面板，按**打开频率**排序，点一下即启动；
> 面板上一个按钮可以一键**隐藏 / 恢复**桌面图标。

## 功能

- 面板列出桌面（用户桌面 + 公共桌面）全部项目：真实图标、名称、打开次数
- 搜索框：打一个字就实时筛（名字 + 快捷方式目标的 exe 名），回车打开第一个，Esc 先清空再收起
- 排序切换：频率（多→少）/ A-Z 字母正序 / Z-A 字母倒序 / 最近打开（中文按拼音）
- 点击打开（ShellExecute），字体的大小/次数字段来自频率统计
- 频率统计：
  - 面板内点击 → 每次 +1
  - 后台常驻线程每 3 秒对比运行中的 exe 集合（只对新 PID 查路径并缓存），任何方式启动都会被计入
  - 首次运行读取 UserAssist 历史作为种子（系统没记录则为空）
  - 数据存在 `%APPDATA%\com.xiaodi.desktidy\usage.json`
- 一键隐藏 / 恢复桌面图标（操作 `SysListView32` 窗口，不改注册表）
- 托盘常驻：左键显示面板，右键菜单可显示/隐藏、切换桌面图标、退出；关闭按钮 = 收进托盘；面板内 `Esc` 收起
- 头顶拖拽移动位置
- 右上角 ⚙ 设置：面板名称可改；材质（云母 Mica / 亚克力 Acrylic / 模糊 Blur / 无）；颜色主题（深色 / 浅色 / 跟随系统）；存在 localStorage
- 右键图标可重命名（显示名 + 参与搜索，清空即恢复原名）
- 圆角由 DWM（DWMWA_WINDOW_CORNER_PREFERENCE）画，不再出现 CSS 圆角外的方形模糊小角

## 开发环境

- Windows 11 x64、WebView2 Runtime（系统自带）
- bun（已装）
- Rust（stable-msvc）+ VS 2022 生成工具（C++ 工作负载）
- 国内网络：npm 走 `bunfig.toml` 里的 npmmirror，cargo 走 `%USERPROFILE%\.cargo\config.toml` 里的 rsproxy

## 常用命令

```powershell
bun install          # 装前端依赖
bun run tauri dev    # 开发模式（热更新）
cargo test --manifest-path src-tauri/Cargo.toml --lib   # Rust 单元测试（含真实桌面枚举/图标显隐）
bun run tauri build  # 打 NSIS 安装包 → src-tauri/target/release/bundle/nsis/
```

## 结构

```
src/App.tsx                  面板前端：图标网格、频率排序、隐藏桌面图标、拖拽
src-tauri/src/lib.rs         入口：窗口形态、托盘、命令注册
src-tauri/src/desktop.rs     桌面枚举 / .lnk 解析 / Shell 图标 / 打开
src-tauri/src/usage.rs       频率统计（点击 + 进程监听 + UserAssist）、桌面图标显隐
src-tauri/capabilities/default.json  权限白名单
```

## 已知限制

- 仅 Windows
- 频率统计是「exe 从没运行 → 运行中」算一次；开机就常驻的程序（如微信）之后从面板点开会由点击计数补上
- 从面板点击启动后 20 秒内，同名 exe 的进程启动会被忽略，避免一次启动记两次
- 未做开机自启（需手动把 exe 或快捷方式放进「启动」文件夹）

## 下一步（待定）

- 开机自启开关
- 收纳目录（把快捷方式真正移进一个文件夹）
- 右键菜单（打开所在位置 / 删除快捷方式等）
