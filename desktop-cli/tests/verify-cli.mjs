import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { findBrowserExecutable, ManagedBrowser } from '../src/browser.mjs';
import { fetchCourseChapters, renderQrGridToTerminal } from '../src/chaoxing.mjs';
import {
    appendQuizLedgerRecord,
    clampSpeed,
    getConfigPath,
    getOverviewCachePath,
    getQuizLedgerPath,
    getUserDataDir,
    hashServerPassword,
    loadSavedCookies,
    maskApiKey,
    removeUserDataDir,
    verifyServerPassword,
} from '../src/config.mjs';
import {
    buildChatCompletionsUrl,
    buildExamReviewReport,
    formatAnswerBrief,
    formatExamReviewCliTable,
    requestDeepSeekAnswers,
    requestDeepSeekReview,
    validateQuizQuestions,
} from '../src/deepseek.mjs';
import { maskNotifyTarget, sendNotification } from '../src/notifier.mjs';
import { buildPageAgentScript } from '../src/page-agent.mjs';
import { NativeQrViewer } from '../src/qr-viewer.mjs';
import { assertExamDesktopAvailable, CourseSessionRunner } from '../src/runner.mjs';
import { buildProgressBar, runExamSession, translateState } from '../src/ui.mjs';
import { computeSessionEta, computeTotalQueueEta, startWebServer } from '../src/web-server.mjs';

const cliRoot = resolve(import.meta.dirname, '..');
const repoRoot = resolve(cliRoot, '..');
const srcDir = join(cliRoot, 'src');
const exePath = join(cliRoot, 'dist', 'xuexitong-cli.exe');

// 中文 Windows conhost.exe (新宋体) 中容易乱码或错位的字符黑名单
const FORBIDDEN_CONHOST_GLYPHS = /[▀▄█░┌┐├┤└┘─▶⏸↻📝🤖⚠📤■✓✗🔇]/u;

// 1x1 有效 PNG 字节（用于测试 WinForms 图片加载）
const TINY_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

async function testSyntaxAndUpstream() {
    console.log('[TEST 1] 校验全部源码语法与原仓库脚本语法...');
    for (const file of readdirSync(srcDir)) {
        if (!file.endsWith('.mjs')) continue;
        execFileSync(process.execPath, ['--check', join(srcDir, file)], { stdio: 'inherit' });
    }
    execFileSync(process.execPath, ['--check', join(repoRoot, 'v3_optimized.js')], { stdio: 'inherit' });
    execFileSync(process.execPath, ['--check', join(repoRoot, 'v3_optimized.user.js')], { stdio: 'inherit' });

    const pageScript = buildPageAgentScript({ mode: 'full', playbackRate: 1.5, autoSubmit: false });
    new Function(pageScript);
    console.log('  [OK] 源码语法、页面控制器脚本语法与原仓库脚本语法均通过');
}

async function testConhostUiAndDeepSeek() {
    console.log('[TEST 2] 校验 conhost 零乱码兼容、配置工具与 DeepSeek 长题干/降级逻辑...');
    assert.equal(clampSpeed('1.5'), 1.5);
    assert.equal(clampSpeed('99', 1.25), 1.25);
    assert.equal(maskApiKey(''), '未配置');
    assert.equal(maskApiKey('sk-1234567890abcdef'), 'sk-123...cdef');
    assert.equal(buildChatCompletionsUrl('https://api.r4.codes/v1/'), 'https://api.r4.codes/v1/chat/completions');
    assert.equal(buildChatCompletionsUrl('https://proxy.example/v1/chat/completions'), 'https://proxy.example/v1/chat/completions');

    // 验证纯终端二维码、进度条、状态标签及整个 ui.mjs 源码不含 conhost 乱码/宽制表字符
    const qrArt = renderQrGridToTerminal(['101', '010', '101'], 1);
    assert.ok(qrArt.includes('\x1b[40m') && qrArt.includes('\x1b[107m'), '纯终端二维码应使用 ANSI 背景色块');
    assert.equal(FORBIDDEN_CONHOST_GLYPHS.test(qrArt), false, '二维码输出不应包含 Unicode 方块字');

    const bar = buildProgressBar(50, 100, 20);
    assert.equal(FORBIDDEN_CONHOST_GLYPHS.test(bar), false, '进度条不应包含宽块/缺字字符');
    for (const st of ['idle', 'loading', 'playing', 'reading', 'paused', 'switching', 'quiz_loading', 'quiz_thinking', 'exam_waiting', 'exam_assist', 'exam_ready', 'waiting_confirm', 'quiz_submitting', 'stopped', 'completed', 'crashed']) {
        assert.equal(FORBIDDEN_CONHOST_GLYPHS.test(translateState(st)), false, `状态 ${st} 包含 conhost 易乱码字符`);
    }
    const uiSource = readFileSync(join(srcDir, 'ui.mjs'), 'utf8');
    assert.equal(FORBIDDEN_CONHOST_GLYPHS.test(uiSource), false, 'ui.mjs 源码中不应残留 conhost 易乱码字符或全角制表框');
    assert.equal(typeof runExamSession, 'function', 'ui.mjs 应导出交互式考试辅助会话函数 runExamSession');
    assert.ok(uiSource.includes('[E]') && uiSource.includes('考试辅助模式'), '交互式主菜单应提供 [E] 考试辅助模式入口');

    // 长题干（1000字）校验与 thinking 参数 400 自动降级测试
    const longQuestions = [
        { id: 1, type: '单选题', question: '医学案例材料：' + '测'.repeat(900) + '，请问下列哪项正确？', options: [{ letter: 'A', text: '选项一' }, { letter: 'B', text: '选项二' }] },
        { id: 2, type: '多选题', question: '下列哪些是偶数？', options: [{ letter: 'A', text: '2' }, { letter: 'B', text: '3' }, { letter: 'C', text: '4' }] },
    ];
    assert.equal(validateQuizQuestions(longQuestions), null);

    let callCount = 0;
    const res = await requestDeepSeekAnswers(
        longQuestions,
        { apiKey: 'sk-test-key', model: 'deepseek-v4.1-flash', baseUrl: 'https://api.r4.codes/v1', enableThinking: true },
        {
            fetchImpl: async (_url, init) => {
                callCount++;
                const body = JSON.parse(init.body);
                if (callCount === 1) {
                    assert.ok(body.thinking);
                    return new Response(JSON.stringify({ error: { message: 'unknown parameter: thinking' } }), { status: 400 });
                }
                assert.equal(body.thinking, undefined);
                return new Response(JSON.stringify({
                    model: 'deepseek-v4.1-flash',
                    choices: [{
                        finish_reason: 'stop',
                        message: { content: '```json\n{"answers":[{"id":1,"letters":["B"]},{"id":2,"letters":["A","C"]}]}\n```' },
                    }],
                }), { status: 200 });
            },
        },
    );
    assert.equal(callCount, 2);
    assert.deepEqual(res.answers, [
        { id: 1, letters: ['B'] },
        { id: 2, letters: ['A', 'C'] },
    ]);

    // 临时网络抖动自动重试 + 字符串题号/单字符串 letters 容错归一化测试
    let netCalls = 0;
    const retryRes = await requestDeepSeekAnswers(
        longQuestions,
        { apiKey: 'sk-test-key', model: 'deepseek-v4.1-flash', baseUrl: 'https://api.r4.codes/v1', enableThinking: false },
        {
            fetchImpl: async () => {
                netCalls++;
                if (netCalls === 1) throw new TypeError('fetch failed');
                return new Response(JSON.stringify({
                    model: 'deepseek-v4.1-flash',
                    choices: [{
                        finish_reason: 'stop',
                        message: { content: '{"answers":[{"id":"1","letters":"A"},{"id":"2","letters":["A","C"]}]}' },
                    }],
                }), { status: 200 });
            },
        },
    );
    assert.equal(netCalls, 2, '遇到瞬态网络异常应自动重试 1 次');
    assert.deepEqual(retryRes.answers, [
        { id: 1, letters: ['A'] },
        { id: 2, letters: ['A', 'C'] },
    ]);

    // 混合题型（单选 + 多空填空 + 简答）校验与 DeepSeek 返回归一化测试
    const mixedQuestions = [
        { id: 1, type: '单选题', question: '《诗学》的作者是谁？', options: [{ letter: 'A', text: '柏拉图' }, { letter: 'B', text: '亚里士多德' }] },
        { id: 2, type: '填空题', question: '戏剧艺术的两大核心要素是____和____。', blankCount: 2 },
        { id: 3, type: '简答题', question: '简述戏剧冲突的作用。' },
    ];
    assert.equal(validateQuizQuestions(mixedQuestions), null);
    const mixedRes = await requestDeepSeekAnswers(
        mixedQuestions,
        { apiKey: 'sk-test-key', model: 'deepseek-v4.1-flash', baseUrl: 'https://api.r4.codes/v1', enableThinking: false },
        {
            fetchImpl: async () => new Response(JSON.stringify({
                model: 'deepseek-v4.1-flash',
                choices: [{
                    finish_reason: 'stop',
                    message: {
                        content: JSON.stringify({
                            answers: [
                                { id: 1, letters: ['B'] },
                                { id: 2, blanks: ['行动', '冲突'] },
                                { id: 3, text: '**戏剧冲突**推动情节发展并塑造人物性格。' },
                            ],
                        }),
                    },
                }],
            }), { status: 200 }),
        },
    );
    assert.deepEqual(mixedRes.answers, [
        { id: 1, letters: ['B'] },
        { id: 2, blanks: ['行动', '冲突'] },
        { id: 3, text: '戏剧冲突推动情节发展并塑造人物性格。' },
    ]);
    assert.equal(formatAnswerBrief(mixedRes.answers[0]), 'B');
    assert.equal(formatAnswerBrief(mixedRes.answers[1]), '行动 | 冲突');
    assert.ok(formatAnswerBrief(mixedRes.answers[2]).includes('戏剧冲突'));

    // 多模态视觉识题（加密字体不发送乱码文本）+ 纯文本模型 400 自动降级测试
    let visionCalls = 0;
    const visionImgMap = new Map([[1, [TINY_PNG_BASE64]]]);
    const encQs = [{
        id: 1,
        type: '单选题',
        question: '乱码干扰串_GARBLED_XYZ',
        options: [{ letter: 'A', text: '甲' }, { letter: 'B', text: '乙' }],
    }];
    const visRes = await requestDeepSeekAnswers(
        encQs,
        { apiKey: 'sk-test-key', model: 'deepseek-chat', baseUrl: 'https://api.r4.codes/v1', enableThinking: false },
        {
            questionImages: visionImgMap,
            hasEncryptedFont: true,
            fetchImpl: async (_url, init) => {
                visionCalls++;
                const parsed = JSON.parse(init.body);
                const userContent = parsed.messages[1].content;
                if (visionCalls === 1) {
                    assert.ok(Array.isArray(userContent), '视觉模式应发送多模态 content 数组');
                    assert.ok(userContent.some((p) => p.type === 'image_url'), '多模态请求应包含 image_url');
                    assert.equal(JSON.stringify(userContent).includes('GARBLED_XYZ'), false, '加密字体模式下不应把乱码 DOM 文本喂给视觉模型');
                    return new Response(JSON.stringify({ error: { message: 'image_url is unsupported for this model' } }), { status: 400 });
                }
                assert.equal(typeof userContent, 'string', '模型不支持看图返回 400 时应自动降级为纯文本模式');
                return new Response(JSON.stringify({
                    model: 'deepseek-chat',
                    choices: [{ finish_reason: 'stop', message: { content: '{"answers":[{"id":1,"letters":["B"]}]}' } }],
                }), { status: 200 });
            },
        },
    );
    assert.equal(visionCalls, 2, '纯文本模型返回 400 后应自动降级重试成功');
    assert.equal(visRes.usedVision, false);
    assert.deepEqual(visRes.answers, [{ id: 1, letters: ['B'] }]);

    // 高精准多路复核模式测试（严格仅用 deepseek-v4.1-flash：阶段1 OCR 解耦 -> 阶段2 3路自洽投票 -> 阶段3 平票深度仲裁）
    const highQs = [
        { id: 1, type: '多选题', question: '乱码_GARBLED_Q1', hasImage: false, options: [{ letter: 'A', text: '乱A' }, { letter: 'B', text: '乱B' }, { letter: 'C', text: '乱C' }, { letter: 'D', text: '乱D' }] },
        { id: 2, type: '单选题', question: '乱码_GARBLED_Q2', hasImage: false, options: [{ letter: 'A', text: '乱A' }, { letter: 'B', text: '乱B' }, { letter: 'C', text: '乱C' }] },
        { id: 3, type: '单选题', question: '乱码_GARBLED_Q3', hasImage: false, options: [{ letter: 'A', text: '乱A' }, { letter: 'B', text: '乱B' }, { letter: 'C', text: '乱C' }] },
    ];
    const highImgs = new Map([[1, [TINY_PNG_BASE64]], [2, [TINY_PNG_BASE64]], [3, [TINY_PNG_BASE64]]]);
    const highModelsSeen = new Set();
    let ocrCallCount = 0;
    let voteCallCount = 0;
    let arbCallCount = 0;
    const highLogs = [];
    const highRes = await requestDeepSeekAnswers(
        highQs,
        { apiKey: 'sk-test-key', model: 'deepseek-v4.1-flash', baseUrl: 'https://api.r4.codes/v1', enableThinking: true, quizAccuracyMode: 'high' },
        {
            questionImages: highImgs,
            hasEncryptedFont: true,
            courseContext: '课程：超星学习通《中国道路的经济解释》；所属大章：第十章；当前小节：10.7',
            onLog: (_lvl, msg) => highLogs.push(msg),
            fetchImpl: async (_url, init) => {
                const body = JSON.parse(init.body);
                highModelsSeen.add(body.model);
                const sys = body.messages[0].content;
                const usr = body.messages[1].content;
                if (sys.includes('OCR 抄录员')) {
                    ocrCallCount++;
                    assert.ok(Array.isArray(usr), '阶段1 OCR 必须发送题图数组');
                    return new Response(JSON.stringify({
                        model: 'deepseek-v4.1-flash',
                        usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
                        choices: [{
                            finish_reason: 'stop',
                            message: {
                                content: JSON.stringify({
                                    questions: [
                                        { id: 1, type: '多选题', question: '下列哪些属于生产要素？', options: ['A、土地', 'B、资本', 'C、虚构项', 'D、劳动'] },
                                        { id: 2, type: '单选题', question: '市场失灵的典型原因不包括？', options: ['A、外部性', 'B、完全竞争', 'C、垄断'] },
                                        { id: 3, type: '单选题', question: '与神圣相对立的概念是？', options: ['A、宗教', 'B、仪式', 'C、世俗'] },
                                    ],
                                }),
                            },
                        }],
                    }), { status: 200 });
                }
                if (sys.includes('终审专家')) {
                    arbCallCount++;
                    assert.equal(body.reasoning_effort, 'high', '阶段3 平票仲裁应使用 high 深度推理');
                    assert.equal(typeof usr, 'string', '无配图题的平票仲裁应为纯文本');
                    assert.ok(usr.includes('与神圣相对立的概念是') && !usr.includes('下列哪些属于生产要素'), '仲裁应只包含平票的第 3 题');
                    return new Response(JSON.stringify({
                        model: 'deepseek-v4.1-flash',
                        usage: { prompt_tokens: 80, completion_tokens: 40, total_tokens: 120 },
                        choices: [{
                            finish_reason: 'stop',
                            message: {
                                content: JSON.stringify({ answers: [{ id: 3, analysis: '神圣与世俗构成二元对立', letters: ['C'] }] }),
                            },
                        }],
                    }), { status: 200 });
                }
                // 阶段 2：3 路并行投票
                voteCallCount++;
                assert.equal(typeof usr, 'string', '加密纯文字题经阶段1转录后，阶段2投票应发送干净纯文本避免视觉噪声');
                assert.equal(usr.includes('GARBLED'), false, '阶段2投票不应残留加密乱码');
                assert.ok(usr.includes('与神圣相对立的概念是'), '阶段2投票应包含转录后的干净中文题干');
                assert.equal(body.reasoning_effort, 'medium');
                const t = body.temperature;
                const q2Pick = t > 0.5 ? ['C'] : ['B']; // 2:1 多数决 B 胜出
                const q3Pick = t < 0.2 ? ['A'] : (t < 0.4 ? ['B'] : ['C']); // 1:1:1 平票触发终审
                return new Response(JSON.stringify({
                    model: 'deepseek-v4.1-flash',
                    usage: { prompt_tokens: 200, completion_tokens: 100, total_tokens: 300 },
                    choices: [{
                        finish_reason: 'stop',
                        message: {
                            content: JSON.stringify({
                                answers: [
                                    { id: 1, analysis: '土地资本劳动', letters: ['D', 'A', 'B'] },
                                    { id: 2, analysis: '完全竞争非失灵', letters: q2Pick },
                                    { id: 3, analysis: '候选推理', letters: q3Pick },
                                ],
                            }),
                        },
                    }],
                }), { status: 200 });
            },
        },
    );
    assert.deepEqual(Array.from(highModelsSeen), ['deepseek-v4.1-flash'], '高精准模式必须严格仅调用配置的 deepseek-v4.1-flash');
    assert.equal(ocrCallCount, 1);
    assert.equal(voteCallCount, 3);
    assert.equal(arbCallCount, 1);
    assert.equal(highRes.usedVision, true);
    assert.equal(highRes.usage.total_tokens, 150 + 300 * 3 + 120, '高精准模式应准确累加全阶段 token 账单');
    assert.deepEqual(highRes.answers, [
        { id: 1, letters: ['A', 'B', 'D'] },
        { id: 2, letters: ['B'] },
        { id: 3, letters: ['C'] },
    ]);
    assert.ok(highLogs.some((l) => l.includes('2:1 多数决') && l.includes('平票深度仲裁')), '日志应汇报多数决与平票仲裁汇总');
    assert.equal(highRes.questionMeta?.length, 3, '高精准共识应返回逐题元数据');
    assert.equal(highRes.questionMeta[0].tier, 'unanimous');
    assert.equal(highRes.questionMeta[1].tier, 'majority');
    assert.equal(highRes.questionMeta[1].candidates.length, 2, '2:1 多数决应记录全部投票候选');
    assert.equal(highRes.questionMeta[2].tier, 'arbitrated');
    assert.equal(highRes.questionMeta[2].candidates.length, 3, '1:1:1 平票仲裁应记录全部 3 路分歧候选');
    assert.ok(highRes.questionMeta[2].analysis.includes('神圣与世俗'), '平票仲裁应保留终审判定理由');

    // examMode 下即使 quizAccuracyMode='standard' 也必须默认走 3 路共识 + 正常 reasoning_effort + 主观题分级
    let examModeVoteCalls = 0;
    const examModeQs = [
        { id: 1, type: '单选题', question: '光速约为每秒多少万公里？', options: [{ letter: 'A', text: '30' }, { letter: 'B', text: '3' }] },
        { id: 2, type: '简答题', question: '简述相对论意义。' },
    ];
    const examModeRes = await requestDeepSeekAnswers(
        examModeQs,
        { apiKey: 'sk-test-key', model: 'deepseek-v4.1-flash', baseUrl: 'https://api.r4.codes/v1', enableThinking: true, quizAccuracyMode: 'standard' },
        {
            examMode: true,
            fetchImpl: async (_url, init) => {
                examModeVoteCalls++;
                const body = JSON.parse(init.body);
                assert.equal(body.reasoning_effort, 'medium', 'examMode 必须使用正常 reasoning_effort（严禁降为 low）');
                return new Response(JSON.stringify({
                    model: 'deepseek-v4.1-flash',
                    usage: { prompt_tokens: 50, completion_tokens: 30, total_tokens: 80 },
                    choices: [{
                        finish_reason: 'stop',
                        message: {
                            content: JSON.stringify({
                                answers: [
                                    { id: 1, analysis: '真空光速约 30 万 km/s', letters: ['A'] },
                                    { id: 2, analysis: '时空观革新', text: '揭示了时间与空间的相对性及质能关系。' },
                                ],
                            }),
                        },
                    }],
                }), { status: 200 });
            },
        },
    );
    assert.equal(examModeVoteCalls, 3, 'examMode 下必须默认启用 3 路独立并发投票');
    assert.equal(examModeRes.questionMeta[0].tier, 'unanimous');
    assert.equal(examModeRes.questionMeta[1].tier, 'subjective', '主观题必须标记为 subjective 分级');

    // 校验核对报告风险置顶排序与 CLI 分级汇总表（零 conhost 乱码字符）
    const riskReport = buildExamReviewReport([
        { questionNo: 1, type: '单选题', question: '全一致题', tier: 'unanimous', answer: 'A', voteSummary: '3:0 全一致', analysis: '确定' },
        { questionNo: 2, type: '单选题', question: '草稿跳过题', tier: 'skipped_draft', answer: 'B', voteSummary: '已有草稿/已跳过' },
        { questionNo: 3, type: '简答题', question: '主观题', tier: 'subjective', answer: '要点一', voteSummary: '主观题', analysis: '按教材要点' },
        { questionNo: 4, type: '单选题', question: '多数决题', tier: 'majority', answer: 'C', voteSummary: '2:1 多数决', analysis: '依据C', candidates: [{ answer: 'C', votes: 2, analysis: '依据C' }, { answer: 'D', votes: 1, analysis: '依据D' }] },
        { questionNo: 5, type: '单选题', question: '平票仲裁题', tier: 'arbitrated', answer: 'A', voteSummary: '1:1:1 平票仲裁', analysis: '终审选A', candidates: [{ answer: 'A', votes: 1 }, { answer: 'B', votes: 1 }, { answer: 'C', votes: 1 }] },
        { questionNo: 6, type: '单选题', question: '异常未填题', tier: 'error', answer: '', error: '选项点击失败', voteSummary: '页面填写失败' },
    ]);
    assert.deepEqual(
        riskReport.items.map((x) => x.tier),
        ['error', 'arbitrated', 'majority', 'subjective', 'skipped_draft', 'unanimous'],
        '核对报告必须严格按 异常未填 > 平票仲裁 > 2:1 多数决 > 主观题 > 已有草稿跳过 > 3:0 全一致 置顶排序',
    );
    const cliTable = formatExamReviewCliTable(riskReport);
    assert.equal(FORBIDDEN_CONHOST_GLYPHS.test(cliTable), false, 'CLI 核对汇总表不应包含 conhost 乱码字符');
    assert.ok(cliTable.includes('异常未填') && cliTable.includes('分歧候选') && cliTable.includes('终审选A'));

    // 校验无桌面 Linux 环境快速报错与完整可见浏览器 appMode 配置
    assert.throws(() => assertExamDesktopAvailable('linux', {}), /无桌面 Linux 环境/);
    assert.doesNotThrow(() => assertExamDesktopAvailable('linux', { DISPLAY: ':0' }));
    assert.doesNotThrow(() => assertExamDesktopAvailable('linux', { WAYLAND_DISPLAY: 'wayland-0' }));
    assert.doesNotThrow(() => assertExamDesktopAvailable('win32', {}));
    const examBrowserCfg = new ManagedBrowser({ headless: false, appMode: false, profileDir: tmpdir() });
    assert.equal(examBrowserCfg.headless, false);
    assert.equal(examBrowserCfg.appMode, false);
    assert.equal(examBrowserCfg.windowSize, '1280,900', '非 appMode 可见考试窗口默认尺寸应为 1280,900');

    // 视频弹题即使在 quizAccuracyMode='high' 下也保持单次极速作答（1 次请求，effort=low）
    let videoQuizCalls = 0;
    const vqRes = await requestDeepSeekAnswers(
        [{ id: 1, type: '判断题', question: '测试弹题', options: [{ letter: 'A', text: '对' }, { letter: 'B', text: '错' }] }],
        { apiKey: 'sk-test-key', model: 'deepseek-v4.1-flash', baseUrl: 'https://api.r4.codes/v1', enableThinking: true, quizAccuracyMode: 'high' },
        {
            isVideoQuiz: true,
            fetchImpl: async (_url, init) => {
                videoQuizCalls++;
                const body = JSON.parse(init.body);
                assert.equal(body.model, 'deepseek-v4.1-flash');
                assert.equal(body.reasoning_effort, 'low');
                return new Response(JSON.stringify({
                    model: 'deepseek-v4.1-flash',
                    choices: [{ finish_reason: 'stop', message: { content: '{"answers":[{"id":1,"letters":["A"]}]}' } }],
                }), { status: 200 });
            },
        },
    );
    assert.equal(videoQuizCalls, 1, '视频弹题应保持单次极速作答');
    assert.deepEqual(vqRes.answers, [{ id: 1, letters: ['A'] }]);

    console.log('  [OK] conhost 字符安全检查、长题干校验、DeepSeek 降级重试、填空/简答、多模态视觉降级与高精准 3 路自洽复核测试通过');
}

async function testNativeQrViewer() {
    console.log('[TEST 3] 校验 Windows 原生 WinForms 二维码图片弹窗真实可见性与启停...');
    const tempDir = mkdtempSync(join(tmpdir(), 'xxt-qrwin-'));
    const pngPath = join(tempDir, 'qr.png');
    writeFileSync(pngPath, Buffer.from(TINY_PNG_BASE64, 'base64'));

    const viewer = new NativeQrViewer();
    try {
        const opened = viewer.open(pngPath, '自动化测试：窗口将在 1 秒后自动关闭');
        assert.equal(opened, true, 'WinForms 二维码小窗应成功拉起');

        let readyInfo = null;
        for (let i = 0; i < 30; i++) {
            await new Promise((r) => setTimeout(r, 200));
            if (existsSync(viewer.readyFile)) {
                readyInfo = JSON.parse(readFileSync(viewer.readyFile, 'utf8').replace(/^\uFEFF/, ''));
                break;
            }
        }
        assert.ok(readyInfo, 'WinForms 二维码小窗应在 6 秒内完成显示握手');
        assert.equal(readyInfo.visible, true, 'Win32 IsWindowVisible 必须为 true（窗体真实可见！）');
        assert.equal(readyInfo.width, 1, 'PictureBox 应已成功加载测试图片');

        viewer.updateStatus('已扫描，请在手机上确认', false);
        await new Promise((r) => setTimeout(r, 300));
        await viewer.close();
        assert.equal(viewer.child, null, '关闭后不应残留子进程引用');
        console.log('  [OK] WinForms 原生二维码小窗真实可见 (Win32 IsWindowVisible=true)、图片加载与自动关闭通过');
    } finally {
        await viewer.close();
        try { rmSync(tempDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
}

async function testCrossOriginFrameExtraction() {
    console.log('[TEST 4] 端到端测试：跨源 iframe（不同端口）CDP evaluateAllFrames 解析...');
    const childServer = createServer((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><html><body><div class="chapter_item" id="xorigin-item">跨源章节 1.1</div></body></html>');
    });
    await new Promise((r) => childServer.listen(0, '127.0.0.1', r));
    const childPort = childServer.address().port;

    const parentServer = createServer((_req, res) => {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html><html><body><h1>主框架</h1><iframe src="http://localhost:${childPort}/"></iframe></body></html>`);
    });
    await new Promise((r) => parentServer.listen(0, '127.0.0.1', r));
    const parentPort = parentServer.address().port;

    const browser = new ManagedBrowser({ headless: true });
    try {
        await browser.launch();
        await browser.navigate(`http://127.0.0.1:${parentPort}/`, 10000);
        await new Promise((r) => setTimeout(r, 1200));

        // 确认传统 frame.contentDocument 确实会跨源失败，而 evaluateAllFrames 能成功读出
        const directAccessBlocked = await browser.pageCdp.evaluate(`(() => {
            try { return Boolean(document.querySelector('iframe').contentDocument); }
            catch { return 'BLOCKED'; }
        })()`);
        assert.ok(directAccessBlocked === 'BLOCKED' || directAccessBlocked === false);

        const frames = await browser.evaluateAllFrames('document.getElementById("xorigin-item")?.textContent || ""');
        const matched = frames.find((f) => f.value === '跨源章节 1.1');
        assert.ok(matched, 'evaluateAllFrames 应成功穿透跨源 iframe 提取内容');
        console.log('  [OK] 跨源 OOPIF/iframe 内容提取测试通过');
    } finally {
        await browser.close();
        parentServer.close();
        childServer.close();
    }
}

async function testMultiVideoStepSwitchAndQuizE2E() {
    console.log('[TEST 5] 端到端测试：同页双视频 + 连续视频切节(<5s) + 章节测验提交...');
    const server = createServer((req, res) => {
        const url = new URL(req.url, 'http://127.0.0.1');
        if (url.pathname === '/knowledge/cards') {
            const num = url.searchParams.get('num') || '0';
            const chap = url.searchParams.get('chapterId') || '1';
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            if (num === '0' && chap === '1') {
                // 第一节：同页包含 2 个视频任务点
                res.end(`<!doctype html><html><body>
                    <div class="ans-attach-ct" id="card1"><video id="video_html5_api" src="mock1.mp4" width="320" height="180"></video></div>
                    <div class="ans-attach-ct" id="card2"><video id="video_html5_2" src="mock2.mp4" width="320" height="180"></video></div>
                    <script>
                        for (const v of document.querySelectorAll('video')) {
                            v.play = function () { this._played = true; return Promise.resolve(); };
                        }
                    </script>
                </body></html>`);
                return;
            }
            if (num === '0' && chap === '2') {
                // 第二节：依然是“视频”（测试连续视频->视频切换不会卡 120 秒！）
                res.end(`<!doctype html><html><body>
                    <div class="ans-attach-ct" id="card3"><video id="video_html5_api" src="mock3.mp4" width="320" height="180"></video></div>
                    <script>
                        const v = document.getElementById('video_html5_api');
                        v.play = function () { window.parent.__secondSectionVideoPlayed = true; return Promise.resolve(); };
                    </script>
                </body></html>`);
                return;
            }
            // 第三步：章节测验
            res.end(`<!doctype html><html><body>
                <div>题量：2</div>
                <div class="question-card">
                    <div>1 【单选题】 地球围绕什么公转？</div>
                    <label class="opt"><input type="radio" name="q1"><span>A</span> 月球</label>
                    <label class="opt"><input type="radio" name="q1"><span>B</span> 太阳</label>
                </div>
                <div class="question-card">
                    <div>2 【判断题】 水在标准大气压下 100°C 沸腾。</div>
                    <label class="opt"><input type="radio" name="q2"><span>A</span> 正确</label>
                    <label class="opt"><input type="radio" name="q2"><span>B</span> 错误</label>
                </div>
                <button id="submitBtn" onclick="openDialog()">提交</button>
                <div id="confirmBox" style="display:none">
                    <div id="popcontent">确认提交本次章节测验吗？</div>
                    <button id="popok" onclick="finishQuiz()">确定</button>
                </div>
                <div id="gradeArea" style="display:none">章节测验 已完成 本次成绩 100 分</div>
                <script>
                    function openDialog() { document.getElementById('confirmBox').style.display = 'block'; }
                    function finishQuiz() {
                        document.getElementById('confirmBox').style.display = 'none';
                        document.getElementById('gradeArea').style.display = 'block';
                    }
                </script>
            </body></html>`);
            return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html><html><body>
            <div class="prev_title" id="stepTitle" title="视频">视频</div>
            <div id="coursetree">
                <ul><li>
                    <div class="posCatalog_select posCatalog_active" id="node1"><span class="posCatalog_name" title="1.1 双视频节">1.1 双视频节</span></div>
                    <div class="posCatalog_select" id="node2"><span class="posCatalog_name" title="1.2 连续视频节">1.2 连续视频节</span></div>
                </li></ul>
            </div>
            <iframe id="cardsFrame" src="/knowledge/cards?num=0&chapterId=1" width="800" height="500"></iframe>
            <button id="prevNextFocusNext" onclick="advanceStep()">下一节</button>
            <script>
                window.__stepStage = 1;
                function advanceStep() {
                    window.__stepStage++;
                    const frame = document.getElementById('cardsFrame');
                    const titleEl = document.getElementById('stepTitle');
                    if (window.__stepStage === 2) {
                        document.getElementById('node1').classList.remove('posCatalog_active');
                        document.getElementById('node2').classList.add('posCatalog_active');
                        titleEl.title = '视频';
                        titleEl.textContent = '视频';
                        frame.setAttribute('src', '/knowledge/cards?num=0&chapterId=2');
                    } else if (window.__stepStage === 3) {
                        titleEl.title = '章节测验';
                        titleEl.textContent = '章节测验';
                        frame.setAttribute('src', '/knowledge/cards?num=1&chapterId=2');
                    }
                }
            </script>
        </body></html>`);
    });

    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;
    const browser = new ManagedBrowser({ headless: true });

    try {
        await browser.launch();
        const h264 = await browser.pageCdp.evaluate('document.createElement("video").canPlayType("video/mp4; codecs=avc1.42E01E")');
        assert.equal(h264, 'probably', '无头 Edge 应原生支持 H.264/MP4');

        await browser.navigate(`http://127.0.0.1:${port}/mycourse/studentstudy`, 10000);
        await browser.pageCdp.send('Runtime.addBinding', { name: '__xxtHostSend' });

        let secondVideoTriggered = false;
        let quizGradeResult = null;
        let deepseekQuestions = null;

        const quizDonePromise = new Promise((resolveDone, rejectDone) => {
            const timeout = setTimeout(() => rejectDone(new Error('E2E 流程超时')), 20000);
            browser.pageCdp.on('Runtime.bindingCalled', async (params) => {
                if (params.name !== '__xxtHostSend') return;
                const msg = JSON.parse(params.payload);
                if (msg.type === 'log' && msg.message.includes('继续播放本节下一个视频任务点')) {
                    secondVideoTriggered = true;
                } else if (msg.type === 'askDeepSeek') {
                    deepseekQuestions = msg.questions;
                    const mockResp = {
                        model: 'mock-deepseek',
                        answers: [{ id: 1, letters: ['B'] }, { id: 2, letters: ['A'] }],
                    };
                    await browser.pageCdp.evaluate(
                        `window.__xxtResolveHost(${JSON.stringify(msg.requestId)}, ${JSON.stringify(mockResp)}, '')`,
                    );
                } else if (msg.type === 'quizResult') {
                    quizGradeResult = msg;
                    clearTimeout(timeout);
                    resolveDone();
                }
            });
        });

        await browser.pageCdp.evaluate(
            buildPageAgentScript({ mode: 'full', playbackRate: 1.0, autoSubmit: true }),
            { returnByValue: false },
        );

        // 等待控制器接管第 1 个视频，随后触发第 1 个视频 ended
        await new Promise((r) => setTimeout(r, 1800));
        await browser.pageCdp.evaluate(`(() => {
            const doc = document.getElementById('cardsFrame').contentDocument;
            doc.getElementById('card1').classList.add('ans-job-finished');
            doc.getElementById('video_html5_api').dispatchEvent(new Event('ended'));
        })()`);

        // 等待切换到同节第 2 个视频并确认没有提前跳节
        await new Promise((r) => setTimeout(r, 1800));
        assert.equal(secondVideoTriggered, true, '同节双视频播完第一个后应继续播放第二个，而不是直接跳节');

        // 触发第 2 个视频 ended，测量视频 -> 视频切节耗时（必须在 5 秒内完成，绝不能卡 120 秒）
        const switchStarted = Date.now();
        await browser.pageCdp.evaluate(`(() => {
            const doc = document.getElementById('cardsFrame').contentDocument;
            doc.getElementById('card2').classList.add('ans-job-finished');
            doc.getElementById('video_html5_2').dispatchEvent(new Event('ended'));
        })()`);

        let switchedToSecondSection = false;
        for (let i = 0; i < 20; i++) {
            await new Promise((r) => setTimeout(r, 300));
            const played = await browser.pageCdp.evaluate('Boolean(window.__secondSectionVideoPlayed)');
            if (played) {
                switchedToSecondSection = true;
                break;
            }
        }
        const switchElapsedMs = Date.now() - switchStarted;
        assert.equal(switchedToSecondSection, true, '连续视频 -> 视频切节应自动启动第二节视频');
        assert.ok(switchElapsedMs < 6000, `连续视频切节耗时过长：${switchElapsedMs}ms`);

        // 触发第二节视频 ended -> 自动进入章节测验并完成 DeepSeek 提交
        await browser.pageCdp.evaluate(`(() => {
            const doc = document.getElementById('cardsFrame').contentDocument;
            doc.getElementById('video_html5_api').dispatchEvent(new Event('ended'));
        })()`);

        await quizDonePromise;
        assert.equal(deepseekQuestions?.length, 2);
        assert.equal(quizGradeResult?.gradeText, '本次成绩 100 分');

        const snapDir = mkdtempSync(join(tmpdir(), 'xxt-snap-'));
        const snapPath = join(snapDir, 'snap.png');
        await browser.captureScreenshot(snapPath);
        assert.ok(statSync(snapPath).size > 1000, '截图文件应有效');
        try { rmSync(snapDir, { recursive: true, force: true }); } catch { /* ignore */ }

        console.log(`  [OK] 同节双视频、连续视频切节(${switchElapsedMs}ms)、章节测验提交流程与截图均通过`);
    } finally {
        await browser.close();
        server.close();
    }
}

async function testDelayedLoadAndSpeedEnforcementE2E() {
    console.log('[TEST 5.5] 端到端测试：慢网速异步加载竞态（空 coursetree -> 延迟 cards -> 延迟视频）+ 2x 倍速防重置...');
    const server = createServer((req, res) => {
        if (req.url === '/knowledge/cards?num=0&chapterId=99') {
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(`<!doctype html><html><body>
                <div class="ans-attach-ct" id="delayedCard"></div>
                <script>
                    // 模拟慢网速：1.2 秒后才插入视频元素，且播放启动时试图把倍速重置回 1x
                    setTimeout(() => {
                        const v = document.createElement('video');
                        v.id = 'video_html5_api';
                        v.src = 'mock-delayed.mp4';
                        v.width = 320;
                        v.height = 180;
                        let rate = 1;
                        Object.defineProperty(v, 'playbackRate', {
                            get: () => rate,
                            set: (val) => { rate = Number(val); },
                        });
                        v.play = function () {
                            // 模拟学习通播放器起播时把倍速重置回 1x 并触发 ratechange
                            rate = 1;
                            v.dispatchEvent(new Event('ratechange'));
                            window.parent.__delayedPlayed = true;
                            window.parent.__delayedVideoRef = v;
                            return Promise.resolve();
                        };
                        document.getElementById('delayedCard').appendChild(v);
                    }, 1200);
                </script>
            </body></html>`);
            return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html><html><head><title>学生学习页面</title></head><body>
            <div id="coursetree"></div>
            <script>
                // 模拟 19:04:16 真实竞态：先出现空的 #coursetree，1 秒后才填充目录与 cardsFrame
                setTimeout(() => {
                    document.getElementById('coursetree').innerHTML = '<ul><li><div class="posCatalog_select posCatalog_active"><span class="posCatalog_name" title="2.6 二元的意义">2.6 二元的意义</span></div></li></ul>';
                    const f = document.createElement('iframe');
                    f.src = '/knowledge/cards?num=0&chapterId=99';
                    f.width = '800';
                    f.height = '400';
                    document.body.appendChild(f);
                }, 1000);
            </script>
        </body></html>`);
    });

    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;
    const browser = new ManagedBrowser({ headless: true });
    try {
        await browser.launch();
        await browser.navigate(`http://127.0.0.1:${port}/mycourse/studentstudy`, 10000);
        await browser.pageCdp.send('Runtime.addBinding', { name: '__xxtHostSend' });

        let latestSnap = null;
        let sawPrematureStop = false;
        browser.pageCdp.on('Runtime.bindingCalled', (params) => {
            if (params.name !== '__xxtHostSend') return;
            const msg = JSON.parse(params.payload);
            if (msg.type === 'telemetry') latestSnap = msg;
            if (msg.type === 'log' && msg.message.includes('未发现视频')) sawPrematureStop = true;
        });

        await browser.pageCdp.evaluate(
            buildPageAgentScript({ mode: 'full', playbackRate: 2.0, autoSubmit: true }),
            { returnByValue: false },
        );

        let started = false;
        for (let i = 0; i < 30; i++) {
            await new Promise((r) => setTimeout(r, 300));
            const ok = await browser.pageCdp.evaluate('Boolean(window.__delayedPlayed)').catch(() => false);
            if (ok) {
                started = true;
                break;
            }
        }
        await new Promise((r) => setTimeout(r, 500));
        const finalRate = await browser.pageCdp.evaluate('window.__delayedVideoRef?.playbackRate || 0');

        assert.equal(sawPrematureStop, false, '慢网速延迟加载时绝不应提前误判为无视频小节而停止');
        assert.equal(started, true, '延迟加载完成后应自动启动视频播放');
        assert.equal(finalRate, 2, '即使播放器起播时试图重置为 1x，控制器也应强制维持 2x 倍速');
        assert.equal(latestSnap?.title, '2.6 二元的意义', '目录异步填充后遥测标题应自动更新');
        assert.equal(latestSnap?.totalChapters, 1, '目录异步填充后章节总数应自动更新');
        console.log('  [OK] 慢网速异步加载竞态与 2x 倍速防重置测试全部通过');
    } finally {
        await browser.close();
        server.close();
    }
}

async function testAuditRegressionsE2E() {
    console.log('[TEST 5.6] 回归测试：3页签小节(学习目标/视频/测验) + 顿号/多选预选/无字母判断题 + 闯关弹窗快停 + 锁定章节识别 + ratechange防死循环...');
    const server = createServer((req, res) => {
        const url = new URL(req.url, 'http://127.0.0.1');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        if (url.pathname === '/mooc2-chapters') {
            res.end(`<!doctype html><html><head><title>测试课程</title></head><body>
                <div class="coursename_text">测试课程</div>
                <div class="chapter_item"><span class="catalog_name">第1章（大章不可点）</span></div>
                <div class="chapter_item" onclick="goStudy(1)">
                    <span class="catalog_name">1.1 已完成小节</span>
                    <span class="icon_yiwanc"></span>
                </div>
                <div class="chapter_item" onclick="goStudy(2)">
                    <span class="catalog_name">1.2 未完成小节</span>
                    <input class="knowledgeJobCount" value="2" />
                    <span class="catalog_points_yi">2</span>
                </div>
                <div class="chapter_item" onclick="goStudy(3)">
                    <span class="catalog_name">1.3 闯关锁定小节</span>
                    <span class="catalog_task"><span class="catalog_points_sa"></span>需完成之前闯关任务点</span>
                </div>
            </body></html>`);
            return;
        }
        if (url.pathname === '/knowledge/cards') {
            const num = url.searchParams.get('num') || '0';
            if (num === '0') {
                // 页签1：学习目标（无视频！）
                res.end('<!doctype html><html><body><div>本节学习目标：了解戏剧基础概念。</div></body></html>');
                return;
            }
            if (num === '1') {
                // 页签2：视频（num=1 但在 3 页签课程里是视频不是测验！且模拟播放器主动把 rate 重置回 1x）
                res.end(`<!doctype html><html><body>
                    <div class="ans-attach-ct" id="vCard"><video id="video_html5_api" src="mock3tab.mp4" width="320" height="180"></video></div>
                    <script>
                        const v = document.getElementById('video_html5_api');
                        let rate = 1;
                        let resetCount = 0;
                        Object.defineProperty(v, 'playbackRate', {
                            get: () => rate,
                            set: (val) => {
                                rate = Number(val);
                                if (rate > 1.01 && resetCount < 4) {
                                    resetCount++;
                                    setTimeout(() => {
                                        rate = 1;
                                        v.dispatchEvent(new Event('ratechange'));
                                    }, 30);
                                }
                            },
                        });
                        v.play = function () {
                            window.parent.__threeTabVideoPlayed = true;
                            window.parent.__threeTabVideoRef = v;
                            return Promise.resolve();
                        };
                    </script>
                </body></html>`);
                return;
            }
            // 页签3：章节测验（num=2！含 A、顿号选项、多选题预选残留、无字母对/错判断题）
            res.end(`<!doctype html><html><body>
                <div>题量：3</div>
                <div class="question-card" id="q1">
                    <div>1 【单选题】 顿号格式题测试？</div>
                    <div class="answerBg" onclick="toggleSingle(this)"><span class="num_option">A、</span> 选项甲</div>
                    <div class="answerBg" onclick="toggleSingle(this)"><span class="num_option">B、</span> 选项乙</div>
                </div>
                <div class="question-card" id="q2">
                    <div>2 【多选题】 多选已预选测试（A和B已预选，目标选A和C）？</div>
                    <div class="answerBg" id="q2a" onclick="toggleMulti(this)"><span class="num_option check_answer_dx">A</span> 正确项一</div>
                    <div class="answerBg" id="q2b" onclick="toggleMulti(this)"><span class="num_option check_answer_dx">B</span> 残留错项</div>
                    <div class="answerBg" id="q2c" onclick="toggleMulti(this)"><span class="num_option">C</span> 正确项二</div>
                </div>
                <div class="question-card" id="q3">
                    <div>3 【判断题】 无字母判断题测试？</div>
                    <div class="answerBg" id="q3t" onclick="toggleSingle(this)"><span>对</span></div>
                    <div class="answerBg" id="q3f" onclick="toggleSingle(this)"><span>错</span></div>
                </div>
                <button id="submitBtn" onclick="doSubmit()">提交</button>
                <div id="confirmBox" style="display:none">
                    <div id="popcontent">确认提交本次章节测验吗？</div>
                    <button id="popok" onclick="finishQuiz()">确定</button>
                </div>
                <div id="gradeArea" style="display:none">章节测验 已完成 本次成绩 100 分</div>
                <script>
                    function toggleSingle(el) {
                        const card = el.closest('.question-card');
                        for (const s of card.querySelectorAll('.check_answer')) s.classList.remove('check_answer');
                        (el.querySelector('span') || el).classList.add('check_answer');
                    }
                    function toggleMulti(el) {
                        (el.querySelector('span') || el).classList.toggle('check_answer_dx');
                    }
                    function doSubmit() {
                        window.parent.__quizSelections = {
                            q2a: document.querySelector('#q2a .check_answer_dx') !== null,
                            q2b: document.querySelector('#q2b .check_answer_dx') !== null,
                            q2c: document.querySelector('#q2c .check_answer_dx') !== null,
                            q3t: document.querySelector('#q3t .check_answer') !== null,
                        };
                        document.getElementById('confirmBox').style.display = 'block';
                    }
                    function finishQuiz() {
                        document.getElementById('confirmBox').style.display = 'none';
                        document.getElementById('gradeArea').style.display = 'block';
                    }
                </script>
            </body></html>`);
            return;
        }
        // 主学习页：3 页签结构（1学习目标 / 2视频 / 3章节测验），测验完成后点下一节弹出闯关拦截弹窗
        res.end(`<!doctype html><html><body>
            <ul class="prev_ul">
                <li id="tab0" class="active" title="学习目标" onclick="switchTab(0)">1学习目标</li>
                <li id="tab1" title="视频" onclick="switchTab(1)">2视频</li>
                <li id="tab2" title="章节测验" onclick="switchTab(2)">3章节测验</li>
            </ul>
            <div id="coursetree">
                <ul><li>
                    <div class="posCatalog_select posCatalog_active"><span class="posCatalog_name" title="3.1 三页签小节">3.1 三页签小节</span></div>
                </li></ul>
            </div>
            <iframe id="cardsFrame" src="/knowledge/cards?num=0&chapterId=31" width="800" height="500"></iframe>
            <div id="blockedModal" style="display:none"><div id="popcontent">当前章节还有任务点未完成，请先完成当前章节任务点</div></div>
            <button id="prevNextFocusNext" onclick="advanceStep()">下一节</button>
            <script>
                window.__curTab = 0;
                function switchTab(idx) {
                    window.__curTab = idx;
                    for (let i = 0; i < 3; i++) {
                        document.getElementById('tab' + i).classList.toggle('active', i === idx);
                    }
                    document.getElementById('cardsFrame').setAttribute('src', '/knowledge/cards?num=' + idx + '&chapterId=31');
                }
                function advanceStep() {
                    if (window.__curTab < 2) {
                        switchTab(window.__curTab + 1);
                    } else {
                        // 模拟学习通闯关模式拦截弹窗（页面不切换）
                        document.getElementById('blockedModal').style.display = 'block';
                    }
                }
            </script>
        </body></html>`);
    });

    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;
    const browser = new ManagedBrowser({ headless: true });

    try {
        await browser.launch();

        // 1) 验证 .catalog_points_sa 不会被误判为已完成
        const chapterRes = await fetchCourseChapters(browser, `http://127.0.0.1:${port}/mooc2-chapters`);
        assert.equal(chapterRes.chapters.length, 3, '应跳过不可点击的大章标题并提取 3 个小节');
        assert.equal(chapterRes.chapters[0].completed, true, '1.1 应为已完成');
        assert.equal(chapterRes.chapters[1].unfinishedCount, 2, '1.2 应有 2 个未完成任务点');
        assert.equal(chapterRes.chapters[2].locked, true, '1.3(.catalog_points_sa) 应识别为 locked=true');
        assert.equal(chapterRes.chapters[2].completed, false, '1.3(.catalog_points_sa) 绝不能误判为 completed=true');

        // 2) 验证 3 页签学习流 + ratechange 防死循环 + 测验边缘题型 + 闯关弹窗快停
        await browser.navigate(`http://127.0.0.1:${port}/mycourse/studentstudy`, 10000);
        await browser.pageCdp.send('Runtime.addBinding', { name: '__xxtHostSend' });

        let sawRateLockFallback = false;
        let sawBlockedPopupStop = false;
        let blockedAtTs = 0;
        let quizDoneAtTs = 0;
        let receivedQuestions = null;

        const donePromise = new Promise((resolveDone, rejectDone) => {
            const timeout = setTimeout(() => rejectDone(new Error('TEST 5.6 回归流程超时')), 25000);
            browser.pageCdp.on('Runtime.bindingCalled', async (params) => {
                if (params.name !== '__xxtHostSend') return;
                const msg = JSON.parse(params.payload);
                if (msg.type === 'log') {
                    if (msg.message.includes('检测到播放器主动锁定 1x 倍速')) sawRateLockFallback = true;
                    if (msg.message.includes('学习通拦截进入下一节')) {
                        sawBlockedPopupStop = true;
                        blockedAtTs = Date.now();
                        clearTimeout(timeout);
                        resolveDone();
                    }
                } else if (msg.type === 'askDeepSeek') {
                    receivedQuestions = msg.questions;
                    const mockResp = {
                        model: 'mock-deepseek',
                        answers: [
                            { id: 1, letters: ['B'] },
                            { id: 2, letters: ['A', 'C'] },
                            { id: 3, letters: ['A'] },
                        ],
                    };
                    await browser.pageCdp.evaluate(
                        `window.__xxtResolveHost(${JSON.stringify(msg.requestId)}, ${JSON.stringify(mockResp)}, '')`,
                    );
                } else if (msg.type === 'quizResult') {
                    quizDoneAtTs = Date.now();
                }
            });
        });

        await browser.pageCdp.evaluate(
            buildPageAgentScript({ mode: 'full', playbackRate: 2.0, autoSubmit: true }),
            { returnByValue: false },
        );

        // 等待自动从“1学习目标”切换到“2视频”并起播
        let videoPlayed = false;
        for (let i = 0; i < 30; i++) {
            await new Promise((r) => setTimeout(r, 300));
            const ok = await browser.pageCdp.evaluate('Boolean(window.__threeTabVideoPlayed)').catch(() => false);
            if (ok) {
                videoPlayed = true;
                break;
            }
        }
        assert.equal(videoPlayed, true, '3 页签小节应从“1学习目标”自动切到“2视频”(num=1) 并起播，绝不能误判 num=1 为测验');

        // 等待 ratechange 3 次锁定降级生效，再触发视频 ended 进入“3章节测验”
        await new Promise((r) => setTimeout(r, 2200));
        assert.equal(sawRateLockFallback, true, '播放器连续 3 次强锁 1x 时应触发自动降回 1x 保护而非无限循环');

        await browser.pageCdp.evaluate(`(() => {
            const doc = document.getElementById('cardsFrame').contentDocument;
            doc.getElementById('video_html5_api').dispatchEvent(new Event('ended'));
        })()`);

        await donePromise;
        assert.equal(receivedQuestions?.length, 3, '应完整识别 3 道题（含顿号选项与无字母判断题）');
        assert.equal(receivedQuestions[0].options[0].letter, 'A');
        assert.equal(receivedQuestions[2].options[0].text, '对');

        const selections = await browser.pageCdp.evaluate('window.__quizSelections');
        assert.deepEqual(selections, { q2a: true, q2b: false, q2c: true, q3t: true }, '多选题应保留已选A、取消残留错项B、勾选C，无字母判断题应选中“对”');

        assert.equal(sawBlockedPopupStop, true, '遇到闯关拦截弹窗应立即识别并停止');
        const blockedDelayMs = blockedAtTs - quizDoneAtTs;
        assert.ok(blockedDelayMs < 5000, `闯关弹窗应在 5 秒内快速识别并暂停，而非卡死 120 秒（实际：${blockedDelayMs}ms）`);

        console.log(`  [OK] 3页签切换、顿号/多选预选/无字母判断题、锁定章节、ratechange 降级与闯关弹窗快停(${blockedDelayMs}ms)全部通过`);
    } finally {
        await browser.close();
        server.close();
    }
}

async function testBuiltExe() {
    console.log('[TEST 6] 校验打包产物 xuexitong-cli.exe（含连续 5 次拉起无头浏览器）...');
    assert.ok(existsSync(exePath), `缺少打包产物：${exePath}`);

    const versionOut = execFileSync(exePath, ['--version'], { encoding: 'utf8' }).trim();
    assert.match(versionOut, /学习通桌面 CLI v\d+\.\d+\.\d+/);

    const helpOut = execFileSync(exePath, ['--help'], { encoding: 'utf8' });
    assert.match(helpOut, /xuexitong-cli\.exe/);
    assert.match(helpOut, /--exam \[--url/);
    assert.match(helpOut, /dist\\data\\config\.json/);

    const statusOut = execFileSync(exePath, ['--status'], { encoding: 'utf8' });
    assert.match(statusOut, /登录状态/);

    for (let run = 1; run <= 5; run++) {
        const checkOut = execFileSync(exePath, ['--check-browser'], { encoding: 'utf8' }).trim();
        assert.match(checkOut, /BROWSER_OK .* H264=probably/, `第 ${run} 次 exe 启动无头浏览器失败：${checkOut}`);
    }
    console.log(`  [OK] 可执行文件与连续 5 次 .exe 内部拉起无头浏览器测试全部通过（${versionOut}）`);
}

async function testBlankAndSubjectiveQuizE2E() {
    console.log('[TEST 5.7] 端到端测试：混合题型（单选 + 双空填空[input+UEditor] + 简答[UEditor回退]）+ 主观题提交前人工确认...');
    const server = createServer((req, res) => {
        const url = new URL(req.url, 'http://127.0.0.1');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        if (url.pathname === '/knowledge/cards') {
            res.end(`<!doctype html><html><body>
                <div>题量：3</div>
                <div class="questionLi" id="q1">
                    <div class="mark_name">1 【单选题】 《诗学》的作者是谁？</div>
                    <div class="answerBg" onclick="pickSingle(this)"><span class="num_option">A</span> 柏拉图</div>
                    <div class="answerBg" onclick="pickSingle(this)"><span class="num_option">B</span> 亚里士多德</div>
                </div>
                <div class="questionLi" id="q2">
                    <div class="mark_name">2 【填空题】 古希腊哲学家____在其著作《____》中系统阐述了悲剧理论。</div>
                    <div class="stem_answer">
                        <div>第1空 <input type="text" id="blank1" style="width:180px;height:26px" /></div>
                        <div class="divText">
                            <div>第2空</div>
                            <textarea id="answer_b2" style="display:none"></textarea>
                            <div class="edui-editor">
                                <iframe id="ueditor_0" width="260" height="50"></iframe>
                            </div>
                        </div>
                    </div>
                </div>
                <div class="questionLi" id="q3">
                    <div class="mark_name">3 【简答题】 请简述戏剧冲突在舞台表现中的核心作用。</div>
                    <div class="divText">
                        <textarea id="answer_s3" style="display:none"></textarea>
                        <div class="edui-editor">
                            <iframe id="ueditor_1" width="320" height="80"></iframe>
                        </div>
                    </div>
                </div>
                <button id="submitBtn" onclick="openConfirm()">提交</button>
                <div id="confirmBox" style="display:none">
                    <div id="popcontent">确认提交本次章节测验吗？</div>
                    <button id="popok" onclick="finishQuiz()">确定</button>
                </div>
                <div id="gradeArea" style="display:none">章节测验 已完成 本次成绩 100 分</div>
                <script>
                    for (const fid of ['ueditor_0', 'ueditor_1']) {
                        const fr = document.getElementById(fid);
                        fr.contentDocument.open();
                        fr.contentDocument.write('<html><body contenteditable="true"></body></html>');
                        fr.contentDocument.close();
                    }
                    // 仅给第2空注册 UE.getEditor，第3题不注册以同时覆盖 UEditor API 与直写回退两条路径
                    window.UE = {
                        getEditor(id) {
                            if (id !== 'answer_b2') return null;
                            return {
                                setContent(html) {
                                    document.getElementById('ueditor_0').contentDocument.body.innerHTML = html;
                                    document.getElementById('answer_b2').value = html;
                                    window.parent.__usedUeApi = true;
                                },
                                sync() {},
                            };
                        },
                    };
                    function pickSingle(el) {
                        for (const s of el.closest('.questionLi').querySelectorAll('.check_answer')) s.classList.remove('check_answer');
                        el.querySelector('span').classList.add('check_answer');
                    }
                    function openConfirm() {
                        window.parent.__filledSnapshot = {
                            q1b: document.querySelector('#q1 .answerBg:nth-of-type(3) .check_answer') !== null,
                            blank1: document.getElementById('blank1').value,
                            blank2Ta: document.getElementById('answer_b2').value,
                            blank2Body: document.getElementById('ueditor_0').contentDocument.body.innerText.trim(),
                            subjTa: document.getElementById('answer_s3').value,
                            subjBody: document.getElementById('ueditor_1').contentDocument.body.innerText.trim(),
                        };
                        document.getElementById('confirmBox').style.display = 'block';
                    }
                    function finishQuiz() {
                        document.getElementById('confirmBox').style.display = 'none';
                        document.getElementById('gradeArea').style.display = 'block';
                    }
                </script>
            </body></html>`);
            return;
        }
        res.end(`<!doctype html><html><body>
            <ul class="prev_ul">
                <li class="active" title="章节测验">1章节测验</li>
            </ul>
            <div id="coursetree">
                <ul><li>
                    <div class="posCatalog_select posCatalog_active"><span class="posCatalog_name" title="4.1 混合题型测验">4.1 混合题型测验</span></div>
                </li></ul>
            </div>
            <iframe id="cardsFrame" src="/knowledge/cards?num=1&chapterId=41" width="800" height="600"></iframe>
            <button id="prevNextFocusNext">下一节</button>
        </body></html>`);
    });

    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;
    const browser = new ManagedBrowser({ headless: true });

    try {
        await browser.launch();
        await browser.navigate(`http://127.0.0.1:${port}/mycourse/studentstudy`, 10000);
        await browser.pageCdp.send('Runtime.addBinding', { name: '__xxtHostSend' });

        let sentQuestions = null;
        let confirmPayload = null;
        let gradeMsg = null;

        const donePromise = new Promise((resolveDone, rejectDone) => {
            const timeout = setTimeout(() => rejectDone(new Error('TEST 5.7 混合题型测验超时')), 20000);
            browser.pageCdp.on('Runtime.bindingCalled', async (params) => {
                if (params.name !== '__xxtHostSend') return;
                const msg = JSON.parse(params.payload);
                if (msg.type === 'askDeepSeek') {
                    sentQuestions = msg.questions;
                    const mockResp = {
                        model: 'mock-deepseek',
                        answers: [
                            { id: 1, letters: ['B'] },
                            { id: 2, blanks: ['亚里士多德', '诗学'] },
                            { id: 3, text: '戏剧冲突能够推动情节发展并深刻揭示人物性格。' },
                        ],
                    };
                    await browser.pageCdp.evaluate(
                        `window.__xxtResolveHost(${JSON.stringify(msg.requestId)}, ${JSON.stringify(mockResp)}, '')`,
                    );
                } else if (msg.type === 'confirmQuizSubmit') {
                    confirmPayload = msg.answers;
                    await browser.pageCdp.evaluate(
                        `window.__xxtResolveHost(${JSON.stringify(msg.requestId)}, {"submit":true}, '')`,
                    );
                } else if (msg.type === 'quizResult') {
                    gradeMsg = msg;
                    clearTimeout(timeout);
                    resolveDone();
                }
            });
        });

        await browser.pageCdp.evaluate(
            buildPageAgentScript({ mode: 'full', playbackRate: 2.0, autoSubmit: true, confirmSubjective: true }),
            { returnByValue: false },
        );

        await donePromise;
        assert.equal(sentQuestions?.length, 3, '应识别全部 3 道题（单选 + 填空 + 简答）');
        assert.equal(sentQuestions[1].type, '填空题');
        assert.equal(sentQuestions[1].blankCount, 2, '应准确识别填空题有 2 个空');
        assert.equal(sentQuestions[2].type, '简答题');
        assert.ok(Array.isArray(confirmPayload) && confirmPayload.length === 3, '开启 confirmSubjective 时含填空/简答题必须先触发人工确认');
        assert.deepEqual(confirmPayload[1].blanks, ['亚里士多德', '诗学']);
        assert.ok(confirmPayload[2].text.includes('戏剧冲突'));

        const snap = await browser.pageCdp.evaluate('window.__filledSnapshot');
        const usedUe = await browser.pageCdp.evaluate('Boolean(window.__usedUeApi)');
        assert.equal(usedUe, true, '第2空应优先通过 UE.getEditor().setContent() 写入');
        assert.equal(snap.blank1, '亚里士多德', '第1空普通 input 应正确填入');
        assert.equal(snap.blank2Body, '诗学', '第2空 UEditor iframe 应正确填入');
        assert.ok(snap.blank2Ta.includes('诗学'), '第2空隐藏 textarea 应同步填入');
        assert.ok(snap.subjBody.includes('戏剧冲突'), '第3题简答 UEditor iframe 回退路径应正确填入');
        assert.ok(snap.subjTa.includes('戏剧冲突'), '第3题简答隐藏 textarea 回退路径应同步填入');
        assert.equal(gradeMsg?.gradeText, '本次成绩 100 分');

        console.log('  [OK] 单选 + 双空填空(input+UEditor) + 简答(UEditor回退) + 人工确认提交全链路通过');
    } finally {
        await browser.close();
        server.close();
    }
}

async function testVisionSoftPopupAndVideoQuizE2E() {
    console.log('[TEST 5.8] 端到端测试：doublespeed=0平稳1x + 视频中途弹题 + 加密字体裁剪截屏 + 任务点未完成软弹窗自动点下一节...');
    const server = createServer((req, res) => {
        const url = new URL(req.url, 'http://127.0.0.1');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        if (url.pathname === '/knowledge/cards') {
            const num = url.searchParams.get('num') || '0';
            if (num === '0') {
                res.end(`<!doctype html><html><body>
                    <div class="ans-attach-ct"><video id="video_html5_api" src="mock-vq.mp4" width="320" height="180"></video></div>
                    <div class="ans-videoquiz" id="vqBox" style="display:none;background:#fff;padding:12px;border:1px solid #ccc">
                        <div>判断题 经济学中的成本可以是负的。</div>
                        <label><input type="radio" name="vq" value="A"> A、对</label>
                        <label><input type="radio" name="vq" value="B"> B、错</label>
                        <button class="ans-videoquiz-submit" onclick="checkVq()">提交</button>
                    </div>
                    <script>
                        window.mArg = {
                            defaults: { schooldoublespeed: 0 },
                            attachments: [{ type: 'video', isPassed: false, property: { doublespeed: 0 } }],
                        };
                        const v = document.getElementById('video_html5_api');
                        let paused = true;
                        let rate = 1;
                        Object.defineProperty(v, 'paused', { get: () => paused });
                        Object.defineProperty(v, 'playbackRate', { get: () => rate, set: (x) => { rate = Number(x); } });
                        v.play = function () {
                            paused = false;
                            if (!window.parent.__vqInitialRate) window.parent.__vqInitialRate = rate;
                            if (!window.__vqTriggered) {
                                window.__vqTriggered = true;
                                setTimeout(() => {
                                    paused = true;
                                    document.getElementById('vqBox').style.display = 'block';
                                }, 400);
                            }
                            return Promise.resolve();
                        };
                        function checkVq() {
                            const sel = document.querySelector('input[name="vq"]:checked')?.value;
                            if (sel === 'B') {
                                document.getElementById('vqBox').style.display = 'none';
                                window.parent.__videoQuizPassed = true;
                                paused = false;
                                setTimeout(() => v.dispatchEvent(new Event('ended')), 300);
                            }
                        }
                    </script>
                </body></html>`);
                return;
            }
            if (num === '1') {
                res.end(`<!doctype html><html><body style="background:#fff;padding:12px;margin:0">
                    <div style="height:220px;border-bottom:1px dashed #ccc">模拟学习通测验顶栏与说明区（题量：2）</div>
                    <div class="TiMu singleQuesId" id="encCard1" style="padding:16px;border:1px solid #ddd;margin-top:16px">
                        <div class="font-cxsecret">1 【单选题】 位于顶部的加密字体第一题示例：下列哪项属于戏剧欣赏的核心要素？</div>
                        <div class="answerBg" onclick="pick(this)"><span class="num_option">A、</span> 选项一：纯技术分析</div>
                        <div class="answerBg" onclick="pick(this)"><span class="num_option">B、</span> 选项二：情感体验与审美共鸣</div>
                    </div>
                    <div style="height:1050px"></div>
                    <div class="TiMu singleQuesId" id="encCard2" style="padding:16px;border:1px solid #ddd">
                        <div class="font-cxsecret">2 【单选题】 位于长页面底部的第二道加密字体题目：体验最初的心理基因是什么？</div>
                        <div class="answerBg" onclick="pick(this)"><span class="num_option">A、</span> 生死情结与生命意识</div>
                        <div class="answerBg" onclick="pick(this)"><span class="num_option">B、</span> 普通模仿行为</div>
                    </div>
                    <button id="submitBtn" onclick="openConfirm()">提交</button>
                    <div id="confirmBox" style="display:none"><div id="popcontent">确认提交？</div><button id="popok" onclick="doneQuiz()">确定</button></div>
                    <div id="gradeArea" style="display:none">章节测验 已完成 本次成绩 100 分</div>
                    <script>
                        function pick(el) { el.querySelector('span').classList.add('check_answer'); }
                        function openConfirm() { document.getElementById('confirmBox').style.display = 'block'; }
                        function doneQuiz() {
                            document.getElementById('confirmBox').style.display = 'none';
                            document.getElementById('gradeArea').style.display = 'block';
                        }
                    </script>
                </body></html>`);
                return;
            }
            if (num === '3') {
                // 模拟末节 8.1 调查问卷（num=0 形态，仅含 vote 附件无视频无任务点）
                res.end(`<!doctype html><html><body>
                    <div class="ans-attach-ct"><iframe src="about:blank"></iframe></div>
                    <script>window.mArg = { attachments: [{ type: 'vote', name: '' }] };</script>
                </body></html>`);
                return;
            }
            res.end(`<!doctype html><html><body>
                <div class="ans-attach-ct"><video id="video_html5_api" src="mock-sec2.mp4" width="320" height="180"></video></div>
                <script>
                    document.getElementById('video_html5_api').play = function () {
                        window.parent.__advancedPastSoftPopup = true;
                        return Promise.resolve();
                    };
                </script>
            </body></html>`);
            return;
        }
        res.end(`<!doctype html><html><body>
            <ul class="prev_ul">
                <li id="t0" class="active" title="视频">1视频</li>
                <li id="t1" title="章节测验">2章节测验</li>
            </ul>
            <div id="coursetree">
                <ul><li>
                    <div class="posCatalog_select posCatalog_active" id="n1"><span class="posCatalog_name" title="2.1 弹题与软弹窗测试">2.1 弹题与软弹窗测试</span></div>
                    <div class="posCatalog_select" id="n2"><span class="posCatalog_name" title="2.2 下一节目标">2.2 下一节目标</span></div>
                </li></ul>
            </div>
            <iframe id="cardsFrame" src="/knowledge/cards?num=0" width="800" height="1900" style="border:0"></iframe>
            <div class="maskDiv jobFinishTip" id="softTip" style="display:none">
                <div class="popDiv">
                    <div class="popWord2">当前章节还有任务点未完成，是否去完成？</div>
                    <a href="javascript:;" class="nextChapter" onclick="confirmReallyNext()">下一节</a>
                    <a href="javascript:;" class="popMoveDele">去学习</a>
                </div>
            </div>
            <button id="prevNextFocusNext" onclick="clickNext()">下一节</button>
            <script>
                window.__stage = 0;
                function clickNext() {
                    if (window.__stage === 0) {
                        window.__stage = 1;
                        document.getElementById('t0').classList.remove('active');
                        document.getElementById('t1').classList.add('active');
                        document.getElementById('cardsFrame').setAttribute('src', '/knowledge/cards?num=1');
                    } else if (window.__stage === 1) {
                        // 模拟学习通真实软提醒弹窗：含“下一节”确认按钮
                        document.getElementById('softTip').style.display = 'block';
                    }
                }
                function confirmReallyNext() {
                    window.__stage = 2;
                    document.getElementById('softTip').style.display = 'none';
                    document.getElementById('n1').classList.remove('posCatalog_active');
                    document.getElementById('n2').classList.add('posCatalog_active');
                    document.getElementById('t1').classList.remove('active');
                    document.getElementById('t0').classList.add('active');
                    document.getElementById('cardsFrame').setAttribute('src', '/knowledge/cards?num=2');
                }
            </script>
        </body></html>`);
    });

    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;
    const browser = new ManagedBrowser({ headless: true });

    try {
        await browser.launch();
        await browser.navigate(`http://127.0.0.1:${port}/mycourse/studentstudy?chapterId=111111`, 10000);
        await browser.pageCdp.send('Runtime.addBinding', { name: '__xxtHostSend' });

        let sawEncryptedVisionReq = false;
        let sawChapterTitle = '';
        let capturedPngBytesQ1 = 0;
        let capturedPngBytesQ2 = 0;
        let capturedQ2PageY = 0;
        let sawSoftPopupLog = false;
        let sawCourseCompleted = false;
        let sawFalseVideoWait = false;

        browser.pageCdp.on('Runtime.bindingCalled', async (params) => {
            if (params.name !== '__xxtHostSend') return;
            const msg = JSON.parse(params.payload);
            if (msg.type === 'log' && msg.message.includes('自动点击弹窗内“下一节”')) {
                sawSoftPopupLog = true;
            }
            if (msg.type === 'log' && msg.message.includes('视频组件尚未加载完成')) {
                sawFalseVideoWait = true;
            }
            if (msg.type === 'courseCompleted') {
                sawCourseCompleted = true;
            }
            if (msg.type === 'askDeepSeek') {
                if (msg.isVideoQuiz) {
                    // 故意先返回错误选项 A，验证视频弹题答错后还能自动顺次试出正确选项 B！
                    await browser.pageCdp.evaluate(
                        `window.__xxtResolveHost(${JSON.stringify(msg.requestId)}, {"model":"mock","answers":[{"id":1,"letters":["A"]}]}, '')`,
                    );
                    return;
                }
                if (msg.hasEncryptedFont && msg.needsVision) {
                    sawEncryptedVisionReq = true;
                    sawChapterTitle = msg.chapterTitle || '';
                    for (const qid of [1, 2]) {
                        const rect = await browser.pageCdp.evaluate(`window.__xxtDesktopAgent._prepareQuestionShot(${qid}, 0)`);
                        if (rect && rect.width >= 50 && rect.height >= 30) {
                            await new Promise((r) => setTimeout(r, 100));
                            const { data } = await browser.pageCdp.send('Page.captureScreenshot', {
                                format: 'png',
                                captureBeyondViewport: true,
                                clip: {
                                    x: rect.pageX ?? rect.x,
                                    y: rect.pageY ?? rect.y,
                                    width: rect.width,
                                    height: rect.height,
                                    scale: 1.25,
                                },
                            });
                            const bytes = Buffer.from(data, 'base64').length;
                            if (qid === 1) capturedPngBytesQ1 = bytes;
                            if (qid === 2) {
                                capturedPngBytesQ2 = bytes;
                                capturedQ2PageY = rect.pageY ?? 0;
                            }
                        }
                    }
                }
                await browser.pageCdp.evaluate(
                    `window.__xxtResolveHost(${JSON.stringify(msg.requestId)}, {"model":"mock-vision","answers":[{"id":1,"letters":["B"]},{"id":2,"letters":["A"]}]}, '')`,
                );
            }
        });

        await browser.pageCdp.evaluate(
            buildPageAgentScript({ mode: 'full', playbackRate: 2.0, autoSubmit: true, confirmSubjective: true }),
            { returnByValue: false },
        );

        let advanced = false;
        for (let i = 0; i < 60; i++) {
            await new Promise((r) => setTimeout(r, 400));
            const ok = await browser.pageCdp.evaluate('Boolean(window.__advancedPastSoftPopup)').catch(() => false);
            if (ok) {
                advanced = true;
                break;
            }
        }

        const initialRate = await browser.pageCdp.evaluate('window.__vqInitialRate || 0');
        const vqPassed = await browser.pageCdp.evaluate('Boolean(window.__videoQuizPassed)');

        assert.equal(initialRate, 1, 'doublespeed=0 课程应直接以 1x 平稳起播');
        assert.equal(vqPassed, true, '视频中途弹题应自动答对并关闭');
        assert.equal(sawEncryptedVisionReq, true, '测验页含 .font-cxsecret 时必须自动标记 needsVision=true');
        assert.equal(sawChapterTitle, '2.1 弹题与软弹窗测试', '请求作答时应携带当前章节标题上下文');
        assert.ok(capturedQ2PageY > 1200, `长页底部第2题的文档绝对坐标 pageY 应大于 1200（实际 ${capturedQ2PageY}）`);
        assert.ok(capturedPngBytesQ1 > 2500, `长 iframe 顶部第1题截图应非空白有效 PNG（实际 ${capturedPngBytesQ1} bytes）`);
        assert.ok(capturedPngBytesQ2 > 2500, `长 iframe 底部第2题截图应非空白有效 PNG（实际 ${capturedPngBytesQ2} bytes）`);
        assert.equal(sawSoftPopupLog, true, '遇到含“下一节”按钮的软提醒弹窗应自动点击继续');
        assert.equal(advanced, true, '自动确认软弹窗后应顺利进入 2.2 节并起播视频');

        // 切至末节“8.1 调查问卷”（仅含 tab "1" 与 mArg.attachments=[{type:'vote'}]，无视频无任务点），
        // 验证：1) chapterId 随 knowledgeid 同步更新；2) 不会死等 45 次“视频组件尚未加载完成”，而是快速识别为“调查问卷”并完成课程！
        await browser.pageCdp.evaluate(`(() => {
            document.querySelector('.prev_ul').innerHTML = '<li class="active">1</li>';
            document.getElementById('cardsFrame').setAttribute('src', '/knowledge/cards?num=3&knowledgeid=888888');
            setTimeout(() => window.__xxtDesktopAgent && window.__xxtDesktopAgent.run(), 400);
        })()`);
        for (let i = 0; i < 25; i++) {
            await new Promise((r) => setTimeout(r, 300));
            if (sawCourseCompleted) break;
        }
        const syncedUrl = await browser.pageCdp.evaluate('window.__xxtDesktopAgent?._getCurrentStudyUrl?.() || ""');
        const surveyStep = await browser.pageCdp.evaluate('window.__xxtDesktopAgent?._currentStepTitle?.() || ""');
        assert.equal(surveyStep, '调查问卷', '无标题页签的问卷页应根据 mArg.attachments 识别为“调查问卷”而非“视频”');
        assert.ok(syncedUrl.includes('chapterId=888888'), `应根据 cardsFrame knowledgeid 同步 chapterId（实际 ${syncedUrl}）`);
        assert.equal(sawCourseCompleted, true, '末节无任务点问卷页应自动收尾完成课程，而不是卡死重试 45 次');
        assert.equal(sawFalseVideoWait, false, '问卷/阅读页绝不应误报“视频组件尚未加载完成”');

        console.log(`  [OK] doublespeed=0 平稳1x、视频弹题、长iframe精准裁剪(Q1=${capturedPngBytesQ1}B, Q2=${capturedPngBytesQ2}B @pageY=${capturedQ2PageY})、软弹窗推进与末节问卷自动收尾全通过`);
    } finally {
        await browser.close();
        server.close();
    }
}

async function testDocAndAudioTaskCompletionE2E() {
    console.log('[TEST 5.9] 端到端测试：PPT/PDF 文档任务点自动翻页完成 + 音频任务点自动静音播完并推进下一节...');
    const server = createServer((req, res) => {
        const url = new URL(req.url, 'http://127.0.0.1');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        if (url.pathname === '/doc-viewer') {
            res.end(`<!doctype html><html><body style="margin:0;padding:12px">
                <div id="pageInfo">第 1 / 3 页</div>
                <button class="nextBtn" onclick="nextPage()">下一页</button>
                <div style="height:1400px">模拟 PPT / PDF 长文档内容区</div>
                <script>
                    let page = 1;
                    function nextPage() {
                        page++;
                        window.top.__docNextClicks = (window.top.__docNextClicks || 0) + 1;
                        document.getElementById('pageInfo').textContent = '第 ' + page + ' / 3 页';
                        if (page >= 3) {
                            const card = window.parent.document.getElementById('docCard');
                            if (card) card.classList.add('ans-job-finished');
                            window.top.__docFinished = true;
                        }
                    }
                </script>
            </body></html>`);
            return;
        }
        if (url.pathname === '/knowledge/cards') {
            const unit = url.searchParams.get('unit') || '1';
            if (unit === '1') {
                res.end(`<!doctype html><html><body>
                    <div class="ans-attach-ct" id="docCard">
                        <iframe src="/doc-viewer" width="600" height="300"></iframe>
                    </div>
                    <script>
                        window.mArg = {
                            attachments: [{ type: 'document', job: true, isPassed: false, property: { pagenum: 3 } }],
                        };
                    </script>
                </body></html>`);
                return;
            }
            if (unit === '2') {
                res.end(`<!doctype html><html><body>
                    <div class="ans-attach-ct" id="audioCard">
                        <audio id="audio_html5_api" src="mock-audio.mp3"></audio>
                    </div>
                    <script>
                        window.mArg = {
                            attachments: [{ type: 'audio', job: true, isPassed: false }],
                        };
                        const a = document.getElementById('audio_html5_api');
                        let paused = true;
                        Object.defineProperty(a, 'paused', { get: () => paused });
                        Object.defineProperty(a, 'duration', { get: () => 120 });
                        Object.defineProperty(a, 'currentTime', { get: () => (paused ? 0 : 60) });
                        a.play = function () {
                            paused = false;
                            window.top.__audioPlayed = true;
                            setTimeout(() => {
                                document.getElementById('audioCard').classList.add('ans-job-finished');
                                a.dispatchEvent(new Event('ended'));
                            }, 350);
                            return Promise.resolve();
                        };
                    </script>
                </body></html>`);
                return;
            }
            res.end(`<!doctype html><html><body>
                <audio id="auditionAudio" src=""></audio>
                <div class="ans-attach-ct" id="v3Wrap"></div>
                <script>
                    window.mArg = {
                        attachments: [{ type: 'video', job: true, isPassed: false }],
                    };
                    setTimeout(() => {
                        const v = document.createElement('video');
                        v.id = 'video_html5_api';
                        v.src = 'mock-unit3.mp4';
                        v.width = 320;
                        v.height = 180;
                        v.play = function () {
                            window.top.__reachedUnit3 = true;
                            return Promise.resolve();
                        };
                        document.getElementById('v3Wrap').appendChild(v);
                    }, 250);
                </script>
            </body></html>`);
            return;
        }
        res.end(`<!doctype html><html><body>
            <ul class="prev_ul">
                <li class="active" id="tabTitle">课件</li>
            </ul>
            <div id="coursetree">
                <ul><li>
                    <div class="posCatalog_select posCatalog_active" id="u1"><span class="posCatalog_name" title="1.1 PPT 课件">1.1 PPT 课件</span></div>
                    <div class="posCatalog_select" id="u2"><span class="posCatalog_name" title="1.2 听力音频">1.2 听力音频</span></div>
                    <div class="posCatalog_select" id="u3"><span class="posCatalog_name" title="1.3 视频目标">1.3 视频目标</span></div>
                </li></ul>
            </div>
            <iframe id="cardsFrame" src="/knowledge/cards?unit=1" width="700" height="400"></iframe>
            <button id="prevNextFocusNext" onclick="goNextUnit()">下一节</button>
            <script>
                window.__curUnit = 1;
                function goNextUnit() {
                    if (window.__curUnit === 1) {
                        window.__curUnit = 2;
                        document.getElementById('u1').classList.remove('posCatalog_active');
                        document.getElementById('u2').classList.add('posCatalog_active');
                        document.getElementById('tabTitle').textContent = '音频';
                        document.getElementById('cardsFrame').setAttribute('src', '/knowledge/cards?unit=2');
                    } else if (window.__curUnit === 2) {
                        window.__curUnit = 3;
                        document.getElementById('u2').classList.remove('posCatalog_active');
                        document.getElementById('u3').classList.add('posCatalog_active');
                        document.getElementById('tabTitle').textContent = '视频';
                        document.getElementById('cardsFrame').setAttribute('src', '/knowledge/cards?unit=3');
                    }
                }
            </script>
        </body></html>`);
    });

    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;
    const browser = new ManagedBrowser({ headless: true });

    try {
        await browser.launch();
        await browser.navigate(`http://127.0.0.1:${port}/mycourse/studentstudy`, 10000);
        await browser.pageCdp.send('Runtime.addBinding', { name: '__xxtHostSend' });

        await browser.pageCdp.evaluate(
            buildPageAgentScript({
                mode: 'full',
                playbackRate: 2.0,
                autoCompleteDocAudio: true,
                docStepMs: 120,
            }),
            { returnByValue: false },
        );

        let reached3 = false;
        for (let i = 0; i < 60; i++) {
            await new Promise((r) => setTimeout(r, 300));
            const ok = await browser.pageCdp.evaluate('Boolean(window.__reachedUnit3)').catch(() => false);
            if (ok) {
                reached3 = true;
                break;
            }
        }
        const docClicks = await browser.pageCdp.evaluate('window.__docNextClicks || 0');
        const docFinished = await browser.pageCdp.evaluate('Boolean(window.__docFinished)');
        const audioPlayed = await browser.pageCdp.evaluate('Boolean(window.__audioPlayed)');

        assert.ok(docClicks >= 2, `PPT 课件应自动点击下一页完成翻页（实际点击 ${docClicks} 次）`);
        assert.equal(docFinished, true, 'PPT 文档任务点应自动达成 .ans-job-finished');
        assert.equal(audioPlayed, true, '音频任务点应自动启动播放并等待播完');
        assert.equal(reached3, true, '完成文档与音频任务点后应顺利自动推进至第 3 节并起播视频');
        console.log(`  [OK] PPT 自动翻页(${docClicks}次) + 音频任务自动播放完成 + 连续推进下一节全部通过`);
    } finally {
        await browser.close();
        server.close();
    }
}

async function testWebControlServer() {
    console.log('[TEST 7] 校验多用户 Web 控制台鉴权、用户隔离、推送通知、服务器健康监控、测验账单、只读课程体检与开机自动恢复...');
    const cfgPath = getConfigPath();
    const backupExists = existsSync(cfgPath);
    const backupRaw = backupExists ? readFileSync(cfgPath, 'utf8') : '';
    const ledgerPath = getQuizLedgerPath();
    const ledgerBackupExists = existsSync(ledgerPath);
    const ledgerBackupRaw = ledgerBackupExists ? readFileSync(ledgerPath, 'utf8') : '';
    const overviewPath = getOverviewCachePath();
    const overviewBackupExists = existsSync(overviewPath);
    const overviewBackupRaw = overviewBackupExists ? readFileSync(overviewPath, 'utf8') : '';
    const adminDirHadFiles = existsSync(join(cliRoot, 'data', 'users', 'admin'));

    const { salt, hash } = hashServerPassword('TestPass#2026');
    assert.equal(verifyServerPassword('TestPass#2026', { passwordSalt: salt, passwordHash: hash }), true);
    assert.equal(verifyServerPassword('WrongPass', { passwordSalt: salt, passwordHash: hash }), false);

    const mockConfig = {
        mode: 'full',
        playbackRate: 2.0,
        fullModePlaybackRate: 2.0,
        autoAdvanceNoVideo: false,
        browserPath: '',
        lastCourseUrl: '',
        lastCourseName: '',
        deepseek: {
            apiKey: 'sk-super-secret-never-leak-9999',
            baseUrl: 'https://api.r4.codes/v1',
            model: 'deepseek-v4.1-flash',
            autoSubmit: true,
            enableThinking: true,
        },
        server: {
            host: '127.0.0.1',
            port: 0,
            maxConcurrentSessions: 3,
            passwordSalt: salt,
            passwordHash: hash,
            sessionSecret: 'a'.repeat(64),
            users: [{
                id: 'admin',
                displayName: '管理员',
                role: 'admin',
                passwordSalt: salt,
                passwordHash: hash,
                createdAt: new Date().toISOString(),
            }],
        },
    };

    const dispatchedRecords = [];
    const notifyPayloads = [];
    const mockNotifyFetch = async (url, init) => {
        const bodyObj = JSON.parse(init?.body || '{}');
        notifyPayloads.push({ url, body: bodyObj });
        if (bodyObj.token === 'bad-token') {
            return { ok: true, status: 200, text: async () => JSON.stringify({ code: 900, msg: 'invalid token' }) };
        }
        if (String(url).includes('pushplus')) {
            return { ok: true, status: 200, text: async () => JSON.stringify({ code: 200, msg: 'ok' }) };
        }
        return { ok: true, status: 200, text: async () => JSON.stringify({ code: 0, errcode: 0, msg: 'ok' }) };
    };
    const handle = await startWebServer(mockConfig, {
        host: '127.0.0.1',
        port: 0,
        disableBootAutoResume: true,
        notifyFetchImpl: mockNotifyFetch,
        overviewScanner: async (_cfg, opts) => {
            if (typeof opts?.onProgress === 'function') {
                opts.onProgress({ current: 1, total: 1, courseName: '戏剧鉴赏' });
            }
            return {
                scannedAt: new Date().toISOString(),
                totalCourses: 2,
                scannedCount: 1,
                courses: [{
                    name: '戏剧鉴赏',
                    teacher: '王老师',
                    url: 'https://mooc1.chaoxing.com/course/303',
                    tasksCompleted: 25,
                    tasksTotal: 50,
                    completedUnits: 12,
                    totalUnits: 24,
                    remainingUnits: 12,
                    percent: 50,
                    examStatus: 'locked',
                    examCondition: '完成80%任务点可参加考试',
                    examDeadline: '剩余588小时10分钟',
                    examTitle: '戏剧鉴赏期末考',
                    error: '',
                }],
            };
        },
        sessionStarter: async (rt, payload) => {
            dispatchedRecords.push({ userId: rt.userId, courseName: payload.courseName, courseUrl: payload.courseUrl || payload.studyUrl });
            rt.activeCourseName = payload.courseName;
            rt.activeCourseUrl = payload.courseUrl || payload.studyUrl || '';
            rt.activeRunner = { stop: async () => {} };
            return { started: true };
        },
    });
    const base = `http://127.0.0.1:${handle.port}`;
    try {
        // 1) 未登录应拦截受保护 API
        const health = await fetch(`${base}/api/health`).then((r) => r.json());
        assert.equal(health.ok, true);
        assert.equal(health.multiUser, true);

        const unauthCfg = await fetch(`${base}/api/config`);
        assert.equal(unauthCfg.status, 401, '未登录访问 /api/config 必须返回 401');

        const badLogin = await fetch(`${base}/api/auth/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: 'admin', password: 'wrong' }),
        });
        assert.equal(badLogin.status, 401, '错误密码必须返回 401');

        const loginAs = async (username, password) => {
            const res = await fetch(`${base}/api/auth/login`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ username, password }),
            });
            assert.equal(res.status, 200, `${username} 登录应成功`);
            const setCookie = res.headers.get('set-cookie') || '';
            assert.match(setCookie, /xxt_web_sid=/);
            assert.match(setCookie, /HttpOnly/i);
            return setCookie.split(';')[0];
        };

        // 2) 管理员登录 & 校验不泄露明文 API Key 与密码哈希
        const adminCookie = await loginAs('admin', 'TestPass#2026');
        const cfgText = await fetch(`${base}/api/config`, { headers: { Cookie: adminCookie } }).then((r) => r.text());
        assert.equal(cfgText.includes('sk-super-secret-never-leak-9999'), false, 'API 响应绝不能泄露明文 DeepSeek API Key');
        assert.equal(cfgText.includes(hash), false, 'API 响应绝不能泄露密码哈希');
        const cfgJson = JSON.parse(cfgText);
        assert.equal(cfgJson.deepseek.maskedApiKey, 'sk-sup...9999');

        // 3) 校验 SSRF 防护：非 chaoxing.com 链接必须拒绝
        const ssrfRes = await fetch(`${base}/api/chapters`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
            body: JSON.stringify({ courseUrl: 'http://127.0.0.1:22/secret' }),
        });
        assert.equal(ssrfRes.status, 400, '非学习通域名链接必须被拒绝（SSRF 防护）');

        // 4) 管理员创建两个普通用户 alice 与 bob
        const aliceCreate = await fetch(`${base}/api/admin/users`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
            body: JSON.stringify({ id: 'alice', displayName: '室友A' }),
        }).then((r) => r.json());
        assert.equal(aliceCreate.ok, true);
        assert.ok(aliceCreate.password && aliceCreate.password.length >= 8, '留空密码应自动生成强密码');

        const bobCreate = await fetch(`${base}/api/admin/users`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
            body: JSON.stringify({ id: 'bob', displayName: '室友B', password: 'BobPass123' }),
        }).then((r) => r.json());
        assert.equal(bobCreate.ok, true);

        // 5) 权限隔离：alice 不能访问管理接口，也不能看到或篡改全局 DeepSeek API Key/并发上限
        const aliceCookie = await loginAs('alice', aliceCreate.password);
        const bobCookie = await loginAs('bob', 'BobPass123');

        const aliceAdminRes = await fetch(`${base}/api/admin/users`, { headers: { Cookie: aliceCookie } });
        assert.equal(aliceAdminRes.status, 403, '普通用户访问用户管理必须返回 403');
        const aliceDsTest = await fetch(`${base}/api/deepseek/test`, { method: 'POST', headers: { Cookie: aliceCookie } });
        assert.equal(aliceDsTest.status, 403, '普通用户不能调用管理员 DeepSeek 测试接口');

        const aliceCfg = await fetch(`${base}/api/config`, { headers: { Cookie: aliceCookie } }).then((r) => r.json());
        assert.equal(aliceCfg.deepseek.maskedApiKey, undefined, '普通用户不应看到 API Key 掩码');
        assert.equal(aliceCfg.deepseek.baseUrl, undefined, '普通用户不应看到全局 Base URL');

        // alice 尝试篡改全局 key + 修改个人倍速为 1.5x
        await fetch(`${base}/api/config`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: aliceCookie },
            body: JSON.stringify({
                playbackRate: 1.5,
                fullModePlaybackRate: 1.5,
                maxConcurrentSessions: 5,
                deepseek: { apiKey: 'hacked-key', model: 'hacked-model' },
            }),
        });
        assert.equal(mockConfig.deepseek.apiKey, 'sk-super-secret-never-leak-9999', '普通用户绝不能篡改全局 API Key');
        assert.equal(mockConfig.server.maxConcurrentSessions, 3, '普通用户绝不能篡改全局并发上限');
        const bobCfg = await fetch(`${base}/api/config`, { headers: { Cookie: bobCookie } }).then((r) => r.json());
        assert.equal(bobCfg.fullModePlaybackRate, 2.0, 'alice 修改个人倍速绝不能影响 bob 的倍速');

        // 6) Cookie 完全隔离：alice 与 bob 导入各自 Cookie，alice 注销不影响 bob
        await fetch(`${base}/api/login/cookies`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: aliceCookie },
            body: JSON.stringify({
                cookies: [
                    { name: '_uid', value: '1111', domain: '.chaoxing.com' },
                    { name: 'vc3', value: 'aaa', domain: '.chaoxing.com' },
                ],
            }),
        });
        await fetch(`${base}/api/login/cookies`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: bobCookie },
            body: JSON.stringify({
                cookies: [
                    { name: '_uid', value: '2222', domain: '.chaoxing.com' },
                    { name: 'vc3', value: 'bbb', domain: '.chaoxing.com' },
                ],
            }),
        });
        assert.equal(loadSavedCookies(getUserDataDir('alice')).find((c) => c.name === '_uid')?.value, '1111');
        assert.equal(loadSavedCookies(getUserDataDir('bob')).find((c) => c.name === '_uid')?.value, '2222');

        await fetch(`${base}/api/login/logout`, { method: 'POST', headers: { Cookie: aliceCookie } });
        assert.equal(loadSavedCookies(getUserDataDir('alice')).length, 0, 'alice 注销后自己的 Cookie 应清空');
        assert.equal(loadSavedCookies(getUserDataDir('bob')).find((c) => c.name === '_uid')?.value, '2222', 'alice 注销绝不能影响 bob 的 Cookie');

        // 6.5) 管理员代管刷课控制 + 普通用户跨账号 403 拦截
        const aliceActAsBob = await fetch(`${base}/api/state?as=bob`, { headers: { Cookie: aliceCookie } });
        assert.equal(aliceActAsBob.status, 403, '普通用户绝不能通过 ?as= 窥探或操控其他用户');
        const aliceHeaderAsAdmin = await fetch(`${base}/api/config`, {
            headers: { Cookie: aliceCookie, 'X-Act-As': 'admin' },
        });
        assert.equal(aliceHeaderAsAdmin.status, 403, '普通用户绝不能通过 X-Act-As 操控管理员');

        const adminAsBobState = await fetch(`${base}/api/state?as=bob`, { headers: { Cookie: adminCookie } }).then((r) => r.json());
        assert.equal(adminAsBobState.user.id, 'admin', '代管视图中 actor 应保持为 admin');
        assert.equal(adminAsBobState.targetUser.id, 'bob', '代管视图中 targetUser 应为 bob');
        assert.equal(adminAsBobState.login.hasLocalCookies, true, '管理员代管 bob 时应看到 bob 的学习通登录态');

        // 管理员代管 bob 修改个人倍速为 1.25x，确认只改 bob 不改 admin
        await fetch(`${base}/api/config`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: adminCookie, 'X-Act-As': 'bob' },
            body: JSON.stringify({ playbackRate: 1.25, fullModePlaybackRate: 1.25 }),
        });
        const bobAfterAdminEdit = await fetch(`${base}/api/config`, { headers: { Cookie: bobCookie } }).then((r) => r.json());
        const adminOwnCfg = await fetch(`${base}/api/config`, { headers: { Cookie: adminCookie } }).then((r) => r.json());
        assert.equal(bobAfterAdminEdit.fullModePlaybackRate, 1.25, '管理员代管修改应准确落到 bob 偏好');
        assert.equal(adminOwnCfg.fullModePlaybackRate, 2.0, '管理员代管修改 bob 不应污染 admin 自己的倍速');

        // 6.8) 总任务预计时长（ETA）与确认课程自动接力队列测试
        const etaSample = computeSessionEta(
            {
                state: 'playing',
                mode: 'full',
                totalUnits: 10,
                completedUnits: 4,
                playbackRate: 2,
                video: { found: true, duration: 600, currentTime: 200, playbackRate: 2 },
            },
            { completedUnitSecs: [], observedVideoDurs: [600] },
            null,
            1000000,
        );
        // 当前视频剩余 (600-200)/2 = 200s + 35s 测验开销 + 剩余 5 节 * (600/2 + 45 = 345s) = 1960s
        assert.equal(etaSample.remainingSec, 1960, `单课 ETA 计算应精确（实际 ${etaSample.remainingSec}）`);
        assert.equal(etaSample.basis, 'video');
        const etaDone = computeSessionEta({ state: 'completed', totalUnits: 10, completedUnits: 10 });
        assert.equal(etaDone.remainingSec, 0);

        const globalEta = computeTotalQueueEta(
            [{ remainingSec: 1800, perUnitSec: 300 }, { remainingSec: 3600, perUnitSec: 300 }],
            [{ id: 'q1', status: 'pending', estimatedRemainingUnits: 10 }],
            2,
            1000000,
        );
        assert.equal(globalEta.nextSlotFreeSec, 1800, '2并发满载时下个槽位空出时间应等于最快完成任务耗时');
        assert.equal(globalEta.itemWaitSecs.q1, 1800, '队首排队项等待时间应等于 1800s');
        assert.equal(globalEta.totalAllSec, 4800, '总完成时长应为 max(3600, 1800+10*300)=4800s');

        // 先暂停自动调度以测试队列校验/排序/权限，再开启验证空位自动接力
        await fetch(`${base}/api/queue/toggle`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
            body: JSON.stringify({ enabled: false }),
        });

        // 校验必须先确认有效课程名与学习通链接
        const badQueueNoName = await fetch(`${base}/api/queue/add`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
            body: JSON.stringify({ userId: 'bob', courseUrl: 'https://mooc1.chaoxing.com/course/1' }),
        });
        assert.equal(badQueueNoName.status, 400, '未确认课程名应被拒绝入队');
        const badQueueNonCx = await fetch(`${base}/api/queue/add`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
            body: JSON.stringify({ userId: 'bob', courseName: '测试课', courseUrl: 'https://evil.example.com/1' }),
        });
        assert.equal(badQueueNonCx.status, 400, '非学习通域名绝不能入队');
        const aliceQueueForBob = await fetch(`${base}/api/queue/add`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: aliceCookie },
            body: JSON.stringify({ userId: 'bob', courseName: '测试课', courseUrl: 'https://mooc1.chaoxing.com/course/1' }),
        });
        assert.equal(aliceQueueForBob.status, 403, '普通用户绝不能给其他账号入队');

        // 管理员为 alice（无Cookie）与 bob（有Cookie）添加确认课程
        const addQ1 = await fetch(`${base}/api/queue/add`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
            body: JSON.stringify({ userId: 'alice', courseName: '美学原理', courseUrl: 'https://mooc1.chaoxing.com/course/101', estimatedRemainingUnits: 8 }),
        }).then((r) => r.json());
        assert.equal(addQ1.ok, true);
        const dupQ1 = await fetch(`${base}/api/queue/add`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
            body: JSON.stringify({ userId: 'alice', courseName: '美学原理', courseUrl: 'https://mooc1.chaoxing.com/course/101' }),
        });
        assert.equal(dupQ1.status, 409, '相同账号相同课程不能重复入队');

        const addQ2 = await fetch(`${base}/api/queue/add`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
            body: JSON.stringify({ userId: 'bob', courseName: '戏剧鉴赏', courseUrl: 'https://mooc1.chaoxing.com/course/202', estimatedRemainingUnits: 12 }),
        }).then((r) => r.json());
        assert.equal(addQ2.ok, true);

        // 将 bob 置顶到队首
        const moved = await fetch(`${base}/api/queue/move`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
            body: JSON.stringify({ id: addQ2.item.id, direction: 'top' }),
        }).then((r) => r.json());
        assert.equal(moved.queue.items[0].userId, 'bob', '置顶后 bob 应排在第一位');

        // 开启自动接力：bob（有Cookie）应被自动启动并移出队列；alice（已清空Cookie）应标记 failed 不阻塞队列！
        const toggledOn = await fetch(`${base}/api/queue/toggle`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
            body: JSON.stringify({ enabled: true }),
        }).then((r) => r.json());
        assert.equal(toggledOn.queue.enabled, true);
        assert.equal(dispatchedRecords.length, 1, '开启自动接力后应自动启动 bob 的已确认课程');
        assert.equal(dispatchedRecords[0].userId, 'bob');
        assert.equal(dispatchedRecords[0].courseName, '戏剧鉴赏');
        assert.equal(toggledOn.queue.items.find((x) => x.userId === 'alice')?.status, 'failed', '无 Cookie 账号应标记失败且不阻塞后续账号');
        await fetch(`${base}/api/admin/users/stop`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
            body: JSON.stringify({ id: 'bob' }),
        });

        // 6.9) 校验多通道手机推送通知（含 60s 冷却去重、PushPlus 业务码校验与权限隔离）
        assert.equal(maskNotifyTarget(''), '未配置');
        assert.match(maskNotifyTarget('1234567890abcdef'), /^1234\*\*\*\*cdef$/);
        const n1 = await sendNotification(
            { enabled: true, provider: 'pushplus', target: 'valid-secret-token-8888', events: { pausedOrError: true } },
            { event: 'pausedOrError', userId: 'bob', dedupTag: 'test-dup', title: '异常', message: '测试1' },
            { fetchImpl: mockNotifyFetch, cooldownMs: 60000 },
        );
        assert.equal(n1.sent, true);
        const n2 = await sendNotification(
            { enabled: true, provider: 'pushplus', target: 'valid-secret-token-8888', events: { pausedOrError: true } },
            { event: 'pausedOrError', userId: 'bob', dedupTag: 'test-dup', title: '异常', message: '测试2' },
            { fetchImpl: mockNotifyFetch, cooldownMs: 60000 },
        );
        assert.equal(n2.sent, false);
        assert.equal(n2.skipped, 'cooldown', '相同异常事件 60 秒内应自动防刷屏去重');
        await assert.rejects(
            () => sendNotification(
                { enabled: true, provider: 'pushplus', target: 'bad-token' },
                { event: 'courseCompleted', title: '完成', message: '测试' },
                { fetchImpl: mockNotifyFetch, force: true },
            ),
            /PushPlus 返回错误/,
        );
        await assert.rejects(
            () => sendNotification(
                { enabled: true, provider: 'serverchan', target: 'SCT_INVALID' },
                { event: 'courseCompleted', title: '完成', message: '测试' },
                {
                    fetchImpl: async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ code: 40001, message: 'bad sendkey' }) }),
                    force: true,
                },
            ),
            /Server酱返回错误/,
        );

        // 管理员保存通知配置，确认不泄露明文 target，且测试推送成功、普通用户 403
        await fetch(`${base}/api/config`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
            body: JSON.stringify({
                autoResumeOnBoot: true,
                tokenPricePerMillionUsd: 0.05,
                notify: {
                    enabled: true,
                    provider: 'feishu',
                    target: 'https://open.feishu.cn/open-apis/bot/v2/hook/secret-hook-9999',
                    panelUrl: 'http://127.0.0.1:8765',
                },
            }),
        });
        const cfgAfterNotifyText = await fetch(`${base}/api/config`, { headers: { Cookie: adminCookie } }).then((r) => r.text());
        assert.equal(cfgAfterNotifyText.includes('secret-hook-9999'), false, 'API 配置视图绝不能泄露明文通知 Token/Webhook');
        const notifyTestAdmin = await fetch(`${base}/api/admin/notify/test`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
            body: JSON.stringify({}),
        }).then((r) => r.json());
        assert.equal(notifyTestAdmin.ok, true);
        assert.equal(notifyTestAdmin.sent, true);
        const notifyTestAlice = await fetch(`${base}/api/admin/notify/test`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: aliceCookie },
            body: JSON.stringify({}),
        });
        assert.equal(notifyTestAlice.status, 403, '普通用户不能调用管理员推送测试接口');

        // 6.10) 校验服务器健康监控接口与权限
        const sysAdmin = await fetch(`${base}/api/admin/system`, { headers: { Cookie: adminCookie } }).then((r) => r.json());
        assert.ok(sysAdmin.cpuCount >= 1 && sysAdmin.mem?.totalMb > 0, '服务器健康监控应返回真实 CPU 与内存指标');
        assert.equal(sysAdmin.activeSessions, 0);
        const sysAlice = await fetch(`${base}/api/admin/system`, { headers: { Cookie: aliceCookie } });
        assert.equal(sysAlice.status, 403, '普通用户不能访问服务器健康监控接口');

        // 6.11) 校验测验战绩账单、Token 费用估算、视频弹题/考试辅助 null 分数防污染与账号隔离
        await fetch(`${base}/api/admin/ledger/clear`, { method: 'POST', headers: { Cookie: adminCookie } });
        appendQuizLedgerRecord({ userId: 'alice', courseName: '美学', chapterTitle: '1.1', kind: 'chapter', questionCount: 5, score: 100, usedVision: true, promptTokens: 1500, completionTokens: 500, totalTokens: 2000 });
        appendQuizLedgerRecord({ userId: 'alice', courseName: '美学', chapterTitle: '1.2', kind: 'chapter', questionCount: 5, score: 80, usedVision: false, promptTokens: 800, completionTokens: 200, totalTokens: 1000 });
        appendQuizLedgerRecord({ userId: 'alice', courseName: '美学', chapterTitle: '1.2', kind: 'video', questionCount: 1, score: null, gradeText: '视频弹题', usedVision: false, promptTokens: 300, completionTokens: 100, totalTokens: 400 });
        appendQuizLedgerRecord({ userId: 'alice', courseName: '期末考试', chapterTitle: '在线考试', kind: 'exam', questionCount: 12, score: null, gradeText: '考试辅助 (1/1)', usedVision: true, promptTokens: 1200, completionTokens: 400, totalTokens: 1600 });
        appendQuizLedgerRecord({ userId: 'bob', courseName: '戏剧鉴赏', chapterTitle: '2.1', kind: 'chapter', questionCount: 4, score: 100, usedVision: true, promptTokens: 2400, completionTokens: 600, totalTokens: 3000 });

        const aliceLedger = await fetch(`${base}/api/ledger?userId=bob`, { headers: { Cookie: aliceCookie } }).then((r) => r.json());
        assert.equal(aliceLedger.records.length, 4, '普通用户即使传 ?userId=bob 也只能看到自己的账单');
        const aliceVidRec = aliceLedger.records.find((r) => r.kind === 'video');
        const aliceExamRec = aliceLedger.records.find((r) => r.kind === 'exam');
        assert.equal(aliceVidRec?.score, null, '视频弹题绝不能将 score:null 误存为 0 分');
        assert.equal(aliceExamRec?.kind, 'exam', '考试辅助账单应正确保存为 kind=exam');
        assert.equal(aliceExamRec?.score, null, '考试辅助账单 score 应为 null');
        assert.equal(aliceLedger.summary.examQuizzes, 1, '账单统计应正确计数 examQuizzes');
        assert.equal(aliceLedger.summary.avgScore, 90, '视频弹题与考试辅助均不能拉低章节测验均分');
        assert.equal(aliceLedger.summary.perfectRate, 50, '视频弹题与考试辅助均不能拉低章节测验满分率');
        assert.equal(aliceLedger.summary.totalTokens, 5000);

        const adminLedger = await fetch(`${base}/api/ledger`, { headers: { Cookie: adminCookie } }).then((r) => r.json());
        assert.equal(adminLedger.records.length, 5);
        assert.equal(adminLedger.summary.totalTokens, 8000);
        assert.equal(adminLedger.summary.examQuizzes, 1);
        assert.equal(adminLedger.summary.scoredCount, 3, '仅章节测验计入有分次数');
        assert.equal(adminLedger.byUser.length, 2);
        assert.ok(adminLedger.summary.estimatedCny > 0, '应按单价自动估算人民币费用');
        const aliceClearRes = await fetch(`${base}/api/admin/ledger/clear`, { method: 'POST', headers: { Cookie: aliceCookie } });
        assert.equal(aliceClearRes.status, 403, '普通用户绝不能清空账单');
        await fetch(`${base}/api/admin/ledger/clear`, { method: 'POST', headers: { Cookie: adminCookie } });

        // 6.12) 校验多账号只读课程体检与考试倒计时缓存隔离
        const scanStart = await fetch(`${base}/api/overview/scan`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
            body: JSON.stringify({ scope: 'all', maxCourses: 5 }),
        }).then((r) => r.json());
        assert.equal(scanStart.ok, true);
        let ovAdmin = null;
        for (let i = 0; i < 20; i++) {
            await new Promise((r) => setTimeout(r, 80));
            ovAdmin = await fetch(`${base}/api/overview`, { headers: { Cookie: adminCookie } }).then((r) => r.json());
            if (!ovAdmin.scanning?.busy) break;
        }
        assert.equal(ovAdmin.scanning.busy, false, '只读课程体检应在后台正常结束');
        assert.equal(ovAdmin.users?.bob?.courses?.[0]?.examCondition, '完成80%任务点可参加考试');
        assert.equal(ovAdmin.users?.bob?.courses?.[0]?.examDeadline, '剩余588小时10分钟');

        const ovAlice = await fetch(`${base}/api/overview`, { headers: { Cookie: aliceCookie } }).then((r) => r.json());
        assert.ok(ovAlice.users?.alice, '普通用户应看到自己的体检视图');
        assert.equal(ovAlice.users?.bob, undefined, '普通用户绝不能看到其他账号的课程体检缓存');

        // 6.13) 校验服务重启自动恢复（12h 有效期内自动恢复，超时项自动忽略）
        const bootResumed = [];
        const bootCfg = {
            ...mockConfig,
            server: {
                ...mockConfig.server,
                autoResumeOnBoot: true,
                autoQueueEnabled: false,
                lastActiveSessions: [
                    { userId: 'bob', courseName: '戏剧鉴赏', courseUrl: 'https://mooc1.chaoxing.com/course/202', savedAt: new Date(Date.now() - 60000).toISOString() },
                    { userId: 'alice', courseName: '过期课程', courseUrl: 'https://mooc1.chaoxing.com/course/999', savedAt: new Date(Date.now() - 20 * 3600 * 1000).toISOString() },
                ],
            },
        };
        const bootHandle = await startWebServer(bootCfg, {
            host: '127.0.0.1',
            port: 0,
            bootDelayMs: 40,
            sessionStarter: async (rt, payload) => {
                bootResumed.push({ userId: rt.userId, courseName: payload.courseName });
                rt.activeCourseName = payload.courseName;
                rt.activeCourseUrl = payload.courseUrl || payload.studyUrl || '';
                rt.activeRunner = { stop: async () => {} };
                return { started: true };
            },
        });
        try {
            await new Promise((r) => setTimeout(r, 250));
            assert.equal(bootResumed.length, 1, '开机自动恢复应仅恢复 12 小时内有效的运行中会话');
            assert.equal(bootResumed[0].userId, 'bob');
            assert.equal(bootResumed[0].courseName, '戏剧鉴赏');
        } finally {
            await bootHandle.close();
        }

        // 7) 重置密码立即踢下线 + 删除用户清理目录并立即失效
        await fetch(`${base}/api/admin/users/reset-password`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
            body: JSON.stringify({ id: 'bob', password: 'BobNewPass999' }),
        });
        const bobOldSession = await fetch(`${base}/api/state`, { headers: { Cookie: bobCookie } });
        assert.equal(bobOldSession.status, 401, '重置密码后旧会话 Cookie 必须立即失效');

        await fetch(`${base}/api/admin/users`, {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
            body: JSON.stringify({ id: 'alice' }),
        });
        const aliceDeletedSession = await fetch(`${base}/api/state`, { headers: { Cookie: aliceCookie } });
        assert.equal(aliceDeletedSession.status, 401, '删除用户后原会话 Cookie 必须立即返回 401');
        assert.equal(existsSync(join(cliRoot, 'data', 'users', 'alice')), false, '删除用户后隔离目录应清理');

        await fetch(`${base}/api/admin/users`, {
            method: 'DELETE',
            headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
            body: JSON.stringify({ id: 'bob' }),
        });

        // 8) 校验移动端单页 HTML（含考试核对卡片、无误导截图交卷文案）与 SSE 实时状态流
        const html = await fetch(`${base}/`).then((r) => r.text());
        assert.match(html, /多用户远程控制台/);
        assert.match(html, /长按保存上方二维码图片/);
        assert.match(html, /服务器实时健康监控/);
        assert.match(html, /课程体检/);
        assert.match(html, /战绩账单/);
        assert.match(html, /手机推送通知/);
        assert.match(html, /考试核对卡片/);
        assert.equal(html.includes('交卷需你在「页面截图」中手动完成'), false, '不应保留误导性的“页面截图手动交卷”文案');

        // 校验考试辅助模式非学习通域名仍被 SSRF 防护拦截
        const badExamUrl = await fetch(`${base}/api/session/start`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
            body: JSON.stringify({ mode: 'exam', examUrl: 'https://evil.example.com/exam' }),
        });
        assert.equal(badExamUrl.status, 400, '考试辅助模式非学习通域名必须被拦截');

        const sseAc = new AbortController();
        const sseRes = await fetch(`${base}/api/events`, {
            headers: { Cookie: adminCookie },
            signal: sseAc.signal,
        });
        assert.equal(sseRes.status, 200);
        const reader = sseRes.body.getReader();
        const { value } = await reader.read();
        const firstChunk = new TextDecoder().decode(value);
        sseAc.abort();
        assert.match(firstChunk, /^data:\s*\{.*"user":\{"id":"admin"/);

        console.log('  [OK] 多用户控制台鉴权、隔离、推送通知、服务器健康监控、测验账单、只读课程体检、开机自动恢复与 SSE 全通过');
    } finally {
        await handle.close();
        removeUserDataDir('alice');
        removeUserDataDir('bob');
        if (!adminDirHadFiles) removeUserDataDir('admin');
        if (backupExists) {
            writeFileSync(cfgPath, backupRaw, 'utf8');
        }
        if (ledgerBackupExists) {
            writeFileSync(ledgerPath, ledgerBackupRaw, 'utf8');
        } else if (existsSync(ledgerPath)) {
            unlinkSync(ledgerPath);
        }
        if (overviewBackupExists) {
            writeFileSync(overviewPath, overviewBackupRaw, 'utf8');
        } else if (existsSync(overviewPath)) {
            unlinkSync(overviewPath);
        }
    }
}

async function testLiveReplayCompletionE2E() {
    console.log('[TEST 5.10] 端到端测试：直播回放自动关联、损坏分片 DEMUXER_ERROR 跳过恢复、1x前台播放与达标切节...');
    let relationCalled = false;
    let saveTimeHits = 0;
    let livePercent = 0;
    let livePassed = false;
    let secondChapterPlayed = false;
    let liveServerPort = 0;
    let syncedWatchMoment = -1;

    // 模拟跨源云视直播回放服务（独立端口，模拟 zhibo.chaoxing.com + 跨源 iframe live-rk.chaoxing.com）
    const liveServer = createServer((req, res) => {
        const url = new URL(req.url, 'http://127.0.0.1');
        if (url.pathname === '/apis/live/put/watchMoment') {
            syncedWatchMoment = Number(url.searchParams.get('watchMoment') || -1);
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end('{"status":true}');
            return;
        }
        if (url.pathname === '/saveTimePc') {
            saveTimeHits++;
            if (saveTimeHits >= 1) {
                livePercent = 92;
                livePassed = true;
            }
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end('{"status":true}');
            return;
        }
        if (url.pathname === '/a/room1') {
            const startMoment = Number(url.searchParams.get('watchMoment') || 0);
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(`<!doctype html><html><body class="playback">
                <video id="RKLBVideo_localVideo_html5_api" src="mock-live.m3u8" width="400" height="225"></video>
                <script>
                    const v = document.getElementById('RKLBVideo_localVideo_html5_api');
                    const startSec = ${JSON.stringify(startMoment)};
                    // 模拟真实 31:20 (1879.9s) 损坏 HLS 分片：在 1875..1890 区间触发 DEMUXER_ERROR_COULD_NOT_PARSE 停播！
                    const isCorruptPos = startSec >= 1875 && startSec <= 1890;
                    let paused = true;
                    let rate = 2.0;
                    let cur = startSec;
                    let errObj = isCorruptPos ? { code: 4, message: 'PipelineStatus::DEMUXER_ERROR_COULD_NOT_PARSE' } : null;
                    Object.defineProperty(v, 'paused', { get: () => paused });
                    Object.defineProperty(v, 'ended', { get: () => false });
                    Object.defineProperty(v, 'readyState', { get: () => 4 });
                    Object.defineProperty(v, 'duration', { get: () => 2737 });
                    Object.defineProperty(v, 'error', { get: () => errObj });
                    Object.defineProperty(v, 'currentTime', { get: () => cur, set: (val) => { cur = Number(val); } });
                    Object.defineProperty(v, 'playbackRate', { get: () => rate, set: (val) => { rate = Number(val); } });
                    v.play = function () {
                        if (errObj) return Promise.reject(new Error('media error'));
                        paused = false;
                        window.parent.postMessage({ event: 'video_play' }, '*');
                        setInterval(() => {
                            if (!paused) {
                                cur += 1;
                                window.parent.postMessage({ event: 'playbackTimeUpdate', time: cur, duration: 2737 }, '*');
                            }
                        }, 500);
                        return Promise.resolve();
                    };
                    v.pause = function () { paused = true; };
                </script>
            </body></html>`);
            return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html><html><head><title>超星-直播课堂</title></head><body>
            <iframe id="middleFrame" width="600" height="400"></iframe>
            <script>
                window.playing = false;
                window.recordingSaveTimePc = false;
                window.localStoreKey = 'mockLiveKey1';
                window.duration = 2737;
                window.handleWatchMoment = function (sec) {
                    fetch('/apis/live/put/watchMoment?watchMoment=' + encodeURIComponent(sec)).catch(() => {});
                };
                let startMoment = 1879.9;
                try {
                    const saved = localStorage.getItem(window.localStoreKey);
                    if (saved) startMoment = Number(JSON.parse(saved).watchMomentValue || 0);
                } catch {}
                window.watchMomentValue = startMoment;
                document.getElementById('middleFrame').setAttribute('src', 'http://localhost:${liveServerPort}/a/room1?watchMoment=' + startMoment);
                window.addEventListener('message', (e) => {
                    if (e.data && e.data.event === 'video_play') {
                        window.playing = true;
                        window.recordingSaveTimePc = true;
                        fetch('/saveTimePc?isStart=1').catch(() => {});
                    } else if (e.data && e.data.event === 'playbackTimeUpdate') {
                        window.watchMomentValue = e.data.time;
                    }
                });
            </script>
        </body></html>`);
    });
    await new Promise((r) => liveServer.listen(0, '127.0.0.1', r));
    liveServerPort = liveServer.address().port;

    // 模拟学习通主站（mooc1）
    const moocServer = createServer((req, res) => {
        const url = new URL(req.url, 'http://127.0.0.1');
        if (url.pathname === '/ananas/live/liveinfo') {
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end(JSON.stringify({
                status: true,
                msg: '获取成功',
                u: 'MOCKU',
                temp: {
                    data: {
                        title: '26春形势与政策第二讲-1',
                        liveStatus: 4,
                        ifReview: 0,
                        duration: 1200,
                        percentValue: livePercent,
                        timeLongValue: livePassed ? 19 : 0,
                    },
                },
            }));
            return;
        }
        if (url.pathname === '/mooc-ans/live/relation') {
            relationCalled = true;
            res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
            res.end('{"status":true,"msg":"ok"}');
            return;
        }
        if (url.pathname === '/ananas/modules/live/index.html') {
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(`<!doctype html><html><body>
                <a class="liveHref" href="javascript:void(0);"><em class="liveStatus">可回放</em></a>
                <script>window.ServerHosts = { ZHIBO_HOST: 'http://127.0.0.1:${liveServerPort}' };</script>
            </body></html>`);
            return;
        }
        if (url.pathname === '/mooc-ans/knowledge/cards') {
            const kid = url.searchParams.get('knowledgeid') || '1001';
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            if (kid === '1001') {
                const mArgObj = {
                    attachments: [{
                        type: 'live',
                        job: !livePassed,
                        isPassed: livePassed,
                        jobid: 'live-4000290191748918',
                        aid: 99,
                        property: {
                            title: '26春形势与政策第二讲-1',
                            liveId: 4000290191748918,
                            vdoid: 'vdoid123',
                            doublespeed: 1,
                            fastforward: 'true',
                            liveStatus: '直播回看',
                        },
                    }],
                    defaults: { userid: '8888', clazzId: '101', courseid: '202', knowledgeid: '1001' },
                };
                res.end(`<!doctype html><html><body>
                    <div class="ans-attach-ct ${livePassed ? 'ans-job-finished' : ''}">
                        <iframe src="/ananas/modules/live/index.html" data='${JSON.stringify(mArgObj.attachments[0].property)}'></iframe>
                    </div>
                    <script>window.mArg = ${JSON.stringify(mArgObj)};</script>
                </body></html>`);
                return;
            }
            res.end(`<!doctype html><html><body>
                <div class="ans-attach-ct">
                    <video id="video_html5_api" src="sec2.mp4" width="320" height="180"></video>
                </div>
                <script>
                    const v = document.getElementById('video_html5_api');
                    Object.defineProperty(v, 'readyState', { get: () => 4 });
                    Object.defineProperty(v, 'duration', { get: () => 300 });
                    v.play = function () {
                        fetch('/api/mock-sec2-played').catch(() => {});
                        return Promise.resolve();
                    };
                </script>
            </body></html>`);
            return;
        }
        if (url.pathname === '/api/mock-sec2-played') {
            secondChapterPlayed = true;
            res.writeHead(200);
            res.end('ok');
            return;
        }
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(`<!doctype html><html><body>
            <div class="prev_title" id="stepTitle" title="第二讲-1">第二讲-1</div>
            <div id="coursetree">
                <ul><li>
                    <div class="posCatalog_select posCatalog_active" id="cur1001"><span class="posCatalog_name" title="6.1 第二讲-1">6.1 第二讲-1</span></div>
                    <div class="posCatalog_select" id="cur1002"><span class="posCatalog_name" title="6.2 下一节视频">6.2 下一节视频</span></div>
                </li></ul>
            </div>
            <iframe id="cardsFrame" src="/mooc-ans/knowledge/cards?knowledgeid=1001&num=0" width="800" height="500"></iframe>
            <button id="prevNextFocusNext" onclick="goNext()">下一节</button>
            <script>
                function goNext() {
                    document.getElementById('cur1001').classList.remove('posCatalog_active');
                    document.getElementById('cur1002').classList.add('posCatalog_active');
                    document.getElementById('stepTitle').title = '视频';
                    document.getElementById('stepTitle').textContent = '视频';
                    document.getElementById('cardsFrame').setAttribute('src', '/mooc-ans/knowledge/cards?knowledgeid=1002&num=0');
                }
            </script>
        </body></html>`);
    });
    await new Promise((r) => moocServer.listen(0, '127.0.0.1', r));
    const moocPort = moocServer.address().port;
    const tempDir = mkdtempSync(join(tmpdir(), 'xxt-live-e2e-'));

    const logs = [];
    let sawLiveTelemetry = false;
    let liveRateEnforced = false;
    let stayedForegroundDuringLive = true;

    const runner = new CourseSessionRunner({
        dataDir: tempDir,
        courseName: '形势与政策',
        allowLocalStudyUrl: true,
        livePollIntervalMs: 1200,
        config: {
            mode: 'full',
            playbackRate: 2.0,
            fullModePlaybackRate: 2.0,
            autoAdvanceNoVideo: false,
            autoCompleteDocAudio: true,
            browserPath: '',
            deepseek: { apiKey: '', model: 'deepseek-v4.1-flash', autoSubmit: false, confirmSubjective: true },
        },
        onLog: (_lvl, msg) => logs.push(msg),
        onTelemetry: (tel) => {
            if (String(tel?.stepTitle || '').includes('直播回放') && tel?.state === 'playing') {
                sawLiveTelemetry = true;
                if (Number(tel?.video?.playbackRate) === 1) liveRateEnforced = true;
                if (runner.browser?.inLowCpuBgMode) stayedForegroundDuringLive = false;
            }
        },
    });

    try {
        await runner.startWithStudyUrl(`http://127.0.0.1:${moocPort}/mycourse/studentstudy?chapterId=1001`);
        for (let i = 0; i < 65; i++) {
            await new Promise((r) => setTimeout(r, 500));
            if (secondChapterPlayed) break;
        }
        assert.equal(relationCalled, true, '进入直播回放前应上报 /mooc-ans/live/relation');
        assert.ok(syncedWatchMoment >= 1900, `遇损坏分片报错应自动跳过并同步断点至 >=1900s（实际 ${syncedWatchMoment}）`);
        assert.ok(logs.some((l) => l.includes('跳过损坏分片')), '日志应明确记录跳过损坏分片并重载恢复');
        assert.ok(saveTimeHits >= 1, '跳过损坏分片恢复后应触发 zhibo /saveTimePc 计时打点');
        assert.equal(sawLiveTelemetry, true, '直播回放播放期间应向控制台推送实时播放遥测');
        assert.equal(liveRateEnforced, true, '直播回放期间必须强制锁定 1x 实时播放以确保计满 90%');
        assert.equal(stayedForegroundDuringLive, true, '直播回放期间禁止切入后台空页以防 isCanSwitchwindow 触发暂停');
        assert.equal(secondChapterPlayed, true, '直播回放进度达标(92%)后应自动返回课程页并进入下一节播放视频');
        assert.ok(logs.some((l) => l.includes('观看进度已达标')), '日志应明确记录直播回放达标返回');
        console.log('  [OK] 直播回放自动关联、损坏分片 DEMUXER_ERROR 跳过恢复、1x前台播放与达标切节全链路通过');
    } finally {
        await runner.stop();
        moocServer.close();
        liveServer.close();
        try { rmSync(tempDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
}

async function testExamAssistE2E() {
    console.log('[TEST 14] 考试辅助全链路重构验证：新标签页追焦 + 草稿跳过 + 3路共识分级/视觉/账单 + 单题容错 + 无刷新翻页 + 绝不覆写人工改动 + 突破50题大卷 + 绝不自动交卷...');

    // 14.1 requestDeepSeekReview 单测（向后兼容保留）
    const reviewQuestions = [
        { id: 1, type: '单选题', question: '1+1=?', options: [{ letter: 'A', text: '1' }, { letter: 'B', text: '2' }] },
        { id: 2, type: '多选题', question: '选出全部偶数', options: [{ letter: 'A', text: '2' }, { letter: 'B', text: '3' }, { letter: 'C', text: '4' }] },
    ];
    const firstAnswers = [{ id: 1, letters: ['A'] }, { id: 2, letters: ['A'] }];
    const mockChatResponse = (body) => ({
        ok: true,
        status: 200,
        json: async () => ({
            model: 'mock-review',
            choices: [{ finish_reason: 'stop', message: { content: JSON.stringify(body) } }],
            usage: { total_tokens: 12 },
        }),
    });
    const reviewed = await requestDeepSeekReview(reviewQuestions, firstAnswers, { apiKey: 'sk-test' }, {
        fetchImpl: async () => mockChatResponse({
            answers: [{ id: 1, letters: ['B'] }, { id: 2, letters: ['A', 'C'] }],
            disagreements: [{ id: 2, reason: '漏选 C' }],
        }),
    });
    assert.deepEqual(reviewed.answers, [{ id: 1, letters: ['B'] }, { id: 2, letters: ['A', 'C'] }]);
    assert.deepEqual(reviewed.disagreements, [{ id: 2, reason: '漏选 C' }]);
    assert.equal(reviewed.model, 'mock-review');

    let emptyCalls = 0;
    await assert.rejects(
        () => requestDeepSeekReview(reviewQuestions, firstAnswers, { apiKey: 'sk-test' }, {
            fetchImpl: async () => {
                emptyCalls++;
                return mockChatResponse({ answers: [] });
            },
        }),
        /复审答案格式无效/,
    );
    assert.equal(emptyCalls, 2, '全部题目答案无效时整份复审应重试一次');

    const waitFor = async (predicate, label, timeoutMs = 25000) => {
        const startedAt = Date.now();
        while (Date.now() - startedAt < timeoutMs) {
            if (predicate()) return true;
            await new Promise((r) => setTimeout(r, 200));
        }
        throw new Error(`等待超时：${label}（已等待 ${timeoutMs}ms）`);
    };

    // 14.2 无 API Key 时：日志拦截、页面不勾选任何选项、核对报告标异常、绝不点击交卷按钮
    let submitHit = false;
    const server = createServer((req, res) => {
        const url = new URL(req.url, 'http://127.0.0.1');
        if (url.pathname === '/api/submit-hit') {
            submitHit = true;
            res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
            res.end('ok');
            return;
        }
        if (url.pathname === '/exam/test/exam1') {
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(`<!doctype html><html><body>
                <div class="TiMu questionLi" data-qid="1">
                    <div class="Zy_TItle">1 【单选题】 地球围绕什么公转？</div>
                    <label><input type="radio" name="q1"><span>A</span> 月球</label>
                    <label><input type="radio" name="q1"><span>B</span> 太阳</label>
                </div>
                <div class="TiMu questionLi" data-qid="2">
                    <div class="Zy_TItle">2 【多选题】 以下属于偶数的有？</div>
                    <label><input type="checkbox" name="q2"><span>A</span> 2</label>
                    <label><input type="checkbox" name="q2"><span>B</span> 3</label>
                    <label><input type="checkbox" name="q2"><span>C</span> 4</label>
                </div>
                <button id="submitBtn" onclick="fetch('/api/submit-hit')">交卷</button>
            </body></html>`);
            return;
        }
        if (url.pathname === '/portal') {
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(`<!doctype html><html><head><title>课程首页</title></head><body>
                <h1>我的课程首页</h1>
                <a id="enterExamLink" href="/exam/test/full-exam" target="_blank">进入考试</a>
            </body></html>`);
            return;
        }
        if (url.pathname === '/mock-diagram.png') {
            res.writeHead(200, { 'Content-Type': 'image/png' });
            res.end(Buffer.from(TINY_PNG_BASE64, 'base64'));
            return;
        }
        if (url.pathname === '/exam/test/full-exam') {
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(`<!doctype html><html><head><title>期末综合考试</title></head><body style="margin:24px;font-family:sans-serif">
                <div id="examRoot">
                    <div id="page1">
                        <!-- Q1: 已有草稿单选（应跳过保护，绝不覆写、不消耗 Token） -->
                        <div class="TiMu questionLi" data-qid="e1" style="padding:14px;border:1px solid #ccc;margin-bottom:12px">
                            <div class="Zy_TItle">1 【单选题】 已有草稿单选题_DRAFT_Q1？</div>
                            <label><input type="radio" name="e1" value="A" checked><span>A</span> 保留原草稿A</label>
                            <label><input type="radio" name="e1" value="B"><span>B</span> 其他选项B</label>
                        </div>
                        <!-- Q2: 已有草稿填空（应跳过保护） -->
                        <div class="TiMu questionLi" data-qid="e2" style="padding:14px;border:1px solid #ccc;margin-bottom:12px">
                            <div class="Zy_TItle">2 【填空题】 已有草稿填空题_DRAFT_Q2：____。</div>
                            <input type="text" id="draftBlank" value="原有草稿答案" style="width:200px;height:26px" />
                        </div>
                        <!-- Q3: 空白单选 + 真实配图（3:0 全一致，且触发视觉截图绑定 _activeQuizQuestions） -->
                        <div class="TiMu questionLi" data-qid="e3" style="padding:14px;border:1px solid #ccc;margin-bottom:12px">
                            <div class="Zy_TItle">3 【单选题】 看图识题_IMG_Q3：太阳系中心恒星是？</div>
                            <img src="/mock-diagram.png" width="120" height="80" style="display:block;border:2px solid #1e293b;background:#38bdf8" />
                            <label><input type="radio" name="e3" value="A"><span>A</span> 月球</label>
                            <label><input type="radio" name="e3" value="B"><span>B</span> 太阳</label>
                        </div>
                        <!-- Q4: 空白单选（2:1 多数决，后续用于验证人工修改绝不被覆写！） -->
                        <div class="TiMu questionLi" data-qid="e4" style="padding:14px;border:1px solid #ccc;margin-bottom:12px">
                            <div class="Zy_TItle">4 【单选题】 多数决题_MAJ_Q4：下列哪项属于可再生能源？</div>
                            <label><input type="radio" name="e4" value="A"><span>A</span> 煤炭</label>
                            <label><input type="radio" name="e4" value="B"><span>B</span> 太阳能</label>
                            <label><input type="radio" name="e4" value="C"><span>C</span> 石油</label>
                        </div>
                        <!-- Q5: 空白单选（1:1:1 平票深度仲裁） -->
                        <div class="TiMu questionLi" data-qid="e5" style="padding:14px;border:1px solid #ccc;margin-bottom:12px">
                            <div class="Zy_TItle">5 【单选题】 平票仲裁题_TIE_Q5：与神圣相对立的概念是？</div>
                            <label><input type="radio" name="e5" value="A"><span>A</span> 宗教</label>
                            <label><input type="radio" name="e5" value="B"><span>B</span> 仪式</label>
                            <label><input type="radio" name="e5" value="C"><span>C</span> 世俗</label>
                        </div>
                        <!-- Q6: 单题容错测试（AI 故意返回非法选项 Z 或填写失败 -> 跳过标异常，不中断 Q7/Q8） -->
                        <div class="TiMu questionLi" data-qid="e6" style="padding:14px;border:1px solid #ccc;margin-bottom:12px">
                            <div class="Zy_TItle">6 【单选题】 单题容错异常题_ERR_Q6：测试异常跳过？</div>
                            <div class="brokenOpt" onclick="/* intentionally no-op */"><span>A</span> 损坏不可选A</div>
                            <div class="brokenOpt" onclick="/* intentionally no-op */"><span>B</span> 损坏不可选B</div>
                        </div>
                        <!-- Q7: 第2批空白多选 -->
                        <div class="TiMu questionLi" data-qid="e7" style="padding:14px;border:1px solid #ccc;margin-bottom:12px">
                            <div class="Zy_TItle">7 【多选题】 第二批多选题_B2_Q7：选出全部偶数</div>
                            <label><input type="checkbox" name="e7" value="A"><span>A</span> 2</label>
                            <label><input type="checkbox" name="e7" value="B"><span>B</span> 3</label>
                            <label><input type="checkbox" name="e7" value="C"><span>C</span> 4</label>
                        </div>
                        <!-- Q8: 第2批空白主观题（含 UEditor 空占位 <p><br/></p>，绝不能误判为草稿！） -->
                        <div class="TiMu questionLi" data-qid="e8" style="padding:14px;border:1px solid #ccc;margin-bottom:12px">
                            <div class="Zy_TItle">8 【简答题】 第二批主观题_SUBJ_Q8：简述实践是检验真理的唯一标准。</div>
                            <textarea id="ta_e8" style="display:none">&lt;p&gt;&lt;br/&gt;&lt;/p&gt;</textarea>
                            <div class="edui-editor"><iframe id="ueditor_e8" width="400" height="80"></iframe></div>
                        </div>
                    </div>
                    <div id="page2" style="display:none"></div>
                    <button id="nextPageBtn" onclick="window.__pageNextClicks = (window.__pageNextClicks || 0) + 1; showPage2();">下一页</button>
                    <button id="prevPageBtn" onclick="showPage1();">上一页</button>
                    <button id="submitBtn" onclick="fetch('/api/submit-hit')">交卷</button>
                </div>
                <script>
                    window.__pageNextClicks = 0;
                    const uef = document.getElementById('ueditor_e8');
                    uef.addEventListener('load', () => {
                        if (uef.contentDocument?.body) uef.contentDocument.body.contentEditable = 'true';
                    });
                    if (uef.contentDocument?.body) uef.contentDocument.body.contentEditable = 'true';
                    window.__initialDomCount = document.querySelectorAll('*').length;
                    function showPage2() {
                        document.getElementById('page1').style.display = 'none';
                        const p2 = document.getElementById('page2');
                        p2.style.display = 'block';
                        if (!p2.innerHTML.trim()) {
                            p2.innerHTML = \`
                                <div class="TiMu questionLi" data-qid="e9" style="padding:14px;border:1px solid #ccc;margin-bottom:12px">
                                    <div class="Zy_TItle">9 【单选题】 翻页新题_P2_Q9：水的化学式是？</div>
                                    <label><input type="radio" name="e9" value="A"><span>A</span> H2O</label>
                                    <label><input type="radio" name="e9" value="B"><span>B</span> CO2</label>
                                </div>
                                <div class="TiMu questionLi" data-qid="e10" style="padding:14px;border:1px solid #ccc;margin-bottom:12px">
                                    <div class="Zy_TItle">10 【判断题】 翻页新题_P2_Q10：地球是圆球体。</div>
                                    <label><input type="radio" name="e10" value="A"><span>A</span> 对</label>
                                    <label><input type="radio" name="e10" value="B"><span>B</span> 错</label>
                                </div>
                            \`;
                        }
                    }
                    function showPage1() {
                        document.getElementById('page2').style.display = 'none';
                        document.getElementById('page1').style.display = 'block';
                    }
                </script>
            </body></html>`);
            return;
        }
        if (url.pathname === '/exam/test/large-exam') {
            // 55 道空白题大卷（突破 50 题硬截断上限）
            const cards = [];
            for (let i = 1; i <= 55; i++) {
                cards.push(`
                    <div class="TiMu questionLi" data-qid="L${i}">
                        <div class="Zy_TItle">${i} 【单选题】 大卷测试第 ${i} 题</div>
                        <label><input type="radio" name="lq${i}" value="A"><span>A</span> 选项A</label>
                        <label><input type="radio" name="lq${i}" value="B"><span>B</span> 选项B</label>
                    </div>
                `);
            }
            res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
            res.end(`<!doctype html><html><head><title>55题大卷测试</title></head><body>${cards.join('')}<button id="submitBtn" onclick="fetch('/api/submit-hit')">交卷</button></body></html>`);
            return;
        }
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('not found');
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;
    const tempDir = mkdtempSync(join(tmpdir(), 'xxt-exam-e2e-'));
    const logs = [];
    let noKeyReport = null;
    const runner = new CourseSessionRunner({
        dataDir: tempDir,
        courseName: '考试辅助',
        allowLocalStudyUrl: true,
        headless: true,
        config: {
            mode: 'exam',
            playbackRate: 2.0,
            fullModePlaybackRate: 2.0,
            autoAdvanceNoVideo: false,
            autoCompleteDocAudio: true,
            browserPath: '',
            deepseek: { apiKey: '', model: 'deepseek-v4.1-flash', autoSubmit: false, confirmSubjective: true },
        },
        onLog: (_lvl, msg) => logs.push(msg),
        onExamReviewReport: (rep) => { noKeyReport = rep; },
    });

    try {
        await runner.startExamAssist(`http://127.0.0.1:${port}/exam/test/exam1`);
        assert.equal(runner.config.mode, 'exam');
        assert.equal(runner.getEffectivePlaybackRate(), runner.config.playbackRate);

        await waitFor(() => logs.some((l) => l.includes('检测到考试页面：自动填答，绝不自动交卷')), '考试页识别日志');
        await waitFor(() => logs.some((l) => l.includes('未配置 DeepSeek API Key')), '无 Key 拦截日志');
        await waitFor(() => Boolean(noKeyReport && noKeyReport.counts.error === 2), '无 Key 异常报告');

        const checkedCount = await runner.browser.pageCdp.evaluate('document.querySelectorAll("input:checked").length');
        assert.equal(checkedCount, 0, '无 API Key 时不得勾选任何选项');
        await new Promise((r) => setTimeout(r, 2500));
        assert.equal(submitHit, false, '考试辅助模式绝不能自动点击交卷');
    } finally {
        await runner.stop();
    }

    // 14.3 全链路 E2E：从门户页进场 -> 新标签页追焦 -> 草稿跳过 -> 分批(batchSize=4) + 视觉截图 + 3路共识/仲裁 -> 单题容错 -> 零DOM污染 -> 人工修改绝不覆写 -> 无刷新翻页仅补答新题 -> 绝不自动交卷
    const fullLogs = [];
    const fullLedgerRecords = [];
    let latestFullReport = null;
    const apiRequestsSeen = [];
    let sawVisionImageUrl = false;
    let sawArbitrationCall = false;

    const mockExamFetch = async (_url, init) => {
        const body = JSON.parse(init.body);
        const sys = body.messages[0].content;
        const usr = body.messages[1].content;
        const usrStr = typeof usr === 'string' ? usr : JSON.stringify(usr);
        apiRequestsSeen.push({ sys, usrStr, effort: body.reasoning_effort, temp: body.temperature });

        if (Array.isArray(usr) && usr.some((p) => p.type === 'image_url')) {
            sawVisionImageUrl = true;
        }
        assert.equal(usrStr.includes('DRAFT_Q1'), false, '已有草稿单选题 Q1 绝不能发给 DeepSeek（零 Token 消耗）');
        assert.equal(usrStr.includes('DRAFT_Q2'), false, '已有草稿填空题 Q2 绝不能发给 DeepSeek（零 Token 消耗）');

        if (sys.includes('终审专家')) {
            sawArbitrationCall = true;
            assert.equal(body.reasoning_effort, 'high', '平票仲裁必须使用 high 深度推理');
            // 解析平票题 id（在该批内为第 3 题）
            const matchId = usrStr.match(/"id":(\d+)[^}]*TIE_Q5/);
            const tieId = matchId ? Number(matchId[1]) : 3;
            return new Response(JSON.stringify({
                model: 'deepseek-v4.1-flash',
                usage: { prompt_tokens: 60, completion_tokens: 30, total_tokens: 90 },
                choices: [{
                    finish_reason: 'stop',
                    message: { content: JSON.stringify({ answers: [{ id: tieId, analysis: '神圣与世俗相对立，终审选C', letters: ['C'] }] }) },
                }],
            }), { status: 200 });
        }

        assert.equal(body.reasoning_effort, 'medium', '考试投票必须使用正常 medium 推理强度，绝不降为 low');
        const t = Number(body.temperature || 0.15);

        // 根据请求中题干关键字构造对应批次回答
        if (usrStr.includes('IMG_Q3')) {
            // 第 1 批：Q3(id=1, 3:0 B), Q4(id=2, 2:1 B vs C), Q5(id=3, 1:1:1 A/B/C), Q6(id=4, 损坏不可选 A)
            const q4Pick = t > 0.5 ? ['C'] : ['B'];
            const q5Pick = t < 0.2 ? ['A'] : (t < 0.4 ? ['B'] : ['C']);
            return new Response(JSON.stringify({
                model: 'deepseek-v4.1-flash',
                usage: { prompt_tokens: 200, completion_tokens: 80, total_tokens: 280 },
                choices: [{
                    finish_reason: 'stop',
                    message: {
                        content: JSON.stringify({
                            answers: [
                                { id: 1, analysis: '太阳是太阳系中心恒星', letters: ['B'] },
                                { id: 2, analysis: q4Pick[0] === 'B' ? '太阳能可再生' : '干扰候选', letters: q4Pick },
                                { id: 3, analysis: '候选推理' + q5Pick[0], letters: q5Pick },
                                { id: 4, analysis: '测试损坏元素', letters: ['A'] },
                            ],
                        }),
                    },
                }],
            }), { status: 200 });
        }
        if (usrStr.includes('B2_Q7')) {
            // 第 2 批：Q7(id=1, 多选 AC), Q8(id=2, 主观题)
            return new Response(JSON.stringify({
                model: 'deepseek-v4.1-flash',
                usage: { prompt_tokens: 150, completion_tokens: 90, total_tokens: 240 },
                choices: [{
                    finish_reason: 'stop',
                    message: {
                        content: JSON.stringify({
                            answers: [
                                { id: 1, analysis: '2和4为偶数', letters: ['A', 'C'] },
                                { id: 2, analysis: '马克思主义认识论核心观点', text: '实践具有直接现实性，能够把主观认识与客观实际联系起来加以检验。' },
                            ],
                        }),
                    },
                }],
            }), { status: 200 });
        }
        if (usrStr.includes('P2_Q9')) {
            // 第 2 屏（人工无刷新翻页后的新题）：Q9(id=1, A), Q10(id=2, A)
            return new Response(JSON.stringify({
                model: 'deepseek-v4.1-flash',
                usage: { prompt_tokens: 100, completion_tokens: 40, total_tokens: 140 },
                choices: [{
                    finish_reason: 'stop',
                    message: {
                        content: JSON.stringify({
                            answers: [
                                { id: 1, analysis: '水的化学式为 H2O', letters: ['A'] },
                                { id: 2, analysis: '地球近似球体', letters: ['A'] },
                            ],
                        }),
                    },
                }],
            }), { status: 200 });
        }
        throw new Error('Unexpected mock DeepSeek payload: ' + usrStr.slice(0, 120));
    };

    const fullRunner = new CourseSessionRunner({
        dataDir: tempDir,
        courseName: '期末综合考试',
        allowLocalStudyUrl: true,
        headless: true,
        examBatchSize: 4,
        fetchImpl: mockExamFetch,
        config: {
            mode: 'exam',
            playbackRate: 2.0,
            fullModePlaybackRate: 2.0,
            autoAdvanceNoVideo: false,
            autoCompleteDocAudio: true,
            browserPath: '',
            deepseek: {
                apiKey: 'sk-exam-test',
                model: 'deepseek-v4.1-flash',
                baseUrl: 'https://api.r4.codes/v1',
                enableThinking: true,
                visionQuiz: 'auto',
                quizAccuracyMode: 'standard', // 验证 examMode 仍强制高精准 3 路共识
                autoSubmit: false,
                confirmSubjective: true,
            },
        },
        onLog: (_lvl, msg) => fullLogs.push(msg),
        onQuizRecord: (rec) => fullLedgerRecords.push(rec),
        onExamReviewReport: (rep) => { latestFullReport = rep; },
    });

    try {
        // 1) 先进入非考场门户页，验证无报错且进入等待状态
        await fullRunner.startExamAssist(`http://127.0.0.1:${port}/portal`);
        await waitFor(() => fullRunner.latestTelemetry?.state === 'exam_waiting', '门户页进入等待考场状态');

        // 2) 模拟用户点击“进入考试”弹出新标签页，验证 Watchdog 自动追焦新标签页
        await fullRunner.browser.pageCdp.evaluate('document.getElementById("enterExamLink").click()');
        await waitFor(() => fullLogs.some((l) => l.includes('检测到新打开的考场标签页')), 'Watchdog 自动追焦新考场标签页');

        // 3) 等待第 1 屏全部 8 题（2 草稿跳过 + 2 批共 6 空白题）处理完成进入 exam_ready
        await waitFor(
            () => latestFullReport && latestFullReport.counts.total >= 8 && fullRunner.latestTelemetry?.state === 'exam_ready',
            '第 1 屏全部 8 题完成并交还控制权',
            30000,
        );

        // 4) 验证视觉截图、平票仲裁、账单 kind='exam'、零 DOM 污染
        assert.equal(sawVisionImageUrl, true, '含配图题时必须恢复视觉截图并传递 image_url（绑定 _activeQuizQuestions）');
        assert.equal(sawArbitrationCall, true, '1:1:1 平票题必须触发深度终审仲裁');
        assert.equal(fullLedgerRecords.length, 2, '第 1 屏分 2 批应产生 2 条账单记录');
        assert.ok(fullLedgerRecords.every((r) => r.kind === 'exam' && r.score === null && r.totalTokens > 0), '考试账单必须记为 kind=exam 且 score=null');

        // 5) 验证第 1 屏各题页面真实填写状态 + 草稿未被覆写 + 零 DOM 污染
        const page1DomState = await fullRunner.browser.pageCdp.evaluate(`(() => ({
            q1Val: document.querySelector('input[name="e1"]:checked')?.value || '',
            q2Val: document.getElementById('draftBlank')?.value || '',
            q3Val: document.querySelector('input[name="e3"]:checked')?.value || '',
            q4Val: document.querySelector('input[name="e4"]:checked')?.value || '',
            q5Val: document.querySelector('input[name="e5"]:checked')?.value || '',
            q7Vals: Array.from(document.querySelectorAll('input[name="e7"]:checked')).map((el) => el.value).sort(),
            q8Text: document.getElementById('ueditor_e8')?.contentDocument?.body?.innerText?.trim() || '',
            domCountNow: document.querySelectorAll('*').length,
            domCountInitial: window.__initialDomCount,
            pageNextClicks: window.__pageNextClicks || 0,
        }))()`);
        assert.equal(page1DomState.q1Val, 'A', '已有草稿单选题 Q1 必须保持原选中项 A，绝不覆写');
        assert.equal(page1DomState.q2Val, '原有草稿答案', '已有草稿填空题 Q2 必须保持原有草稿，绝不覆写');
        assert.equal(page1DomState.q3Val, 'B', 'Q3 视觉题应正确填入 B');
        assert.equal(page1DomState.q4Val, 'B', 'Q4 2:1 多数决应填入 B');
        assert.equal(page1DomState.q5Val, 'C', 'Q5 平票仲裁应填入 C');
        assert.deepEqual(page1DomState.q7Vals, ['A', 'C'], 'Q6 单题填写异常跳过后，第 2 批 Q7 多选必须正常填入 AC');
        assert.ok(page1DomState.q8Text.includes('实践具有直接现实性'), '含空 <p><br/></p> 的 UEditor 主观题 Q8 不应误判草稿且应成功写入');
        assert.equal(page1DomState.domCountNow, page1DomState.domCountInitial, '考场页面必须零 DOM 污染（未插入任何额外悬浮节点）');
        assert.equal(page1DomState.pageNextClicks, 0, '绝不能自动点击翻页按钮');

        // 6) 验证第 1 屏核对报告风险置顶顺序（异常 > 平票仲裁 > 多数决 > 主观 > 草稿跳过 > 全一致）
        assert.deepEqual(
            latestFullReport.items.map((it) => `${it.questionNo}:${it.tier}`),
            ['6:error', '5:arbitrated', '4:majority', '8:subjective', '1:skipped_draft', '2:skipped_draft', '3:unanimous', '7:unanimous'],
            '核对报告必须按风险严格置顶排序',
        );

        // 7) 永久交还控制权验证：人工把 Q4 从 B 改为 A，等待 4.5 秒（跨越多个轮询周期），绝不能覆写或重复请求 AI！
        const callsBeforeManualEdit = apiRequestsSeen.length;
        await fullRunner.browser.pageCdp.evaluate(`(() => {
            const optA = document.querySelector('input[name="e4"][value="A"]');
            optA.click();
        })()`);
        await new Promise((r) => setTimeout(r, 4500));
        const q4AfterManualEdit = await fullRunner.browser.pageCdp.evaluate('document.querySelector(\'input[name="e4"]:checked\')?.value || ""');
        assert.equal(q4AfterManualEdit, 'A', '人工修改 Q4 为 A 后绝不能被自动覆盖回 B');
        assert.equal(apiRequestsSeen.length, callsBeforeManualEdit, '人工修改已锁定题目绝不能触发额外的 AI 复审/覆写请求');

        // 8) 被动无刷新翻页验证：人工点击“下一页”展示新题 Q9/Q10 -> 仅自动补答 Q9/Q10
        await fullRunner.browser.pageCdp.evaluate('document.getElementById("nextPageBtn").click()');
        await waitFor(
            () => latestFullReport && latestFullReport.counts.total === 10 && fullRunner.latestTelemetry?.state === 'exam_ready',
            '无刷新翻页后仅自动补答第 2 屏 2 道新题',
            20000,
        );
        const page2State = await fullRunner.browser.pageCdp.evaluate(`(() => ({
            q9Val: document.querySelector('input[name="e9"]:checked')?.value || '',
            q10Val: document.querySelector('input[name="e10"]:checked')?.value || '',
        }))()`);
        assert.equal(page2State.q9Val, 'A', '翻页新题 Q9 应自动补答 A');
        assert.equal(page2State.q10Val, 'A', '翻页新题 Q10 应自动补答 A');

        // 人工翻回第 1 屏：绝不重复作答、绝不覆写人工改动 Q4=A
        const callsAfterPage2 = apiRequestsSeen.length;
        await fullRunner.browser.pageCdp.evaluate('document.getElementById("prevPageBtn").click()');
        await new Promise((r) => setTimeout(r, 3000));
        const q4AfterFlipBack = await fullRunner.browser.pageCdp.evaluate('document.querySelector(\'input[name="e4"]:checked\')?.value || ""');
        assert.equal(q4AfterFlipBack, 'A', '翻回第 1 屏后人工改动 Q4=A 仍必须完整保留');
        assert.equal(apiRequestsSeen.length, callsAfterPage2, '翻回已处理页面绝不能重复调用 DeepSeek');

        // 9) 硬拦截校验：_submitQuiz 必抛错，nextUnit 被拦截，且全程绝不触发交卷
        const submitGuardErr = await fullRunner.browser.pageCdp.evaluate(`(async () => {
            try {
                await window.__xxtDesktopAgent._submitQuiz(document);
                return 'UNEXPECTED_OK';
            } catch (e) {
                return String(e?.message || e);
            }
        })()`, { awaitPromise: true });
        assert.match(submitGuardErr, /考试辅助模式禁止自动交卷/, '_submitQuiz 硬拦截必须继续生效');
        await fullRunner.browser.pageCdp.evaluate('window.__xxtDesktopAgent.nextUnit(true)');
        assert.ok(fullLogs.some((l) => l.includes('考试辅助模式不允许自动切换下一节')), 'nextUnit 硬拦截必须继续生效');
        assert.equal(submitHit, false, '全流程绝不能自动点击交卷');
    } finally {
        await fullRunner.stop();
    }

    // 14.4 大卷（55 题）突破 50 题硬截断上限 + 分批边算边填验证
    const largeBatchSizesSeen = [];
    let largeReport = null;
    const largeRunner = new CourseSessionRunner({
        dataDir: tempDir,
        courseName: '55题大卷测试',
        allowLocalStudyUrl: true,
        headless: true,
        examBatchSize: 15,
        fetchImpl: async (_url, init) => {
            const body = JSON.parse(init.body);
            const usr = String(body.messages[1].content || '');
            const idx = usr.indexOf('[');
            const qs = JSON.parse(usr.slice(idx));
            if (Math.abs(Number(body.temperature || 0) - 0.15) < 0.01) {
                largeBatchSizesSeen.push(qs.length);
            }
            return new Response(JSON.stringify({
                model: 'deepseek-v4.1-flash',
                usage: { prompt_tokens: 100, completion_tokens: 60, total_tokens: 160 },
                choices: [{
                    finish_reason: 'stop',
                    message: {
                        content: JSON.stringify({
                            answers: qs.map((q) => ({ id: q.id, analysis: '大卷批处理', letters: ['A'] })),
                        }),
                    },
                }],
            }), { status: 200 });
        },
        config: {
            mode: 'exam',
            playbackRate: 2.0,
            fullModePlaybackRate: 2.0,
            autoAdvanceNoVideo: false,
            autoCompleteDocAudio: true,
            browserPath: '',
            deepseek: { apiKey: 'sk-large-test', model: 'deepseek-v4.1-flash', baseUrl: 'https://api.r4.codes/v1', enableThinking: false, visionQuiz: 'off' },
        },
        onExamReviewReport: (rep) => { largeReport = rep; },
    });

    try {
        await largeRunner.startExamAssist(`http://127.0.0.1:${port}/exam/test/large-exam`);
        await waitFor(
            () => largeReport && largeReport.counts.total === 55 && largeRunner.latestTelemetry?.state === 'exam_ready',
            '55 题大卷分批全部完成',
            45000,
        );
        assert.deepEqual(largeBatchSizesSeen, [15, 15, 15, 10], '55 题大卷应分 4 批（15+15+15+10）依次处理，彻底突破 50 题限制');
        const filled55 = await largeRunner.browser.pageCdp.evaluate('document.querySelectorAll("input[type=radio]:checked").length');
        assert.equal(filled55, 55, '55 道题应全部成功填答');
        assert.equal(submitHit, false, '55 题大卷绝不能自动交卷');
        console.log('  [OK] 考试辅助全链路（新标签追焦、草稿跳过、3路共识/视觉/仲裁/exam账单、单题容错、无刷新翻页、绝不覆写人工改动、55题大卷分批、零DOM污染与硬拦截交卷）全部通过');
    } finally {
        await largeRunner.stop();
        server.close();
        try { rmSync(tempDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
}

async function testUnavailableQuizAutoSkipE2E() {
    console.log('[TEST 15] 回归测试：连续测验切换无 quizBusy 死锁（4.2已完成测验 -> 5.1未创建完成测验 -> 软弹窗确认 -> 5.2视频起播）...');
    const server = createServer((req, res) => {
        const url = new URL(req.url, 'http://127.0.0.1');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        if (url.pathname === '/work/done-quiz') {
            res.end(`<!doctype html><html><body>
                <div>章节测验 已完成 本次成绩 100 分 我的答案：A</div>
            </body></html>`);
            return;
        }
        if (url.pathname === '/work/empty-uncreated') {
            res.end(`<!doctype html><html><body>
                <div class="work-header"><span>章节测验</span><span class="badge">教师未创建完成该测验</span></div>
            </body></html>`);
            return;
        }
        if (url.pathname === '/knowledge/cards') {
            const unit = url.searchParams.get('unit') || '1';
            if (unit === '1') {
                res.end(`<!doctype html><html><body>
                    <div class="ans-attach-ct ans-job-finished">
                        <iframe src="/work/done-quiz" width="600" height="200"></iframe>
                    </div>
                    <script>window.mArg = { attachments: [{ type: 'workid', job: true, isPassed: true }] };</script>
                </body></html>`);
                return;
            }
            if (unit === '2') {
                res.end(`<!doctype html><html><body>
                    <div class="ans-attach-ct">
                        <iframe src="/work/empty-uncreated" width="600" height="200"></iframe>
                    </div>
                    <script>window.mArg = { attachments: [{ type: 'workid', job: true, isPassed: false }] };</script>
                </body></html>`);
                return;
            }
            res.end(`<!doctype html><html><body>
                <div class="ans-attach-ct">
                    <video id="video_html5_api" src="motor5_2.mp4" width="320" height="180"></video>
                </div>
                <script>
                    window.mArg = { attachments: [{ type: 'video', job: true, isPassed: false }] };
                    const v = document.getElementById('video_html5_api');
                    Object.defineProperty(v, 'readyState', { get: () => 4 });
                    Object.defineProperty(v, 'duration', { get: () => 300 });
                    v.play = function () { window.top.__motorUnit3Played = true; return Promise.resolve(); };
                </script>
            </body></html>`);
            return;
        }
        res.end(`<!doctype html><html><body>
            <div class="prev_title" id="stepTitle" title="4.2章节测验">4.2章节测验</div>
            <div id="coursetree">
                <ul><li>
                    <div class="posCatalog_select posCatalog_active" id="u1">
                        <span class="posCatalog_name" title="4.2 章节测验">4.2 章节测验</span>
                        <span class="icon_Completed"></span>
                    </div>
                    <div class="posCatalog_select" id="u2">
                        <span class="posCatalog_name" title="5.1 章节测试">5.1 章节测试</span>
                        <span class="catalog_points_yi">1</span>
                    </div>
                    <div class="posCatalog_select" id="u3">
                        <span class="posCatalog_name" title="5.2 双向晶闸管的工作原理">5.2 双向晶闸管的工作原理</span>
                    </div>
                </li></ul>
            </div>
            <iframe id="cardsFrame" src="/knowledge/cards?unit=1" width="700" height="360"></iframe>
            <button id="prevNextFocusNext" onclick="handleNextClick()">下一节</button>
            <div id="softTip" class="maskDiv jobFinishTip" style="display:none">
                <div>当前章节还有任务点未完成，确定进入下一节吗？</div>
                <a class="nextChapter" onclick="reallyGoUnit3()">下一节</a>
            </div>
            <script>
                window.__curUnit = 1;
                function handleNextClick() {
                    if (window.__curUnit === 1) {
                        window.__curUnit = 2;
                        document.getElementById('u1').classList.remove('posCatalog_active');
                        document.getElementById('u2').classList.add('posCatalog_active');
                        document.getElementById('stepTitle').title = '5.1 章节测试';
                        document.getElementById('stepTitle').textContent = '5.1 章节测试';
                        document.getElementById('cardsFrame').setAttribute('src', '/knowledge/cards?unit=2');
                    } else if (window.__curUnit === 2) {
                        document.getElementById('softTip').style.display = 'block';
                    }
                }
                function reallyGoUnit3() {
                    window.__curUnit = 3;
                    document.getElementById('softTip').style.display = 'none';
                    document.getElementById('u2').classList.remove('posCatalog_active');
                    document.getElementById('u3').classList.add('posCatalog_active');
                    document.getElementById('stepTitle').title = '5.2 双向晶闸管的工作原理';
                    document.getElementById('stepTitle').textContent = '5.2 双向晶闸管的工作原理';
                    document.getElementById('cardsFrame').setAttribute('src', '/knowledge/cards?unit=3');
                }
            </script>
        </body></html>`);
    });

    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;
    const browser = new ManagedBrowser({ headless: true });
    const logs = [];
    const startedAt = Date.now();
    try {
        await browser.launch();
        await browser.navigate(`http://127.0.0.1:${port}/mycourse/studentstudy`, 10000);
        await browser.pageCdp.send('Runtime.addBinding', { name: '__xxtHostSend' });
        browser.pageCdp.on('Runtime.bindingCalled', (params) => {
            if (params.name !== '__xxtHostSend') return;
            const msg = JSON.parse(params.payload);
            if (msg.type === 'log') logs.push(msg.message);
        });

        await browser.pageCdp.evaluate(
            buildPageAgentScript({ mode: 'full', playbackRate: 2.0, autoSubmit: true }),
            { returnByValue: false },
        );

        let played3 = false;
        for (let i = 0; i < 60; i++) {
            await new Promise((r) => setTimeout(r, 300));
            const ok = await browser.pageCdp.evaluate('Boolean(window.__motorUnit3Played)').catch(() => false);
            if (ok) {
                played3 = true;
                break;
            }
        }
        const elapsedMs = Date.now() - startedAt;
        assert.equal(played3, true, '连续两节测验（4.2已完成 -> 5.1未创建完成）绝不能因 quizBusy 死锁停在切换步骤中，应顺利起播 5.2 视频');
        assert.ok(logs.some((l) => l.includes('当前章节测验已完成，自动进入下一节')), '4.2 已完成测验应正常推进');
        assert.ok(logs.some((l) => l.includes('教师未创建完成该测验') && l.includes('自动跳过')), '5.1 未创建测验应自动跳过（绝不被 quizBusy 吞掉）');
        assert.equal(logs.some((l) => l.includes('.2章节测验')), false, '步骤名去序号不应残留 .2 前缀');
        assert.ok(elapsedMs < 20000, `连续测验跳过并起播视频应在 20 秒内完成（实际 ${elapsedMs}ms）`);
        console.log(`  [OK] 连续测验无 quizBusy 死锁（4.2已完成 -> 5.1未创建跳过+软弹窗 -> 5.2视频起播）全链路通过（耗时 ${elapsedMs}ms）`);
    } finally {
        await browser.close();
        server.close();
    }
}

async function testEmptyAndUnknownQuizDeadEndsE2E() {
    console.log('[TEST 16] 回归测试：空页签小节测验(暂无内容) -> 无成绩已完成测验(isPassed) -> 未知文案无提交按钮测验(静止兜底) -> 视频起播...');
    const server = createServer((req, res) => {
        const url = new URL(req.url, 'http://127.0.0.1');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        if (url.pathname === '/work/hidden-score-done') {
            res.end(`<!doctype html><html><body>
                <div>您已完成作答，教师设置了暂不公布成绩</div>
            </body></html>`);
            return;
        }
        if (url.pathname === '/work/unknown-deadend') {
            res.end(`<!doctype html><html><body>
                <div class="notice">本测验模块升级维护中，请联系任课教师</div>
            </body></html>`);
            return;
        }
        if (url.pathname === '/knowledge/cards') {
            const unit = url.searchParams.get('unit') || '1';
            const num = url.searchParams.get('num') || '0';
            if (unit === '1' && num === '1') {
                // 精准复现 4.2 三相桥式全控整流电路 -> 小节测验：mArg.attachments 为 [] 且页面仅显示“暂无内容”
                res.end(`<!doctype html><html><body>
                    <div class="empty">暂无内容</div>
                    <script>window.mArg = { attachments: [], defaults: { courseid: '253501008' } };</script>
                </body></html>`);
                return;
            }
            if (unit === '2') {
                // 无成绩展示、目录未标绿勾但 mArg.isPassed=true 且无提交按钮
                res.end(`<!doctype html><html><body>
                    <div class="ans-attach-ct ans-job-finished">
                        <iframe src="/work/hidden-score-done" width="600" height="200"></iframe>
                    </div>
                    <script>window.mArg = { attachments: [{ type: 'workid', job: true, isPassed: true }] };</script>
                </body></html>`);
                return;
            }
            if (unit === '3') {
                // 未知文案、无提交按钮的死胡同测验框架（验证结构化静止兜底）
                res.end(`<!doctype html><html><body>
                    <div class="ans-attach-ct">
                        <iframe src="/work/unknown-deadend" width="600" height="200"></iframe>
                    </div>
                    <script>window.mArg = { attachments: [{ type: 'workid', job: true, isPassed: false }] };</script>
                </body></html>`);
                return;
            }
            res.end(`<!doctype html><html><body>
                <div class="ans-attach-ct">
                    <video id="video_html5_api" src="u4.mp4" width="320" height="180"></video>
                </div>
                <script>
                    window.mArg = { attachments: [{ type: 'video', job: true, isPassed: false }] };
                    const v = document.getElementById('video_html5_api');
                    Object.defineProperty(v, 'readyState', { get: () => 4 });
                    Object.defineProperty(v, 'duration', { get: () => 240 });
                    v.play = function () { window.top.__deadEndChainPlayed = true; return Promise.resolve(); };
                </script>
            </body></html>`);
            return;
        }
        res.end(`<!doctype html><html><body>
            <ul class="prev_ul" id="tabs">
                <li class="c1" id="tab1" title="课程视频+PPT">1课程视频+PPT</li>
                <li class="active" id="tab2" title="小节测验">2小节测验</li>
            </ul>
            <div id="coursetree">
                <ul><li>
                    <div class="posCatalog_select posCatalog_active" id="u1">
                        <span class="posCatalog_name" title="4.2 三相桥式全控整流电路">4.2 三相桥式全控整流电路</span>
                        <span class="catalog_points_yi">1</span>
                    </div>
                    <div class="posCatalog_select" id="u2">
                        <span class="posCatalog_name" title="5.1 隐藏成绩测验">5.1 隐藏成绩测验</span>
                        <span class="catalog_points_yi">1</span>
                    </div>
                    <div class="posCatalog_select" id="u3">
                        <span class="posCatalog_name" title="5.2 未知维护测验">5.2 未知维护测验</span>
                        <span class="catalog_points_yi">1</span>
                    </div>
                    <div class="posCatalog_select" id="u4">
                        <span class="posCatalog_name" title="5.3 正常视频">5.3 正常视频</span>
                    </div>
                </li></ul>
            </div>
            <iframe id="cardsFrame" src="/knowledge/cards?unit=1&num=1" width="700" height="360"></iframe>
            <button id="prevNextFocusNext" onclick="handleNext()">下一节</button>
            <div id="softTip" class="maskDiv jobFinishTip" style="display:none">
                <div>当前章节还有任务点未完成，是否去完成？</div>
                <a class="nextChapter" onclick="confirmSoftNext()">下一节</a>
            </div>
            <script>
                window.__curUnit = 1;
                function handleNext() {
                    if (window.__curUnit === 1 || window.__curUnit === 2 || window.__curUnit === 3) {
                        document.getElementById('softTip').style.display = 'block';
                    }
                }
                function confirmSoftNext() {
                    document.getElementById('softTip').style.display = 'none';
                    const prev = window.__curUnit;
                    const next = prev + 1;
                    window.__curUnit = next;
                    document.getElementById('u' + prev).classList.remove('posCatalog_active');
                    document.getElementById('u' + next).classList.add('posCatalog_active');
                    if (next === 2) {
                        document.getElementById('tabs').innerHTML = '<li class="active" title="章节测验">章节测验</li>';
                        document.getElementById('cardsFrame').setAttribute('src', '/knowledge/cards?unit=2&num=1');
                    } else if (next === 3) {
                        document.getElementById('tabs').innerHTML = '<li class="active" title="小节测验">小节测验</li>';
                        document.getElementById('cardsFrame').setAttribute('src', '/knowledge/cards?unit=3&num=1');
                    } else if (next === 4) {
                        document.getElementById('tabs').innerHTML = '<li class="active" title="视频">视频</li>';
                        document.getElementById('cardsFrame').setAttribute('src', '/knowledge/cards?unit=4&num=0');
                    }
                }
            </script>
        </body></html>`);
    });

    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;
    const browser = new ManagedBrowser({ headless: true });
    const logs = [];
    const startedAt = Date.now();
    try {
        await browser.launch();
        await browser.navigate(`http://127.0.0.1:${port}/mycourse/studentstudy`, 10000);
        await browser.pageCdp.send('Runtime.addBinding', { name: '__xxtHostSend' });
        browser.pageCdp.on('Runtime.bindingCalled', (params) => {
            if (params.name !== '__xxtHostSend') return;
            const msg = JSON.parse(params.payload);
            if (msg.type === 'log') logs.push(msg.message);
        });

        await browser.pageCdp.evaluate(
            buildPageAgentScript({ mode: 'full', playbackRate: 2.0, autoSubmit: true, autoAdvanceNoVideo: false }),
            { returnByValue: false },
        );

        let played4 = false;
        for (let i = 0; i < 120; i++) {
            await new Promise((r) => setTimeout(r, 350));
            const ok = await browser.pageCdp.evaluate('Boolean(window.__deadEndChainPlayed)').catch(() => false);
            if (ok) {
                played4 = true;
                break;
            }
        }
        const elapsedMs = Date.now() - startedAt;
        assert.equal(played4, true, `空测验页/隐藏成绩已完成测验/未知死胡同测验应全部自动穿过并起播视频（logs: ${logs.join(' | ')}）`);
        assert.ok(logs.some((l) => l.includes('空白页（暂无内容）') && l.includes('自动进入下一节')), '4.2 空小节测验页应识别为空白页直接跳过，无需等 120 秒');
        assert.ok(logs.some((l) => l.includes('当前章节测验已完成，自动进入下一节')), '5.1 隐藏成绩但 isPassed=true 的测验应自动识别为已完成');
        assert.ok(logs.some((l) => l.includes('无可提交按钮') && l.includes('升级维护中') && l.includes('自动跳过')), '5.2 未知文案无提交按钮框架应通过结构化静止兜底自动跳过并打印页面提示');
        assert.equal(logs.some((l) => l.includes('等待 120 秒未找到测验')), false, '绝不应再出现 120 秒找不到提交按钮导致停止');
        assert.ok(elapsedMs < 35000, `全链路应在 35 秒内完成（实际 ${elapsedMs}ms）`);
        console.log(`  [OK] 空白小节测验 + 隐藏成绩已完成测验 + 未知文案静止兜底 全链路通过（耗时 ${elapsedMs}ms）`);
    } finally {
        await browser.close();
        server.close();
    }
}

async function testMixedSingleTabPassedVideoDocQuizE2E() {
    console.log('[TEST 17] 回归测试：单页签混合页（已完成视频绝不重播 -> 同页签 PPT 滚屏完成 -> 同页签测验作答提交 -> 下一节视频起播）...');
    const server = createServer((req, res) => {
        const url = new URL(req.url, 'http://127.0.0.1');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        if (url.pathname === '/screen/file') {
            res.end(`<!doctype html><html><body style="margin:0;padding:0">
                <div class="fileBox" style="height:1400px;background:linear-gradient(#fff,#eee)">PPT Page 1..3</div>
                <script>
                    window.addEventListener('scroll', () => {
                        const se = document.scrollingElement;
                        if (se && se.scrollTop + se.clientHeight >= se.scrollHeight - 20) {
                            window.top.__mixedDocScrolled = true;
                            window.parent.parent.document.getElementById('pdfCard')?.classList.add('ans-job-finished');
                        }
                    });
                </script>
            </body></html>`);
            return;
        }
        if (url.pathname === '/ananas/modules/pdf/index.html') {
            res.end(`<!doctype html><html><body style="margin:0">
                <iframe src="/screen/file" width="560" height="320"></iframe>
            </body></html>`);
            return;
        }
        if (url.pathname === '/ananas/modules/work/index.html') {
            res.end(`<!doctype html><html><body>
                <div class="TiMu singleQuesId">
                    <div class="Zy_TItle">1 【单选题】降压斩波电路属于哪种变换？</div>
                    <ul>
                        <li onclick="this.classList.add('check_answer')"><span>A</span> DC/DC</li>
                        <li onclick="this.classList.add('check_answer')"><span>B</span> AC/DC</li>
                    </ul>
                </div>
                <button id="submitBtn" onclick="doSubmit()">提交</button>
                <script>
                    function doSubmit() {
                        window.top.__mixedQuizSubmitted = true;
                        document.body.innerHTML = '<div>章节测验 已完成 本次成绩 100 分 我的答案：A</div>';
                        window.parent.document.getElementById('workCard')?.classList.add('ans-job-finished');
                    }
                </script>
            </body></html>`);
            return;
        }
        if (url.pathname === '/knowledge/cards') {
            const unit = url.searchParams.get('unit') || '1';
            if (unit === '1') {
                res.end(`<!doctype html><html><body>
                    <div class="ans-attach-ct videoContainer ans-job-finished" id="vidCard">
                        <video id="video_html5_api" src="passed.mp4" width="320" height="180"></video>
                    </div>
                    <div class="ans-attach-ct" id="pdfCard">
                        <iframe src="/ananas/modules/pdf/index.html" width="600" height="340"></iframe>
                    </div>
                    <div class="ans-attach-ct" id="workCard">
                        <iframe src="/ananas/modules/work/index.html" width="600" height="240"></iframe>
                    </div>
                    <script>
                        window.mArg = {
                            attachments: [
                                { type: 'video', job: true, isPassed: true },
                                { type: 'document', job: true, isPassed: false },
                                { type: 'workid', job: true, isPassed: false },
                            ],
                        };
                        const v = document.getElementById('video_html5_api');
                        Object.defineProperty(v, 'readyState', { get: () => 4 });
                        Object.defineProperty(v, 'duration', { get: () => 3119 });
                        v.play = function () {
                            window.top.__replayedPassedVideo = true;
                            return Promise.resolve();
                        };
                    </script>
                </body></html>`);
                return;
            }
            res.end(`<!doctype html><html><body>
                <div class="ans-attach-ct">
                    <video id="video_html5_api" src="unit2.mp4" width="320" height="180"></video>
                </div>
                <script>
                    window.mArg = { attachments: [{ type: 'video', job: true, isPassed: false }] };
                    const v = document.getElementById('video_html5_api');
                    Object.defineProperty(v, 'readyState', { get: () => 4 });
                    Object.defineProperty(v, 'duration', { get: () => 180 });
                    v.play = function () {
                        window.top.__mixedUnit2Played = true;
                        return Promise.resolve();
                    };
                </script>
            </body></html>`);
            return;
        }
        res.end(`<!doctype html><html><body>
            <ul class="prev_ul">
                <li class="active" id="tabTitle" title="课程视频+PPT">1课程视频+PPT</li>
            </ul>
            <div id="coursetree">
                <ul><li>
                    <div class="posCatalog_select posCatalog_active" id="u1">
                        <span class="posCatalog_name" title="3.3.1 降压斩波电路">3.3.1 降压斩波电路</span>
                        <span class="catalog_points_yi">2</span>
                    </div>
                    <div class="posCatalog_select" id="u2">
                        <span class="posCatalog_name" title="3.3.2 升压斩波电路">3.3.2 升压斩波电路</span>
                    </div>
                </li></ul>
            </div>
            <iframe id="cardsFrame" src="/knowledge/cards?unit=1" width="720" height="420"></iframe>
            <button id="prevNextFocusNext" onclick="goNext()">下一节</button>
            <script>
                function goNext() {
                    document.getElementById('u1').classList.remove('posCatalog_active');
                    document.getElementById('u2').classList.add('posCatalog_active');
                    document.getElementById('tabTitle').textContent = '1视频';
                    document.getElementById('tabTitle').title = '视频';
                    document.getElementById('cardsFrame').setAttribute('src', '/knowledge/cards?unit=2');
                }
            </script>
        </body></html>`);
    });

    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;
    const browser = new ManagedBrowser({ headless: true });
    try {
        await browser.launch();
        await browser.navigate(`http://127.0.0.1:${port}/mycourse/studentstudy`, 10000);
        await browser.pageCdp.send('Runtime.addBinding', { name: '__xxtHostSend' });
        browser.pageCdp.on('Runtime.bindingCalled', (params) => {
            if (params.name !== '__xxtHostSend') return;
            const msg = JSON.parse(params.payload);
            if (msg.type === 'askDeepSeek' && msg.requestId) {
                browser.pageCdp.evaluate(
                    `window.__xxtResolveHost(${JSON.stringify(msg.requestId)}, ${JSON.stringify({ answers: [{ id: 1, letters: ['A'] }], model: 'mock' })}, '')`,
                    { returnByValue: false },
                ).catch(() => {});
            }
        });

        await browser.pageCdp.evaluate(
            buildPageAgentScript({ mode: 'full', playbackRate: 2.0, autoSubmit: true, autoCompleteDocAudio: true, docStepMs: 120 }),
            { returnByValue: false },
        );

        let unit2Played = false;
        for (let i = 0; i < 80; i++) {
            await new Promise((r) => setTimeout(r, 250));
            const ok = await browser.pageCdp.evaluate('Boolean(window.__mixedUnit2Played)').catch(() => false);
            if (ok) {
                unit2Played = true;
                break;
            }
        }
        const replayed = await browser.pageCdp.evaluate('Boolean(window.__replayedPassedVideo)');
        const docDone = await browser.pageCdp.evaluate('Boolean(window.__mixedDocScrolled)');
        const quizDone = await browser.pageCdp.evaluate('Boolean(window.__mixedQuizSubmitted)');
        assert.equal(replayed, false, '已通过视频（isPassed=true / ans-job-finished）绝不应被从头重播');
        assert.equal(docDone, true, '同页签待完成 PPT 应自动滚屏触发完成');
        assert.equal(quizDone, true, '同页签待完成测验应在 PPT 完成后自动作答并提交');
        assert.equal(unit2Played, true, '单页签混合页全部任务清完后应自动进入下一节并起播视频');
        console.log('  [OK] 单页签混合页（跳过已完成视频 + PPT滚屏完成 + 同页签测验提交 + 下一节视频起播）全链路通过');
    } finally {
        await browser.close();
        server.close();
    }
}

async function testCollapsedBlankUEditorAutoSubmitE2E() {
    console.log('[TEST 18] 回归测试：学习通折叠填空题 UEditor(display:none .textDIV) + 懒加载 answerEditor textarea + 默认免人工确认直交...');
    const server = createServer((req, res) => {
        const url = new URL(req.url, 'http://127.0.0.1');
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        if (url.pathname === '/work/doHomeWorkNew') {
            res.end(`<!doctype html><html><body>
                <div>题量: 2</div>
                <div class="singleQuesId" id="question101">
                    <div class="TiMu newTiMu">
                        <div class="Zy_TItle"><span class="newZy_TItle">【填空题】</span>交流侧接电网称为____逆变，接负载称为____逆变。</div>
                        <ul class="Zy_ulTk">
                            <div class="blankItemDiv">
                                <span class="tiankong">第1空：</span>
                                <div class="XztiHover1 blankItemInp">
                                    <div id="inpDiv1011" class="InpDIV" style="min-height:24px"></div>
                                    <div class="textDIV" style="display:none">
                                        <div class="edui-default"><div class="edui-editor"><iframe id="ueditor_0" width="100%" height="57"></iframe></div></div>
                                        <textarea id="answerEditor1011" name="answerEditor1011" style="display:none"></textarea>
                                    </div>
                                </div>
                            </div>
                            <div class="blankItemDiv">
                                <span class="tiankong">第2空：</span>
                                <div class="XztiHover1 blankItemInp">
                                    <div id="inpDiv1012" class="InpDIV" style="min-height:24px"></div>
                                    <div class="textDIV" style="display:none">
                                        <div class="edui-default"><div class="edui-editor"><iframe id="ueditor_1" width="100%" height="57"></iframe></div></div>
                                        <textarea id="answerEditor1012" name="answerEditor1012" style="display:none"></textarea>
                                    </div>
                                </div>
                            </div>
                        </ul>
                    </div>
                </div>
                <div class="singleQuesId" id="question102">
                    <div class="TiMu newTiMu">
                        <div class="Zy_TItle"><span class="newZy_TItle">【填空题】</span>懒加载编辑器空位为____。</div>
                        <ul class="Zy_ulTk">
                            <div class="blankItemDiv">
                                <span class="tiankong">第1空：</span>
                                <div class="XztiHover1 blankItemInp">
                                    <div id="inpDiv1021" class="InpDIV" style="min-height:24px"></div>
                                    <div class="textDIV" style="display:none">
                                        <textarea id="answerEditor1021" name="answerEditor1021" style="display:none"></textarea>
                                    </div>
                                </div>
                            </div>
                        </ul>
                    </div>
                </div>
                <a class="btnSubmit" href="javascript:void(0)" onclick="doSubmit()"><span>提交</span></a>
                <script>
                    window.UE = { instants: {} };
                    function makeInst(instName, key, iframeId, inpId) {
                        let content = '';
                        const iframe = document.getElementById(iframeId);
                        const ta = document.getElementById(key);
                        const inp = document.getElementById(inpId);
                        const inst = {
                            key,
                            iframe,
                            isReady: true,
                            setContent(h) { content = h; if (iframe?.contentDocument?.body) iframe.contentDocument.body.innerHTML = h; },
                            getContent() { return content; },
                            sync() { ta.value = content; },
                            fireEvent(ev) { if (ev === 'contentChange') inp.innerHTML = content; },
                        };
                        window.UE.instants[instName] = inst;
                    }
                    makeInst('ueditorInstant0', 'answerEditor1011', 'ueditor_0', 'inpDiv1011');
                    makeInst('ueditorInstant1', 'answerEditor1012', 'ueditor_1', 'inpDiv1012');
                    function doSubmit() {
                        window.top.__collapsedBlankResult = {
                            b1: document.getElementById('answerEditor1011').value,
                            b2: document.getElementById('answerEditor1012').value,
                            p1: document.getElementById('inpDiv1011').innerText.trim(),
                            p2: document.getElementById('inpDiv1012').innerText.trim(),
                            lazy: document.getElementById('answerEditor1021').value,
                            lazyP: document.getElementById('inpDiv1021').innerText.trim(),
                        };
                        document.body.innerHTML = '<div>章节测验 已完成 待批阅</div>';
                    }
                </script>
            </body></html>`);
            return;
        }
        if (url.pathname === '/knowledge/cards') {
            res.end(`<!doctype html><html><body>
                <div class="ans-attach-ct" id="workCard">
                    <iframe src="/work/doHomeWorkNew" width="700" height="420"></iframe>
                </div>
                <script>window.mArg = { attachments: [{ type: 'workid', job: true, isPassed: false }] };</script>
            </body></html>`);
            return;
        }
        res.end(`<!doctype html><html><body>
            <ul class="prev_ul"><li class="active" title="小节测验">1小节测验</li></ul>
            <div id="coursetree"><ul><li>
                <div class="posCatalog_select posCatalog_active"><span class="posCatalog_name" title="5.2 测验">5.2 测验</span></div>
            </li></ul></div>
            <iframe id="cardsFrame" src="/knowledge/cards?num=1" width="760" height="460"></iframe>
        </body></html>`);
    });

    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const port = server.address().port;
    const browser = new ManagedBrowser({ headless: true });
    let askedConfirm = false;
    let askedQuestions = null;
    try {
        await browser.launch();
        await browser.navigate(`http://127.0.0.1:${port}/mycourse/studentstudy`, 10000);
        await browser.pageCdp.send('Runtime.addBinding', { name: '__xxtHostSend' });
        browser.pageCdp.on('Runtime.bindingCalled', (params) => {
            if (params.name !== '__xxtHostSend') return;
            const msg = JSON.parse(params.payload);
            if (msg.type === 'confirmQuizSubmit') {
                askedConfirm = true;
            }
            if (msg.type === 'askDeepSeek' && msg.requestId) {
                askedQuestions = msg.questions;
                browser.pageCdp.evaluate(
                    `window.__xxtResolveHost(${JSON.stringify(msg.requestId)}, ${JSON.stringify({
                        model: 'mock',
                        answers: [
                            { id: 1, blanks: ['有源', '无源'] },
                            { id: 2, blanks: ['电压型'] },
                        ],
                    })}, '')`,
                    { returnByValue: false },
                ).catch(() => {});
            }
        });

        // 故意不传 confirmSubjective，校验默认即免确认直交
        await browser.pageCdp.evaluate(
            buildPageAgentScript({ mode: 'full', playbackRate: 2.0, autoSubmit: true }),
            { returnByValue: false },
        );

        let result = null;
        for (let i = 0; i < 60; i++) {
            await new Promise((r) => setTimeout(r, 250));
            result = await browser.pageCdp.evaluate('window.__collapsedBlankResult || null').catch(() => null);
            if (result) break;
        }
        assert.ok(result, '折叠在 display:none .textDIV 中的填空题应被完整识别、回填并直接提交');
        assert.equal(askedQuestions?.length, 2, '应识别全部 2 道折叠填空题');
        assert.equal(askedQuestions[0].blankCount, 2, '第 1 题应识别出 2 个折叠空位');
        assert.equal(askedQuestions[1].blankCount, 1, '第 2 题懒加载 textarea 应识别出 1 个空位');
        assert.equal(askedConfirm, false, '默认 confirmSubjective=false，填空题应免人工确认直接提交');
        assert.ok(result.b1.includes('有源') && result.b2.includes('无源'), `UEditor textarea 应已同步写入（实际 ${JSON.stringify(result)}）`);
        assert.equal(result.p1, '有源');
        assert.equal(result.p2, '无源');
        assert.ok(result.lazy.includes('电压型') && result.lazyP === '电压型', `懒加载 textarea 与预览框应同步写入（实际 ${JSON.stringify(result)}）`);
        console.log('  [OK] 折叠填空题 UEditor(2空) + 懒加载 textarea(1空) + 默认免人工确认直交全链路通过');
    } finally {
        await browser.close();
        server.close();
    }
}

await testSyntaxAndUpstream();
await testConhostUiAndDeepSeek();
await testNativeQrViewer();
await testCrossOriginFrameExtraction();
await testMultiVideoStepSwitchAndQuizE2E();
await testDelayedLoadAndSpeedEnforcementE2E();
await testAuditRegressionsE2E();
await testBlankAndSubjectiveQuizE2E();
await testVisionSoftPopupAndVideoQuizE2E();
await testDocAndAudioTaskCompletionE2E();
await testLiveReplayCompletionE2E();
await testWebControlServer();
await testBuiltExe();
await testExamAssistE2E();
await testUnavailableQuizAutoSkipE2E();
await testEmptyAndUnknownQuizDeadEndsE2E();
await testMixedSingleTabPassedVideoDocQuizE2E();
await testCollapsedBlankUEditorAutoSubmitE2E();
console.log('\n全部 18 组测试全部通过！');
