import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { browserDisplayName, findBrowserExecutable, ManagedBrowser } from './browser.mjs';
import { checkLoginStatus } from './chaoxing.mjs';
import {
    APP_NAME,
    APP_VERSION,
    appendQuizLedgerRecord,
    clampPort,
    clampSpeed,
    ensureAdminUser,
    getConfigPath,
    isRunningAsExe,
    loadConfig,
    saveConfig,
} from './config.mjs';
import {
    pauseForAnyKey, runInteractiveApp, runLiveSession, runTerminalLoginMenu,
} from './ui.mjs';
import { formatAnswerBrief, formatExamReviewCliTable } from './deepseek.mjs';
import { CourseSessionRunner } from './runner.mjs';
import { startWebServer } from './web-server.mjs';

function parseCliArgs(argv) {
    const opts = {
        help: false,
        version: false,
        login: false,
        status: false,
        checkBrowser: false,
        web: false,
        exam: false,
        examManual: false,
        host: '',
        port: '',
        setWebPassword: '',
        url: '',
        mode: '',
        speed: '',
    };

    for (let i = 0; i < argv.length; i++) {
        const arg = argv[i];
        if (arg === '-h' || arg === '--help') opts.help = true;
        else if (arg === '-v' || arg === '--version') opts.version = true;
        else if (arg === '--login') opts.login = true;
        else if (arg === '--status') opts.status = true;
        else if (arg === '--check-browser') opts.checkBrowser = true;
        else if (arg === '--web') opts.web = true;
        else if (arg === '--exam') opts.exam = true;
        else if (arg === '--exam-manual') opts.examManual = true;
        else if (arg === '--host' && argv[i + 1]) opts.host = argv[++i];
        else if (arg.startsWith('--host=')) opts.host = arg.slice(7);
        else if (arg === '--port' && argv[i + 1]) opts.port = argv[++i];
        else if (arg.startsWith('--port=')) opts.port = arg.slice(7);
        else if (arg === '--set-web-password' && argv[i + 1]) opts.setWebPassword = argv[++i];
        else if (arg.startsWith('--set-web-password=')) opts.setWebPassword = arg.slice(19);
        else if (arg === '--url' && argv[i + 1]) opts.url = argv[++i];
        else if (arg.startsWith('--url=')) opts.url = arg.slice(6);
        else if (arg === '--mode' && argv[i + 1]) opts.mode = argv[++i];
        else if (arg.startsWith('--mode=')) opts.mode = arg.slice(7);
        else if (arg === '--speed' && argv[i + 1]) opts.speed = argv[++i];
        else if (arg.startsWith('--speed=')) opts.speed = arg.slice(8);
    }
    return opts;
}

function printHelp() {
    console.log(`${APP_NAME} v${APP_VERSION}（无视频窗口 · 后台无头版）

用法：
  xuexitong-cli.exe                       启动交互式 CLI 菜单（推荐直接双击运行）
  xuexitong-cli.exe --login               纯终端登录学习通（账号密码 / 终端直接扫码）
  xuexitong-cli.exe --status              检测本地保存的登录状态与运行环境
  xuexitong-cli.exe --url <课程链接>      直接无头后台运行指定课程
  xuexitong-cli.exe --mode <full|v3>      指定运行模式（full=视频+DeepSeek，v3=纯视频）
  xuexitong-cli.exe --exam [--url <考试/课程URL>] [--exam-manual]  考试辅助（默认初选+存疑双模型复核后自动翻页交卷；加 --exam-manual 改为人工交卷）
  xuexitong-cli.exe --speed <倍速>        指定播放倍速（如 1.0 / 1.5 / 2.0）
  xuexitong-cli.exe --web                 启动远程 Web 手机控制台（适合 Linux 服务器 24x7 常驻）
  xuexitong-cli.exe --host 0.0.0.0 --port 8765  指定 Web 控制台监听地址与端口
  xuexitong-cli.exe --set-web-password <密码>   设置/重置 Web 控制台访问密码
  xuexitong-cli.exe --version             显示版本信息
  xuexitong-cli.exe --help                显示帮助说明

配置文件位置：${getConfigPath()}`);
}

export async function main(argv = process.argv.slice(2)) {
    const opts = parseCliArgs(argv);

    if (opts.version) {
        console.log(`${APP_NAME} v${APP_VERSION}`);
        return;
    }

    if (opts.help) {
        printHelp();
        return;
    }

    const config = loadConfig();
    if (opts.mode === 'v3' || opts.mode === 'full') {
        config.mode = opts.mode;
    }
    if (opts.speed) {
        const s = clampSpeed(opts.speed, 1.0);
        if (config.mode === 'full') config.fullModePlaybackRate = s;
        else config.playbackRate = s;
    }

    if (opts.checkBrowser) {
        const browser = new ManagedBrowser({
            browserPath: config.browserPath,
            headless: true,
            startUrl: 'about:blank',
        });
        try {
            await browser.launch();
            const h264 = await browser.pageCdp.evaluate(
                'document.createElement("video").canPlayType("video/mp4; codecs=avc1.42E01E")',
            );
            console.log(`BROWSER_OK ${browserDisplayName(browser.executablePath)} H264=${h264}`);
        } finally {
            await browser.close();
        }
        return;
    }

    if (opts.status) {
        const browserPath = findBrowserExecutable(config.browserPath);
        console.log(`应用版本  : ${APP_NAME} v${APP_VERSION}`);
        console.log(`配置文件  : ${getConfigPath()}`);
        console.log(`浏览器    : ${browserPath ? `${browserDisplayName(browserPath)} (${browserPath})` : '未找到'}`);
        if (!browserPath) return;
        console.log('正在检测登录态...');
        const status = await checkLoginStatus(config);
        console.log(`登录状态  : ${status.loggedIn ? `已登录 (${status.userName})` : '未登录'}`);
        return;
    }

    if (opts.setWebPassword && !opts.web) {
        ensureAdminUser(config, opts.setWebPassword);
        console.log('[OK] Web 控制台管理员（admin）访问密码已更新并加密保存。');
        return;
    }

    if (opts.web) {
        process.on('unhandledRejection', (reason) => {
            console.error(`[Web服务警告] 未捕获异步异常：${reason?.stack || reason}`);
        });
        process.on('uncaughtException', (err) => {
            console.error(`[Web服务警告] 未捕获同步异常：${err?.stack || err}`);
        });
        const host = opts.host || config.server.host || '0.0.0.0';
        const port = opts.port ? clampPort(opts.port, config.server.port || 8765) : (config.server.port || 8765);
        const handle = await startWebServer(config, {
            host,
            port,
            setPassword: opts.setWebPassword || '',
        });
        console.log(`${APP_NAME} v${APP_VERSION} Web 控制台已启动：http://${handle.host}:${handle.port}`);
        if (handle.generatedPassword) {
            console.log(`[首次初始化] 自动生成的控制台访问密码：${handle.generatedPassword}`);
        }
        await new Promise((resolve) => {
            let closing = false;
            const shutdown = async (sig) => {
                if (closing) return;
                closing = true;
                process.off('SIGINT', onSigInt);
                process.off('SIGTERM', onSigTerm);
                console.log(`\n收到退出信号（${sig}），正在安全保存登录态并关闭后台浏览器...`);
                try {
                    await handle.close();
                } catch (err) {
                    console.error(`[Web服务警告] 关闭过程中发生异常：${err?.message || err}`);
                } finally {
                    resolve();
                }
            };
            const onSigInt = () => { shutdown('SIGINT'); };
            const onSigTerm = () => { shutdown('SIGTERM'); };
            process.once('SIGINT', onSigInt);
            process.once('SIGTERM', onSigTerm);
        });
        return;
    }

    if (opts.login) {
        const res = await runTerminalLoginMenu(config);
        if (!res.loggedIn) {
            process.exitCode = 1;
        }
        return;
    }

    if (opts.exam) {
        let resolveDone;
        const donePromise = new Promise((r) => { resolveDone = r; });
        const onSigInt = () => resolveDone();
        process.once('SIGINT', onSigInt);
        process.once('SIGTERM', onSigInt);

        const examConfig = {
            ...config,
            mode: 'exam',
            deepseek: {
                ...config.deepseek,
                ...(opts.examManual ? { examAutoNext: false, examAutoSubmit: false } : {}),
            },
        };
        const runner = new CourseSessionRunner({
            config: examConfig,
            courseName: '考试辅助',
            onLog: (lvl, msg) => console.log(`[${lvl}] ${msg}`),
            onQuizAnswers: (answers, model) => console.log(`AI(${model}) 答案：${answers.map((a) => `${a.id}:${formatAnswerBrief(a, 28)}`).join('  ')}`),
            onQuizRecord: (rec) => {
                try {
                    appendQuizLedgerRecord({ ...rec, userId: 'local' });
                } catch {
                    // ignore ledger write errors
                }
            },
            onExamReviewReport: (report) => {
                const table = formatExamReviewCliTable(report);
                if (table) console.log(table);
            },
            onCourseCompleted: () => {
                console.log('[success] 考试已自动交卷完成，2 秒后自动停止考试辅助并关闭浏览器...');
                setTimeout(() => resolveDone(), 2000);
            },
            onBrowserCrashed: () => {
                console.log('[info] 考试辅助浏览器窗口已关闭，会话结束。');
                resolveDone();
            },
        });
        try {
            await runner.startExamAssist(opts.url || '');
            console.log(
                examConfig.deepseek.examAutoSubmit
                    ? '[info] 本地可见浏览器窗口已就绪：进入考场后将先初选再由存疑模型复核、自动下一题，并在确认无异常未填后自动交卷（按 Ctrl+C 随时中断）。'
                    : '[info] 本地可见浏览器窗口已就绪：请在窗口内自行操作、核对并手动交卷；关闭浏览器窗口或按 Ctrl+C 结束辅助。',
            );
            await donePromise;
        } finally {
            process.off('SIGINT', onSigInt);
            process.off('SIGTERM', onSigInt);
            await runner.stop();
        }
        return;
    }

    if (opts.url) {
        config.lastCourseUrl = opts.url;
        saveConfig(config);
        const spec = /\/mycourse\/studentstudy/i.test(opts.url)
            ? { courseName: '命令行指定课程', studyUrl: opts.url }
            : { courseName: '命令行指定课程', courseUrl: opts.url };
        await runLiveSession(config, spec);
        return;
    }

    await runInteractiveApp(config);
}

const isEntrypoint = (() => {
    if (isRunningAsExe()) return true;
    try {
        if (!process.argv[1]) return true;
        return resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
    } catch {
        return true;
    }
})();

if (isEntrypoint) {
    main().catch(async (err) => {
        console.error(`\n[致命错误] ${err?.message || err}`);
        if (process.stdin.isTTY) {
            await pauseForAnyKey('发生错误，按回车键退出...');
        }
        process.exitCode = 1;
    });
}
