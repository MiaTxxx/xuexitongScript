import { createInterface } from 'node:readline/promises';
import { browserDisplayName, findBrowserExecutable } from './browser.mjs';
import {
    checkLoginStatus,
    fetchEnrolledCourses,
    hasChaoxingAuthCookies,
    loginWithPassword,
    loginWithTerminalQr,
} from './chaoxing.mjs';
import {
    APP_NAME,
    APP_VERSION,
    appendQuizLedgerRecord,
    clampSpeed,
    clearSavedCookies,
    getConfigPath,
    getDataDir,
    getLogFilePath,
    loadSavedCookies,
    maskApiKey,
    saveConfig,
} from './config.mjs';
import { formatAnswerBrief, formatExamReviewCliTable, testDeepSeekConnection } from './deepseek.mjs';
import { NativeQrViewer } from './qr-viewer.mjs';
import { CourseSessionRunner } from './runner.mjs';

const ANSI = {
    reset: '\x1b[0m',
    bold: '\x1b[1m',
    dim: '\x1b[2m',
    red: '\x1b[31m',
    green: '\x1b[32m',
    yellow: '\x1b[33m',
    blue: '\x1b[34m',
    magenta: '\x1b[35m',
    cyan: '\x1b[36m',
    gray: '\x1b[90m',
};

const SPEED_PRESETS = [1.0, 1.25, 1.5, 2.0];

function c(color, text) {
    return `${ANSI[color] || ''}${text}${ANSI.reset}`;
}

function clearScreen() {
    if (process.stdout.isTTY) {
        process.stdout.write('\x1b[2J\x1b[H');
    }
}

function writeFrameLines(lines) {
    if (process.stdout.isTTY) {
        const body = lines.map((line) => `${line}\x1b[K`).join('\n');
        process.stdout.write(`\x1b[H${body}\n\x1b[J`);
    } else {
        process.stdout.write(`${lines.join('\n')}\n`);
    }
}

function formatDuration(seconds) {
    const total = Math.max(0, Math.floor(Number(seconds) || 0));
    const hrs = Math.floor(total / 3600);
    const mins = Math.floor((total % 3600) / 60);
    const secs = total % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return hrs > 0 ? `${pad(hrs)}:${pad(mins)}:${pad(secs)}` : `${pad(mins)}:${pad(secs)}`;
}

function nowTimeStr() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function charDisplayWidth(ch) {
    const code = ch.codePointAt(0) || 0;
    if (
        (code >= 0x1100 && code <= 0x115f) ||
        (code >= 0x2e80 && code <= 0xa4cf) ||
        (code >= 0xac00 && code <= 0xd7a3) ||
        (code >= 0xf900 && code <= 0xfaff) ||
        (code >= 0xfe10 && code <= 0xfe6f) ||
        (code >= 0xff00 && code <= 0xff60) ||
        (code >= 0xffe0 && code <= 0xffe6)
    ) {
        return 2;
    }
    return 1;
}

function truncateDisplay(str, maxWidth) {
    const limit = Math.max(8, maxWidth);
    let width = 0;
    let out = '';
    for (const ch of String(str || '')) {
        const w = charDisplayWidth(ch);
        if (width + w > limit - 3) {
            return `${out}...`;
        }
        out += ch;
        width += w;
    }
    return out;
}

export function buildProgressBar(current, duration, width = 24) {
    if (!duration || duration <= 0) {
        return `[${c('gray', '-'.repeat(width))}]  --%`;
    }
    const ratio = Math.max(0, Math.min(1, current / duration));
    const filled = Math.round(ratio * width);
    const empty = Math.max(0, width - filled);
    const pct = String(Math.round(ratio * 100)).padStart(3, ' ');
    return `[${c('green', '#'.repeat(filled))}${c('gray', '-'.repeat(empty))}] ${pct}%`;
}

export function translateState(state) {
    const map = {
        idle: c('gray', '[等待加载]'),
        loading: c('cyan', '[加载中] 等待页面与视频组件加载'),
        playing: c('green', '[播放中] 后台静音'),
        reading: c('green', '[阅读中] 自动完成文档/音频'),
        paused: c('yellow', '[已暂停]'),
        switching: c('cyan', '[切换中] 正在进入下一步'),
        quiz_loading: c('cyan', '[读题中] 正在识别章节测验'),
        quiz_thinking: c('magenta', '[AI作答中] DeepSeek 推理中'),
        exam_waiting: c('cyan', '[考试待命] 等待进入考场页面'),
        exam_assist: c('yellow', '[考试辅助] 3路共识自动补答中'),
        exam_ready: c('green', '[待核对交卷] 已交还控制权，请在窗口内手动交卷'),
        waiting_confirm: c('yellow', '[待确认] 按 y 提交 / n 跳过'),
        quiz_submitting: c('cyan', '[提交中] 等待成绩确认'),
        stopped: c('yellow', '[已停止] 可按 n 跳节或 r 重试'),
        completed: c('green', '[已完成] 本课程已全部学完'),
        crashed: c('red', '[异常退出] 后台浏览器已退出，请按 x 返回'),
    };
    return map[state] || c('gray', `[${state || '初始化中'}]`);
}

export async function askLine(promptText) {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    try {
        const answer = await rl.question(promptText);
        return String(answer || '').trim();
    } finally {
        rl.close();
    }
}

export async function askSecret(promptText) {
    if (!process.stdin.isTTY || typeof process.stdin.setRawMode !== 'function') {
        return askLine(promptText);
    }
    process.stdout.write(promptText);
    process.stdin.setRawMode(true);
    process.stdin.resume();
    process.stdin.setEncoding('utf8');

    return new Promise((resolve) => {
        let value = '';
        let inEscapeSeq = false;

        const done = (result) => {
            process.stdin.off('data', onData);
            try { process.stdin.setRawMode(false); } catch { /* ignore */ }
            process.stdin.pause();
            process.stdout.write('\n');
            resolve(result);
        };

        const onData = (chunk) => {
            const text = String(chunk || '');
            // 单独按下 Esc 取消输入
            if (text === '\x1b') {
                done('');
                return;
            }
            for (let i = 0; i < text.length; i++) {
                const ch = text[i];
                if (inEscapeSeq) {
                    if (/[A-Za-z~]/.test(ch)) inEscapeSeq = false;
                    continue;
                }
                if (ch === '\x1b') {
                    inEscapeSeq = true;
                    continue;
                }
                if (ch === '\r' || ch === '\n') {
                    done(value.trim());
                    return;
                }
                if (ch === '\u0003') {
                    done('');
                    return;
                }
                if (ch === '\u007f' || ch === '\b') {
                    if (value.length > 0) {
                        value = value.slice(0, -1);
                        process.stdout.write('\b \b');
                    }
                } else if (ch >= ' ' && ch <= '~') {
                    value += ch;
                    process.stdout.write('*');
                }
            }
        };
        process.stdin.on('data', onData);
    });
}

export async function pauseForAnyKey(message = '按回车键继续...') {
    if (!process.stdin.isTTY) return;
    await askLine(`\n${c('gray', message)}`);
}

function renderBanner(config, loginState) {
    const browserPath = findBrowserExecutable(config.browserPath);
    const browserLabel = browserPath
        ? c('green', `${browserDisplayName(browserPath)} (后台无头)`)
        : c('red', '未检测到 Edge/Chrome');
    const hasLocalCookies = !loginState.checked && hasChaoxingAuthCookies(loadSavedCookies());
    const loginLabel = loginState.checked
        ? (loginState.loggedIn ? c('green', `已登录 (${loginState.userName})`) : c('yellow', '未登录'))
        : (hasLocalCookies
            ? c('cyan', '本地已保存 (启动课程时自动验证)')
            : c('yellow', '未登录 (请按 [3] 登录后开始)'));
    const modeLabel = config.mode === 'full'
        ? c('magenta', '完整版 (V3 视频 + DeepSeek 测验)')
        : c('cyan', 'V3 稳定版 (仅视频 + 跳过测验)');
    const dsLabel = config.deepseek.apiKey
        ? c('green', `已配置 (${maskApiKey(config.deepseek.apiKey)} | ${config.deepseek.model})`)
        : c('yellow', '未配置 API Key');
    const speed = config.mode === 'full' ? config.fullModePlaybackRate : config.playbackRate;

    console.log(c('cyan', '======================================================================'));
    console.log(`${c('bold', `  ${APP_NAME} v${APP_VERSION}`)}  ${c('gray', '| 无视频窗口 | 后台静音运行')}`);
    console.log(c('cyan', '======================================================================'));
    console.log(`  浏览器内核 : ${browserLabel}`);
    console.log(`  登录状态   : ${loginLabel}`);
    console.log(`  当前模式   : ${modeLabel}`);
    console.log(`  播放倍速   : ${c('bold', `${speed}x`)}  |  无视频自动跳节: ${config.autoAdvanceNoVideo ? c('green', '开启') : c('gray', '关闭')}`);
    console.log(`  DeepSeek   : ${dsLabel}  |  自动提交测验: ${config.deepseek.autoSubmit ? c('green', '开启') : c('yellow', '关闭(手动确认)')}`);
    console.log(c('cyan', '----------------------------------------------------------------------'));
}

export async function runLiveSession(config, targetSpec) {
    const dataDir = getDataDir();
    const logs = [];
    let telemetry = null;
    let lastQuizSummary = [];
    let pendingConfirm = null;
    let crashed = false;
    let renderScheduled = false;
    let renderTimerId = null;
    let exited = false;
    let firstDashboardRender = true;

    const pushLog = (level, message) => {
        logs.push({ time: nowTimeStr(), level, message: String(message || '') });
        if (logs.length > 100) logs.shift();
        scheduleRender();
    };

    const runner = new CourseSessionRunner({
        config,
        dataDir,
        courseName: targetSpec.courseName || '',
        onLog: pushLog,
        onTelemetry: (snap) => {
            telemetry = snap;
            scheduleRender();
        },
        onQuizAnswers: (answers, model) => {
            lastQuizSummary = answers;
            const brief = answers.map((a) => `${a.id}:${formatAnswerBrief(a, 24)}`).join('  ');
            pushLog('success', `DeepSeek(${model || config.deepseek.model}) 答案: ${brief}`);
        },
        onQuizConfirmNeeded: (confirmInfo) => {
            pendingConfirm = confirmInfo;
            scheduleRender();
        },
        onCourseCompleted: () => {
            pushLog('success', '课程全部章节已完成! 可按 x 返回主菜单。');
        },
        onBrowserCrashed: () => {
            crashed = true;
            scheduleRender();
        },
    });

    const renderDashboard = () => {
        renderScheduled = false;
        renderTimerId = null;
        if (exited) return;

        const cols = Math.min(Math.max((process.stdout.columns || 80) - 2, 66), 108);
        const rows = Math.max(process.stdout.rows || 30, 20);
        const hr = '-'.repeat(cols - 2);
        const borderTop = `+${hr}+`;

        const modeText = config.mode === 'full' ? '完整版(V3+DeepSeek)' : 'V3纯视频';
        const courseText = truncateDisplay(targetSpec.courseName || '学习通课程', cols - 14);
        const chapterInfo = telemetry
            ? `第 ${telemetry.chapterIndex}/${telemetry.totalChapters || '?'} 章 | ${telemetry.title || '加载中'}`
            : '正在初始化后台页面...';
        const courseProgLine = telemetry?.totalUnits > 0
            ? `${buildProgressBar(telemetry.completedUnits || 0, telemetry.totalUnits, 22)}  已完成 ${telemetry.completedUnits || 0}/${telemetry.totalUnits} 节 (当前第 ${telemetry.unitIndex || 1} 节)`
            : c('gray', '正在统计课程总小节进度...');
        const stepInfo = telemetry?.stepTitle || '识别中';
        const speed = telemetry?.playbackRate ?? runner.getEffectivePlaybackRate();
        const video = telemetry?.video;
        const progressLine = video?.found
            ? `${buildProgressBar(video.currentTime, video.duration, 22)}  ${formatDuration(video.currentTime)} / ${formatDuration(video.duration)}  ${c('bold', `${video.playbackRate || speed}x`)}  [静音]`
            : `${c('gray', '当前步骤无活动视频')}  (倍速: ${speed}x | 无视频跳节: ${config.autoAdvanceNoVideo ? '开' : '关'})`;

        const lines = [];
        lines.push(c('cyan', borderTop));
        lines.push(`  ${c('bold', APP_NAME)}  |  模式: ${c('magenta', modeText)}  |  ${c('green', '无视频窗口后台运行')}`);
        lines.push(c('cyan', borderTop));
        lines.push(`  课程 : ${c('bold', courseText)}`);
        lines.push(`  总进 : ${courseProgLine}`);
        lines.push(`  章节 : ${truncateDisplay(chapterInfo, cols - 10)}`);
        lines.push(`  步骤 : ${c('cyan', stepInfo)}    状态 : ${translateState(crashed ? 'crashed' : telemetry?.state)}`);
        lines.push(`  播放 : ${progressLine}`);
        lines.push(c('cyan', borderTop));

        if (pendingConfirm) {
            lines.push(c('yellow', '  [待确认] 测验答案已填写完毕，请确认是否提交:'));
            const maxPreview = Math.max(3, Math.min(6, rows - 16));
            for (const item of pendingConfirm.answers.slice(0, maxPreview)) {
                lines.push(`    ${item.id}. [${item.type}] ${truncateDisplay(item.question, cols - 34)} => ${c('green', formatAnswerBrief(item, 24))}`);
            }
            if (pendingConfirm.answers.length > maxPreview) {
                lines.push(c('gray', `    ... 其余 ${pendingConfirm.answers.length - maxPreview} 题`));
            }
            lines.push(c('yellow', '  按键: [y] 确认提交   [n] 跳过提交进入下一节   [x] 停止返回'));
        } else {
            lines.push(
                `  控制: ${c('bold', '[n]')}下一节 ${c('bold', '[p]')}暂停 ${c('bold', '[r]')}重连 ` +
                `${c('bold', '[+/-]')}倍速 ${c('bold', '[m]')}切模式 ${c('bold', '[a]')}无视频跳节 ` +
                `${c('bold', '[q]')}查题 ${c('bold', '[s]')}截图 ${c('bold', '[x]')}返回`,
            );
        }
        lines.push(c('cyan', borderTop));
        lines.push(c('gray', `  实时日志 (日志文件: ${truncateDisplay(getLogFilePath(), cols - 26)}):`));

        const maxVisibleLogs = Math.max(4, Math.min(14, rows - lines.length - 2));
        const recent = logs.slice(-maxVisibleLogs);
        for (const entry of recent) {
            const color = entry.level === 'error'
                ? 'red'
                : entry.level === 'warn'
                    ? 'yellow'
                    : entry.level === 'success'
                        ? 'green'
                        : 'reset';
            lines.push(`  ${c('gray', entry.time)} ${c(color, truncateDisplay(entry.message, cols - 13))}`);
        }
        if (lastQuizSummary.length > 0 && !pendingConfirm && telemetry?.stepTitle === '章节测验' && lines.length < rows - 1) {
            const summaryLine = lastQuizSummary.map((a) => `${a.id}:${formatAnswerBrief(a, 20)}`).join(' ');
            lines.push(c('gray', `  最近作答: ${truncateDisplay(summaryLine, cols - 14)}`));
        }

        if (firstDashboardRender) {
            firstDashboardRender = false;
            clearScreen();
        }
        writeFrameLines(lines);
    };

    const scheduleRender = () => {
        if (exited || renderScheduled) return;
        renderScheduled = true;
        renderTimerId = setTimeout(renderDashboard, 120);
    };

    const cancelPendingRender = () => {
        exited = true;
        renderScheduled = false;
        if (renderTimerId) {
            clearTimeout(renderTimerId);
            renderTimerId = null;
        }
    };

    try {
        if (targetSpec.chapter) {
            await runner.startWithChapter(targetSpec.chapter);
        } else if (targetSpec.studyUrl) {
            await runner.startWithStudyUrl(targetSpec.studyUrl);
        } else if (targetSpec.courseUrl) {
            console.log(c('cyan', '\n正在后台读取课程章节列表...'));
            const { directStudyUrl, chapters, courseTitle, courseProgress } = await runner.loadChapters(targetSpec.courseUrl);
            if (courseTitle && (!targetSpec.courseName || targetSpec.courseName === '自定义课程' || targetSpec.courseName === '自定义课程链接')) {
                targetSpec.courseName = courseTitle;
                config.lastCourseName = courseTitle;
                saveConfig(config);
            }
            if (directStudyUrl) {
                await runner.startWithStudyUrl(directStudyUrl);
            } else if (chapters.length > 0) {
                const chosen = await pickChapterInteractive(targetSpec.courseName, chapters, courseProgress);
                if (!chosen) {
                    cancelPendingRender();
                    await runner.stop();
                    return;
                }
                await runner.startWithChapter(chosen);
            } else {
                throw new Error('未能从该课程页提取到章节列表，请尝试使用主菜单 [2] 直接粘贴课程播放页 URL（包含 /mycourse/studentstudy）');
            }
        }
    } catch (err) {
        cancelPendingRender();
        await runner.stop();
        throw err;
    }

    renderDashboard();

    await new Promise((resolve) => {
        let finished = false;
        let keyBusy = false;

        const finish = async () => {
            if (finished) return;
            finished = true;
            cancelPendingRender();
            if (process.stdin.isTTY) {
                process.stdin.off('data', onKey);
                try { process.stdin.setRawMode(false); } catch { /* ignore */ }
                process.stdin.pause();
            }
            process.off('SIGINT', onSigInt);
            console.log(`\n${c('yellow', '正在停止后台浏览器并返回...')}`);
            await runner.stop();
            resolve();
        };

        const onSigInt = () => { finish(); };
        process.on('SIGINT', onSigInt);

        const onKey = async (chunk) => {
            const raw = String(chunk || '');
            // 忽略方向键等 ANSI 转义序列
            if (raw.startsWith('\x1b') && raw.length > 1) return;
            const key = raw.toLowerCase();

            if (key === '\u0003' || key === 'x') {
                await finish();
                return;
            }
            if (keyBusy) return;
            keyBusy = true;
            try {
                if (pendingConfirm) {
                    if (key === 'y') {
                        pendingConfirm = null;
                        pushLog('info', '已确认提交章节测验');
                        await runner.resolvePendingConfirm(true);
                    } else if (key === 'n') {
                        pendingConfirm = null;
                        pushLog('warn', '已选择跳过本次提交');
                        await runner.resolvePendingConfirm(false);
                    }
                    return;
                }
                if (crashed) return;

                if (key === 'n') {
                    pushLog('info', '手动触发: 切换到下一节');
                    await runner.nextUnit().catch((e) => pushLog('error', e.message));
                } else if (key === 'p') {
                    await runner.togglePause().catch((e) => pushLog('error', e.message));
                } else if (key === 'r') {
                    pushLog('info', '手动触发: 重新注入并接管页面');
                    await runner.rerun().catch((e) => pushLog('error', e.message));
                } else if (key === '+' || key === '=') {
                    const cur = runner.getEffectivePlaybackRate();
                    const next = SPEED_PRESETS.find((s) => s > cur + 0.01) || SPEED_PRESETS[SPEED_PRESETS.length - 1];
                    await runner.setSpeed(next);
                    saveConfig(config);
                } else if (key === '-') {
                    const cur = runner.getEffectivePlaybackRate();
                    const prev = [...SPEED_PRESETS].reverse().find((s) => s < cur - 0.01) || SPEED_PRESETS[0];
                    await runner.setSpeed(prev);
                    saveConfig(config);
                } else if (key === 'm') {
                    const nextMode = config.mode === 'full' ? 'v3' : 'full';
                    await runner.switchMode(nextMode);
                    saveConfig(config);
                } else if (key === 'a') {
                    await runner.toggleAutoAdvanceNoVideo();
                    saveConfig(config);
                } else if (key === 'q') {
                    const qs = await runner.inspectQuiz().catch(() => []);
                    if (!qs.length) {
                        pushLog('warn', '当前页面未识别到章节测验题目');
                    } else {
                        pushLog('info', `当前识别到 ${qs.length} 道题目:`);
                        for (const item of qs.slice(0, 6)) {
                            pushLog('info', `  ${item.id}. [${item.type}] ${item.question}`);
                        }
                        if (qs.length > 6) pushLog('info', `  ... 共 ${qs.length} 题`);
                    }
                } else if (key === 's') {
                    try {
                        const imgPath = await runner.captureScreenshot();
                        pushLog('success', `后台诊断截图已保存: ${imgPath}`);
                    } catch (e) {
                        pushLog('error', `截图失败: ${e.message}`);
                    }
                }
            } finally {
                keyBusy = false;
            }
        };

        if (process.stdin.isTTY && typeof process.stdin.setRawMode === 'function') {
            process.stdin.setRawMode(true);
            process.stdin.resume();
            process.stdin.setEncoding('utf8');
            process.stdin.on('data', onKey);
        }
    });
}

async function pickChapterInteractive(courseName, chapters, courseProgress = null) {
    clearScreen();
    console.log(c('cyan', `=== ${courseName || '课程'} | 已解锁章节列表 (共 ${chapters.length} 节) ===`));
    if (courseProgress && (courseProgress.tasksTotal > 0 || courseProgress.totalUnits > 0)) {
        const parts = [];
        if (courseProgress.tasksTotal > 0) parts.push(`官方任务点 ${courseProgress.tasksCompleted}/${courseProgress.tasksTotal}`);
        if (courseProgress.totalUnits > 0) parts.push(`已完成小节 ${courseProgress.completedUnits}/${courseProgress.totalUnits} 节`);
        console.log(`  课程总进度: ${buildProgressBar(courseProgress.percent, 100, 20)}  ${parts.join(' | ')}`);
    }
    console.log('');
    const firstUnlockedUnfinished = chapters.findIndex((ch) => !ch.locked && (!ch.completed || ch.unfinishedCount > 0));
    const firstUnfinishedIndex = firstUnlockedUnfinished >= 0
        ? firstUnlockedUnfinished
        : chapters.findIndex((ch) => !ch.completed || ch.unfinishedCount > 0);
    const defaultIndex = firstUnfinishedIndex >= 0 ? firstUnfinishedIndex : 0;

    const maxDisplay = Math.min(chapters.length, 40);
    for (let i = 0; i < maxDisplay; i++) {
        const ch = chapters[i];
        const tag = ch.locked
            ? c('gray', '[未解锁]')
            : (ch.unfinishedCount > 0
                ? c('yellow', `[未完成:${ch.unfinishedCount}]`)
                : (ch.completed ? c('green', '[已完成]') : c('gray', '[待确认]')));
        const rec = i === defaultIndex ? c('cyan', ' <- 默认推荐') : '';
        console.log(`  [${String(i + 1).padStart(2, ' ')}] ${tag} ${ch.title}${rec}`);
    }
    if (chapters.length > maxDisplay) {
        console.log(c('gray', `  ... 共 ${chapters.length} 节，可直接输入 1-${chapters.length} 的任意序号`));
    }
    console.log(`\n  直接按 ${c('bold', 'Enter')} 从推荐小节开始，输入 ${c('bold', '0')} 返回主菜单。`);

    const answer = await askLine('\n请输入章节序号: ');
    if (answer === '0') return null;
    if (!answer) return chapters[defaultIndex];
    const idx = Number(answer) - 1;
    if (!Number.isInteger(idx) || idx < 0 || idx >= chapters.length) {
        console.log(c('yellow', '序号无效，已使用默认推荐章节。'));
        return chapters[defaultIndex];
    }
    return chapters[idx];
}

async function configureDeepSeekMenu(config) {
    while (true) {
        clearScreen();
        console.log(c('cyan', '=== DeepSeek 测验助手配置 ===\n'));
        console.log(`  当前 API Key   : ${maskApiKey(config.deepseek.apiKey)}`);
        console.log(`  当前模型名     : ${c('bold', config.deepseek.model)}`);
        console.log(`  API 接口地址   : ${config.deepseek.baseUrl}`);
        console.log(`  低强度思考模式 : ${config.deepseek.enableThinking ? c('green', '开启') : c('gray', '关闭')}`);
        console.log(`  测验自动提交   : ${config.deepseek.autoSubmit ? c('green', '开启 (作答后自动提交)') : c('yellow', '关闭 (勾选后在终端手动确认)')}`);
        console.log(`  配置文件路径   : ${c('gray', getConfigPath())}\n`);
        console.log('  [1] 设置 / 修改 DeepSeek API Key');
        console.log('  [2] 切换模型 (deepseek-v4.1-flash / deepseek-flash / deepseek-chat / 自定义)');
        console.log('  [3] 修改 API Base URL (支持官方或兼容 OpenAI 接口)');
        console.log('  [4] 开关 "低强度思考模式"');
        console.log('  [5] 开关 "章节测验自动提交"');
        console.log('  [6] 测试 DeepSeek API 连通性');
        console.log('  [0] 返回主菜单');

        const choice = await askLine('\n请选择操作: ');
        if (choice === '0' || !choice) return;

        if (choice === '1') {
            const key = await askSecret('请粘贴 DeepSeek API Key (输入不回显，留空或按 Esc 取消): ');
            if (key) {
                config.deepseek.apiKey = key;
                saveConfig(config);
                console.log(c('green', '[OK] API Key 已保存到本地配置。'));
            }
            await pauseForAnyKey();
        } else if (choice === '2') {
            console.log('\n  [1] deepseek-v4.1-flash (默认)');
            console.log('  [2] deepseek-flash');
            console.log('  [3] deepseek-chat');
            console.log('  [4] deepseek-reasoner');
            console.log('  [5] 自定义模型名');
            const mChoice = await askLine('请选择模型: ');
            if (mChoice === '1') config.deepseek.model = 'deepseek-v4.1-flash';
            else if (mChoice === '2') config.deepseek.model = 'deepseek-flash';
            else if (mChoice === '3') config.deepseek.model = 'deepseek-chat';
            else if (mChoice === '4') config.deepseek.model = 'deepseek-reasoner';
            else if (mChoice === '5') {
                const custom = await askLine('请输入模型名: ');
                if (custom) config.deepseek.model = custom;
            }
            saveConfig(config);
            console.log(c('green', `[OK] 当前模型已更新为: ${config.deepseek.model}`));
            await pauseForAnyKey();
        } else if (choice === '3') {
            const url = await askLine(`请输入 Base URL (当前 ${config.deepseek.baseUrl}，留空取消): `);
            if (url) {
                config.deepseek.baseUrl = url.replace(/\/+$/, '');
                saveConfig(config);
                console.log(c('green', `[OK] Base URL 已更新为: ${config.deepseek.baseUrl}`));
            }
            await pauseForAnyKey();
        } else if (choice === '4') {
            config.deepseek.enableThinking = !config.deepseek.enableThinking;
            saveConfig(config);
        } else if (choice === '5') {
            config.deepseek.autoSubmit = !config.deepseek.autoSubmit;
            saveConfig(config);
        } else if (choice === '6') {
            console.log(c('cyan', '\n正在测试 DeepSeek API 连接...'));
            try {
                const res = await testDeepSeekConnection(config.deepseek);
                console.log(c('green', `[OK] 连接成功! 模型: ${res.model}, 耗时: ${res.latencyMs}ms, 返回: ${res.reply || 'OK'}`));
            } catch (err) {
                console.log(c('red', `[失败] 连接失败: ${err.message}`));
            }
            await pauseForAnyKey();
        }
    }
}

async function configurePlaybackMenu(config) {
    while (true) {
        clearScreen();
        console.log(c('cyan', '=== 播放与浏览器参数设置 ===\n'));
        console.log(`  V3 模式倍速        : ${config.playbackRate}x`);
        console.log(`  完整模式倍速       : ${config.fullModePlaybackRate}x`);
        console.log(`  无视频小节自动跳节 : ${config.autoAdvanceNoVideo ? c('green', '开启') : c('gray', '关闭')}`);
        console.log(`  浏览器路径         : ${config.browserPath || `自动检测 (${findBrowserExecutable() || '未找到'})`}\n`);
        console.log('  [1] 修改 V3 模式默认倍速 (建议 1.0 - 2.0)');
        console.log('  [2] 修改完整模式默认倍速 (原仓库推荐 1.0，可调至 1.5/2.0)');
        console.log('  [3] 开关 "无视频小节自动跳过"');
        console.log('  [4] 自定义 Edge / Chrome 路径 (输入 clear 恢复自动检测)');
        console.log('  [0] 返回主菜单');

        const choice = await askLine('\n请选择操作: ');
        if (choice === '0' || !choice) return;

        if (choice === '1') {
            const val = await askLine('请输入 V3 模式倍速 (如 1.0 / 1.5 / 2.0): ');
            if (val) {
                config.playbackRate = clampSpeed(val, config.playbackRate);
                saveConfig(config);
            }
        } else if (choice === '2') {
            const val = await askLine('请输入完整模式倍速 (如 1.0 / 1.5 / 2.0): ');
            if (val) {
                config.fullModePlaybackRate = clampSpeed(val, config.fullModePlaybackRate);
                saveConfig(config);
            }
        } else if (choice === '3') {
            config.autoAdvanceNoVideo = !config.autoAdvanceNoVideo;
            saveConfig(config);
        } else if (choice === '4') {
            const p = await askLine('请输入 msedge.exe 或 chrome.exe 完整路径 (输入 clear 恢复自动检测): ');
            if (p.toLowerCase() === 'clear') {
                config.browserPath = '';
                saveConfig(config);
            } else if (p) {
                config.browserPath = p.replace(/^"|"$/g, '');
                saveConfig(config);
            }
        }
    }
}

export async function runTerminalQrLoginFlow(config) {
    let cancelled = false;
    let refreshRequested = false;
    let useTerminalBlocks = false;
    let currentQrArt = '';
    let currentPngPath = '';
    let currentStatus = '正在后台获取学习通登录二维码...';
    let isExpired = false;

    const qrViewer = new NativeQrViewer({
        onUserClosed: () => {
            if (!useTerminalBlocks) {
                cancelled = true;
                currentStatus = '已关闭二维码窗口，正在取消...';
                renderQrScreen();
            }
        },
    });

    const renderQrScreen = () => {
        clearScreen();
        console.log(c('cyan', '======================================================================'));
        console.log(`  ${c('bold', '学习通扫码登录')}  ${c('gray', '| 不跳转浏览器 | 登录成功自动关闭')}`);
        console.log(c('cyan', '======================================================================\n'));
        if (useTerminalBlocks && currentQrArt) {
            console.log(currentQrArt);
            console.log('');
            console.log(c('gray', '  [提示] 当前为纯终端色块模式 (53x53)，如一屏显示不全请调小终端字号或按 t 切回清晰小窗。'));
        } else if (currentPngPath) {
            console.log(c('green', '  [清晰小窗已弹出] 请直接用手机「学习通 APP」扫描屏幕中央的二维码图片。'));
            console.log(c('gray', `  二维码原图位置: ${currentPngPath}\n`));
        }
        console.log(`  当前状态 : ${isExpired ? c('yellow', currentStatus) : c('green', currentStatus)}`);
        console.log(
            `  快捷键   : ${c('bold', '[r]')} 刷新二维码    ` +
            `${c('bold', '[t]')} ${useTerminalBlocks ? '切回清晰二维码小窗' : '切换纯终端色块显示'}    ` +
            `${c('bold', '[x]')} 取消并返回`,
        );
    };

    renderQrScreen();

    let qrKeyBusy = false;
    const onKey = async (chunk) => {
        const raw = String(chunk || '');
        if (raw.startsWith('\x1b') && raw.length > 1) return;
        const key = raw.toLowerCase();
        if (key === '\u0003' || key === 'x') {
            cancelled = true;
            currentStatus = '正在取消...';
            renderQrScreen();
            return;
        }
        if (qrKeyBusy) return;
        qrKeyBusy = true;
        try {
            if (key === 'r') {
                refreshRequested = true;
                currentStatus = '正在刷新二维码...';
                isExpired = false;
                qrViewer.updateStatus(currentStatus, false);
                renderQrScreen();
            } else if (key === 't') {
                useTerminalBlocks = !useTerminalBlocks;
                if (useTerminalBlocks) {
                    await qrViewer.close();
                } else if (currentPngPath) {
                    qrViewer.open(currentPngPath, currentStatus);
                }
                renderQrScreen();
            }
        } finally {
            qrKeyBusy = false;
        }
    };

    const rawActive = Boolean(process.stdin.isTTY && typeof process.stdin.setRawMode === 'function');
    if (rawActive) {
        process.stdin.setRawMode(true);
        process.stdin.resume();
        process.stdin.setEncoding('utf8');
        process.stdin.on('data', onKey);
    }

    try {
        return await loginWithTerminalQr(config, {
            onQrReady: ({ terminalArt, pngPath }) => {
                currentQrArt = terminalArt;
                currentPngPath = pngPath;
                currentStatus = '请打开手机「学习通 APP」扫一扫二维码';
                isExpired = false;
                if (!useTerminalBlocks) {
                    const opened = qrViewer.open(pngPath, currentStatus);
                    if (!opened) useTerminalBlocks = true;
                }
                renderQrScreen();
            },
            onScanStatus: (text, expired) => {
                currentStatus = text;
                isExpired = Boolean(expired);
                if (!useTerminalBlocks) {
                    qrViewer.updateStatus(currentStatus, isExpired);
                }
                renderQrScreen();
            },
            isCancelled: () => cancelled,
            consumeRefresh: () => {
                if (!refreshRequested) return false;
                refreshRequested = false;
                return true;
            },
        });
    } finally {
        await qrViewer.close();
        if (rawActive) {
            process.stdin.off('data', onKey);
            try { process.stdin.setRawMode(false); } catch { /* ignore */ }
            process.stdin.pause();
        }
    }
}

export async function runTerminalLoginMenu(config) {
    while (true) {
        clearScreen();
        console.log(c('cyan', '=== 登录学习通 (不跳转浏览器) ===\n'));
        console.log('  [1] 手机号 / 超星号 + 密码登录 (自动勾选 7 天保持登录)');
        console.log('  [2] 手机学习通 APP 扫码登录 (原生清晰二维码小窗 / 支持纯终端模式)');
        console.log('  [3] 清除本地已保存的登录态 (注销当前账号)');
        console.log('  [0] 返回主菜单');

        const choice = await askLine('\n请选择登录方式: ');
        if (choice === '0' || !choice) {
            return { loggedIn: false, cancelled: true, userName: '' };
        }

        if (choice === '1') {
            const phone = await askLine('\n请输入手机号 / 超星号 (留空取消): ');
            if (!phone) continue;
            const password = await askSecret('请输入学习通密码 (输入不回显，按 Esc 取消): ');
            if (!password) continue;

            const result = await loginWithPassword(config, phone, password, (msg) => {
                console.log(`  > ${msg}`);
            });

            if (result.loggedIn) {
                console.log(c('green', `\n[OK] 登录成功 (${result.userName})，登录态已保存到本地!`));
                return result;
            }

            console.log(c('red', `\n[失败] ${result.error || '未知原因'}`));
            if (result.captchaRequired) {
                const sw = await askLine('是否立即切换为「扫码登录」? (Y/n): ');
                if (sw.toLowerCase() !== 'n') {
                    const qrRes = await runTerminalQrLoginFlow(config);
                    if (qrRes.loggedIn) {
                        console.log(c('green', `\n[OK] 扫码登录成功 (${qrRes.userName})，登录态已保存到本地!`));
                        return qrRes;
                    }
                    if (!qrRes.cancelled) {
                        console.log(c('yellow', '\n扫码未完成。'));
                        await pauseForAnyKey();
                    }
                    continue;
                }
            }
            await pauseForAnyKey();
        } else if (choice === '2') {
            const qrRes = await runTerminalQrLoginFlow(config);
            if (qrRes.loggedIn) {
                console.log(c('green', `\n[OK] 扫码登录成功 (${qrRes.userName})，登录态已保存到本地!`));
                return qrRes;
            }
            if (qrRes.timeout) {
                console.log(c('yellow', '\n二维码等待超时，可重新获取。'));
                await pauseForAnyKey();
            }
        } else if (choice === '3') {
            clearSavedCookies();
            console.log(c('green', '\n[OK] 已清除本地保存的学习通 Cookie。'));
            await pauseForAnyKey();
            return { loggedIn: false, cleared: true, userName: '' };
        }
    }
}

async function ensureLoggedIn(config, loginState) {
    if (!loginState.checked || !loginState.loggedIn) {
        console.log(c('cyan', '\n正在检测学习通登录状态...'));
        const status = await checkLoginStatus(config);
        loginState.checked = true;
        loginState.loggedIn = status.loggedIn;
        loginState.userName = status.userName;
    }

    if (loginState.loggedIn) return true;

    console.log(c('yellow', '当前尚未登录学习通，即将进入登录界面 (支持账号密码或扫码)。'));
    const result = await runTerminalLoginMenu(config);
    if (result.loggedIn) {
        loginState.checked = true;
        loginState.loggedIn = true;
        loginState.userName = result.userName;
        return true;
    }
    return false;
}

export async function runExamSession(config, examUrl = '') {
    const dataDir = getDataDir();
    clearScreen();
    console.log(c('cyan', '======================================================================'));
    console.log(`  ${c('bold', `${APP_NAME} - 考试辅助模式`)}  ${c('gray', '| 本地可见窗口 | 绝不自动交卷')}`);
    console.log(c('cyan', '======================================================================'));
    console.log('  策略 : 3路独立并发投票 + 平票深度仲裁 | 含图/加密字体自动视觉识题');
    console.log('  保护 : 已有草稿直接跳过 | 处理后永久锁定绝不覆写人工改动 | 零 DOM 污染');
    console.log(`  控制 : 在弹出的浏览器窗口内核对并手动交卷; 关闭窗口或按 ${c('bold', '[x] / Ctrl+C')} 返回主菜单`);
    console.log(c('cyan', '----------------------------------------------------------------------\n'));

    let resolveDone;
    const donePromise = new Promise((r) => { resolveDone = r; });

    const logLine = (level, msg) => {
        const color = level === 'error'
            ? 'red'
            : level === 'warn'
                ? 'yellow'
                : level === 'success'
                    ? 'green'
                    : 'reset';
        console.log(`${c('gray', `[${nowTimeStr()}]`)} ${c(color, String(msg || ''))}`);
    };

    const runner = new CourseSessionRunner({
        config: { ...config, mode: 'exam' },
        dataDir,
        courseName: '考试辅助',
        onLog: logLine,
        onQuizAnswers: (answers, model) => {
            const brief = answers.map((a) => `${a.id}:${formatAnswerBrief(a, 24)}`).join('  ');
            logLine('success', `DeepSeek(${model || config.deepseek.model}) 本批填入: ${brief}`);
        },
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
        onBrowserCrashed: () => {
            logLine('info', '考试辅助浏览器窗口已关闭，会话已结束。');
            resolveDone();
        },
    });

    const onSigInt = () => resolveDone();
    const onKey = (chunk) => {
        const raw = String(chunk || '');
        if (raw.startsWith('\x1b') && raw.length > 1) return;
        const key = raw.toLowerCase();
        if (key === '\u0003' || key === 'x') {
            resolveDone();
        }
    };

    const rawActive = Boolean(process.stdin.isTTY && typeof process.stdin.setRawMode === 'function');
    try {
        await runner.startExamAssist(examUrl);
        logLine('success', '本地可见浏览器窗口已就绪: 可在窗口内自由导航、点击「进入考试」并手动交卷。');
        process.once('SIGINT', onSigInt);
        if (rawActive) {
            process.stdin.setRawMode(true);
            process.stdin.resume();
            process.stdin.setEncoding('utf8');
            process.stdin.on('data', onKey);
        }
        await donePromise;
    } finally {
        process.off('SIGINT', onSigInt);
        if (rawActive) {
            process.stdin.off('data', onKey);
            try { process.stdin.setRawMode(false); } catch { /* ignore */ }
            process.stdin.pause();
        }
        console.log(`\n${c('yellow', '正在停止考试辅助会话并返回主菜单...')}`);
        await runner.stop();
    }
}

export async function runInteractiveApp(config) {
    const loginState = { checked: false, loggedIn: false, userName: '' };

    while (true) {
        clearScreen();
        renderBanner(config, loginState);
        console.log('  [1] 获取我的课程列表并开始后台学习 (无视频窗口)');
        console.log('  [2] 直接粘贴课程播放页 URL 开始');
        if (config.lastCourseUrl) {
            console.log(`  [L] 继续上次课程: ${c('cyan', config.lastCourseName || config.lastCourseUrl)}`);
        }
        console.log(`  [E] ${c('yellow', '考试辅助模式')} (本地可见窗口 | 3路共识补答空白题 | 绝不自动交卷)`);
        console.log('  [3] 登录 / 切换 / 注销学习通账号 (账号密码 / 扫码)');
        console.log(`  [4] 快速切换运行模式 (当前: ${config.mode === 'full' ? '完整版' : 'V3 纯视频版'})`);
        console.log('  [5] DeepSeek 测验助手设置 (API Key / 模型 / 自动提交 / 测试)');
        console.log('  [6] 播放倍速与浏览器设置');
        console.log('  [0] 退出程序');

        const choice = (await askLine('\n请输入选项编号: ')).toLowerCase();

        if (choice === '0' || choice === 'exit' || choice === 'quit') {
            console.log(c('gray', '已退出学习通桌面 CLI。'));
            return;
        }

        try {
            if (choice === '1') {
                const ok = await ensureLoggedIn(config, loginState);
                if (!ok) {
                    await pauseForAnyKey();
                    continue;
                }
                if (config.mode === 'full' && !config.deepseek.apiKey) {
                    console.log(c('yellow', '\n[提示] 当前为完整模式但尚未配置 DeepSeek API Key，遇到章节测验时会报错暂停。'));
                    const goCfg = await askLine('是否先去配置 API Key? (Y/n): ');
                    if (goCfg.toLowerCase() !== 'n') {
                        await configureDeepSeekMenu(config);
                    }
                }
                console.log(c('cyan', '\n正在后台获取已选课程列表...'));
                const courses = await fetchEnrolledCourses(config);
                if (!courses.length) {
                    console.log(c('yellow', '未能自动解析到课程列表，请使用主菜单 [2] 直接粘贴课程播放页 URL。'));
                    await pauseForAnyKey();
                    continue;
                }
                clearScreen();
                console.log(c('cyan', `=== 我的课程列表 (共 ${courses.length} 门) ===\n`));
                courses.forEach((course, idx) => {
                    const teacher = course.teacher ? c('gray', ` (${course.teacher})`) : '';
                    console.log(`  [${String(idx + 1).padStart(2, ' ')}] ${course.name}${teacher}`);
                });
                console.log('\n  [0] 返回主菜单');
                const pick = await askLine('\n请选择课程序号: ');
                if (pick === '0' || !pick) continue;
                const index = Number(pick) - 1;
                if (!Number.isInteger(index) || index < 0 || index >= courses.length) {
                    console.log(c('red', '课程序号无效。'));
                    await pauseForAnyKey();
                    continue;
                }
                const selected = courses[index];
                config.lastCourseUrl = selected.url;
                config.lastCourseName = selected.name;
                saveConfig(config);
                await runLiveSession(config, { courseName: selected.name, courseUrl: selected.url });
            } else if (choice === '2') {
                const ok = await ensureLoggedIn(config, loginState);
                if (!ok) {
                    await pauseForAnyKey();
                    continue;
                }
                const url = await askLine('\n请粘贴学习通课程链接 (支持课程页或 /mycourse/studentstudy 播放页): ');
                if (!url) continue;
                if (!/^https?:\/\/([a-z0-9-]+\.)*chaoxing\.com/i.test(url)) {
                    console.log(c('red', '链接看起来不是学习通 (chaoxing.com) 地址。'));
                    await pauseForAnyKey();
                    continue;
                }
                config.lastCourseUrl = url;
                config.lastCourseName = '自定义课程链接';
                saveConfig(config);
                const spec = /\/mycourse\/studentstudy/i.test(url)
                    ? { courseName: '自定义课程', studyUrl: url }
                    : { courseName: '自定义课程', courseUrl: url };
                await runLiveSession(config, spec);
            } else if (choice === 'l' && config.lastCourseUrl) {
                const ok = await ensureLoggedIn(config, loginState);
                if (!ok) {
                    await pauseForAnyKey();
                    continue;
                }
                const spec = /\/mycourse\/studentstudy/i.test(config.lastCourseUrl)
                    ? { courseName: config.lastCourseName || '上次课程', studyUrl: config.lastCourseUrl }
                    : { courseName: config.lastCourseName || '上次课程', courseUrl: config.lastCourseUrl };
                await runLiveSession(config, spec);
            } else if (choice === 'e') {
                if (!config.deepseek.apiKey) {
                    console.log(c('yellow', '\n[提示] 尚未配置 DeepSeek API Key，考试辅助无法向模型请求答案。'));
                    const goCfg = await askLine('是否先去配置 API Key? (Y/n): ');
                    if (goCfg.toLowerCase() !== 'n') {
                        await configureDeepSeekMenu(config);
                    }
                    if (!config.deepseek.apiKey) {
                        await pauseForAnyKey('未配置 API Key，按回车返回主菜单...');
                        continue;
                    }
                }
                console.log(c('cyan', '\n=== 启动考试辅助模式 ==='));
                console.log('  - 将弹出本地完整可见浏览器窗口，支持直接登录、选课并点击「进入考试」(自动追焦新标签页)');
                console.log('  - 已有草稿题目自动跳过不覆写；首轮补答后永久交还控制权，绝不自动翻页/交卷');
                const examUrl = await askLine('\n请粘贴考试页或课程页 URL (直接回车打开学习通首页，输入 0 返回): ');
                if (examUrl === '0') continue;
                if (examUrl && !/^https?:\/\/([a-z0-9-]+\.)*chaoxing\.com(\/|$|\?)/i.test(examUrl)) {
                    console.log(c('red', '链接看起来不是学习通 (chaoxing.com) 地址。'));
                    await pauseForAnyKey();
                    continue;
                }
                await runExamSession(config, examUrl);
                await pauseForAnyKey('考试辅助已结束，按回车返回主菜单...');
            } else if (choice === '3') {
                const result = await runTerminalLoginMenu(config);
                if (result.loggedIn) {
                    loginState.checked = true;
                    loginState.loggedIn = true;
                    loginState.userName = result.userName;
                    await pauseForAnyKey();
                } else if (result.cleared) {
                    loginState.checked = true;
                    loginState.loggedIn = false;
                    loginState.userName = '';
                }
            } else if (choice === '4') {
                config.mode = config.mode === 'full' ? 'v3' : 'full';
                saveConfig(config);
            } else if (choice === '5') {
                await configureDeepSeekMenu(config);
            } else if (choice === '6') {
                await configurePlaybackMenu(config);
            }
        } catch (err) {
            console.log(c('red', `\n发生错误: ${err?.message || err}`));
            await pauseForAnyKey();
        }
    }
}
