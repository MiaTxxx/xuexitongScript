# 学习通桌面端（`desktop-app`）

基于 **Electron + React + TypeScript + Vite + Tailwind CSS** 构建的双模一体 Windows 11 原生 Fluent 风格桌面客户端。  
**严格零侵入**：不修改仓库中原有的 [`../desktop-cli/`](../desktop-cli/README.md) 源码与数据，也不改动已部署的远程 `--web` 服务器。

## 核心特性

- **双模一体**：
  - **本地引擎**：自动将 `../desktop-cli/src/` 的 11 个 `.mjs` 模块按 SHA-256 单向同步到 `%APPDATA%/xuexitong-desktop/engine/src/`（数据隔离于 `%APPDATA%/xuexitong-desktop/engine/data/`），在独立 `utilityProcess` 中绑定 `127.0.0.1:<随机端口>` 并使用每次启动随机生成的密码自动免登。
  - **远程服务器客户端**：支持添加、测速、编辑、删除并随时切换多台已部署的 `--web` 服务器，凭据经 Electron `safeStorage` 加密存储，支持管理员多账号代管（`X-Act-As`）。
- **Windows 11 原生 Fluent UI**：默认浅色柔灰层次（支持浅色 / 深色 / 跟随系统三态切换）、自定义无边框标题栏、环境胶囊切换器与 8 个完整业务视图（实时进度、选课与队列、考试辅助、课程体检、战绩账单、学习通登录、设置、用户与监控）。
- **考试辅助独立置顶副窗**：处于远程服务器视角时自动拦截并引导一键切回本地引擎；本地启动考试辅助时自动（或手动）在右侧弹出 Always-on-Top 窄边栏核对卡，按风险置顶筛选、展开依据与分歧候选，考场页面零 DOM 污染。
- **原生桌面集成**：系统托盘常驻（点击关闭最小化到托盘继续挂课，完全退出时通过 IPC 通知本地引擎优雅落盘并回收 Chrome）、单实例锁、Windows 原生桌面通知（带冷却与失焦判定）、开机自启动（`openAtLogin`）、实时诊断画面预览抽屉（支持定时轮询与另存 PNG）。

## 开发与同步命令

```powershell
cd desktop-app

# 安装依赖
pnpm install

# 手动从 ../desktop-cli/src/ 只读同步最新引擎代码（pnpm dev / build 会自动执行）
pnpm run sync-engine

# 启动本地开发模式（Vite + Electron）
pnpm run dev

# 仅执行 TypeScript 类型检查与前端构建
pnpm run build

# 打包 Windows x64（输出 NSIS 安装包与绿色便携版到 release/）
pnpm run build:win
```

## 目录说明

- `electron/`：Electron 主进程、沙箱预加载脚本（`preload.cjs`）、独立本地引擎 worker（`engine-worker.mjs`）、`safeStorage` 档案存储、HTTP/SSE 主进程代理、窗口管理（主窗 + 考试置顶副窗）与系统托盘通知。
- `src/`：React + TypeScript 渲染进程（`styles/fluent.css`、`services/client.ts`、`components/`、`pages/`）。
- `shared/types.ts`：主进程与渲染进程共享类型定义。
- `scripts/`：`sync-engine.mjs`（只读同步 `desktop-cli/src/`）、`generate-icons.mjs`（生成 `.ico` / 托盘 `.png`）、`dev-runner.mjs`。
- `release/`：打包生成的 Windows x64 NSIS 安装包与 Portable 可执行文件（已忽略，不入库）。
