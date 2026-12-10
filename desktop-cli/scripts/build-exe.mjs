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
    `学习通桌面 CLI（绿色便携版）
========================================

特点：
- 双击 xuexitong-cli.exe 即可打开命令行交互界面，无需安装油猴插件、无需按 F12 粘贴脚本。
- 全程调用系统自带 Microsoft Edge（或 Chrome）在后台无头静音运行，不弹出视频播放窗口。
- 内置 V3 稳定刷课模式、DeepSeek 章节测验助手、远程 Web 控制台（--web）与考试辅助模式（--exam / 菜单 [E]）。
- 考试辅助模式会在本地弹出完整可见浏览器窗口：跳过已有草稿、3 路共识自动补答空白题、考场零 DOM 污染、外部输出按风险置顶的核对汇总表，绝不覆写人工修改、绝不自动翻页/交卷。
- 登录态与配置文件自动保存在 exe 同级目录的 data/ 文件夹中，下次打开免重新登录。

首次使用步骤：
1. 双击运行 xuexitong-cli.exe。
2. 如需修改 DeepSeek 配置，按 [5] 设置 API Key / 模型 / 接口地址并可按 [6] 测试连接。
3. 按 [3]（或直接按 [1] 选课）登录学习通：支持「手机号/超星号 + 密码（自动保持 7 天）」或「原生清晰二维码小窗扫码（非浏览器，扫完自动关闭；按 t 可切纯终端色块）」，登录态自动保存在 data/cookies.json。
4. 如需使用考试辅助模式，在主菜单按 [E]（可直接回车打开学习通首页自行点击「进入考试」，自动追焦新标签页），核对后请在浏览器窗口中手动交卷。
5. 刷课运行中可使用单键控制：
   [n] 下一节   [p] 暂停/继续   [r] 重新接管   [+/-] 调倍速
   [m] 切换模式 [a] 无视频跳节  [q] 查看题目   [s] 后台截图诊断   [x] 返回主菜单

命令行参数示例：
  xuexitong-cli.exe --status
  xuexitong-cli.exe --login
  xuexitong-cli.exe --url "https://mooc1.chaoxing.com/mycourse/studentstudy?..." --mode full
  xuexitong-cli.exe --exam
  xuexitong-cli.exe --exam --url "https://mooc1.chaoxing.com/exam-ans/..."
  xuexitong-cli.exe --web --host 0.0.0.0 --port 8765
`,
    'utf8',
);

const sizeMB = (statSync(outputExePath).size / (1024 * 1024)).toFixed(1);
console.log(`\n构建完成：${outputExePath} (${sizeMB} MB)`);
