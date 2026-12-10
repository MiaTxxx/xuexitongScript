# 学习通桌面 CLI 版（无视频窗口 · 绿色便携 `.exe`）

将原仓库的 **V3 稳定视频脚本** 与 **DeepSeek 章节测验助手** 整合为独立的 Windows 命令行桌面程序：

- **不显示视频窗口**：调用系统自带 Microsoft Edge / Chrome 的 `--headless=new` 后台内核，原生支持 H.264/MP4 播放且全程静音，只在终端显示文字进度条与实时日志。
- **无需脚本、无需油猴、无需开黑框复制令牌**：通过 CDP 协议直接与后台页面双向通信，自动在整页跳转时重新接管页面，无需辅助弹窗。
- **纯桌面端登录，全程不弹浏览器窗口**：支持在终端直接输入「手机号/超星号 + 密码」登录（自动勾选 7 天保持登录），或扫码登录（默认弹出 340×420 Windows 原生 WinForms 清晰二维码图片小窗，扫完自动秒关；按 `t` 也可切换为纯终端无乱码 ASCII 色块模式）。登录态以 `data/cookies.json` 持久化保存，每次后台任务使用独立临时配置目录，彻底杜绝 Edge 多实例锁冲突。
- **全面适配 Windows 传统黑框（`conhost.exe`）**：界面全部采用纯 ASCII 边框与无闪屏局部刷新，不依赖特殊 Unicode 方块字或 Emoji；运行日志同步落盘至 `data/latest.log`。
- **三种运行模式**：
  - `full` 完整模式（视频播放 + 文档/音频/直播回放 + DeepSeek 章节测验助手，支持自动提交或手动确认 `y/n`）
  - `v3` 纯视频模式（视频倍速播放 + 自动切节 + 跳过章节测验）
  - `exam` **考试辅助模式**（本地完整可见浏览器窗口、3 路共识投票 + 平票深度仲裁、含图/加密字体自动视觉识题、仅补答空白题、绝不覆写人工改动、绝不自动交卷）
- **多用户远程 Web 控制台（`--web`）**：支持手机/浏览器远程查看进度、扫码登录、多账号接力队列、课程体检、战绩账单（按章节 / 弹题 / 考试分类统计）与考试核对卡片实时刷新。

## 快速运行

### 方式一：直接运行便携版 `.exe`（推荐）
双击 `desktop-cli/dist/xuexitong-cli.exe` 即可启动交互菜单（按 `[E]` 可直接进入考试辅助模式），或在终端传入参数：

```powershell
.\desktop-cli\dist\xuexitong-cli.exe
.\desktop-cli\dist\xuexitong-cli.exe --status
.\desktop-cli\dist\xuexitong-cli.exe --login
.\desktop-cli\dist\xuexitong-cli.exe --url "https://mooc1.chaoxing.com/mycourse/studentstudy?..." --mode full
.\desktop-cli\dist\xuexitong-cli.exe --exam
.\desktop-cli\dist\xuexitong-cli.exe --exam --url "https://mooc1.chaoxing.com/exam-ans/..."
.\desktop-cli\dist\xuexitong-cli.exe --web --host 0.0.0.0 --port 8765
```

### 方式二：直接用 Node.js 运行源码（需 Node.js 22+ / 26）
```powershell
node desktop-cli/src/main.mjs
node desktop-cli/src/main.mjs --exam
node desktop-cli/src/main.mjs --web
```

## 考试辅助模式说明

可通过以下三种方式启动（`--url` 均为可选，留空默认进入学习通首页）：
1. 交互式菜单中按 `[E]`；
2. 命令行运行 `xuexitong-cli.exe --exam` 或 `xuexitong-cli.exe --exam --url "<考试或课程链接>"`；
3. Web 控制台「选课启动」勾选 **考试辅助模式** 后点击启动（需运行在带图形桌面的本地环境；无桌面 Linux 环境会直接给出明确提示）。

核心保护与核对机制：
- **本地完整可见窗口**：取消 `--app=` 保留地址栏与标签栏，支持自由登录、选课并点击「进入考试」，Watchdog 自动追焦新弹出的考场标签页且无 40 秒等待超时限制。
- **已有草稿保护**：进场时已勾选选项或已填写非空内容的题目直接跳过并锁定，绝不覆写且不消耗 Token。
- **3 路独立共识 + 视觉识题**：默认启用 3 路独立并发投票 + 1:1:1 平票深度仲裁，遇到配图题或加密字体自动截图识别，账单单独计入 `exam` 类别。
- **大卷分批 + 被动翻页 + 单题容错**：默认每批 12 题边算边填，突破 50 题限制；人工无刷新翻页到新题屏时仅自动补答未做新题（绝不自动翻页）；单题校验或回填失败仅标异常跳过，不中断其余题目。
- **永久交还控制权 & 零 DOM 污染**：绝不向考场页面插入任何悬浮层；已处理题目永久锁定，人工修改绝不会被覆盖；硬拦截一切自动交卷操作。
- **外部核对视图**：CLI 实时打印分级核对汇总表、Web 控制台展示 SSE 实时刷新的「考试核对卡片」，按风险置顶排序（异常未填 > 平票仲裁 > 2:1 多数决 > 主观题 > 已有草稿跳过 > 3:0 全一致）并列出判定依据与分歧候选。

## 重新构建 `.exe` 与运行测试

```powershell
node desktop-cli/scripts/build-exe.mjs
node desktop-cli/tests/verify-cli.mjs
```

## 实时运行快捷键

| 按键 | 功能 |
|---|---|
| `n` | 手动切换到下一节 |
| `p` | 暂停 / 恢复后台播放 |
| `r` | 重新注入并接管当前页面 |
| `+` / `-` | 实时调整播放倍速（`1.0x / 1.25x / 1.5x / 2.0x`） |
| `m` | 实时切换 `完整版(V3+DeepSeek)` 与 `V3纯视频` 模式 |
| `a` | 开关“无视频小节自动跳过” |
| `q` | 识别并打印当前页章节测验题目 |
| `s` | 保存当前后台页面诊断截图到 `data/` |
| `x` / `Ctrl+C` | 安全停止后台浏览器并返回主菜单 |

> 提醒：本项目仅用于前端自动化研究与调试，请遵守所在学校与目标平台的使用规定；`data/` 目录包含本地登录态与 API Key，已被 `.gitignore` 忽略，请勿手动上传到公开仓库。
