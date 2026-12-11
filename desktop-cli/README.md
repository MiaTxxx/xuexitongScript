# `desktop-cli` 完整使用、部署与技术参考手册

<p align="center">
  <img alt="Version" src="https://img.shields.io/badge/version-1.0.0-0ea5e9" />
  <img alt="Node.js" src="https://img.shields.io/badge/Node.js-22%2B%20(SEA%20for%20.exe)-339933?logo=node.js&logoColor=white" />
  <img alt="Zero Dependencies" src="https://img.shields.io/badge/dependencies-0-10b981" />
  <img alt="Tests" src="https://img.shields.io/badge/E2E%20Suites-18%20groups-6366f1" />
</p>

> 返回仓库总览：[根目录 `README.md`](../README.md)

`desktop-cli` 是本仓库的主力版本：零第三方 npm 依赖，通过 WebSocket 原生 CDP 协议驱动系统 Microsoft Edge 或 Google Chrome，将**无头后台刷课**、**混合任务点清扫（视频 / 音频 / PPT / 直播回放）**、**AI 视觉识题与 3 路共识章节测验**、**多用户远程 Web 控制台（`--web`）**以及**本地可见窗口考试辅助（`--exam`）**整合在同一套 ESM 代码中，并可打包为 Windows 绿色便携单文件 `.exe`。

---

## 目录

- [运行环境要求](#运行环境要求)
- [命令行参数（CLI Flags）](#命令行参数cli-flags)
- [Windows 本地交互式使用指南](#windows-本地交互式使用指南)
  - [主菜单按键一览](#主菜单按键一览)
  - [登录方式说明](#登录方式说明)
  - [实时刷课单键控制](#实时刷课单键控制)
- [三种运行模式说明](#三种运行模式说明)
- [考试辅助模式深度说明](#考试辅助模式深度说明)
- [AI 接口、视觉识题与共识机制](#ai-接口视觉识题与共识机制)
- [多用户远程 Web 控制台（`--web`）](#多用户远程-web-控制台--web)
- [Linux 服务器 24×7 部署指南（脱敏模板）](#linux-服务器-247-部署指南脱敏模板)
  - [1. 安装 Node.js 22 与 Google Chrome](#1-安装-nodejs-22-与-google-chrome)
  - [2. 部署源码与目录初始化](#2-部署源码与目录初始化)
  - [3. 检测无头浏览器与 H.264 解码](#3-检测无头浏览器与-h264-解码)
  - [4. 初始化管理员密码](#4-初始化管理员密码)
  - [5. 低配服务器内存 / zram 建议](#5-低配服务器内存--zram-建议)
  - [6. 配置 `systemd` 常驻服务](#6-配置-systemd-常驻服务)
  - [7. 安全升级与备份流程](#7-安全升级与备份流程)
  - [8. 防火墙与 Nginx HTTPS 反向代理（含 SSE 配置）](#8-防火墙与-nginx-https-反向代理含-sse-配置)
- [数据目录与配置文件全量字段表](#数据目录与配置文件全量字段表)
  - [`data/` 目录结构](#data-目录结构)
  - [`data/config.json` 字段说明](#dataconfigjson-字段说明)
  - [`data/users/<userId>/prefs.json` 字段说明](#datausersuseridprefsjson-字段说明)
  - [完整脱敏 `config.json` 示例](#完整脱敏-configjson-示例)
- [推送通知配置（7 种渠道）](#推送通知配置7-种渠道)
- [Web 控制台完整 HTTP / SSE 接口清单](#web-控制台完整-http--sse-接口清单)
- [架构设计与开发者参考](#架构设计与开发者参考)
  - [11 个源码模块清单（按合并顺序）](#11-个源码模块清单按合并顺序)
  - [CDP 双向通信与生命周期约束](#cdp-双向通信与生命周期约束)
  - [构建 Windows 便携单文件 `.exe`](#构建-windows-便携单文件-exe)
  - [18 组自动化回归测试一览](#18-组自动化回归测试一览)
- [实战排障手册](#实战排障手册)
- [免责声明](#免责声明)

---

## 运行环境要求

| 场景 | 操作系统 | Node.js | 浏览器 | 备注 |
|---|---|---|---|---|
| 便携版 `.exe`（桌面刷课 / 考试 / 本地 Web） | Windows 10 / 11 (x64) | 无需安装 | 系统 Edge 或 Chrome | 兼容传统 `conhost.exe` 与 Windows Terminal |
| 源码运行（桌面 CLI / Web 服务） | Windows / Linux | **Node.js 22+**（需内置 `fetch` 与 `WebSocket`） | Edge 或 Google Chrome | 浏览器需支持 H.264/MP4（`avc1.42E01E`） |
| 考试辅助模式（`--exam` / 菜单 `[E]`） | 带图形桌面的 Windows / Linux | 源码运行需 22+ | Edge 或 Google Chrome | **无桌面 Linux 会直接报错提示，禁止无头考场** |
| 构建单文件 `.exe`（`build-exe.mjs`） | Windows | 支持 `--build-sea=<json>` 的 Node.js | — | 零 npm 安装，直接执行脚本即可 |

快速环境体检：

```bash
node desktop-cli/src/main.mjs --check-browser
node desktop-cli/src/main.mjs --status
```

预期 `--check-browser` 输出类似：`BROWSER_OK Google Chrome H264=probably`（若 `H264=` 为空，请更换官方 Google Chrome / Edge，而非缺少专有解码器的精简 Chromium）。

---

## 命令行参数（CLI Flags）

源码方式用 `node desktop-cli/src/main.mjs <参数>`，便携版用 `.\desktop-cli\dist\xuexitong-cli.exe <参数>`，所有键值参数均支持空格与 `=` 两种写法（如 `--port 8765` 或 `--port=8765`）：

| 参数 | 说明 | 示例 |
|---|---|---|
| *(无参数)* | 启动终端交互式主菜单（Windows 推荐直接双击 `.exe`） | `xuexitong-cli.exe` |
| `--login` | 纯终端登录学习通（账号密码或二维码扫码） | `xuexitong-cli.exe --login` |
| `--status` | 检测版本、配置文件路径、浏览器探测结果与登录态 | `xuexitong-cli.exe --status` |
| `--check-browser` | 真实拉起一次无头浏览器并检测 H.264 (`avc1.42E01E`) 播放能力 | `xuexitong-cli.exe --check-browser` |
| `--url <URL>` | 直接以无头后台模式学习指定课程页或 `/mycourse/studentstudy` 播放页 | `xuexitong-cli.exe --url "https://mooc1.chaoxing.com/..."` |
| `--mode <full\|v3>` | 覆盖本次运行模式（`full` 完整版 / `v3` 纯视频版） | `--mode full` |
| `--speed <倍速>` | 覆盖本次播放倍速（建议 `1.0`～`2.0`） | `--speed 2.0` |
| `--exam` | 启动本地完整可见窗口的**考试辅助模式**（`--url` 可选，留空进学习通首页） | `xuexitong-cli.exe --exam` |
| `--web` | 启动多用户远程 Web 控制台（适合服务器 24×7 常驻） | `node desktop-cli/src/main.mjs --web` |
| `--host <地址>` | 指定 `--web` 监听地址（默认 `0.0.0.0`） | `--host 127.0.0.1` |
| `--port <端口>` | 指定 `--web` 监听端口（范围 `1`～`65535`，默认 `8765`） | `--port 8765` |
| `--set-web-password <密码>` | 初始化或重置 `admin` 管理员 Web 密码（可单独执行，也可与 `--web` 同传） | `--set-web-password "StrongPass!123"` |
| `-v`, `--version` | 打印应用名称与版本号 | `xuexitong-cli.exe --version` |
| `-h`, `--help` | 打印帮助信息与当前 `config.json` 绝对路径 | `xuexitong-cli.exe --help` |

---

## Windows 本地交互式使用指南

全部终端界面均采用纯 ASCII 边框与无闪屏局部刷新，原生适配 Windows 传统黑框（`conhost.exe`）与 Windows Terminal；会话日志同步写入 `data/latest.log`。

### 主菜单按键一览

| 按键 | 功能 |
|---|---|
| `1` | 后台获取已选课程列表，输入序号直接开始无头静音学习 |
| `2` | 直接粘贴学习通课程页或 `/mycourse/studentstudy` 播放页 URL 开始 |
| `L` | 快速继续上次学习的课程（已有 `lastCourseUrl` 时显示） |
| `E` | 启动**考试辅助模式**（本地可见窗口 · 3 路共识补答空白题 · 绝不自动交卷） |
| `3` | 登录 / 切换 / 注销学习通账号（账号密码 / 扫码 / 清除 Cookie） |
| `4` | 快速切换默认运行模式（`full` 完整版 ↔ `v3` 纯视频版） |
| `5` | DeepSeek / OpenAI 兼容测验助手设置（`[1]` API Key、`[2]` 模型、`[3]` Base URL、`[4]` 思考模式、`[5]` 自动提交、`[6]` 测试连通性） |
| `6` | 播放倍速与浏览器设置（`[1]` V3 倍速、`[2]` 完整模式倍速、`[3]` 无视频跳节、`[4]` 自定义 Edge/Chrome 路径） |
| `0` | 退出程序（亦支持输入 `exit` / `quit`） |

### 登录方式说明

1. **账号密码登录**：终端输入手机号/超星号与密码（自动勾选 7 天保持登录），全程不弹浏览器窗口。
2. **扫码登录**：
   - Windows 默认通过 `qr-viewer.mjs` 弹出原生 WinForms 清晰二维码图片小窗（非浏览器窗口），扫码确认后自动秒关；
   - 按 `t` 可切换为纯终端 ASCII 色块二维码，适合 SSH 或无窗环境。
3. **Web 端登录**：`--web` 控制台支持页面实时拉取/刷新二维码图片，也支持直接粘贴导入 Cookie JSON。
4. **会话持久化与隔离**：登录态保存在 `data/cookies.json`（多用户模式下为 `data/users/<userId>/cookies.json`）。每次启动浏览器都会新建独立的临时 `--user-data-dir`，退出时自动清理，彻底避免与日常 Edge/Chrome 多实例锁冲突。

### 实时刷课单键控制

| 按键 | 功能 |
|---|---|
| `n` | 手动切换到下一小节 / 下一步 |
| `p` | 暂停 / 恢复后台播放 |
| `r` | 重新向当前页面注入并接管控制器 |
| `+` / `-` | 实时调整播放倍速（`1.0x` / `1.25x` / `1.5x` / `2.0x`） |
| `m` | 实时切换 `完整版 (V3+DeepSeek)` 与 `V3 纯视频` 模式 |
| `a` | 开关「无视频小节自动跳过」 |
| `q` | 调用 `inspectQuiz()` 识别并打印当前页章节测验题目 |
| `s` | 将当前无头浏览器页面保存为诊断截图到 `data/` |
| `x` / `Ctrl+C` | 安全保存 Cookie、关闭后台浏览器并返回主菜单 |

---

## 三种运行模式说明

| 模式 | 浏览器窗口 | 视频 / 音频 / PPT / 直播 | 章节测验 / 考题 | 自动切节 / 交卷 | Watchdog 90 分钟回收 |
|---|---|---|---|---|---|
| `full`（默认） | `--headless=new` 后台无头静音 | 全部支持；单页签混合页自动跳过已通过视频并顺次清完剩余任务 | 自动识题（含加密字体/配图裁剪、折叠填空、主观题）+ 3 路共识投票 | 默认全自动提交（含填空/简答）并自动切节；可改为提交前人工确认 | 开启 |
| `v3` | `--headless=new` 后台无头静音 | 自动播完视频并切节（跳过同页签测验） | 跳过章节测验（最多尝试 3 次防循环） | 仅切节，不交卷 | 开启 |
| `exam` | **完整可见窗口**（保留地址栏与标签栏，取消 `--app=`） | 不干预 | 跳过已有草稿，每批 12 题 3 路共识 + 平票仲裁 + 视觉识题 | **硬拦截一切自动翻页与自动交卷** | 关闭（禁止崩溃自动重启与后台空页回收） |

---

## 考试辅助模式深度说明

可通过三种方式启动（URL 均为可选，留空默认打开学习通首页）：
1. 交互菜单按 `[E]`；
2. 命令行 `xuexitong-cli.exe --exam` 或 `xuexitong-cli.exe --exam --url "https://mooc1.chaoxing.com/exam-ans/..."`；
3. 本地 `--web` 控制台「选课启动」勾选 **考试辅助模式**。

### 7 项核心设计与安全边界

1. **本地完整可见浏览器窗口**：`ManagedBrowser` 关闭 `appMode`（取消 `--app=`），保留地址栏、标签栏与舒适窗口尺寸，方便用户在真实窗口内核对与手动交卷；无图形桌面的 Linux 环境直接给出明确报错提示。
2. **自由进场 + 无限等待 + 自动追焦新标签页**：取消 40 秒等待超时限制；用户可在首页自行登录、进课并点击「进入考试」，Watchdog 自动检测并挂载新弹出的考场标签页。
3. **已有草稿保护**：进场时已勾选选项或已填写非空文本/富文本内容的题目直接跳过并写入锁定集合，既不覆写也不消耗 Token。
4. **3 路独立并发共识 + 视觉识题 + 独立账单**：考试模式不走 `isVideoQuiz` 快速通道，统一使用 3 路独立并发投票 + `1:1:1` 平票深度仲裁，正常启用思考推理，遇到图片题或 `.font-cxsecret` 加密字体自动裁剪视觉转录，账单单独记录为 `kind: "exam"`。
5. **大卷分批 + 被动翻页 + 单题容错**：默认每批 12 题（`examBatchSize`，范围 `1`～`25`）边算边填，突破章节测验 50 题上限并降低输出截断风险；人工翻到未做过的新题屏时，轻量被动轮询仅自动补答未见过的题目（按题卡签名 `examSolvedSignatures` 永久去重锁定，绝不自动翻页）；单题校验或回填失败仅标记异常跳过，不中断其余题目。
6. **永久交还控制权 & 硬拦截自动交卷**：无自动回写覆写轮询，已处理题目锁定后用户任意修改都不会被覆盖；代码层对 `_submitQuiz()` 与 `nextUnit()` 做硬拦截。
7. **考场零 DOM 污染 & 外部风险分级核对视图**：绝不往考场页面插入任何悬浮按钮或标注元素。CLI 终端实时输出分级汇总表，Web 控制台通过 SSE 实时渲染「考试核对卡片」，按风险从高到低置顶：

   `异常未填 (error)` > `平票仲裁 (arbitrated)` > `2:1 多数决 (majority)` > `主观题 (subjective)` > `已有草稿跳过 (skipped_draft)` > `3:0 全一致 (unanimous)`

```mermaid
sequenceDiagram
    actor User as 考生（本地可见窗口）
    participant WD as runner.mjs Watchdog
    participant Page as page-agent.mjs (exam)
    participant AI as deepseek.mjs (3路共识)
    participant UI as CLI 汇总表 / Web 核对卡片

    User->>WD: 启动 --exam（可不传 URL）
    WD->>User: 打开完整可见 Edge/Chrome（保留地址栏与标签栏）
    User->>User: 登录并点击「进入考试」（弹出新标签页）
    WD->>Page: 自动追焦考场标签页并注入控制器（零 DOM 污染）
    Page->>Page: 扫描当屏题目 → 跳过已有草稿 → 锁定签名 → 每批 12 题
    Page->>AI: 请求批答案（含图/加密字体先逐题裁剪截图）
    AI-->>Page: 3 路投票 / 平票仲裁结果 + tier / analysis / candidates
    Page->>Page: 单题容错回填空白题（绝不覆盖人工修改）
    Page-->>UI: 推送 examReviewReport（按风险置顶展示）
    User->>User: 人工翻页（仅补答未做新题）→ 核对 → 手动交卷
```

---

## AI 接口、视觉识题与共识机制

- **接口协议**：标准 OpenAI Chat Completions JSON 接口（`<baseUrl>/chat/completions`），填写你自己的 `baseUrl`（例如 `https://your-api-base/v1`）、`apiKey` 与 `model` 即可，支持任意兼容该协议的官方或自建/中转服务。
- **支持题型**：
  - 客观题：`单选题`、`多选题`、`不定项选择题`、`判断题`（兼容无字母 `对/错`、`正确/错误` 按钮及顿号分隔选项）。
  - 填空题：`填空题`（兼容普通 `input` / `textarea`、可见 UEditor、学习通新版折叠在 `display: none` 的 `.textDIV` 内 UEditor，以及尚未挂载 `iframe` 的懒加载 `answerEditor*` `textarea`）。
  - 主观题：`简答题`、`论述题`、`问答题`、`名词解释`、`材料分析题`、`计算题`、`主观题`、`分析题`、`应用题`、`辨析题`、`案例分析题`。
- **视觉识题策略（`visionQuiz`）**：
  - `auto`（推荐默认）：检测到 `.font-cxsecret` 自定义加密字体或有效内容图片时自动逐题滚动裁剪截图（避开顶部吸顶栏，长题最多多段切片），先转录为干净题干再推理；纯明文题直接文本请求以节省 Token。
  - `always`：强制所有题目启用截图转录。
  - `off`：关闭截图转录，仅发送 DOM 提取文本（遇到加密字体或电路图/公式图准确率会显著下降）。
- **准确率策略（`quizAccuracyMode`）**：
  - `high`（默认）：并发 3 路独立推理 + 多数投票，出现 `1:1:1` 平票时追加深度仲裁。
  - `standard`：单路请求，速度更快、Token 消耗约为 `high` 模式的 1/3。
- **视频中途弹题（in-video quiz）**：先请求 AI 给出建议选项（单路快速模式，记入账单 `video_quiz` 类别）；若未通过或未配置 Key，自动顺序试错（多选题在 2～5 个选项时枚举全部非空组合）直至关闭弹题并恢复播放。
- **自动提交策略**：
  - `autoSubmit`（默认 `true`）：客观题自动提交；设为 `false` 则所有章节测验提交前暂停等待确认。
  - `confirmSubjective`（默认 `false`）：含填空/简答题时默认由 AI 填完即自动提交；若需要提交前人工把关，在 Web 控制台「参数设置」勾选开启即可。
  - 在 Web 控制台修改 `autoSubmit`、`confirmSubjective`、`autoAdvanceNoVideo`、`autoCompleteDocAudio`、`mode` 或倍速后，会**立即热同步**至运行中的会话，无需重启；且每次切换进入「参数设置」页签时会自动同步服务端最新值。

---

## 多用户远程 Web 控制台（`--web`）

启动 `node desktop-cli/src/main.mjs --web --host 0.0.0.0 --port 8765` 后，内置单页控制台包含以下功能标签页：

| 标签页 | 能力说明 |
|---|---|
| **实时进度** | 实时课程/章节/小节进度条、视频倍速与状态徽章、预计剩余时长估算、远程控制按钮（暂停/继续、下一节、重新接管、调倍速、切模式、无视频跳节、诊断截图、停止）、实时滚动日志（SSE 推送）、待确认提交卡片（开启人工确认时）以及**考试核对卡片** |
| **选课启动** | 拉取已选课程列表与章节明细、一键启动后台学习、粘贴自定义 URL、加入**自动接力队列**（支持排队课程管理、拖拽/上下移、重试与立即调度）、本地桌面端勾选「考试辅助模式」 |
| **课程体检** | **只读扫描**已选课程的任务点完成率、小节完成数、期末考试解锁状态/条件与倒计时（结果缓存至 `overview-cache.json`） |
| **战绩账单** | 统计累计作答次数、得分、Prompt / Completion / Total Token 与按 `tokenPricePerMillionUsd` 估算的费用，支持按 `chapter` / `video_quiz` / `exam` 类别与用户维度查看 |
| **扫码登录** | 在线生成/刷新/取消学习通登录二维码、查看已保存登录态、支持直接粘贴导入 Cookie JSON 或退出当前学习通账号 |
| **参数设置** | 个人偏好（每个用户独立保存至 `prefs.json` 并热同步）与全局设置（仅 `admin` 可见：AI 接口、思考/视觉/高精度开关、最大并发会话数、开机自动恢复、Token 单价、7 渠道推送通知与测试推送） |
| **用户与接力** | 仅 `admin` 可见：创建/删除子用户、重置密码、强制停止指定用户会话、一键安全回收全部空闲/非测验期浏览器、**管理员代管切换**（选择任意用户后以代管视角操作其登录/选课/日志）、以及服务器 CPU / 内存 / swap / zram / 磁盘实时监控 |

---

## Linux 服务器 24×7 部署指南（脱敏模板）

> [!NOTE]
> 以下所有路径、地址、密码与 Token 均为通用示例占位符，请按你的实际服务器环境替换。以下流程以 **Ubuntu 22.04 / 24.04 / 26.04 或 Debian 12** 为例。

### 1. 安装 Node.js 22 与 Google Chrome

推荐安装 **Google Chrome Stable** 而非 Ubuntu Snap 版 Chromium（Snap Chromium 往往缺少 H.264 专有解码器，且在 systemd 无头容器下更容易出现权限/沙箱异常）：

```bash
# 更新基础工具
sudo apt-get update
sudo apt-get install -y curl ca-certificates gnupg fonts-noto-cjk

# 安装 Node.js 22 LTS（NodeSource）
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt-get install -y nodejs
node --version   # 确认 >= v22.x

# 安装 Google Chrome Stable（x86_64）
curl -fsSL https://dl.google.com/linux/linux_signing_key.pub | sudo gpg --dearmor -o /usr/share/keyrings/google-chrome.gpg
echo "deb [arch=amd64 signed-by=/usr/share/keyrings/google-chrome.gpg] https://dl.google.com/linux/chrome/deb/ stable main" \
  | sudo tee /etc/apt/sources.list.d/google-chrome.list
sudo apt-get update
sudo apt-get install -y google-chrome-stable
google-chrome-stable --version
```

> [!TIP]
> 安装 `fonts-noto-cjk` 非常重要：遇到加密字体/配图测验需要截图转录时，缺少中文字体会导致部分页面文字渲染成方框（□），影响视觉识题准确率。

### 2. 部署源码与目录初始化

服务器只需 `desktop-cli/src/` 目录，无需 `node_modules`：

```bash
sudo mkdir -p /opt/xuexitong-cli/src /opt/xuexitong-cli/data
sudo chmod 700 /opt/xuexitong-cli/data

# 方式 A：在服务器上浅克隆后同步 src/
git clone --depth 1 https://github.com/MiaTxxx/xuexitongScript.git /tmp/xuexitongScript
sudo cp -a /tmp/xuexitongScript/desktop-cli/src/. /opt/xuexitong-cli/src/
rm -rf /tmp/xuexitongScript

# 方式 B：或从本地机器通过 scp 直接上传 11 个 .mjs 文件
# scp desktop-cli/src/*.mjs root@<YOUR_SERVER_IP>:/opt/xuexitong-cli/src/

# 校验全部模块在服务器 Node 版本下的语法
for f in /opt/xuexitong-cli/src/*.mjs; do /usr/bin/node --check "$f" || exit 1; done
```

### 3. 检测无头浏览器与 H.264 解码

```bash
/usr/bin/node /opt/xuexitong-cli/src/main.mjs --check-browser
# 期望输出：BROWSER_OK Google Chrome H264=probably
```

### 4. 初始化管理员密码

若不提前设置，首次启动 `--web` 会在终端打印随机生成的 `admin` 密码。建议显式设置强密码（使用 `scrypt` + 随机盐加密落盘）：

```bash
/usr/bin/node /opt/xuexitong-cli/src/main.mjs --set-web-password "<YOUR_STRONG_ADMIN_PASSWORD>"
```

### 5. 低配服务器内存 / zram 建议

每个活跃无头 Chrome 会话通常占用约 `350 MB`～`700 MB` 内存。对于 2 GB 内存的轻量云主机，建议：
- 将 Web 控制台「最大并发会话数（`maxConcurrentSessions`）」设为 `1`～`3`，多余任务交给自动接力队列排队；
- 启用 `zram` 或 2 GB～4 GB swap 分区防止瞬时峰值触发整机 OOM：

```bash
# 快速启用 2G 磁盘 swap（如尚未配置 zram/swap）
sudo fallocate -l 2G /swapfile
sudo chmod 600 /swapfile
sudo mkswap /swapfile
sudo swapon /swapfile
echo '/swapfile none swap sw 0 0' | sudo tee -a /etc/fstab
```

### 6. 配置 `systemd` 常驻服务

新建 `/etc/systemd/system/xxt-server.service`（可根据机器总内存调整 `MemoryHigh` / `MemoryMax` / `MemorySwapMax`；如需仅通过本机 Nginx 反代对外暴露，建议将 `--host` 改为 `127.0.0.1`）：

```ini
[Unit]
Description=Chaoxing Headless Study Web Control Panel
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=/opt/xuexitong-cli
ExecStart=/usr/bin/node /opt/xuexitong-cli/src/main.mjs --web --host 0.0.0.0 --port 8765
Restart=on-failure
RestartSec=5
TimeoutStopSec=15
MemoryHigh=1200M
MemoryMax=1400M
MemorySwapMax=2800M
OOMPolicy=continue
Environment=NODE_ENV=production
Environment=LANG=zh_CN.UTF-8

[Install]
WantedBy=multi-user.target
```

启用并验证服务：

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now xxt-server.service
sudo systemctl status xxt-server.service --no-pager
curl -s http://127.0.0.1:8765/api/health
# 期望输出：{"ok":true,"app":"学习通桌面 CLI","version":"1.0.0","multiUser":true}
```

常用运维命令：

```bash
# 查看服务端实时日志
journalctl -u xxt-server.service -f

# 查看指定用户的实时挂课日志
tail -n 50 -f /opt/xuexitong-cli/data/users/<userId>/latest.log

# 优雅重启（收到 SIGTERM 会自动保存 Cookie 与 lastActiveSessions，重启约 5 秒后自动续播）
sudo systemctl restart xxt-server.service
```

### 7. 安全升级与备份流程

> [!CAUTION]
> 升级时**只覆盖 `/opt/xuexitong-cli/src/`**，切勿删除或覆盖 `/opt/xuexitong-cli/data/`（内含全部用户 Cookie、配置、队列与账单）。

```bash
# 1. 备份当前源码（必要时同步备份 config.json 与各用户 prefs.json）
TS=$(date +%Y%m%d_%H%M%S)
sudo cp -a /opt/xuexitong-cli/src "/opt/xuexitong-cli/src.bak.$TS"

# 2. 将新版本 11 个 .mjs 上传至 /tmp/xxt-new/ 并逐个语法校验
for f in /tmp/xxt-new/*.mjs; do /usr/bin/node --check "$f" || exit 1; done

# 3. 覆盖 src/ 并优雅重启
sudo cp /tmp/xxt-new/*.mjs /opt/xuexitong-cli/src/
rm -rf /tmp/xxt-new
sudo systemctl restart xxt-server.service
sleep 3
curl -s http://127.0.0.1:8765/api/health
```

### 8. 防火墙与 Nginx HTTPS 反向代理（含 SSE 配置）

直接开放端口（仅测试或内网推荐）：

```bash
sudo ufw allow 8765/tcp
```

生产环境推荐使用 Nginx + TLS 证书反向代理（并将 `ExecStart` 改为 `--host 127.0.0.1 --port 8765`）。**务必为 `/api/events` 关闭代理缓冲**，否则 Web 控制台的 SSE 实时日志与进度会延迟卡住：

```nginx
server {
    listen 443 ssl http2;
    server_name xxt.example.com;

    ssl_certificate     /etc/letsencrypt/live/xxt.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/xxt.example.com/privkey.pem;

    location /api/events {
        proxy_pass http://127.0.0.1:8765;
        proxy_http_version 1.1;
        proxy_set_header Connection "";
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_buffering off;
        proxy_cache off;
        chunked_transfer_encoding off;
        proxy_read_timeout 3600s;
    }

    location / {
        proxy_pass http://127.0.0.1:8765;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        client_max_body_size 10m;
    }
}
```

---

## 数据目录与配置文件全量字段表

### `data/` 目录结构

源码运行时位于 `desktop-cli/data/`（便携 `.exe` 运行时位于 `xuexitong-cli.exe` 同级 `data/`）：

```text
data/
├── config.json                 # 全局配置、AI 设置、Web 账号散列、接力队列与推送配置（权限 0600）
├── cookies.json                # 单用户 CLI 模式下的学习通登录态 Cookie
├── login-qr.png                # 单用户 CLI 最近一次扫码二维码缓存
├── latest.log                  # 单用户 CLI 最近一次会话日志
├── quiz-ledger.json            # 全站测验 / 弹题 / 考试战绩与 Token 账单
└── users/                      # --web 多用户隔离目录
    └── <userId>/
        ├── cookies.json        # 该用户的学习通 Cookie
        ├── prefs.json          # 该用户的个人刷课偏好设置
        ├── login-qr.png        # 该用户最近一次登录二维码图片
        ├── overview-cache.json # 该用户最近一次只读课程体检缓存
        └── latest.log          # 该用户最近一次后台会话日志
```

### `data/config.json` 字段说明

| 字段路径 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `mode` | `'full' \| 'v3'` | `'full'` | 默认运行模式（`full` 完整版 / `v3` 纯视频版） |
| `playbackRate` | `number` | `2.0` | `v3` 模式默认播放倍速（学习通最高稳定支持 `2.0x`） |
| `fullModePlaybackRate` | `number` | `2.0` | `full` 模式默认播放倍速 |
| `autoAdvanceNoVideo` | `boolean` | `false` | 遇到无法识别的无视频任务点时是否自动跳过 |
| `browserPath` | `string` | `""` | 自定义 Edge / Chrome 可执行文件路径；留空自动探测 |
| `lastCourseUrl` | `string` | `""` | CLI 模式最近一次学习的课程链接 |
| `lastCourseName` | `string` | `""` | CLI 模式最近一次学习的课程名称 |
| `deepseek.apiKey` | `string` | `""` | OpenAI 兼容接口的 API Key（切勿泄露） |
| `deepseek.baseUrl` | `string` | *(见示例)* | OpenAI 兼容接口根地址（如 `https://your-api-base/v1`，末尾无需斜杠） |
| `deepseek.model` | `string` | `"your-model-name"` | 对话/多模态模型名称（启用视觉识题时需支持图像输入） |
| `deepseek.autoSubmit` | `boolean` | `true` | 章节测验是否自动提交；`false` 则全部测验提交前暂停人工确认 |
| `deepseek.confirmSubjective` | `boolean` | `false` | 含填空/简答题时是否在提交前弹窗人工确认；`false` 为 AI 填完直接自动提交 |
| `deepseek.enableThinking` | `boolean` | `true` | 是否开启思考/推理参数 |
| `deepseek.visionQuiz` | `'auto' \| 'always' \| 'off'` | `'auto'` | 题目视觉裁剪转录模式 |
| `deepseek.quizAccuracyMode` | `'high' \| 'standard'` | `'high'` | `high` 启用 3 路独立并发投票 + 平票深度仲裁；`standard` 为单路请求 |
| `deepseek.examReview` | `boolean` | `true` | 考试辅助高精准复核标记 |
| `server.host` | `string` | `"0.0.0.0"` | `--web` 默认监听地址 |
| `server.port` | `number` | `8765` | `--web` 默认监听端口 |
| `server.maxConcurrentSessions` | `number` | `3` | 同时运行的无头浏览器会话上限 |
| `server.autoQueueEnabled` | `boolean` | `true` | 会话空闲/结束后是否自动调度接力队列下一门课 |
| `server.autoResumeOnBoot` | `boolean` | `true` | 服务重启后是否自动恢复退出前正在运行的 `lastActiveSessions` |
| `server.tokenPricePerMillionUsd` | `number` | `0.025` | 战绩账单估算费用使用的每百万 Token 单价（USD） |
| `server.notify.enabled` | `boolean` | `false` | 全局推送通知总开关 |
| `server.notify.provider` | `string` | `"pushplus"` | 推送渠道标识（见[推送通知配置](#推送通知配置7-种渠道)） |
| `server.notify.target` | `string` | `""` | 推送 Token 或 Webhook URL（界面中脱敏展示） |
| `server.notify.panelUrl` | `string` | `""` | 附带在通知消息中的控制台跳转链接 |
| `server.notify.events` | `object` | 全 `true` | 分事件开关：`courseCompleted`、`queueDispatched`、`subjectiveConfirm`、`pausedOrError`、`loginExpired` |
| `server.lastActiveSessions` | `array` | `[]` | 优雅退出/运行中记录的活跃会话快照（供开机自动续播） |
| `server.taskQueue` | `array` | `[]` | 跨账号自动接力排队课程列表 |
| `server.passwordHash` / `passwordSalt` | `string` | `""` | 管理员密码 `scrypt` 散列与随机盐（自动维护） |
| `server.sessionSecret` | `string` | `""` | 登录会话签名密钥（自动生成，切勿泄露） |
| `server.users` | `array` | `[]` | 多用户账号列表（`id`、`displayName`、`role`、`passwordSalt`、`passwordHash`、`createdAt`） |

### `data/users/<userId>/prefs.json` 字段说明

多用户模式下每个用户拥有独立的偏好文件（不存在时从全局配置继承默认值）：

| 字段 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `mode` | `'full' \| 'v3'` | `'full'` | 个人运行模式 |
| `playbackRate` | `number` | `2.0` | 个人 `v3` 模式倍速 |
| `fullModePlaybackRate` | `number` | `2.0` | 个人 `full` 模式倍速 |
| `autoAdvanceNoVideo` | `boolean` | `false` | 个人无视频任务点自动跳过开关 |
| `autoCompleteDocAudio` | `boolean` | `true` | 是否自动完成 PPT/PDF 文档（仅 `job: true`）与音频任务点 |
| `autoSubmit` | `boolean` | `true` | 个人章节测验自动提交开关 |
| `confirmSubjective` | `boolean` | `false` | 个人含填空/简答题提交前人工确认开关（默认关闭即直交） |
| `lastCourseUrl` | `string` | `""` | 该用户最近一次启动的课程 URL |
| `lastCourseName` | `string` | `""` | 该用户最近一次启动的课程名称 |

### 完整脱敏 `config.json` 示例

<details>
<summary>展开查看可直接参考的脱敏 config.json 模板</summary>

```json
{
  "mode": "full",
  "playbackRate": 2.0,
  "fullModePlaybackRate": 2.0,
  "autoAdvanceNoVideo": false,
  "browserPath": "",
  "lastCourseUrl": "",
  "lastCourseName": "",
  "deepseek": {
    "apiKey": "sk-your-api-key-here",
    "baseUrl": "https://your-api-base/v1",
    "model": "your-vision-capable-model",
    "autoSubmit": true,
    "confirmSubjective": false,
    "enableThinking": true,
    "visionQuiz": "auto",
    "quizAccuracyMode": "high",
    "examReview": true
  },
  "server": {
    "host": "0.0.0.0",
    "port": 8765,
    "maxConcurrentSessions": 3,
    "autoQueueEnabled": true,
    "autoResumeOnBoot": true,
    "tokenPricePerMillionUsd": 0.025,
    "notify": {
      "enabled": true,
      "provider": "pushplus",
      "target": "your-pushplus-token",
      "panelUrl": "https://xxt.example.com",
      "events": {
        "courseCompleted": true,
        "queueDispatched": true,
        "subjectiveConfirm": true,
        "pausedOrError": true,
        "loginExpired": true
      }
    }
  }
}
```

</details>

---

## 推送通知配置（7 种渠道）

在 Web 控制台（`admin` 登录）→「参数设置」→「手机推送通知」中选择渠道、填入 `target` 并点击测试按钮即可生效（内置冷却去重，防止重复异常刷屏）：

| `provider` 值 | 平台 | `target` 填写格式 |
|---|---|---|
| `pushplus` | PushPlus 推送加 | 填写 PushPlus Token（如 `your_pushplus_token`） |
| `serverchan` | Server 酱（Turbo） | 填写 `SendKey`（或完整 `https://sctapi.ftqq.com/<SendKey>.send`） |
| `bark` | Bark（iOS） | 填写 Device Key（自动拼 `https://api.day.app/<key>`）或自建 Bark 完整 URL |
| `feishu` | 飞书群机器人 | 填写自定义机器人 Webhook URL |
| `dingtalk` | 钉钉群机器人 | 填写自定义机器人 Webhook URL（Markdown 格式） |
| `wecom` | 企业微信群机器人 | 填写自定义机器人 Webhook URL（Markdown 格式） |
| `webhook` | 通用 Webhook | 填写接收 JSON `POST` 的任意 HTTP/HTTPS 地址 |

支持 5 类推送事件：`courseCompleted`（课程全部完成）、`queueDispatched`（自动接力调度下一门）、`subjectiveConfirm`（测验待人工确认提交）、`pausedOrError`（硬闯关拦截/异常暂停）、`loginExpired`（学习通登录态失效）。

---

## Web 控制台完整 HTTP / SSE 接口清单

除公开接口外，其余路由均需先调用 `POST /api/auth/login` 获取登录 Cookie；**管理员（`admin`）**在访问业务接口时，可通过请求头 `X-Act-As: <userId>` 或查询参数 `?as=<userId>` 代管操作目标账号。

<details>
<summary>展开查看全部 42 个 HTTP / SSE 接口</summary>

#### 1. 页面、健康检查与鉴权（5 个）

| 方法 | 路径 | 权限 | 说明 |
|---|---|---|---|
| `GET` | `/` | 公开 | 返回内置单页 Web 控制台 HTML |
| `GET` | `/api/health` | 公开 | 健康检查，返回 `{ ok, app, version, multiUser }` |
| `GET` | `/api/auth/status` | 公开 | 查询当前登录态与角色信息 |
| `POST` | `/api/auth/login` | 公开 | 用户名密码登录并下发会话 Cookie |
| `POST` | `/api/auth/logout` | 已登录 | 退出登录并清除会话 |

#### 2. 管理员专属接口（9 个，仅 `admin`）

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/admin/users` | 获取全部用户列表与会话运行摘要 |
| `POST` | `/api/admin/users` | 创建新用户账号 |
| `POST` | `/api/admin/users/reset-password` | 重置指定用户登录密码 |
| `POST` | `/api/admin/users/stop` | 强制停止指定用户的活跃会话 |
| `DELETE` | `/api/admin/users` | 删除指定非管理员用户 |
| `GET` | `/api/admin/system` | 读取宿主机 CPU、内存、swap / zram 与磁盘状态 |
| `POST` | `/api/admin/recycle-all` | 一键回收当前未处于测验/考试关键期的后台浏览器 |
| `POST` | `/api/admin/notify/test` | 发送一条推送通知测试消息 |
| `POST` | `/api/admin/ledger/clear` | 清空战绩与 Token 账单记录 |

#### 3. 实时状态、SSE 与学习通登录（9 个）

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/events` | `text/event-stream` SSE 长连接，实时推送进度、日志、待确认卡片与考试核对报告 |
| `GET` | `/api/state` | 拉取当前用户（或代管用户）的完整状态快照 |
| `GET` | `/api/login/status` | 主动校验当前学习通 Cookie 是否有效 |
| `POST` | `/api/login/qr/start` | 启动学习通扫码登录流程 |
| `POST` | `/api/login/qr/refresh` | 刷新已过期的学习通二维码 |
| `POST` | `/api/login/qr/cancel` | 取消进行中的扫码流程并释放临时浏览器 |
| `GET` | `/api/login/qr.png` | 获取当前生成的二维码 PNG 图片 |
| `POST` | `/api/login/cookies` | 导入学习通 Cookie JSON 持久化登录态 |
| `POST` | `/api/login/logout` | 清除当前用户的学习通登录态 Cookie |

#### 4. 课程、会话启停与远程控制（6 个）

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/courses` | 拉取当前账号已选学习通课程列表 |
| `POST` | `/api/chapters` | 拉取指定课程的章节目录树与任务点完成状态 |
| `POST` | `/api/session/start` | 启动后台刷课会话（本地桌面环境支持传考试辅助标记） |
| `POST` | `/api/session/stop` | 停止当前会话并尝试调度队列下一项 |
| `POST` | `/api/session/control` | 控制运行中会话，`body.action` 支持：`pause`、`next`、`rerun`、`speed`（配 `rate`）、`mode`（配 `mode`）、`autoAdvance`、`confirmQuiz`（配 `submit`） |
| `GET` | `/api/session/screenshot` | 实时截取当前无头浏览器页面 PNG 用于远程诊断 |

#### 5. 自动接力队列（7 个）

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/queue` | 获取接力队列摘要 |
| `POST` | `/api/queue/add` | 将指定课程加入自动接力队列 |
| `POST` | `/api/queue/remove` | 从队列移除任务 |
| `POST` | `/api/queue/move` | 调整队列任务顺序 |
| `POST` | `/api/queue/toggle` | 开关自动接力调度 |
| `POST` | `/api/queue/retry` | 重试队列中失败的任务 |
| `POST` | `/api/queue/dispatch` | 立即手动触发一次队列调度 |

#### 6. 账单、课程体检与配置（6 个）

| 方法 | 路径 | 说明 |
|---|---|---|
| `GET` | `/api/ledger` | 查询测验 / 弹题 / 考试战绩与 Token 账单（支持 `?userId=<id>` 过滤） |
| `GET` | `/api/overview` | 读取最近一次缓存的只读课程体检结果 |
| `POST` | `/api/overview/scan` | 触发新一轮只读课程体检扫描 |
| `GET` | `/api/config` | 读取当前用户的脱敏配置视图（`admin` 含全局字段） |
| `POST` | `/api/config` | 保存个人偏好（`admin` 可同时保存全局配置），并热同步至 `activeRunner` |
| `POST` | `/api/deepseek/test` | 仅 `admin`：测试全局 AI 接口连通性 |

</details>

---

## 架构设计与开发者参考

### 11 个源码模块清单（按合并顺序）

`scripts/build-exe.mjs` 严格按以下顺序剥离 `import` / `export` 并将源码拼接为 `.build/bundle.mjs`：

| 顺序 | 文件 | 规模 | 核心职责 |
|---:|---|---:|---|
| 1 | [`src/config.mjs`](src/config.mjs) | ~590 行 | 默认配置、路径探测（兼容源码与 SEA `.exe`）、`config.json` / `prefs.json` 读写、`quiz-ledger.json` 账单、`scrypt` 密码散列 |
| 2 | [`src/notifier.mjs`](src/notifier.mjs) | ~220 行 | 7 种第三方推送协议封装、目标脱敏与冷却防刷屏 |
| 3 | [`src/deepseek.mjs`](src/deepseek.mjs) | ~1300 行 | OpenAI 兼容请求与重试降级、高清题图视觉转录、3 路独立并发多数投票、`1:1:1` 平票仲裁、考试分级汇总表格式化 |
| 4 | [`src/browser.mjs`](src/browser.mjs) | ~740 行 | Edge / Chrome 自动探测、`headless` / `appMode` 参数构建、临时 `user-data-dir` 隔离、原生 WebSocket CDP 客户端与跨源 frame 执行 |
| 5 | [`src/qr-viewer.mjs`](src/qr-viewer.mjs) | ~275 行 | Windows 原生 WinForms 二维码图片小窗与纯终端回退 |
| 6 | [`src/page-agent.mjs`](src/page-agent.mjs) | ~4140 行 | 注入页面的核心 IIFE 控制器（视频/多视频播放与保活、弹题处理、文档/音频/直播回放、`mArg` 结构化判定、空/死胡同测验跳过、折叠填空与主观题读写、考试辅助分批与去重锁定） |
| 7 | [`src/chaoxing.mjs`](src/chaoxing.mjs) | ~1045 行 | 账号密码/扫码登录态校验、已选课程列表、章节目录树与只读课程体检 |
| 8 | [`src/runner.mjs`](src/runner.mjs) | ~1520 行 | `CourseSessionRunner` 生命周期编排、Host↔Page 消息路由、Watchdog、90 分钟回收、考场新标签追焦、题卡滚动裁剪截图 |
| 9 | [`src/ui.mjs`](src/ui.mjs) | ~1130 行 | 终端交互菜单、`conhost.exe` 零乱码局部刷新仪表盘与单键监听 |
| 10 | [`src/web-server.mjs`](src/web-server.mjs) | ~4180 行 | 零依赖 HTTP 服务器、内嵌暗色响应式控制台 UI、多用户鉴权与代管、SSE 广播、自动接力队列与系统监控 |
| 11 | [`src/main.mjs`](src/main.mjs) | ~255 行 | CLI 参数解析、子命令分发、信号优雅退出处理 |

### CDP 双向通信与生命周期约束

- **页面 → 宿主**：`runner.mjs` 通过 `Runtime.addBinding({ name: '__xxtHostSend' })` 暴露信道，页面控制器发送 `telemetry`、`log`、`askDeepSeek`、`confirmQuizSubmit`、`quizAnswers`、`quizResult`、`examReviewReport`、`startLiveReplay`、`alert`、`courseCompleted` 等 JSON 消息。
- **宿主 → 页面**：对于异步请求（如 `askDeepSeek`、`confirmQuizSubmit`），宿主通过 `Runtime.evaluate` 回调 `window.__xxtResolveHost(requestId, payload, errorMsg)` 完成 Promise 兑现。
- **页面脚本转义规则**：`buildPageAgentScript()` 返回 JS 模板字符串，修改 `src/page-agent.mjs` 内部注入代码时，正则表达式的反斜杠需双重转义（如 `\\s`、`\\d`），并避免在注入体中使用未转义的 `${...}`。
- **顶层命名与字符集约束**：
  - 11 个 `.mjs` 模块合并打包后共享同一作用域，禁止引入第三方 npm 模块，且**所有顶层函数/常量/类必须全局唯一**。
  - `src/ui.mjs` 及 CLI 输出需遵守 `tests/verify-cli.mjs` 中的 `FORBIDDEN_CONHOST_GLYPHS` 约束，避免在 Windows 传统 `conhost.exe` 下出现乱码或错位。

### 构建 Windows 便携单文件 `.exe`

```powershell
node desktop-cli/scripts/build-exe.mjs
```

构建脚本会依次执行：合并 11 个模块到 `.build/bundle.mjs` → `node --check` 语法检查 → 生成 `.build/sea-config.json` 并调用 `node --build-sea` 输出 `dist/xuexitong-cli.exe` → 同步生成 `dist/使用说明.txt`。

### 18 组自动化回归测试一览

运行全部测试（其中 `TEST 6` 会执行一次联网 `--status` 检测与连续 5 次 `.exe` 无头拉起，需本机可访问学习通且已先执行 `build-exe.mjs`）：

```bash
node desktop-cli/tests/verify-cli.mjs
```

<details>
<summary>展开查看全部 18 组测试覆盖范围</summary>

| 编号 | 覆盖内容 |
|---|---|
| `TEST 1` | 全部 11 个源码模块、注入式页面控制器脚本与原仓库 `v3_optimized.js` 语法校验 |
| `TEST 2` | `conhost.exe` 零乱码字符集检查、配置工具、DeepSeek 长题干/降级重试、填空/简答、多模态视觉降级与 3 路自洽复核 |
| `TEST 3` | Windows 原生 WinForms 二维码图片弹窗真实可见性（Win32 `IsWindowVisible=true`）、加载与自动关闭 |
| `TEST 4` | 跨源 OOPIF / iframe（不同端口）CDP `evaluateAllFrames` 内容提取 |
| `TEST 5` | 同页双视频、连续视频快速切节（`<5s`）、章节测验提交与截图 |
| `TEST 5.5` | 慢网速异步加载竞态（空 `#coursetree` → 延迟 `cards` → 延迟视频）与 `2x` 倍速防重置 |
| `TEST 5.6` | 3 页签小节（学习目标/视频/测验）、顿号/多选预选/无字母判断题、闯关弹窗快停、锁定章节识别与 `ratechange` 防死循环 |
| `TEST 5.7` | 混合题型（单选 + 双空填空 `[input+UEditor]` + 简答 `[UEditor 回退]`）与显式开启 `confirmSubjective: true` 时的提交前人工确认 |
| `TEST 5.8` | `doublespeed=0` 平稳 `1x`、视频中途弹题试错、长 iframe 加密字体精准裁剪、软弹窗推进与末节问卷自动收尾 |
| `TEST 5.9` | PPT/PDF 文档任务点自动翻页完成 + 音频任务点静音播完并推进下一节 |
| `TEST 5.10` | 直播回放自动关联、损坏分片 `DEMUXER_ERROR` 跳过恢复、`1x` 前台播放与达标切节 |
| `TEST 6` | 打包产物 `dist/xuexitong-cli.exe` 校验（含连续 5 次拉起无头浏览器） |
| `TEST 7` | 多用户 Web 控制台鉴权、用户隔离、推送通知、服务器健康监控、测验账单、只读课程体检、开机自动恢复与 SSE |
| `TEST 14` | 考试辅助全链路（新标签追焦、草稿跳过、3 路共识/视觉/仲裁/`exam` 账单、单题容错、无刷新翻页、绝不覆写人工改动、55 题大卷分批、零 DOM 污染与硬拦截交卷） |
| `TEST 15` | 连续测验切换无 `quizBusy` 死锁（已完成测验 → `教师未创建完成该测验` 跳过 + 软弹窗确认 → 下节视频起播） |
| `TEST 16` | 空页签小节测验（`mArg.attachments=[]` + `暂无内容`）→ 隐藏成绩已完成测验（`isPassed=true`）→ 未知文案无提交按钮测验（结构化静止兜底）→ 视频起播 |
| `TEST 17` | 单页签混合页（已通过视频绝不重播 → 同页签 `screen/file` PPT 滚屏完成 → 同页签测验作答提交 → 下节视频起播） |
| `TEST 18` | 学习通新版折叠填空题 UEditor（`display:none` 的 `.textDIV` + `.InpDIV` 同步）+ 懒加载 `answerEditor*` `textarea` + 默认免人工确认直交 |

</details>

---

## 实战排障手册

| 现象 / 报错 | 根因 | 处理方式 / 当前内置保护 |
|---|---|---|
| 测验提示 `当前小节为「空白页（暂无内容）」` 并跳过 | 教师创建了名为「小节测验/章节测试」的空页签，`mArg.attachments` 为空 `[]` | 属于**正常自动跳过**，约 2 秒切下一节并自动确认软弹窗，不再死等 120 秒 |
| 测验提示 `教师未创建完成该测验` 或 `测验框架已加载完成但无可提交按钮（页面显示：...）` | 测验未发布、已截止、已关闭或为异常占位页 | 属于**正常结构化兜底**（已知文案约 1.5 秒跳过；未知文案在同源框架加载完成且静止后，无测验框架 6 秒 / 有测验框架 15 秒跳过） |
| 早期版本停在 `等待 120 秒仍未识别完整题目`（尤其含填空题） | 学习通新版将填空题 UEditor 折叠在 `display: none` 的 `.textDIV` 中 | 现版已自动识别折叠 UEditor 与懒加载 `answerEditor*` `textarea`，并同步更新 `.InpDIV` 预览层；若仍命中，请使用「诊断截图」检查是否存在跨源 iframe 或非常规题型 |
| 单页签同时有视频、多个 PPT 和测验 | 部分课程将整节内容放在同一个 `knowledge/cards` 页签下 | 现版会自动跳过已通过的视频，再依次完成所有 `job: true` 的音频/PPT（兼容 `screen/file` 滚屏）与同页签测验；若某个非任务点参考 PPT 未标黄点会被自动忽略 |
| 升级后老账号遇到填空/简答题仍弹窗要求确认 | 旧版本把 `confirmSubjective: true` 持久化写入了 `data/users/<id>/prefs.json` | 在 Web 控制台切换对应账号 → 打开「参数设置」取消勾选「含填空/简答题时提交前弹窗人工确认」并保存（立即热生效），或停服后批量改为 `false` |
| 切换倍速 `2x` 后自动掉回 `1x` | 课程教师设置了 `doublespeed=0` 或播放器主动连续重置倍速 | 属于平台限制的**自动保护降级**，防止高倍速下反复暂停被判定异常 |
| 连续运行约 90 分钟出现 `正在自动重启无头浏览器释放内存` | 预防 Chromium 长时间播放 H.264 造成内存泄漏 | 属于正常回收机制，会避开测验/考试阶段并在几秒内无缝恢复播放 |
| Linux 下 `--check-browser` 显示 `H264=` 为空或视频长期无法起播 | 缺少 H.264 专有解码器（常见于开源版 Chromium / Snap 包） | 改用官方 `google-chrome-stable`，必要时在配置中显式指定 `browserPath` |
| 启动 `--exam` 报错提示无图形桌面 | 无头 Linux 服务器没有 `DISPLAY` / `WAYLAND_DISPLAY` | 考试辅助必须在本地桌面环境运行，供考生亲自核对与手动交卷 |
| 通过 Nginx 访问 `--web` 时日志几分钟才蹦出一大段 | Nginx 开启了默认响应缓冲，积压了 `/api/events` 的 SSE 流 | 按上文 Nginx 示例为 `/api/events` 添加 `proxy_buffering off;`、`proxy_cache off;` 与 `proxy_read_timeout 3600s;` |
| 停留在「学习通拦截进入下一节：...（已安全暂停）」 | 课程开启了强闯关锁（弹窗不含可继续的「下一节」按钮），前置任务点尚未达标 | 点击「诊断截图」查看缺失任务点（常见为人工讨论、未开放测验或转码失败文档），人工处理后点「重新接管」或「下一节」 |
| 日志中偶发 `The play() request was interrupted by a call to pause()` / `new load request` | 切节或播放器初始化期间的瞬时状态切换 | 自动重试恢复，属于正常日志；无需处理 |

---

## 免责声明

`desktop-cli` 仅用于前端自动化研究、CDP 协议学习与页面行为调试，请遵守所在学校与目标平台的使用规范。`data/` 目录内含敏感凭据与登录态，请妥善保管权限并切勿上传至公开仓库。
