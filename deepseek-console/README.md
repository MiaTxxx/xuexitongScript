# Edge 控制台 AI 练习版（`deepseek-console`）

<p align="center">
  <img alt="Mode" src="https://img.shields.io/badge/Mode-Edge%20DevTools%20Console-0078D7?logo=microsoftedge&logoColor=white" />
  <img alt="Local Proxy" src="https://img.shields.io/badge/Local%20Proxy-127.0.0.1%3A37841-10b981" />
  <img alt="Dependencies" src="https://img.shields.io/badge/dependencies-0-0ea5e9" />
</p>

> [!TIP]
> **日常挂课与考试辅助推荐改用主力版 [`desktop-cli`](../desktop-cli/README.md)**：`desktop-cli` 无需手动按 `F12` 粘贴脚本、无需保持视频窗口和辅助弹窗开启，并额外支持**加密字体/配图视觉识题**、**3 路共识投票与仲裁**、**填空（含折叠 UEditor）/简答题**、**PPT/音频/直播回放**、**单页签混合页**、**远程 Web 控制台**与**考试辅助模式**。
>
> 返回仓库总览：[根目录 `README.md`](../README.md)

`deepseek-console` 是早期的轻量免油猴版本：通过一个仅监听本机 `127.0.0.1:37841` 的零依赖 Node.js 代理转发客观题请求，API Key 仅输入在本地终端并驻留内存，**不会写入控制台脚本或持久化到磁盘文件**。

---

## 目录说明

请务必保持以下文件位于**同一个已解压文件夹**内，切勿在压缩包预览中直接运行：

| 文件 | 作用 |
|---|---|
| [`start-local-service.cmd`](start-local-service.cmd) | Windows 一键启动器：校验同目录文件与 `node.exe` 后运行本地代理 |
| [`deepseek-local.mjs`](deepseek-local.mjs) | 本地 HTTP 代理服务（监听 `http://127.0.0.1:37841`），每次启动自动生成随机临时令牌并回写到 `xuexitong-console.js` |
| [`deepseek-request.mjs`](deepseek-request.mjs) | 客观题请求封装（单路 `json_object` 输出、低强度思考、`max_tokens: 8000`、超时 120 秒） |
| [`xuexitong-console.js`](xuexitong-console.js) | 精简缩进后的控制台脚本，粘贴到 Edge `DevTools → Console` 执行 |

---

## 工作原理

```mermaid
flowchart LR
    Page["Edge 课程播放页\n(xuexitong-console.js)"] <-->|"http://127.0.0.1:37841\n+ 随机临时令牌"| Proxy["本地 Node 代理\n(deepseek-local.mjs)"]
    Page -. "整页跳转后重启" .-> Helper["小辅助弹窗"]
    Proxy -->|"HTTPS JSON\n(内存中携带 API Key)"| API["AI Chat Completions API"]
```

---

## 快速上手（Windows + Edge）

1. **停用同类脚本**：先关闭或停用此前安装的超星学习通 Tampermonkey 油猴脚本，避免与控制台版同时操作同一页面。
2. **启动本地代理**：
   - 双击 [`start-local-service.cmd`](start-local-service.cmd)（或在终端执行 `node deepseek-console/deepseek-local.mjs`）。
   - 按提示粘贴你的 API Key 后回车（输入过程不回显字符）。
   - 看到 `本地服务已启动：http://127.0.0.1:37841` 后**保持该窗口打开**。
   - 如需切换为自定义 OpenAI 兼容接口地址（如 `https://your-api-base/v1/chat/completions`）或更换模型名，可先编辑 [`deepseek-request.mjs`](deepseek-request.mjs) 顶部的 `API_URL` 与 `model`。
3. **复制完整控制台脚本**：
   - 用记事本或其他纯文本编辑器打开同目录的 [`xuexitong-console.js`](xuexitong-console.js)，按 `Ctrl+A`、`Ctrl+C` 完整复制（注意核对末尾为 `})();`，避免复制截断）。
   - **每次重启本地服务后**，代理都会刷新临时连接令牌，因此需要重新复制一次 `xuexitong-console.js`。
4. **粘贴执行**：
   - 在 Edge 中打开学习通课程播放页，按 `F12` → `Console`，粘贴完整脚本并回车。
   - 首次运行若弹出「学习通自动任务辅助窗口」，请允许 `mooc1.chaoxing.com` 弹窗并**保持该小窗打开**（用于整页跳转后自动续接脚本）；之后可以关闭 F12 开发者工具。

### 调试与停止

- **查看当前页题目识别结果**：在 Console 输入 `app.inspectQuiz()`。
- **停止页面脚本**：直接刷新课程播放页。
- **停止 API 调用并销毁内存中的 Key**：关闭本地代理黑色终端窗口。

---

## 自动流程与超时策略

- **视频页**：保持页面默认播放倍速（不强行改倍速），启动与恢复播放前主动静音；播完后点击页面底部「下一节」。
- **测验页**：滚动题目区域 → 识别**单选题、多选题、判断题** → 整套题一次性请求 AI（不截断题干）→ 核对题量与选项字母合法性 → 勾选并点击「提交」→ 自动确认二次提交弹窗 → 等待成绩或完成标记出现后进入下一节（若进入已完成测验则直接跳过）。
- **超时保护**：
  - 点击「下一节」后最多等待 `120` 秒等待新步骤加载；
  - 测验「提交」按钮与完整题量各最多等待 `120` 秒；
  - 单次 AI HTTP 请求超时为 `120` 秒（`AbortSignal.timeout(120000)`）；
  - 提交后持续等待成绩页，每 `15` 秒在控制台打印一次等待进度；
  - 若题量/选项格式不符、`finish_reason === 'length'`（输出截断）或接口报错，脚本会立刻停止且**不会提交残缺答案**。

---

## 已知局限

- 仅支持**单选、多选、判断**三类客观题，不支持填空题与简答题/主观题。
- **不发送题目图片与卡片外材料**；遇到学习通防复制字体加密时仅依赖提示词在纯文本下结合上下文推断原句，准确率不如支持截图转录的 [`desktop-cli`](../desktop-cli/README.md)。
- **不处理** PPT/PDF 文档任务点、音频任务点、直播回放或单页签混合页。
- 如浏览器拦截了页面访问本地网络（Private Network Access），控制台会报连接失败并中止答题，需放行本地访问或直接改用 `desktop-cli`。

---

## 常见问题

| 现象 | 原因 | 解决方法 |
|---|---|---|
| 顶部出现黄色「已在调试程序中暂停」 | Edge DevTools 命中了页面 `debugger` 或异常断点 | 在开发者工具按 `F8`（恢复执行），并取消 Sources 面板中的「遇到异常时暂停」；脚本跑起来后可关闭 F12 |
| `Uncaught SyntaxError: missing ) after argument list` | 复制 `xuexitong-console.js` 时发生截断或混入多余字符 | 用记事本 `Ctrl+A` / `Ctrl+C` 全选重复制，确认末尾是 `})();` |
| 切到下一章整页刷新后脚本不再继续 | Edge 拦截了辅助弹窗或被手动关闭 | 在地址栏允许 `mooc1.chaoxing.com` 弹出窗口并重新粘贴运行 |
| 控制台出现 `work-css-tpl.cssx 404`、`highlight.js deprecated`、`JQMIGRATE` | 学习通页面自身资源/旧库日志 | 属于正常噪音，无需处理；排障请以脚本自身输出的错误提示为准 |
| 启动器提示 `Node.js was not found` | 系统 `PATH` 未安装或未注册 `node.exe` | 安装 Node.js（推荐 22 LTS）后重新双击 `start-local-service.cmd` |
| 重启本地服务后报令牌/鉴权失败 | 临时令牌已在重启时轮换 | 重新打开并复制更新后的 `xuexitong-console.js` 粘贴执行 |

---

## 免责声明

题目文本与选项会发送至配置的外部 AI 接口，可能产生费用且模型回答存在出错可能。请勿将其用于违反学校或平台规定的场景，本项目仅用于前端自动化研究与调试。
