# 超星学习通工具集 · xuexitongScript

用 Windows 桌面端同步课程、查看章节进度、安排学习队列。你可以直接使用内置的本地引擎，也可以连接自己部署的 Web 控制台。

**桌面端 v1.1.0 · Windows x64**　[下载安装版 · 90.1 MiB](https://github.com/MiaTxxx/xuexitongScript/releases/download/desktop-v1.1.0/-1.1.0-win-x64-setup.exe)　|　[下载便携版 · 82.2 MiB](https://github.com/MiaTxxx/xuexitongScript/releases/download/desktop-v1.1.0/-1.1.0-win-x64-portable.exe)　|　[版本说明](https://github.com/MiaTxxx/xuexitongScript/releases/tag/desktop-v1.1.0)

安装版可选择安装目录并创建快捷方式。便携版下载后直接运行。两种版本都内置运行环境，在本地打开课程需要 Microsoft Edge 或 Google Chrome。

<details>
<summary>如何校验下载的文件？</summary>

v1.1.0 的两个 Windows 文件均未签名。打开下载目录，在 PowerShell 中运行以下命令，将结果与对应文件的 SHA-256 比对。文件重命名后，请将命令中的文件名替换为实际名称。

```powershell
Get-FileHash -Algorithm SHA256 -LiteralPath '.\-1.1.0-win-x64-setup.exe' | Format-List
Get-FileHash -Algorithm SHA256 -LiteralPath '.\-1.1.0-win-x64-portable.exe' | Format-List
```

| 文件 | SHA-256 |
| --- | --- |
| 安装版 | `C776503FE03A131FEA1398AEBBE79087D35D45532207B4C96B9FD0812E28FAC5` |
| 便携版 | `69F30DDAEBACD18481859837EED49C9F232470FCBAC21262D204C97F6206FDC1` |

</details>

## 第一次使用

1. 打开桌面端，确认标题栏显示 **本地引擎**。点击左下角账号卡片，使用学习通 App 扫码登录。
2. 进入 **选课与队列**，点击 **同步课程**。可以按课程名或教师姓名搜索。
3. 点击课程名称查看章节。选择 **从此节开始** 可以指定起点。想先了解完成情况，可以打开 **课程体检**。
4. 在 **实时进度** 查看当前章节、已完成节数和预计剩余时间。离开电脑前，按需选择 **暂停** 或 **停止任务**。

![选课与队列页面，左栏按课程或教师搜索，右栏显示章节，底部显示接力队列](img/desktop-1.1-courses.png)

*桌面端 v1.1.0 截图，课程和账号均为演示数据。*

## 桌面端常用操作

| 想做什么 | 从哪里操作 |
| --- | --- |
| 继续上次的课程 | 在 **实时进度** 的空闲页点击 **继续学习** |
| 安排多门课程 | 在 **选课与队列** 点击 **排队**，在底部队列调整顺序。有空位时课程可能立即启动 |
| 导入课程链接 | 展开 **通过链接添加**，粘贴课程页或播放页地址，点击 **解析章节** |
| 排查任务中断 | 展开 **运行日志**，点击错误计数筛选错误，可按关键词搜索并导出筛选结果 |
| 切换主题或调整字号 | 打开 **设置 → 外观与主题**，选择强调色、界面密度和内容缩放比例 |
| 调整关闭窗口后的行为 | 打开 **设置 → 常规与通知**，选择最小化到系统托盘或退出程序 |
| 查看测验记录和模型用量 | 打开 **学习统计**，查看记录、Token 用量和预估费用 |

### 迷你窗

课程运行时，点击 **实时进度** 右上角的 **迷你窗**。拖动顶部可移动窗口，底部可调透明度、暂停或继续。点击 **恢复窗口** 回到原来的位置和大小。

![迷你窗显示课程名、章节、进度、剩余时间和暂停按钮](img/desktop-1.1-mini.png)

### 本地引擎与远程服务器

本地引擎随桌面端启动，课程在当前电脑上运行。打开 **设置 → 运行环境 → 打开数据目录** 可以查看本地引擎的数据。桌面端和独立运行的 CLI 分别保存配置和登录状态。

连接已有服务器时，点击标题栏的环境名称，添加服务器地址并登录控制台。切换环境后，先核对当前账号，再同步课程。服务器登录与学习通登录分别管理。

> [!IMPORTANT]
> 测验和考试相关功能包含自动提交选项。使用前请核对学习偏好和提交设置，遵守学校及课程的使用规则。启用第三方 AI 服务后，题目文字和图片可能发往所配置的服务并产生费用。

## 其他使用方式

| 场景 | 运行环境 | 入口 |
| --- | --- | --- |
| 在终端使用交互菜单 | Windows 或 Linux，Node.js 22+，Edge 或 Chrome | [命令行手册](desktop-cli/README.md) |
| 自行部署多用户 Web 控制台 | Node.js 22+ 和浏览器，支持 Linux 服务器 | [部署、配置与排障](desktop-cli/README.md) |
| 在浏览器课程页使用 V3 | 浏览器控制台或用户脚本管理器 | [V3 源码](v3_optimized.js) · [用户脚本](v3_optimized.user.js) |
| 在 Edge 中使用本地练习工具 | Edge 和本地 Node.js 服务 | [控制台练习版](deepseek-console/README.md) |
| 查阅早期脚本 | V1 / V2 | [历史文档](README_v2.md) |

从仓库根目录运行以下命令可打开 CLI 交互菜单。

```sh
node desktop-cli/src/main.mjs
```

首次使用 Web 控制台时，先为管理员设置独立的强密码。以下命令仅监听本机，启动后在浏览器中打开 <http://127.0.0.1:8765>。

```sh
node desktop-cli/src/main.mjs --set-web-password "<请替换为你的管理员密码>"
node desktop-cli/src/main.mjs --web --host 127.0.0.1 --port 8765
```

如需远程访问，请为控制台配置 HTTPS 和访问控制。配置文件和数据目录中可能包含登录信息、推送令牌和 API 密钥，请勿将它们提交到仓库。

## 从源码构建桌面端

在 Windows 上准备 Git、Node.js 22 和 pnpm。克隆完整仓库，桌面端构建会从相邻的 `desktop-cli/src/` 读取引擎模块。

```powershell
git clone https://github.com/MiaTxxx/xuexitongScript.git
cd xuexitongScript/desktop-app
pnpm install
pnpm dev
```

在 `desktop-app/` 目录中可按需运行下列命令。

| 命令 | 用途 |
| --- | --- |
| `pnpm run typecheck` | 检查 TypeScript 类型 |
| `pnpm run build` | 同步引擎、准备图标、检查类型并构建前端 |
| `pnpm run build:win` | 生成 Windows x64 安装版和便携版，输出到 `desktop-app/release/` |

桌面端采用 Electron、React 和 TypeScript。窗口管理与系统托盘位于 [electron/](desktop-app/electron/)，界面位于 [src/](desktop-app/src/)。更多开发说明见[桌面端手册](desktop-app/README.md)。

## 常见问题

**同步后找不到课程怎么办？**

核对标题栏的运行环境和左下角账号，清空搜索框，再点击 **同步课程**。如果登录已过期，点击账号卡片重新扫码。

**为什么章节目录出现在课程列表下方？**

桌面端按内容区宽度切换布局。放大窗口、收起侧栏或调低内容缩放比例，可以让课程和章节并排显示。

**关闭窗口后，任务为什么还在运行？**

默认关闭行为是最小化到系统托盘。点击托盘图标恢复窗口，进入 **实时进度** 停止任务。远程任务由对应服务器管理。

**反馈问题需要提供什么？**

请附上客户端版本、系统版本、运行环境、复现步骤和相关错误信息。分享截图或日志前，请隐去账号、二维码、Cookie、API 密钥和服务器凭据。[提交问题](https://github.com/MiaTxxx/xuexitongScript/issues)
