# DeskTidy（工作名）

桌面文件整理工具 · Windows · Tauri 2 + React + TypeScript + Rust

> 原型 v0.1：只读体检。选一个文件夹 → 看文件数量 / 体积 / 类型分布 / 最占地方的条目。
> **本版本不移动、不删除、不重命名任何文件。**

## 开发环境

- Windows 11 x64、WebView2 Runtime（系统自带）
- Node LTS（可选）、bun（已装）
- Rust（stable-msvc）+ VS 2022 生成工具（C++ 工作负载）
- 国内网络：npm 走 `bunfig.toml` 里的 npmmirror，cargo 走 `%USERPROFILE%\.cargo\config.toml` 里的 rsproxy

## 常用命令

```powershell
bun install          # 装前端依赖
bun run tauri dev    # 开发模式（热更新）
bun run tauri build  # 打 NSIS 安装包 → src-tauri/target/release/bundle/nsis/
```

## 结构

```
src/                 前端（React）：App.tsx 只有一个页面
src-tauri/src/lib.rs 后端：scan_dir 命令（walkdir 遍历 + 分类统计）
src-tauri/capabilities/default.json  权限白名单（只开了 dialog）
```

## 下一步（待定）

- 规则引擎：按扩展名/日期/大小/关键词生成「整理方案」，先预览再执行
- 执行层：事务日志 + 一键撤销
- 重复文件：大小分组 + 哈希比对
