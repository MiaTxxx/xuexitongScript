# 超星学习通自动化工具集（`xuexitongScript`）

<p align="center">
  <img alt="Node.js" src="https://img.shields.io/badge/Node.js-22%2B%20ESM-339933?logo=node.js&logoColor=white" />
  <img alt="Dependencies" src="https://img.shields.io/badge/npm%20dependencies-0%20(Zero--Dep)-0ea5e9" />
  <img alt="Protocol" src="https://img.shields.io/badge/Browser-Chrome%20%2F%20Edge%20CDP-4285F4?logo=googlechrome&logoColor=white" />
  <img alt="Platform" src="https://img.shields.io/badge/Platform-Windows%20%7C%20Linux-6366f1" />
  <img alt="Modes" src="https://img.shields.io/badge/Modes-Full%20%7C%20V3%20%7C%20Exam%20%7C%20Web-f59e0b" />
</p>

一个**零第三方 npm 依赖**的超星学习通（Chaoxing）课程学习与题库辅助工具仓库，当前主力形态为 [`desktop-cli/`](desktop-cli/README.md)（基于系统 Edge / Chrome 原生 CDP 协议，支持 Windows 绿色便携单文件 `.exe`、Linux 无头服务器 24×7 多用户 Web 托管、AI 视觉识题与 3 路共识投票，以及面向考场的本地可见窗口**考试辅助模式**），同时保留轻量的 Edge 控制台版与 V3 浏览器/油猴脚本。

> [!NOTE]
> **文档导航**
> - **正在阅读**：根目录 [`README.md`](README.md) — 仓库全景、版本对比、快速上手、核心原理与架构图。
> - **主力完整手册**：[`desktop-cli/README.md`](desktop-cli/README.md) — 交互菜单、CLI 参数、考试辅助细则、Ubuntu/Debian + `systemd` + Nginx 脱敏部署教程、完整 `config.json` / `prefs.json` 字段表、7 种推送渠道、42 个 HTTP/SSE 接口清单、18 组测试与实战排障。
> - **控制台练习版**：[`deepseek-console/README.md`](deepseek-console/README.md) — 免油猴 Edge DevTools 控制台 + 本地 Node 代理说明。
> - **历史归档**：[`README_v2.md`](README_v2.md) — 早期 V1 / V2 控制台脚本记录（已归档，不再维护）。

---

## 目录

- [版本与方案对比](#版本与方案对比)
- [核心能力一览（主力版 `desktop-cli`）](#核心能力一览主力版-desktop-cli)
- [系统架构与核心流程](#系统架构与核心流程)
- [快速开始](#快速开始)
  - [方式一：Windows 桌面 CLI / 便携版 `.exe`（推荐）](#方式一windows-桌面-cli--便携版-exe推荐)
  - [方式二：Linux / Windows 多用户远程 Web 控制台（`--web`）](#方式二linux--windows-多用户远程-web-控制台--web)
  - [方式三：考试辅助模式（`--exam` / 菜单 `[E]`）](#方式三考试辅助模式--exam--菜单-e)
  - [方式四：轻量浏览器脚本 V3（控制台 / Tampermonkey）](#方式四轻量浏览器脚本-v3控制台--tampermonkey)
  - [方式五：Edge 控制台 AI 练习版（`deepseek-console`）](#方式五edge-控制台-ai-练习版deepseek-console)
- [仓库目录结构](#仓库目录结构)
- [构建与验证](#构建与验证)
- [常见问题速查](#常见问题速查)
- [安全与隐私提示](#安全与隐私提示)
- [免责声明](#免责声明)

---

## 版本与方案对比

| 维度 | `desktop-cli`（推荐主力） | `deepseek-console` | `v3_optimized`（V3 脚本） | `v2.js` / `xuexitong.js` |
|---|---|---|---|---|
| **定位** | 全功能后台挂课 + 多用户 Web 面板 + 考试辅助 | Edge 控制台 + 本地代理做客观题 | 极简纯视频自动播放与跳测验 | 早期历史原型（已归档） |
| **运行依赖** | 系统 Edge / Chrome；运行源码需 Node.js 22+（`.exe` 免 Node） | Edge + Node.js 18+ | 浏览器控制台或 Tampermonkey | 浏览器控制台 |
| **是否需要打开视频窗口** | 刷课全程 `--headless=new` 后台无头静音；考试模式为完整可见窗口 | 需要保持网页与辅助弹窗开启 | 需要保持课程播放页开启 | 需要保持前台开启 |
| **跨整页跳转续跑** | CDP 自动重连并重新注入控制器 | 依赖辅助弹窗重新启动 | 油猴版自动刷新接管；控制台需重粘 | 需手动重新粘贴 |
| **视频 / 弹题 / 倍速** | 同页多视频、禁倍速降 1x、视频中途弹题（AI + 多选全组合枚举） | 原速静音播放 | 默认 `1.5x` 静音播放与保活恢复 | 仅基础播放 |
| **PPT / PDF / 音频 / 直播** | 自动翻页/滚屏（含 `screen/file`）、音频播完、直播回放关联与坏分片恢复 | 不支持 | 不支持 | 不支持 |
| **单页签混合页** | 自动跳过已通过视频，顺次完成同页签音频/PPT 与测验 | 仅单步骤 | 仅视频 | 仅视频 |
| **支持题型** | 单选 / 多选 / 不定项 / 判断 / 填空（含折叠 UEditor 与懒加载 textarea）/ 简答 / 论述 / 计算等主观题 | 单选 / 多选 / 判断 | 不答题（最多尝试跳过 3 次） | 不支持 |
| **加密字体 / 配图题** | 高清逐题裁剪截图 + 多模态视觉转录 | 仅纯文本提示词还原 | 不支持 | 不支持 |
| **AI 准确率策略** | 3 路独立并发多数投票 + `1:1:1` 平票深度仲裁（可切单路） | 单路低强度思考请求 | 无 | 无 |
| **AI 接口兼容** | 任意 OpenAI 兼容协议接口（支持视觉模型） | 官方接口结构（见子文档） | 无 | 无 |
| **多用户 / 远程控制 / 推送** | 内置 `--web` 面板、账号隔离、接力队列、课程体检、战绩账单、7 种推送 | 无 | 无 | 无 |
| **考试辅助（零 DOM 污染）** | 支持（可见窗口、草稿跳过、分批翻页、绝不覆写人工改动、硬拦截交卷） | 不支持 | 不支持 | 不支持 |
| **详细文档** | [`desktop-cli/README.md`](desktop-cli/README.md) | [`deepseek-console/README.md`](deepseek-console/README.md) | 见本文[方式四](#方式四轻量浏览器脚本-v3控制台--tampermonkey) | [`README_v2.md`](README_v2.md) |

---

## 核心能力一览（主力版 `desktop-cli`）

### 1. 零依赖与无头稳定性
- **纯 Node.js 原生实现**：直接通过 WebSocket 驱动 Chrome DevTools Protocol（CDP），不引入 Playwright / Puppeteer 等重型依赖；可用 Node.js SEA 一键打包为单文件 Windows `.exe`。
- **低内存与防泄漏**：针对低配 Linux 服务器优化启动参数，后台刷课每连续运行 90 分钟自动安全回收并无缝重启无头浏览器；视频采用进程级 `--mute-audio` 静音以降低软解 CPU 开销。
- **Watchdog 守护与优雅退出**：异常崩溃自动重连恢复；收到 `SIGINT` / `SIGTERM` 时落盘当前活跃会话与 Cookie，重启后若开启 `autoResumeOnBoot` 自动续跑。
- **独立临时配置目录**：每次会话使用隔离的临时 `--user-data-dir`，不占用也不冲突本机日常浏览器。

### 2. 全任务点识别与防卡死状态机
- **单页签混合页完整清扫**：面对「视频 + 多个 PPT + 章节测验」堆在同一页签的课程，自动跳过已通过（`isPassed: true` 或 `.ans-job-finished`）的视频绝不重播，再按 `未完成视频 → 音频任务点 → PPT/PDF 文档任务点 → 同页签测验 → 下一节` 顺次完成。
- **结构化空测验与死胡同跳过**：不再仅凭页签标题判断是否为测验——以 `knowledge/cards` 的 `mArg` 与 DOM 结构为准，空白页签（如 `mArg.attachments = []` 显示 `暂无内容`）、`教师未创建完成该测验`、隐藏成绩但 `isPassed = true` 的已完成测验均会直接跳过；对未知不可作答文案配有同源全框架加载静止兜底（无测验框架静止 6 秒、有测验框架静止 15 秒即记录页面提示并自动跳过）。
- **学习通新版折叠填空题全兼容**：自动识别折叠在 `display: none` 的 `.textDIV` / `.blankItemInp` 中的 UEditor 富文本编辑器（及尚未挂载 `iframe` 的懒加载 `answerEditor*` `textarea`），填答后同步触发 `setContent()`、`sync()`、`contentChange` / `blur` 与 `.InpDIV` 预览层更新。
- **连续测验无死锁 & 软弹窗自动推进**：释放 `quizBusy` 锁后再触发切节，避免连续测验静默停滞在「切换步骤中」；自动确认学习通「当前章节还有任务点未完成，是否去完成？」软提示弹窗，遇到真实闯关硬拦截则安全暂停并推送告警。
- **文档 / 音频 / 直播回放**：仅扫描 `job: true` 的真实文档任务点（兼容翻页按钮与 `screen/file` 滚屏上报）；支持音频静音播完；支持直播回放自动关联关系、坏分片恢复与达标切节。

### 3. AI 视觉识题与 3 路高精准共识
- **兼容任意 OpenAI 协议接口**：配置 `baseUrl`（如 `https://your-api-base/v1`）、`apiKey` 与 `model` 即可使用；配置多模态模型后，遇到学习通防复制加密字体（`.font-cxsecret`）或含图题目会自动逐题精确滚动裁剪截图（长题自动多段切片）并转录作答。
- **多路自洽共识投票**：高精度模式（`quizAccuracyMode: "high"`）并发发起 3 路独立作答，多数决选出最终答案，出现 `1:1:1` 平票时自动触发深度仲裁。
- **默认全自动直交（可随时改回人工确认）**：章节测验的客观题与填空/简答题默认在 AI 填完后直接提交（`autoSubmit: true`、`confirmSubjective: false`）；若希望含填空/简答题时提交前停下复核，可在 Web 控制台「参数设置」勾选开启，且保存后**实时同步**给运行中的会话。

### 4. 考试辅助模式（本地可见窗口 · 人工交卷）
- 取消 `--app=`，以**完整可见浏览器窗口**启动（保留地址栏与标签栏），`--url` 可选、无 40 秒进场等待上限，Watchdog 自动追焦点击「进入考试」弹出的新标签页。
- **已有草稿保护**：进场已选/已填的题目直接跳过锁定，不覆写、不消耗 Token。
- **大卷分批 + 被动翻页 + 单题容错**：默认每批 12 题边算边填，突破 50 题限制；人工翻页出现新题时仅补答未做新题（绝不自动翻页）；单题失败仅标异常跳过。
- **考场零 DOM 污染 & 永久交还控制权**：绝不向考场页面插入悬浮窗；已处理题目永久锁定绝不覆写人工改动；硬拦截所有自动提交与自动跳节逻辑。
- **外部风险分级核对视图**：CLI 输出分级汇总表、Web 控制台通过 SSE 实时展示「考试核对卡片」，按风险置顶排序：`异常未填 > 平票仲裁 > 2:1 多数决 > 主观题 > 已有草稿跳过 > 3:0 全一致`。

### 5. 多用户 Web 控制台与推送通知
- 角色与数据隔离（`admin` 管理员可代管任意用户 `?as=<userId>` / `X-Act-As`、管理全局并发上限与 DeepSeek 配置，普通用户各自隔离 `cookies.json`、`prefs.json`、`latest.log`）。
- 支持多账号扫码登录 / Cookie 导入、课程与章节浏览、**跨账号自动接力队列**、**只读课程体检**（含考试解锁条件与倒计时）、**战绩与 Token 成本账单**（按章节测验 / 视频弹题 / 考试分类统计）、实时诊断截图与服务器 CPU / 内存 / swap 监控。
- 内置 **7 种推送渠道**：`pushplus`、`serverchan`（Server 酱）、`bark`、`feishu`（飞书）、`dingtalk`（钉钉）、`wecom`（企业微信）、通用 `webhook`。

---

## 系统架构与核心流程

### 整体模块架构

```mermaid
flowchart LR
    subgraph Entry["入口与交互层"]
        CLI["main.mjs / ui.mjs\n终端交互菜单 (兼容 conhost)"]
        WEB["web-server.mjs\n多用户 Web 控制台 + SSE + REST API"]
        QR["qr-viewer.mjs\nWindows 原生 WinForms 二维码窗"]
    end

    subgraph Core["会话编排与服务层"]
        RUN["runner.mjs\nCourseSessionRunner (Watchdog / 90m回收 / 截图)"]
        CX["chaoxing.mjs\n登录态 / 课程目录 / 章节 / 只读体检"]
        DS["deepseek.mjs\nOpenAI 兼容请求 / 视觉转录 / 3路投票与仲裁"]
        CFG["config.mjs\nconfig.json / prefs.json / 账单与鉴权存储"]
        NTF["notifier.mjs\n7 渠道推送通知 (带冷却去重)"]
    end

    subgraph Browser["浏览器执行层 (CDP WebSocket)"]
        BRW["browser.mjs\nManagedBrowser (无头刷课 / 可见考试窗口)"]
        AGT["page-agent.mjs\n注入式页面控制器 (状态机 / 媒体 / 题库DOM)"]
    end

    API["OpenAI 兼容大模型 API\n(文本 / 多模态视觉)"]
    XXT["超星学习通页面\n(mooc1 / exam-ans)"]

    CLI --> RUN
    CLI --> QR
    WEB --> RUN
    WEB --> CX
    WEB --> NTF
    RUN --> BRW
    RUN --> DS
    RUN --> CFG
    BRW <-->|"CDP (WebSocket)"| AGT
    AGT <-->|"DOM / iframe / mArg"| XXT
    DS -->|"HTTPS JSON"| API
```

### 单小节自动化推进状态机（`full` 模式）

```mermaid
flowchart TD
    S(["进入当前页签 / 小节"]) --> R{"knowledge/cards\n是否已加载就绪?"}
    R -- 否 --> W["等待加载并重试"] --> R
    R -- 是 --> V{"是否存在未完成视频?"}
    V -- 是 --> PV["静音倍速播放 (禁倍速自动降 1x)\n中途弹题 AI+枚举自动通过"]
    PV --> V
    V -- 否 --> DA{"开启文档/音频且存在\n待完成 audio 或 job:true 文档?"}
    DA -- 是 --> PDA["播完音频 / 逐页翻阅与滚屏\n(兼容 screen/file 视图)"]
    PDA --> DA
    DA -- 否 --> Q{"mArg 或 DOM 存在\n测验附件 / 题目?"}
    Q -- "否 (如空页签 暂无内容)" --> SKIP["2s 确认后直接跳过\n(manualSkip=true 确认软弹窗)"]
    Q -- 是 --> QD{"测验是否已完成?\n(成绩页 / 待批阅 / isPassed)"}
    QD -- 是 --> NEXT["释放 quizBusy 并切换下一节"]
    QD -- 否 --> WAIT{"等待提交按钮与完整题量\n(含折叠填空 UEditor)"}
    WAIT -- "命中不可作答文案\n或全框架静止兜底" --> SKIP
    WAIT -- "题量完整且稳定" --> AI["视觉截题(按需) + AI 作答"]
    AI --> FILL["回填选项 / 折叠填空 / 主观题"]
    FILL --> CF{"autoSubmit=false 或\n含填空简答且 confirmSubjective=true?"}
    CF -- 否 --> SUB["自动提交 + 确认平台弹窗\n等待成绩或完成标记"]
    CF -- 是 --> MAN["waiting_confirm\n等待控制台/终端确认"]
    MAN -- 确认提交 --> SUB
    MAN -- 跳过提交 --> SKIP
    SUB --> NEXT
    SKIP --> NEXT
```

### 测验 / 考试 AI 识题与 3 路共识流水线

```mermaid
flowchart LR
    Q["提取题卡列表\n(考试模式先跳过已有草稿并每批 12 题)"] --> VIS{"含加密字体\n或题目配图?"}
    VIS -- "是 (visionQuiz != off)" --> SHOT["逐题居中裁剪截图\n(超长题自动多段切片)"]
    SHOT --> OCR["视觉模型转录为清晰纯文本"]
    VIS -- 否 --> VOTE
    OCR --> VOTE
    VOTE{"accuracyMode == high\n或处于 exam 模式?"}
    VOTE -- "否 (standard)" --> SINGLE["单路请求返回 JSON 答案"]
    VOTE -- "是 (high / exam)" --> P3["并发发起 3 路独立推理"]
    P3 --> AGG["逐题多数决聚合"]
    AGG -- "3:0 全一致 / 2:1 多数决" --> OUT["输出答案 + tier + analysis + 候选"]
    AGG -- "1:1:1 平票分歧" --> ARB["触发独立深度仲裁推理"] --> OUT
    SINGLE --> OUT
```

---

## 快速开始

### 方式一：Windows 桌面 CLI / 便携版 `.exe`（推荐）

前提：系统已安装 Microsoft Edge（Windows 10/11 自带）或 Google Chrome。直接运行源码需 **Node.js 22+**；使用便携版 `.exe` 无需安装 Node.js。

```powershell
# 1. 克隆仓库
git clone https://github.com/MiaTxxx/xuexitongScript.git
cd xuexitongScript

# 2. 直接用 Node.js 启动交互菜单
node desktop-cli/src/main.mjs

# 3. （可选）打包为绿色便携单文件 .exe 后双击运行
node desktop-cli/scripts/build-exe.mjs
.\desktop-cli\dist\xuexitong-cli.exe
```

首次进入交互菜单后：
1. 按 `[5]` 配置 AI 接口（`API Key`、`Base URL` 如 `https://your-api-base/v1`、`模型名`）并按 `[6]` 测试连通性；
2. 按 `[3]` 登录学习通（支持账号密码或 Windows 原生清晰二维码弹窗扫码，按 `t` 可切换纯终端色块模式）；
3. 按 `[1]` 拉取已选课程列表并开始后台静音学习（或按 `[2]` 直接粘贴课程链接）。

常用命令行直达：

```powershell
node desktop-cli/src/main.mjs --status
node desktop-cli/src/main.mjs --login
node desktop-cli/src/main.mjs --url "https://mooc1.chaoxing.com/mycourse/studentstudy?..." --mode full --speed 2.0
```

> 完整快捷键、CLI 参数与配置项见 [`desktop-cli/README.md`](desktop-cli/README.md)。

### 方式二：Linux / Windows 多用户远程 Web 控制台（`--web`）

```bash
# 设置管理员（admin）密码并监听 8765 端口
node desktop-cli/src/main.mjs --web --host 0.0.0.0 --port 8765 --set-web-password "请替换为强密码"
```

启动后在电脑或手机浏览器访问 `http://<你的服务器地址>:8765`，使用 `admin` 登录即可：
- 在「参数设置」填入全局 OpenAI 兼容 API（如 `https://your-api-base/v1`）与推送通知；
- 在「扫码登录」绑定学习通账号（支持多用户独立扫码）；
- 在「选课启动」挑选课程或加入跨账号自动接力队列，并在「实时进度」查看日志、诊断截图与账单。

> [!TIP]
> 生产环境 Ubuntu/Debian 安装 Node.js 22 与 Google Chrome、配置 zram 与内存上限、`systemd` 常驻模板及 Nginx + HTTPS 反向代理，请直接查看 [`desktop-cli/README.md` 的 Linux 服务器部署章节](desktop-cli/README.md#linux-服务器-247-部署指南脱敏模板)。

### 方式三：考试辅助模式（`--exam` / 菜单 `[E]`）

> [!IMPORTANT]
> 考试辅助模式必须在**具备图形桌面的本地环境**运行（无桌面 Linux 会直接报错提示），系统会自动弹出完整浏览器窗口，**绝不自动翻页，也绝不自动交卷**。

以下三种入口均可启动（URL 均为可选，留空默认进入学习通首页，点击「进入考试」弹出新标签页会自动追焦）：

```powershell
# 1. 留空进入学习通首页自行导航
node desktop-cli/src/main.mjs --exam

# 2. 直达指定课程或考试链接
node desktop-cli/src/main.mjs --exam --url "https://mooc1.chaoxing.com/exam-ans/..."

# 3. 也可在交互菜单按 [E]，或在本地 --web 控制台的「选课启动」勾选考试辅助模式
```

### 方式四：轻量浏览器脚本 V3（控制台 / Tampermonkey）

如果你只需要**极简纯视频自动播放与跳过章节测验**、不希望运行本地 Node 进程，可直接使用根目录的 V3 稳定版（以 `v3_optimized.js` 为唯一源码，`v3_optimized.user.js` 由构建脚本生成）：

- **控制台执行**：打开学习通课程播放页 → 按 `F12` 进入 `Console` → 完整复制粘贴 [`v3_optimized.js`](v3_optimized.js) 回车执行（后续可手动调用 `app.run()` / `app.nextUnit()`）。
- **Tampermonkey 油猴版**：安装 Tampermonkey 插件 → 新建/导入 [`v3_optimized.user.js`](v3_optimized.user.js) → 启用后刷新课程播放页即可。

<details>
<summary>展开查看 V3 默认配置与行为说明</summary>

```javascript
configs: {
    playbackRate: 1.5,         // 默认播放倍速
    autoplay: true,            // 接管后自动播放
    retryInterval: 2000,       // 加载/播放重试间隔 (ms)
    maxRetries: 10,            // 最大重试次数
    videoCheckInterval: 1000,  // 状态轮询间隔 (ms)
    guardNoProgressMs: 7000,   // 无进度保活判定阈值 (ms)
    guardResumeCooldownMs: 1500, // 保活恢复冷却时间 (ms)
    autoAdvanceNoVideo: false, // 默认不跳过无法识别的无视频小节，防止误触未完成提示
}
```

- 仅通过点击顶部 `2视频` / `视频` 标签离开“学习目标”页；
- 视频结束后通过目录树自动进入下一小节；
- 章节测验页最多尝试点击 `#prevNextFocusNext` 3 次，避免死循环；
- 同一页面请勿同时启用油猴版并重复粘贴控制台版，避免监听叠加与重复日志；
- 若修改了 `v3_optimized.js`，需执行 `node scripts/build-userscript.mjs` 重新同步油猴脚本并运行 `node tests/verify-v3.mjs`。

</details>

### 方式五：Edge 控制台 AI 练习版（`deepseek-console`）

免 Tampermonkey，通过双击 `deepseek-console/start-local-service.cmd` 在 `127.0.0.1:37841` 起一个临时本地代理（API Key 仅驻留内存、每次重启自动刷新临时令牌），再将 `deepseek-console/xuexitong-console.js` 粘贴到 Edge 控制台运行。完整步骤请阅读 [`deepseek-console/README.md`](deepseek-console/README.md)。

---

## 仓库目录结构

```text
xuexitongScript/
├── README.md                          # 仓库旗舰总览文档（本文件）
├── README_v2.md                       # 早期 V1 / V2 历史说明（已归档）
├── v3_optimized.js                    # V3 稳定版控制台脚本（V3 唯一源码）
├── v3_optimized.user.js               # V3 稳定版 Tampermonkey 脚本（自动生成）
├── v2.js / xuexitong.js               # 早期历史版本脚本（归档保留）
├── ISSUES_REVIEW.md                   # 历史问题排查记录
├── img/                               # 早期 README_v2.md 引用的截图
├── scripts/
│   └── build-userscript.mjs           # 从 v3_optimized.js 生成 v3_optimized.user.js
├── tests/
│   └── verify-v3.mjs                  # V3 语法与油猴产物一致性校验
├── deepseek-console/                  # Edge 控制台 + 本地代理练习版
│   ├── README.md                      # 控制台版详细使用说明
│   ├── start-local-service.cmd        # Windows 一键启动本地代理脚本
│   ├── deepseek-local.mjs             # 本地 HTTP 代理服务（127.0.0.1:37841）
│   ├── deepseek-request.mjs           # 大模型客观题请求封装
│   └── xuexitong-console.js           # 粘贴到 Edge 控制台执行的脚本
└── desktop-cli/                       # 主力零依赖桌面 CLI / Web 控制台 / 考试辅助
    ├── README.md                      # 全量操作、部署、配置、API 与排障手册
    ├── scripts/
    │   └── build-exe.mjs              # 零依赖模块合并 + Node.js SEA 单文件打包
    ├── src/
    │   ├── main.mjs                   # CLI 参数解析与模式分发入口
    │   ├── ui.mjs                     # 终端交互菜单与 conhost 兼容实时面板
    │   ├── web-server.mjs             # 多用户 Web 控制台、REST API 与 SSE 推送
    │   ├── runner.mjs                 # 会话编排、Watchdog、90 分钟回收与题图截取
    │   ├── page-agent.mjs             # 注入浏览器页面的核心状态机与 DOM/题库控制
    │   ├── chaoxing.mjs               # 账号登录、课程/章节拉取与只读课程体检
    │   ├── deepseek.mjs               # OpenAI 兼容调用、视觉转录与 3 路共识仲裁
    │   ├── browser.mjs                # Edge / Chrome 探测、启动与原生 CDP 封装
    │   ├── qr-viewer.mjs              # Windows 原生 WinForms 二维码图片小窗
    │   ├── notifier.mjs               # 7 种第三方推送渠道封装（含冷却防刷屏）
    │   └── config.mjs                 # 全局配置、用户偏好、账单与密码散列存储
    ├── tests/
    │   └── verify-cli.mjs             # 18 组语法、模块与真实 Chromium 端到端回归测试
    ├── data/                          # 运行时数据目录（已被 .gitignore 忽略）
    ├── .build/                        # 打包中间产物目录（已被 .gitignore 忽略）
    └── dist/                          # 便携版 exe 与 使用说明.txt（已被 .gitignore 忽略）
```

---

## 构建与验证

```bash
# 1. 验证 desktop-cli 全部 18 组语法、单元测试与端到端回归测试
node desktop-cli/tests/verify-cli.mjs

# 2. 构建 Windows 绿色便携版单文件 .exe（需支持 --build-sea 的 Node.js）
node desktop-cli/scripts/build-exe.mjs

# 3. 同步并验证 V3 油猴脚本（修改 v3_optimized.js 后执行）
node scripts/build-userscript.mjs
node tests/verify-v3.mjs
```

> [!WARNING]
> **零依赖打包约束**：`desktop-cli/scripts/build-exe.mjs` 会按顺序剥离 `import` / `export` 并将 `desktop-cli/src/` 下 11 个 `.mjs` 合并为单个文件，禁止引入第三方 npm 包，且跨文件的顶层标识符必须保持全局唯一。

---

## 常见问题速查

<details>
<summary><strong>1. 日志出现 <code>The play() request was interrupted by a call to pause()</code> 正常吗？</strong></summary>

正常。切节时页面播放器初始化会短暂中断 `play()` 请求，控制器会自动触发静音恢复重试，只要后续出现 `静音恢复播放成功` 即无需人工干预。
</details>

<details>
<summary><strong>2. 为什么测验题干在原始 DOM 里是乱码（生僻字）还能做对？</strong></summary>

学习通对部分题库启用了自定义 TTF 字体映射加密（`.font-cxsecret`）。`desktop-cli` 检测到加密字体或配图后，会自动在浏览器中将每道题逐个居中裁剪截图并交给支持视觉的多模态模型转录后再进行 3 路共识推理。请确保配置的 `model` 具备图像输入能力且 `visionQuiz` 未设为 `off`。
</details>

<details>
<summary><strong>3. 为什么填空题 / 简答题现在不会停下来弹窗确认了？可以改回确认吗？</strong></summary>

`confirmSubjective` 默认值已调整为 `false`（AI 填完后直接自动提交，避免无人值守挂课中途卡住）。如需在含填空/简答题提交前人工把关，进入 Web 控制台「参数设置」勾选「含填空/简答题时提交前弹窗人工确认」并保存，改动会立即同步到正在运行的任务中。
</details>

<details>
<summary><strong>4. 为什么有些「小节测验」页签只有“暂无内容”或“教师未创建完成”，会卡死吗？</strong></summary>

不会。`desktop-cli` 以 `mArg.attachments` 与真实 DOM 结构为准：无 `work` 附件的空白页签会在约 2 秒内跳过；明确不可作答的提示约 1.5 秒跳过；即便是未见过的异常占位页，在同源框架全部加载完成且画面静止无提交按钮后（无测验框架 6 秒 / 有测验框架 15 秒）也会自动打印页面文案并跳过。
</details>

<details>
<summary><strong>5. 考试辅助模式在 Linux 云服务器上为什么启动失败？</strong></summary>

考试辅助模式需要本地完整可见浏览器窗口供人工核对并手动交卷，无法在无图形桌面（无 `DISPLAY` / `WAYLAND_DISPLAY`）的无头 Linux 环境中交互。请在本地 Windows / 带桌面系统的电脑上使用 `--exam` 或菜单 `[E]`。
</details>

> 更多排障案例（折叠填空题、单页签混合页、H.264 编解码器、`conhost.exe` 字符兼容、90 分钟内存回收、Web 并发与接力队列等）请查看 [`desktop-cli/README.md` 实战排障手册](desktop-cli/README.md#实战排障手册)。

---

## 安全与隐私提示

- `desktop-cli/data/` 保存有学习通 `cookies.json`、AI `apiKey`、Web 控制台密码散列（`scrypt` 随机盐）、`sessionSecret`、推送 Token 与战绩账单，默认已在 `.gitignore` 中忽略，**切勿手动提交或分享给他人**。
- 公网部署 `--web` 控制台时，务必使用 `--set-web-password` 设置高强度管理员密码，并通过 Nginx / Caddy 配置 **HTTPS**，避免明文 HTTP 传输凭据与 Cookie。
- 调用外部 AI 接口时，题目文本（及启用视觉识题时的题目裁剪图）会发送至你自行配置的 API 端点，可能产生接口费用且模型回答不保证 100% 正确。

---

## 免责声明

本项目仅供**前端自动化技术研究、CDP 协议学习与页面行为调试**使用，请严格遵守所在学校、机构及目标平台的用户协议与相关规定。使用本项目所产生的一切后果均由使用者自行承担。
