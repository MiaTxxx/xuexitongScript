import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const cliRoot = resolve(import.meta.dirname, '..');
const srcDir = join(cliRoot, 'src');
const buildDir = join(cliRoot, '.build');
const distDir = join(cliRoot, 'dist');

const MODULE_ORDER = [
    'config.mjs',
    'notifier.mjs',
    'deepseek.mjs',
    'browser.mjs',
    'qr-viewer.mjs',
    'page-agent.mjs',
    'chaoxing.mjs',
    'runner.mjs',
    'ui.mjs',
    'web-server.mjs',
    'main.mjs',
];

function bundleSources() {
    const nodeDefaultImports = new Map(); // spec -> identifier
    const nodeNamedImports = new Map();   // spec -> Set<string>
    const bodies = [];

    for (const fileName of MODULE_ORDER) {
        const fullPath = join(srcDir, fileName);
        let code = readFileSync(fullPath, 'utf8').replace(/^\uFEFF/, '');

        // 提取并移除顶部所有 import 语句（支持单行和多行）
        code = code.replace(/^import\s+([\s\S]*?)\s+from\s+['"]([^'"]+)['"];\r?\n?/gm, (_match, clause, spec) => {
            if (spec.startsWith('./') || spec.startsWith('../')) {
                return '';
            }
            if (spec.startsWith('node:')) {
                const trimmed = clause.trim();
                const braceMatch = trimmed.match(/^\{([\s\S]*)\}$/);
                if (braceMatch) {
                    if (!nodeNamedImports.has(spec)) nodeNamedImports.set(spec, new Set());
                    for (const part of braceMatch[1].split(',')) {
                        const item = part.trim();
                        if (item) nodeNamedImports.get(spec).add(item);
                    }
                } else {
                    nodeDefaultImports.set(spec, trimmed);
                }
                return '';
            }
            throw new Error(`不允许在零依赖打包中引入第三方模块：${spec}（位于 ${fileName}）`);
        });

        // 剥离顶层 export 关键字
        code = code.replace(/^export\s+(?=(?:async\s+)?(?:function|const|let|var|class)\b)/gm, '');

        bodies.push(`// ===== ${fileName} =====\n${code.trim()}\n`);
    }

    const importLines = [];
    for (const [spec, ident] of nodeDefaultImports.entries()) {
        importLines.push(`import ${ident} from '${spec}';`);
    }
    for (const [spec, names] of nodeNamedImports.entries()) {
        const sorted = Array.from(names).sort();
        importLines.push(`import { ${sorted.join(', ')} } from '${spec}';`);
    }

    return `${importLines.join('\n')}\n\n${bodies.join('\n')}`;
}

mkdirSync(buildDir, { recursive: true });
mkdirSync(distDir, { recursive: true });

const bundlePath = join(buildDir, 'bundle.mjs');
const seaConfigPath = join(buildDir, 'sea-config.json');
const outputExePath = join(distDir, 'xuexitong-cli.exe');

console.log('[1/4] 合并源码模块...');
const bundledCode = bundleSources();
writeFileSync(bundlePath, bundledCode, 'utf8');

console.log('[2/4] 校验合并后语法...');
execFileSync(process.execPath, ['--check', bundlePath], { stdio: 'inherit' });

console.log('[3/4] 使用 Node.js SEA 构建便携版 Windows .exe...');
writeFileSync(
    seaConfigPath,
    `${JSON.stringify({
        main: bundlePath,
        mainFormat: 'module',
        output: outputExePath,
        disableExperimentalSEAWarning: true,
    }, null, 2)}\n`,
    'utf8',
);
execFileSync(process.execPath, [`--build-sea=${seaConfigPath}`], {
    cwd: buildDir,
    stdio: 'inherit',
});

console.log('[4/4] 生成便携版说明文件...');
writeFileSync(
    join(distDir, '使用说明.txt'),
    `学习通桌面 CLI（绿色便携版 v1.0.0）
========================================

特点：
- 双击 xuexitong-cli.exe 即可打开命令行交互界面（兼容 Windows 传统黑框 conhost.exe），无需安装 Node.js、无需油猴插件、无需按 F12 粘贴脚本。
- 全程调用系统自带 Microsoft Edge（或 Chrome）在后台无头静音运行，不弹出视频播放窗口；每连续挂课 90 分钟自动安全回收内存并无缝续播。
- 内置三种运行模式：
  1. full 完整模式（默认）：视频倍速播放（禁倍速自动降 1x）、中途弹题自动通过、PPT/PDF 文档（仅 job:true，兼容 screen/file 滚屏）与音频任务点、直播回放、AI 章节测验（支持加密字体/配图视觉识题、折叠填空题 UEditor 与 3 路共识投票，含填空/简答题默认 AI 填完即自动提交，可在 Web 控制台改回人工确认）。
  2. v3 纯视频模式：视频静音倍速播放 + 自动切节 + 跳过章节测验。
  3. exam 考试辅助模式（--exam / 菜单 [E]）：本地弹出完整可见浏览器窗口（保留地址栏与标签栏），无等待超时且自动追焦新标签页；跳过已有草稿、每批 12 题 3 路共识补答空白题、考场零 DOM 污染、外部输出按风险置顶的核对汇总表，绝不覆写人工改动、绝不自动翻页/交卷。
- 支持多用户远程 Web 控制台（--web）：在线扫码/Cookie 登录、跨账号自动接力队列、只读课程体检、战绩与 Token 账单、诊断截图、参数设置热同步与 7 种推送通知。
- 结构化防卡死：自动跳过空白测验页（如“暂无内容”）、未创建完成/隐藏成绩已完成测验与静止无提交按钮的异常占位页；单页签混合页自动跳过已通过视频并顺次完成同页签文档与测验。
- 登录态与配置文件自动保存在 exe 同级目录的 data/ 文件夹中（请勿泄露或上传到公开仓库）。

首次使用步骤：
1. 双击运行 xuexitong-cli.exe。
2. 如需启用 AI 测验/考试辅助，按 [5] 配置 OpenAI 兼容接口（API Key / Base URL 如 https://your-api-base/v1 / 模型名，启用视觉识题请使用支持图像输入的模型），并按 [6] 测试连通性。
3. 按 [3]（或直接按 [1] 选课）登录学习通：支持「手机号/超星号 + 密码（自动保持 7 天）」或「Windows 原生清晰二维码小窗扫码（扫完自动关闭；按 t 可切纯终端色块）」。
4. 如需使用考试辅助模式，在主菜单按 [E]（可直接回车打开学习通首页自行点击「进入考试」），核对后请在浏览器窗口中手动交卷。
5. 刷课运行中可使用单键控制：
   [n] 下一节   [p] 暂停/继续   [r] 重新接管   [+/-] 调倍速
   [m] 切换模式 [a] 无视频跳节  [q] 查看题目   [s] 后台截图诊断   [x] 返回主菜单

常用命令行参数示例：
  xuexitong-cli.exe --check-browser
  xuexitong-cli.exe --status
  xuexitong-cli.exe --login
  xuexitong-cli.exe --url "https://mooc1.chaoxing.com/mycourse/studentstudy?..." --mode full --speed 2.0
  xuexitong-cli.exe --exam
  xuexitong-cli.exe --exam --url "https://mooc1.chaoxing.com/exam-ans/..."
  xuexitong-cli.exe --web --host 0.0.0.0 --port 8765 --set-web-password "请替换为强密码"

详细文档请查看仓库中的 README.md 与 desktop-cli/README.md。
`,
    'utf8',
);

const sizeMB = (statSync(outputExePath).size / (1024 * 1024)).toFixed(1);
console.log(`\n构建完成：${outputExePath} (${sizeMB} MB)`);
