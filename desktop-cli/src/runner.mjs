import { appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, extname, join, resolve, sep } from 'node:path';
import { inspectMaterialFile, materializeAttachmentSpec } from './attachment-gen.mjs';
import { ManagedBrowser } from './browser.mjs';
import { fetchCourseChapters, hasChaoxingAuthCookies, openChapterStudyUrl } from './chaoxing.mjs';
import { getDataDir, getLogFilePath, loadSavedCookies, saveCookies } from './config.mjs';
import {
    buildExamReviewReport,
    requestDeepSeekAnswers,
    requestExamAttachmentGeneration,
    requestExamAttachmentVisualCheck,
    resolveExamAttachmentModel,
} from './deepseek.mjs';
import { buildPageAgentScript } from './page-agent.mjs';

export const RUNNER_CHAOXING_HOME_URL = 'https://i.chaoxing.com/base';

export function hasDesktopDisplay(platform = process.platform, env = process.env) {
    if (platform === 'linux' && !env?.DISPLAY && !env?.WAYLAND_DISPLAY) {
        return false;
    }
    return true;
}

export function assertExamDesktopAvailable(platform = process.platform, env = process.env) {
    if (!hasDesktopDisplay(platform, env)) {
        throw new Error('考试辅助模式需要本地可见浏览器窗口，当前无桌面 Linux 环境（缺少 DISPLAY / WAYLAND_DISPLAY）不支持运行。请在带有图形桌面的本地电脑上使用考试辅助模式。');
    }
}

function delayMs(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function raceWithTimeout(promise, ms) {
    let timer = null;
    const timeout = new Promise((resolve) => {
        timer = setTimeout(resolve, ms);
        if (typeof timer.unref === 'function') timer.unref();
    });
    return Promise.race([
        Promise.resolve(promise).finally(() => {
            if (timer) clearTimeout(timer);
        }),
        timeout,
    ]);
}

function extractBalancedJsonObject(text, startIdx) {
    const src = String(text || '');
    const open = src.indexOf('{', Math.max(0, startIdx));
    if (open < 0) return null;
    let depth = 0;
    let inStr = false;
    let escaped = false;
    const maxEnd = Math.min(src.length, open + 250000);
    for (let i = open; i < maxEnd; i++) {
        const ch = src[i];
        if (inStr) {
            if (escaped) {
                escaped = false;
            } else if (ch === '\\') {
                escaped = true;
            } else if (ch === '"') {
                inStr = false;
            }
            continue;
        }
        if (ch === '"') {
            inStr = true;
        } else if (ch === '{') {
            depth++;
        } else if (ch === '}') {
            depth--;
            if (depth === 0) {
                try {
                    return JSON.parse(src.slice(open, i + 1));
                } catch {
                    return null;
                }
            }
        }
    }
    return null;
}

function runnerFormatDuration(sec) {
    const total = Math.max(0, Math.round(Number(sec) || 0));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

function runnerCookieHeaderForUrl(cookies, targetUrl) {
    if (!Array.isArray(cookies) || !cookies.length || !targetUrl) return '';
    let host = '';
    try {
        host = new URL(targetUrl).hostname.toLowerCase();
    } catch {
        return '';
    }
    const pairs = [];
    const seen = new Set();
    for (const c of cookies) {
        if (!c?.name) continue;
        const dom = String(c.domain || '').toLowerCase().replace(/^\./, '');
        if (dom && host !== dom && !host.endsWith(`.${dom}`)) continue;
        if (seen.has(c.name)) continue;
        seen.add(c.name);
        pairs.push(`${c.name}=${c.value ?? ''}`);
    }
    return pairs.join('; ');
}

export class CourseSessionRunner {
    constructor(options = {}) {
        this.config = options.config;
        this.dataDir = options.dataDir || getDataDir();
        this.courseName = options.courseName || '';
        this._userOnLog = typeof options.onLog === 'function' ? options.onLog : () => {};
        this.logFile = getLogFilePath(this.dataDir);
        this.onLog = (level, message) => {
            try {
                appendFileSync(this.logFile, `[${new Date().toISOString()}] [${String(level || 'info').toUpperCase()}] ${message}\n`, 'utf8');
            } catch {
                // ignore log file errors
            }
            this._userOnLog(level, message);
        };
        this.onTelemetry = typeof options.onTelemetry === 'function' ? options.onTelemetry : () => {};
        this.onQuizAnswers = typeof options.onQuizAnswers === 'function' ? options.onQuizAnswers : () => {};
        this.onQuizRecord = typeof options.onQuizRecord === 'function' ? options.onQuizRecord : () => {};
        this.onExamReviewReport = typeof options.onExamReviewReport === 'function' ? options.onExamReviewReport : () => {};
        this.onAlert = typeof options.onAlert === 'function' ? options.onAlert : () => {};
        this.onQuizConfirmNeeded = typeof options.onQuizConfirmNeeded === 'function' ? options.onQuizConfirmNeeded : null;
        this.onCourseCompleted = typeof options.onCourseCompleted === 'function' ? options.onCourseCompleted : () => {};
        this.onBrowserCrashed = typeof options.onBrowserCrashed === 'function' ? options.onBrowserCrashed : () => {};
        this.docStepMs = Number(options.docStepMs) || 1400;
        this.livePollIntervalMs = Number(options.livePollIntervalMs) || 60000;
        this.examBatchSize = Math.max(1, Math.min(25, Number(options.examBatchSize) || 12));
        this._headlessOverride = typeof options.headless === 'boolean' ? options.headless : null;
        this._fetchImpl = typeof options.fetchImpl === 'function' ? options.fetchImpl : null;
        this._lastQuizMeta = null;
        this.liveReplay = null;
        this._liveTickBusy = false;
        this._skipLiveOnceUrl = '';
        this._skipLiveOnceAt = 0;
        this._failedLiveUrls = new Set();
        this._allowLocalStudyUrl = Boolean(options.allowLocalStudyUrl);
        this._examSolvedSignatures = new Set();
        this._examReviewMap = new Map();
        this._examAttachmentState = new Map();
        this._examAttachmentDir = join(this.dataDir, 'exam-attachments', `session_${Date.now()}`);
        this._seenExamTabIds = new Set();
        this._examLoginNoticeShown = false;
        this._loginExpiredNotified = false;
        this._examSubmitted = false;
        this._examAutoSubmittingNow = false;
        this._examHeadless = false;
        this._examAutoEnter = false;
        this.latestExamReport = null;

        this.browser = null;
        this.running = false;
        this.stopping = false;
        this.recycling = false;
        this.browserRecycleMs = options.browserRecycleMs ?? (90 * 60 * 1000);
        this.browserStartedAt = 0;
        this.lastKnownStudyUrl = '';
        this._bgDisabledForUrl = '';
        this._bgStallTimestamps = [];
        this._crashRetryTimestamps = [];
        this._rendererRecoveryTimestamps = [];
        this._watchdogBusy = false;
        this._cdpUnresponsiveCount = 0;
        this._lastHostActivityAt = 0;
        this._silentReinjectedAt = 0;
        this.rendererProbeTimeoutMs = options.rendererProbeTimeoutMs ?? 10000;
        this.rendererUnresponsiveLimit = options.rendererUnresponsiveLimit ?? 5;
        this.agentSilentReinjectMs = options.agentSilentReinjectMs ?? (120 * 1000);
        this.agentSilentRecycleMs = options.agentSilentRecycleMs ?? (210 * 1000);
        this.watchdogTimer = null;
        this.lastInjectedUrl = '';
        this.lastInjectedAt = 0;
        this.lastCookieSyncAt = 0;
        this.injecting = false;
        this.pendingConfirm = null;
        this.latestTelemetry = null;
        this._cdpCleanup = [];
    }

    _isActivelyPlayingTelemetry() {
        const curState = this.latestTelemetry?.state || '';
        const v = this.latestTelemetry?.video;
        const sinceInjectedMs = this.lastInjectedAt > 0 ? (Date.now() - this.lastInjectedAt) : 0;
        return curState === 'playing' &&
            Boolean(v?.found) &&
            !v.paused &&
            !v.ended &&
            Number(v.duration || 0) > 0 &&
            (v.readyState === undefined || Number(v.readyState) >= 2) &&
            Number(v.currentTime || 0) >= 3 &&
            sinceInjectedMs >= 6000;
    }

    getEffectivePlaybackRate() {
        return this.config.mode === 'full'
            ? this.config.fullModePlaybackRate
            : this.config.playbackRate;
    }

    async _launchFreshBrowser() {
        const isExam = this.config.mode === 'exam';
        const autoHeadless = isExam ? !hasDesktopDisplay() : true;
        const headless = this._headlessOverride !== null ? this._headlessOverride : autoHeadless;
        this._examHeadless = Boolean(isExam && headless);
        if (isExam && !headless) {
            assertExamDesktopAvailable();
        }
        this.browser = new ManagedBrowser({
            browserPath: this.config.browserPath,
            cookies: loadSavedCookies(this.dataDir),
            headless,
            appMode: !isExam,
            windowSize: isExam && !headless ? '1280,900' : undefined,
            startUrl: 'about:blank',
        });
        this.browser.onExit(({ code, signal }) => {
            if (!this.running || this.stopping || this.recycling) return;
            if (this.config.mode === 'exam') {
                // 考试进度不可重建：不自动重启，直接停止并上报
                this.running = false;
                clearInterval(this.watchdogTimer);
                this.watchdogTimer = null;
                this.onLog('error', '考试模式下浏览器退出，已停止（考试进度可能丢失）');
                this.onBrowserCrashed({ code, signal });
                return;
            }
            const now = Date.now();
            this._crashRetryTimestamps = this._crashRetryTimestamps.filter((ts) => now - ts < 15 * 60 * 1000);
            if (this.lastKnownStudyUrl && this._crashRetryTimestamps.length < 3) {
                this._crashRetryTimestamps.push(now);
                this.onLog(
                    'warn',
                    `后台浏览器意外退出（code=${code ?? 'null'}, signal=${signal ?? 'none'}），正在自动重启并无缝续播（第 ${this._crashRetryTimestamps.length}/3 次）...`,
                );
                this._recycleBrowser('crash-recovery').catch((err) => {
                    if (this.stopping) return;
                    this.running = false;
                    if (this.watchdogTimer) {
                        clearInterval(this.watchdogTimer);
                        this.watchdogTimer = null;
                    }
                    this.onLog('error', `自动重启浏览器失败：${err.message}`);
                    this.onBrowserCrashed({ code, signal });
                });
                return;
            }
            this.running = false;
            if (this.watchdogTimer) {
                clearInterval(this.watchdogTimer);
                this.watchdogTimer = null;
            }
            this.onLog('error', `后台浏览器意外退出（code=${code ?? 'null'}, signal=${signal ?? 'none'}），请按 x 返回重试`);
            this.onBrowserCrashed({ code, signal });
        });
        await this.browser.launch();
        this.browserStartedAt = Date.now();
        return this.browser;
    }

    async prepareBrowser() {
        if (this.browser && !this.browser.exited) return this.browser;
        try {
            writeFileSync(this.logFile, `=== 学习通桌面 CLI 会话日志 (${new Date().toISOString()}) ===\n`, 'utf8');
        } catch {
            // ignore
        }
        this.stopping = false;
        this._crashRetryTimestamps = [];
        return this._launchFreshBrowser();
    }

    async _syncCookiesIfNeeded(force = false) {
        if (!this.browser?.pageCdp || this.browser.pageCdp.closed) return;
        const now = Date.now();
        if (!force && now - this.lastCookieSyncAt < 60000) return;
        this.lastCookieSyncAt = now;
        try {
            const cookies = await this.browser.getAllCookies();
            if (hasChaoxingAuthCookies(cookies)) {
                saveCookies(cookies, this.dataDir);
            }
        } catch {
            // ignore
        }
    }

    async loadChapters(courseUrl) {
        await this.prepareBrowser();
        return fetchCourseChapters(this.browser, courseUrl);
    }

    async startWithChapter(chapter) {
        await this.prepareBrowser();
        this.onLog('info', `正在后台打开章节：${chapter.title || chapter.studyUrl}`);
        const landedUrl = await openChapterStudyUrl(this.browser, chapter);
        return this.startMonitoring(landedUrl);
    }

    async startWithStudyUrl(studyUrl) {
        await this.prepareBrowser();
        this.onLog('info', '正在后台无头模式加载学习通课程页...');
        await this.browser.navigate(studyUrl, 20000);
        const landedUrl = await this.browser.getCurrentUrl();
        return this.startMonitoring(landedUrl);
    }

    _isAllowedExamUrl(url) {
        const u = String(url || '').trim();
        return /chaoxing\.com/i.test(u)
            || (this._allowLocalStudyUrl && /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//i.test(u));
    }

    _isActiveExamPaperUrl(url) {
        const u = String(url || '').trim();
        if (!this._isAllowedExamUrl(u)) return false;
        return /(?:reVersionTestStartNew|reVersionExamStart|doExam|reVersionTestPaper|allPaper|exam\/test\/reVersion|testStart)/i.test(u);
    }

    _isExamTabUrl(url) {
        const u = String(url || '').trim();
        if (!this._isAllowedExamUrl(u)) return false;
        return this._isActiveExamPaperUrl(u) || /(?:\/exam(?:-ans)?(?:\/|\?|$)|\/mooc-ans\/exam)/i.test(u);
    }

    async _enterExamFromCoursePage(courseUrl, examTitle = '') {
        this.onLog('info', `正在无头打开课程考试列表并定位「${examTitle || '待做考试'}」...`);
        await this.browser.navigate(courseUrl, 30000);
        const landed = await this.browser.getCurrentUrl().catch(() => courseUrl);
        if (/passport2\.chaoxing\.com\/login/i.test(landed)) {
            throw new Error('学习通登录态已失效，请先在「扫码登录」页重新扫码登录');
        }

        const beforeTabs = new Set((await this.browser.listPages().catch(() => [])).map((p) => p.id));

        await this.browser.evaluateAllFrames(`(() => {
            const navs = Array.from(document.querySelectorAll('a, li, span, div')).filter((el) => {
                if (!el.getClientRects().length) return false;
                return (el.textContent || '').replace(/\\s+/g, '') === '考试';
            });
            const target = navs.find((el) => el.tagName === 'A' && el.closest('.nav-content, .left, nav, ul, .menu, .course_nav'))
                || navs.find((el) => el.closest('.nav-content, .left, nav, ul, .menu, .course_nav'))
                || navs.find((el) => el.tagName === 'A')
                || navs[0];
            if (target) { target.click(); return true; }
            return false;
        })()`, { timeoutMs: 5000 }).catch(() => []);

        const wantedLit = JSON.stringify(String(examTitle || '').trim());
        let clicked = false;
        for (let attempt = 0; attempt < 8; attempt++) {
            await delayMs(700);
            const resList = await this.browser.evaluateAllFrames(`(() => {
                const wanted = ${wantedLit};
                const clean = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
                const visible = (el) => Boolean(el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden');
                const items = Array.from(document.querySelectorAll('.bottomList li, .examList li, .ulDiv li, .content_list li, .exam_item, tr')).filter((el) => {
                    if (!visible(el)) return false;
                    const t = clean(el.innerText);
                    return t.length >= 6 && t.length <= 600 && /(待做|去考试|进入考试|继续考试|考试|Exam)/i.test(t);
                });
                if (!items.length) return { clicked: false };
                let picked = null;
                if (wanted) {
                    picked = items.find((el) => clean(el.innerText).includes(wanted));
                } else {
                    picked = items.find((el) => /(待做|去考试|进入考试|继续考试)/.test(clean(el.innerText)) && !/已完成|已提交|已过期|未开始|任务点可参加考试/.test(clean(el.innerText)));
                }
                if (!picked) return { clicked: false };
                const btn = picked.querySelector('a, button, .btn, .examBtn, [onclick]') || picked;
                const href = btn.getAttribute?.('data') || btn.getAttribute?.('data-url') || btn.getAttribute?.('href') || '';
                btn.click();
                return { clicked: true, title: clean(picked.innerText).slice(0, 60), href };
            })()`, { timeoutMs: 5000 }).catch(() => []);
            const hit = resList.map((r) => r.value).find((v) => v && v.clicked);
            if (hit) {
                clicked = true;
                this.onLog('info', `已点击进入考试项：${hit.title || examTitle || '目标考试'}`);
                break;
            }
        }
        if (!clicked) {
            throw new Error(`未能在课程考试列表找到「${examTitle || '可参加的考试'}」，请直接粘贴考场直达链接重试`);
        }

        await delayMs(1800);
        const afterPages = await this.browser.listPages().catch(() => []);
        const newTab = afterPages.find((p) => !beforeTabs.has(p.id) && this._isAllowedExamUrl(p.url || ''));
        if (newTab) {
            await this.browser.attachToTarget(newTab);
        }
        return await this.browser.getCurrentUrl().catch(() => courseUrl);
    }

    async startExamAssist(examUrl = '', options = {}) {
        this._examSolvedSignatures.clear();
        this._examReviewMap.clear();
        this._examAttachmentState.clear();
        this._seenExamTabIds.clear();
        this._examLoginNoticeShown = false;
        this._examSubmitted = false;
        this._examAutoSubmittingNow = false;
        this.latestExamReport = null;

        const cleanUrl = String(examUrl || '').trim();
        const courseUrl = String(options?.courseUrl || '').trim();
        const examTitle = String(options?.examTitle || '').trim();
        const willBeHeadless = this._headlessOverride !== null ? this._headlessOverride : !hasDesktopDisplay();
        this._examAutoEnter = options?.autoEnterExam !== undefined
            ? Boolean(options.autoEnterExam)
            : Boolean(this._headlessOverride === null && !hasDesktopDisplay());

        if (willBeHeadless && !cleanUrl && !courseUrl) {
            throw new Error('无图形桌面服务器下无法手动点选首页，请粘贴考试链接或从课程考试列表选择具体考试启动');
        }

        await this.prepareBrowser();
        const autoSubmitOn = Boolean(this.config.deepseek?.examAutoSubmit);
        const autoNextOn = Boolean(this.config.deepseek?.examAutoNext);
        const tailHint = autoSubmitOn
            ? '初选+存疑复核后自动下一题并自动交卷'
            : (autoNextOn ? '自动下一题，交卷仍需人工操作' : '绝不覆写人工改动、绝不自动交卷');
        const modeDesc = this._examHeadless ? '服务端无头浏览器' : '本地可见浏览器窗口';

        let landed = '';
        const isCourseHomeUrl = /(?:mycourse\/stu|visit\/stucoursemiddle|\/course\/\d+)/i.test(cleanUrl);
        if (cleanUrl && isCourseHomeUrl && !this._isExamTabUrl(cleanUrl) && (this._examHeadless || Boolean(examTitle))) {
            this.onLog('info', `检测到课程主页链接，正在通过${modeDesc}自动定位并进入考试（${tailHint}）...`);
            landed = await this._enterExamFromCoursePage(cleanUrl, examTitle);
        } else if (cleanUrl) {
            this.onLog('info', `正在打开${modeDesc}进入考试辅助（${tailHint}）...`);
            await this.browser.navigate(cleanUrl, 30000);
            landed = await this.browser.getCurrentUrl();
        } else if (courseUrl) {
            this.onLog('info', `正在通过${modeDesc}从课程自动进入考试（${tailHint}）...`);
            landed = await this._enterExamFromCoursePage(courseUrl, examTitle);
        } else {
            this.onLog('info', `正在打开${modeDesc}前往学习通首页（请自行登录并点击进入考试，系统将自动追焦新标签页，${tailHint}）...`);
            await this.browser.navigate(RUNNER_CHAOXING_HOME_URL, 30000);
            landed = await this.browser.getCurrentUrl();
        }
        if (/passport2\.chaoxing\.com\/login/i.test(landed) && this._examHeadless) {
            throw new Error('学习通登录态已失效，请先在「扫码登录」页重新扫码后再启动服务端考试辅助');
        }
        if (!this._isAllowedExamUrl(landed)) {
            throw new Error(`未进入学习通页面（当前：${landed}）`);
        }
        this.running = true;
        this._loginExpiredNotified = false;
        try {
            this.lastKnownStudyUrl = landed;
            this.lastInjectedUrl = '';
            this.lastInjectedAt = 0;
            if (this.browser.currentTargetId && this._isExamTabUrl(landed)) {
                this._seenExamTabIds.add(this.browser.currentTargetId);
            }
            await this._bindPageEvents();
            await this._ensureAgentInjected(true);
            clearInterval(this.watchdogTimer);
            this.watchdogTimer = setInterval(() => { this._watchdogTick().catch(() => {}); }, 2500);
            return landed;
        } catch (err) {
            this.running = false;
            if (this.watchdogTimer) {
                clearInterval(this.watchdogTimer);
                this.watchdogTimer = null;
            }
            throw err;
        }
    }

    async startMonitoring(initialUrl = '') {
        this._cdpUnresponsiveCount = 0;
        this._lastHostActivityAt = Date.now();
        this._silentReinjectedAt = 0;
        this._loginExpiredNotified = false;
        const currentUrl = initialUrl || await this.browser.getCurrentUrl();
        if (/passport2\.chaoxing\.com\/login/i.test(currentUrl)) {
            throw new Error('登录态已失效，页面跳转到了登录页。请返回主菜单重新登录学习通。');
        }
        if (!/\/mycourse\/studentstudy/i.test(currentUrl)) {
            throw new Error(`未能进入课程播放页（当前页面：${currentUrl || '空白页'}）。请检查该小节是否已开放，或使用菜单 [2] 直接粘贴课程播放页 URL。`);
        }
        this.running = true;
        try {
            this.lastKnownStudyUrl = currentUrl;
            await this._bindPageEvents();
            await this._ensureAgentInjected(true);

            if (this.watchdogTimer) clearInterval(this.watchdogTimer);
            this.watchdogTimer = setInterval(() => {
                this._watchdogTick().catch(() => {});
            }, 3000);

            return currentUrl;
        } catch (err) {
            this.running = false;
            if (this.watchdogTimer) {
                clearInterval(this.watchdogTimer);
                this.watchdogTimer = null;
            }
            throw err;
        }
    }

    async _triggerRendererRecovery(reason, summary) {
        if (!this.running || this.stopping || this.recycling) return;
        if (this.config.mode === 'exam') {
            this.onLog('error', `${summary}（考试辅助模式禁止自动重启浏览器，请手动刷新或处理考场窗口）`);
            return;
        }
        const now = Date.now();
        this._rendererRecoveryTimestamps = this._rendererRecoveryTimestamps.filter((ts) => now - ts < 30 * 60 * 1000);
        if (this.lastKnownStudyUrl && this._rendererRecoveryTimestamps.length < 4) {
            this._rendererRecoveryTimestamps.push(now);
            this._cdpUnresponsiveCount = 0;
            this._silentReinjectedAt = 0;
            this.onLog(
                'warn',
                `${summary}，正在自动重启无头浏览器并无缝续播（30 分钟内第 ${this._rendererRecoveryTimestamps.length}/4 次）...`,
            );
            try {
                await this._recycleBrowser(reason);
                return;
            } catch (err) {
                if (this.stopping) return;
                this.onLog('error', `自动恢复无头浏览器失败：${err.message}`);
            }
        } else {
            this.onLog('error', `${summary}，自动恢复次数已达上限，已停止当前任务释放槽位，请检查课程页面后重试`);
        }
        if (this.stopping) return;
        this.running = false;
        if (this.watchdogTimer) {
            clearInterval(this.watchdogTimer);
            this.watchdogTimer = null;
        }
        if (this.browser && !this.browser.exited) {
            await this.browser.close().catch(() => {});
            this.browser = null;
        }
        this.onBrowserCrashed({ code: -1, signal: String(reason || 'RENDERER_STALL').toUpperCase() });
    }

    async _bindPageEvents() {
        for (const fn of this._cdpCleanup) {
            try { fn(); } catch { /* ignore */ }
        }
        this._cdpCleanup = [];

        const cdp = this.browser.pageCdp;
        if (!cdp || cdp.closed) return;

        await cdp.send('Runtime.addBinding', { name: '__xxtHostSend' });

        const offBinding = cdp.on('Runtime.bindingCalled', (params) => {
            if (params.name !== '__xxtHostSend') return;
            this._handleHostMessage(params.payload).catch((err) => {
                this.onLog('error', `桥接消息处理失败：${err.message}`);
            });
        });

        const offLoad = cdp.on('Page.loadEventFired', () => {
            if (!this.running) return;
            setTimeout(() => {
                this._ensureAgentInjected(false).catch(() => {});
            }, 900);
        });

        const offDom = cdp.on('Page.domContentEventFired', () => {
            if (!this.running) return;
            setTimeout(() => {
                this._ensureAgentInjected(false).catch(() => {});
            }, 1200);
        });

        const offTargetCrashed = cdp.on('Inspector.targetCrashed', () => {
            if (!this.running || this.stopping || this.recycling) return;
            this._triggerRendererRecovery('renderer-crashed', '检测到标签页渲染进程意外崩溃（Aw, Snap!）').catch(() => {});
        });

        const offJsDialog = cdp.on('Page.javascriptDialogOpening', (params) => {
            if (!this.running) return;
            const kind = params?.type || 'alert';
            const text = String(params?.message || '').replace(/\s+/g, ' ').trim().slice(0, 120);
            if (this.config.mode === 'exam') {
                if (!this._examAutoSubmittingNow) return;
                const hasUnansweredWarn = /未作答|还有\s*\d+\s*题|未填/.test(text);
                const requireNoErr = this.config.deepseek?.examSubmitRequireNoError !== false;
                if (hasUnansweredWarn && requireNoErr) {
                    this.onLog('warn', `考场交卷弹窗提示未作答题（${text}），已安全取消自动交卷`);
                    cdp.send('Page.handleJavaScriptDialog', { accept: false }, 3000).catch(() => {});
                    return;
                }
                this.onLog('info', `考试自动交卷确认原生弹窗（${text || kind}），已自动确认`);
                cdp.send('Page.handleJavaScriptDialog', { accept: true }, 3000).catch(() => {});
                return;
            }
            this.onLog('info', `检测到浏览器原生弹窗（${kind}${text ? `：${text}` : ''}），已自动确认防止页面卡死`);
            cdp.send('Page.handleJavaScriptDialog', { accept: true }, 3000).catch(() => {});
        });

        this._cdpCleanup.push(offBinding, offLoad, offDom, offTargetCrashed, offJsDialog);
    }

    async _watchdogTick() {
        if (this._watchdogBusy || !this.running || this.recycling || !this.browser || this.browser.exited) return;
        this._watchdogBusy = true;
        try {
            await this._watchdogTickInner();
        } finally {
            this._watchdogBusy = false;
        }
    }

    async _watchdogTickInner() {
        if (!this.running || this.recycling || !this.browser || this.browser.exited) return;

        if (this.config.mode === 'exam') {
            // 考试模式：自动追焦“进入考试”弹出的新考场标签页并维持注入；仍禁止后台空页、90 分钟回收与崩溃重启
            try {
                const pages = await this.browser.listPages();
                const currentTab = pages.find((p) => p.id === this.browser.currentTargetId) || null;
                const examTabs = pages.filter((p) => this._isExamTabUrl(p.url || ''));
                const paperTabs = examTabs.filter((p) => this._isActiveExamPaperUrl(p.url || ''));
                const busyFilling = this.latestTelemetry?.state === 'exam_assist';
                let nextTab = null;

                if (!currentTab) {
                    nextTab = paperTabs[paperTabs.length - 1]
                        || examTabs[examTabs.length - 1]
                        || pages.find((p) => this._isAllowedExamUrl(p.url || ''))
                        || null;
                } else if (!busyFilling) {
                    const currentIsPaper = this._isActiveExamPaperUrl(currentTab.url || '');
                    const unseenPaperTab = paperTabs.find(
                        (p) => p.id !== this.browser.currentTargetId && !this._seenExamTabIds.has(p.id),
                    );
                    const unseenExamTab = currentIsPaper
                        ? null
                        : examTabs.find((p) => p.id !== this.browser.currentTargetId && !this._seenExamTabIds.has(p.id));
                    if (unseenPaperTab) {
                        nextTab = unseenPaperTab;
                    } else if (unseenExamTab) {
                        nextTab = unseenExamTab;
                    } else if (!this._isExamTabUrl(currentTab.url || '') && (paperTabs.length > 0 || examTabs.length > 0)) {
                        nextTab = paperTabs[paperTabs.length - 1] || examTabs[examTabs.length - 1];
                    }
                }

                if (!busyFilling) {
                    for (const p of examTabs) {
                        this._seenExamTabIds.add(p.id);
                    }
                } else if (currentTab && this._isExamTabUrl(currentTab.url || '')) {
                    this._seenExamTabIds.add(currentTab.id);
                }

                if (nextTab && nextTab.id !== this.browser.currentTargetId) {
                    this.onLog('info', `检测到新打开的考场标签页，已自动切换挂载：${nextTab.title || nextTab.url}`);
                    await this.browser.attachToTarget(nextTab);
                    this.lastKnownStudyUrl = nextTab.url || this.lastKnownStudyUrl;
                    this.lastInjectedUrl = '';
                    this.lastInjectedAt = 0;
                    await this._bindPageEvents();
                    await this._ensureAgentInjected(true);
                    await this._syncCookiesIfNeeded(false);
                    return;
                }
            } catch {
                // ignore transient target query errors
            }
            await this._ensureAgentInjected(false);
            await this._syncCookiesIfNeeded(false);
            return;
        }

        // 直播回放阶段：严禁切入低功耗后台空页（会触发 isCanSwitchwindow=false 暂停），亦避开 90 分钟定时回收
        if (this.liveReplay) {
            await this.browser.bringPrimaryTabToFront().catch(() => {});
            await this._syncCookiesIfNeeded(false);
            if (!this._liveTickBusy) {
                this._liveTickBusy = true;
                try {
                    await this._tickLiveReplay();
                } finally {
                    this._liveTickBusy = false;
                }
            }
            return;
        }

        // 定期自动重启无头浏览器释放长期视频软解累积的内存（避开答题/待确认阶段）
        const curState = this.latestTelemetry?.state || '';
        if (
            this.browserRecycleMs > 0 &&
            this.browserStartedAt > 0 &&
            Date.now() - this.browserStartedAt >= this.browserRecycleMs &&
            this.lastKnownStudyUrl &&
            !this.pendingConfirm &&
            !['quiz_loading', 'quiz_thinking', 'quiz_submitting', 'waiting_confirm'].includes(curState)
        ) {
            await this._recycleBrowser('scheduled-memory-cleanup').catch(async (err) => {
                if (this.stopping) return;
                this.onLog('warn', `定时释放浏览器内存失败：${err.message}`);
                const broken = !this.browser || this.browser.exited || !this.browser.pageCdp || this.browser.pageCdp.closed;
                if (broken) {
                    if (this.browser) {
                        await this.browser.close().catch(() => {});
                        this.browser = null;
                    }
                    this.running = false;
                    if (this.watchdogTimer) {
                        clearInterval(this.watchdogTimer);
                        this.watchdogTimer = null;
                    }
                    this.onBrowserCrashed({ code: -1, signal: 'RECYCLE_FAILED' });
                }
            });
            return;
        }

        // 检查是否弹出了新的 studentstudy 标签页，并同步浏览器进程视角下的最新学习 URL
        let browserLevelStudyUrl = '';
        try {
            const pages = await this.browser.listPages();
            const studyTab = pages.find((p) => /\/mycourse\/studentstudy/i.test(p.url || ''));
            if (studyTab?.url) {
                browserLevelStudyUrl = studyTab.url;
                this.lastKnownStudyUrl = studyTab.url;
            }
            if (studyTab && studyTab.id !== this.browser.currentTargetId) {
                this.onLog('info', '检测到新打开的学习标签页，已自动切换接管');
                await this.browser.attachToTarget(studyTab);
                this._cdpUnresponsiveCount = 0;
                this._lastHostActivityAt = Date.now();
                this._silentReinjectedAt = 0;
                await this._bindPageEvents();
                await this._ensureAgentInjected(true);
                return;
            }
        } catch {
            this._cdpUnresponsiveCount++;
            if (this._cdpUnresponsiveCount >= this.rendererUnresponsiveLimit) {
                await this._triggerRendererRecovery(
                    'cdp-listpages-unresponsive',
                    '检测到无头浏览器调试接口持续无响应',
                );
            }
            return;
        }

        // 切节、播完或待确认时，优先将主标签页切回前台，避免继续对低优先级后台页发起探测
        if (this.browser.inLowCpuBgMode && (!this._isActivelyPlayingTelemetry() || this.pendingConfirm)) {
            await this.browser.bringPrimaryTabToFront().catch(() => {});
        }

        // 轻量探测标签页渲染进程是否仍响应 CDP（防止渲染主线程假死而浏览器进程存活导致永久卡死）
        if (this.browser.pageCdp && !this.browser.pageCdp.closed) {
            try {
                const probedUrl = String(
                    await this.browser.pageCdp.evaluate('location.href', { timeoutMs: this.rendererProbeTimeoutMs }) || '',
                );
                this._cdpUnresponsiveCount = 0;
                if (/\/mycourse\/studentstudy/i.test(probedUrl)) {
                    this.lastKnownStudyUrl = probedUrl;
                }
            } catch {
                if (browserLevelStudyUrl) {
                    this.lastKnownStudyUrl = browserLevelStudyUrl;
                }
                this._cdpUnresponsiveCount++;
                if (this._cdpUnresponsiveCount === 1 && this.browser.inLowCpuBgMode) {
                    await this.browser.bringPrimaryTabToFront({ force: true }).catch(() => {});
                } else if (this._cdpUnresponsiveCount === 2) {
                    this.onLog(
                        'warn',
                        `检测到页面渲染进程无响应（${this._cdpUnresponsiveCount}/${this.rendererUnresponsiveLimit}），尝试切回前台唤醒...`,
                    );
                    await this.browser.bringPrimaryTabToFront({ force: true }).catch(() => {});
                } else if (this._cdpUnresponsiveCount >= this.rendererUnresponsiveLimit) {
                    await this._triggerRendererRecovery(
                        'renderer-unresponsive',
                        '检测到无头浏览器渲染主线程持续假死无响应',
                    );
                    return;
                }
                await this._syncCookiesIfNeeded(false).catch(() => {});
                return;
            }
        } else {
            this._cdpUnresponsiveCount++;
            if (this._cdpUnresponsiveCount >= this.rendererUnresponsiveLimit) {
                await this._triggerRendererRecovery(
                    'cdp-disconnected',
                    '检测到无头浏览器页面调试通道已断开',
                );
                return;
            }
            return;
        }

        // 若渲染进程响应正常但页面控制脚本长期完全无心跳/日志，先尝试强制重新注入，仍无恢复则重启浏览器
        const nowMs = Date.now();
        const passiveStates = ['paused', 'stopped', 'completed', 'waiting_confirm', 'quiz_thinking'];
        if (
            this._lastHostActivityAt > 0 &&
            !this.pendingConfirm &&
            !passiveStates.includes(curState) &&
            /\/mycourse\/studentstudy/i.test(this.lastKnownStudyUrl)
        ) {
            const silentMs = nowMs - this._lastHostActivityAt;
            if (silentMs >= this.agentSilentRecycleMs && this._silentReinjectedAt > 0) {
                await this._triggerRendererRecovery(
                    'agent-silent-stall',
                    `检测到页面控制脚本已连续 ${Math.round(silentMs / 1000)} 秒无心跳响应`,
                );
                return;
            }
            if (silentMs >= this.agentSilentReinjectMs && this._silentReinjectedAt === 0) {
                this._silentReinjectedAt = nowMs;
                this.onLog('warn', `页面控制脚本已 ${Math.round(silentMs / 1000)} 秒无心跳，正在尝试强制重新注入接管...`);
                await this._ensureAgentInjected(true);
                await this._syncCookiesIfNeeded(false).catch(() => {});
                return;
            }
        }

        await this._ensureAgentInjected(false);
        await this._syncCookiesIfNeeded(false);

        // 播放视频稳定加载且至少前台运行 6 秒后再切至后台省电模式（避免 90 分钟回收或切节后 Chromium 延迟后台媒体加载导致 play() 超时卡死）
        if (!this._isActivelyPlayingTelemetry() || this.pendingConfirm) {
            await this.browser.bringPrimaryTabToFront().catch(() => {});
        } else if (this._bgDisabledForUrl !== this.lastKnownStudyUrl) {
            await this.browser.enterLowCpuBackgroundMode().catch(() => {});
        }
    }

    async _recycleBrowser(reason = 'scheduled-memory-cleanup') {
        if (this.recycling || !this.running || this.stopping) return;
        this.recycling = true;
        try {
            let resumeUrl = this.lastKnownStudyUrl;
            if (this.browser && !this.browser.exited) {
                await raceWithTimeout(this._syncCookiesIfNeeded(true), 4000).catch(() => {});
                const liveUrl = await this.browser.pageCdp?.evaluate(
                    'window.__xxtDesktopAgent?._getCurrentStudyUrl?.() || location.href',
                    { timeoutMs: 2500 },
                ).catch(() => '') || await this.browser.listPages()
                    .then((ps) => ps.find((p) => p.id === this.browser?.currentTargetId || /\/mycourse\/studentstudy/i.test(p.url || ''))?.url || '')
                    .catch(() => '');
                if (/\/mycourse\/studentstudy/i.test(liveUrl)) {
                    resumeUrl = liveUrl;
                    this.lastKnownStudyUrl = liveUrl;
                }
            }
            if (!resumeUrl) return;
            if (reason === 'scheduled-memory-cleanup') {
                const mins = Math.max(1, Math.round((Date.now() - this.browserStartedAt) / 60000));
                this.onLog('info', `已连续挂课 ${mins} 分钟，正在自动重启无头浏览器释放内存并无缝续播...`);
            }
            for (const fn of this._cdpCleanup) {
                try { fn(); } catch { /* ignore */ }
            }
            this._cdpCleanup = [];
            if (this.browser) {
                try {
                    if (this.browser.pageCdp && !this.browser.pageCdp.closed) {
                        await this.browser.pageCdp.evaluate(
                            'window.__xxtDesktopAgent && window.__xxtDesktopAgent.destroy()',
                            { timeoutMs: 2500 },
                        ).catch(() => {});
                    }
                } finally {
                    await this.browser.close().catch(() => {});
                    this.browser = null;
                }
            }
            this.latestTelemetry = null;
            this.liveReplay = null;
            this._liveTickBusy = false;
            this.pendingConfirm = null;
            this._loginExpiredNotified = false;
            this._bgDisabledForUrl = '';
            this._bgStallTimestamps = [];
            if (!this.running || this.stopping) return;

            await this._launchFreshBrowser();
            if (!this.running || this.stopping) {
                await this.browser?.close().catch(() => {});
                this.browser = null;
                return;
            }
            await this.browser.navigate(resumeUrl, 25000);
            if (!this.running || this.stopping) {
                await this.browser?.close().catch(() => {});
                this.browser = null;
                return;
            }
            const landed = await this.browser.getCurrentUrl().catch(() => resumeUrl);
            if (/passport2\.chaoxing\.com\/login/i.test(landed)) {
                const msg = '重启浏览器后学习通登录态已失效，请重新扫码登录';
                this.onAlert('loginExpired', msg);
                await this.browser.close().catch(() => {});
                this.browser = null;
                throw new Error(msg);
            }
            this.lastKnownStudyUrl = /\/mycourse\/studentstudy/i.test(landed) ? landed : resumeUrl;
            this.lastInjectedUrl = '';
            this.lastInjectedAt = 0;
            this._cdpUnresponsiveCount = 0;
            this._lastHostActivityAt = Date.now();
            this._silentReinjectedAt = 0;
            if (!this.running || this.stopping || !this.browser) {
                await this.browser?.close().catch(() => {});
                this.browser = null;
                return;
            }
            await this._bindPageEvents();
            if (!this.running || this.stopping || !this.browser) return;
            await this._ensureAgentInjected(true);
            const okMsg = reason === 'scheduled-memory-cleanup'
                ? '无头浏览器内存已释放并无缝恢复挂课'
                : '无头浏览器已重启并无缝恢复挂课';
            this.onLog('success', okMsg);
        } catch (err) {
            if (this.stopping || !this.running) {
                await this.browser?.close().catch(() => {});
                this.browser = null;
                return;
            }
            throw err;
        } finally {
            this.recycling = false;
        }
    }

    async _ensureAgentInjected(force = false) {
        if (!this.running || this.injecting || this.liveReplay || !this.browser?.pageCdp || this.browser.pageCdp.closed) return;
        this.injecting = true;
        try {
            const url = await this.browser.getCurrentUrl();
            const allowedHost = /chaoxing\.com/i.test(url) || (this._allowLocalStudyUrl && /^https?:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//i.test(url));
            if (!allowedHost) return;
            if (/passport2\.chaoxing\.com\/login/i.test(url)) {
                if (this.config.mode === 'exam') {
                    if (!this._examLoginNoticeShown) {
                        this._examLoginNoticeShown = true;
                        this.onLog('info', '当前位于学习通登录页，请在浏览器窗口内完成登录并进入考试页（系统持续待命，无超时限制）');
                    }
                    return;
                }
                if (!this._loginExpiredNotified) {
                    this._loginExpiredNotified = true;
                    const msg = '检测到学习通登录态失效，已跳转登录页，请返回菜单重新登录';
                    this.onLog('error', msg);
                    this.onAlert('loginExpired', msg);
                }
                return;
            }
            this._loginExpiredNotified = false;
            if (this.config.mode === 'exam') {
                this._examLoginNoticeShown = false;
            }
            const isStudyUrl = /\/mycourse\/studentstudy/i.test(url);
            if (!isStudyUrl && this.config.mode !== 'exam') return;

            const alreadyActive = await this.browser.pageCdp.evaluate(
                'Boolean(window.__xxtDesktopAgent || window.__xxtDesktopAgentBootTimer)',
            ).catch(() => false);

            if (alreadyActive && !force) return;
            if (!force && url === this.lastInjectedUrl && Date.now() - this.lastInjectedAt < 4000) return;

            // 确保重新绑定 __xxtHostSend（整页跳转后需要重新绑定）
            await this.browser.pageCdp.send('Runtime.addBinding', { name: '__xxtHostSend' }).catch(() => {});

            const dsExam = this.config.deepseek || {};
            const doubtModels = Array.isArray(dsExam.examDoubtReviewModels)
                ? dsExam.examDoubtReviewModels.map((m) => String(m || '').trim()).filter(Boolean)
                : [];
            const script = buildPageAgentScript({
                mode: this.config.mode,
                playbackRate: this.getEffectivePlaybackRate(),
                autoAdvanceNoVideo: this.config.autoAdvanceNoVideo,
                autoCompleteDocAudio: this.config.autoCompleteDocAudio !== false,
                docStepMs: this.docStepMs,
                autoSubmit: this.config.deepseek.autoSubmit,
                confirmSubjective: this.config.deepseek.confirmSubjective === true,
                osMuted: this.config.mode !== 'exam',
                examBatchSize: this.examBatchSize,
                examSolvedSignatures: this.config.mode === 'exam' ? Array.from(this._examSolvedSignatures) : [],
                examAutoNext: this.config.mode === 'exam' && dsExam.examAutoNext === true,
                examAutoSubmit: this.config.mode === 'exam' && dsExam.examAutoSubmit === true,
                examSubmitRequireNoError: dsExam.examSubmitRequireNoError !== false,
                examHasDoubtReview: doubtModels.length > 0,
                examAlreadySubmitted: Boolean(this._examSubmitted),
                examAutoEnter: Boolean(this._examAutoEnter),
            });
            await this.browser.pageCdp.evaluate(script, { returnByValue: false });
            this.lastInjectedUrl = url;
            this.lastInjectedAt = Date.now();
        } finally {
            this.injecting = false;
        }
    }

    async _resolveInPage(requestId, payload, errorMessage = '') {
        if (!this.browser?.pageCdp || this.browser.pageCdp.closed) return;
        const expr = `window.__xxtResolveHost && window.__xxtResolveHost(${JSON.stringify(requestId)}, ${JSON.stringify(payload ?? null)}, ${JSON.stringify(errorMessage || '')})`;
        await this.browser.pageCdp.evaluate(expr, { returnByValue: false }).catch(() => {});
    }

    async _handleHostMessage(rawPayload) {
        let msg;
        try {
            msg = JSON.parse(rawPayload);
        } catch {
            return;
        }
        if (!msg || !msg.type) return;
        this._lastHostActivityAt = Date.now();
        this._cdpUnresponsiveCount = 0;
        this._silentReinjectedAt = 0;

        if (msg.type === 'log') {
            this.onLog(msg.level || 'info', msg.message || '');
            // 极少数无音轨静默视频若在后台模式下反复停滞，自动切回前台播放该节（下节自动恢复省电）
            if (this.browser?.inLowCpuBgMode && /no-progress/.test(String(msg.message || ''))) {
                const now = Date.now();
                this._bgStallTimestamps = this._bgStallTimestamps.filter((ts) => now - ts < 30000);
                this._bgStallTimestamps.push(now);
                if (this._bgStallTimestamps.length >= 2) {
                    this._bgDisabledForUrl = this.lastKnownStudyUrl;
                    this._bgStallTimestamps = [];
                    this.browser.bringPrimaryTabToFront().catch(() => {});
                    this.onLog('info', '检测到当前视频在后台省电模式下未推进（可能为无音轨视频），已自动切回前台播放本节');
                }
            }
            return;
        }

        if (msg.type === 'telemetry') {
            this.latestTelemetry = msg;
            if (msg.url && /\/mycourse\/studentstudy/i.test(msg.url)) {
                this.lastKnownStudyUrl = msg.url;
            }
            this.onTelemetry(msg);
            return;
        }

        if (msg.type === 'quizAnswers') {
            this.onQuizAnswers(msg.answers || [], msg.model || '');
            return;
        }

        if (msg.type === 'quizResult') {
            this.onLog('success', `测验结果：${msg.gradeText || '已完成'}（共 ${msg.count || 0} 题）`);
            const meta = this._lastQuizMeta || {};
            this._lastQuizMeta = null;
            this.onQuizRecord({
                kind: 'chapter',
                courseName: this.courseName || this.config.lastCourseName || '',
                chapterTitle: msg.chapterTitle || this.latestTelemetry?.title || '',
                questionCount: Number(msg.count || 0),
                score: (msg.score !== null && msg.score !== undefined && msg.score !== '' && Number.isFinite(Number(msg.score)))
                    ? Number(msg.score)
                    : null,
                gradeText: msg.gradeText || '',
                model: meta.model || this.config.deepseek?.model || '',
                usedVision: Boolean(meta.usedVision),
                promptTokens: meta.promptTokens || 0,
                completionTokens: meta.completionTokens || 0,
                totalTokens: meta.totalTokens || 0,
                elapsedMs: meta.elapsedMs || 0,
            });
            return;
        }

        if (msg.type === 'alert') {
            this.onAlert(msg.alertType || 'pausedOrError', msg.message || '');
            return;
        }

        if (msg.type === 'courseCompleted') {
            this.onCourseCompleted();
            return;
        }

        if (msg.type === 'startLiveReplay') {
            if (
                this._skipLiveOnceUrl &&
                Date.now() - this._skipLiveOnceAt < 30000 &&
                msg.studyUrl === this._skipLiveOnceUrl
            ) {
                this._skipLiveOnceUrl = '';
                this._skipLiveOnceAt = 0;
                this.onLog('info', '跳过已手动跳过的直播回放小节，继续进入下一节...');
                await this.browser?.pageCdp?.evaluate(
                    'window.__xxtDesktopAgent && window.__xxtDesktopAgent.nextUnit(true)',
                ).catch(() => {});
                return;
            }
            if (this._failedLiveUrls.has(msg.studyUrl)) {
                this.onLog('warn', '当前直播回放小节此前加载失败，已安全暂停以防循环（可点「下一节」跳过或「重新接管」重试）');
                await this.browser?.pageCdp?.evaluate(
                    'if (window.__xxtDesktopAgent) { window.__xxtDesktopAgent._liveTaskBusy = false; window.__xxtDesktopAgent._setState("stopped"); }',
                ).catch(() => {});
                return;
            }
            await this._startLiveReplay(msg);
            return;
        }

        if (msg.type === 'examReviewReport') {
            const items = Array.isArray(msg.items) ? msg.items : [];
            for (const item of items) {
                if (!item || typeof item !== 'object') continue;
                const sig = String(item.signature || `item_${item.questionNo || this._examReviewMap.size + 1}`);
                this._examSolvedSignatures.add(sig);
                this._examReviewMap.set(sig, { ...item, signature: sig });
            }
            const report = buildExamReviewReport(Array.from(this._examReviewMap.values()), {
                examTitle: msg.examTitle || this.latestExamReport?.examTitle || this.courseName || '在线考试',
                model: msg.model || this.latestExamReport?.model || this.config.deepseek?.model || '',
                usedVision: Boolean(msg.usedVision || this.latestExamReport?.usedVision),
                updatedAt: new Date().toISOString(),
            });
            this.latestExamReport = report;
            this.onExamReviewReport(report);
            return;
        }

        if (msg.type === 'askDeepSeek') {
            const isExamMode = Boolean(msg.examMode) || this.config.mode === 'exam';
            const isVideoQuiz = !isExamMode && Boolean(msg.isVideoQuiz);
            try {
                const reqStartedAt = Date.now();
                const visionMode = this.config.deepseek?.visionQuiz || 'auto';
                const shouldCaptureVision = !isVideoQuiz && (
                    visionMode === 'always' ||
                    (visionMode !== 'off' && Boolean(msg.needsVision))
                );
                let questionImages = null;
                if (shouldCaptureVision && this.browser?.pageCdp && !this.browser.pageCdp.closed) {
                    const shotRes = await this._captureQuizQuestionImages(msg.questions || []);
                    questionImages = shotRes.images;
                    if (questionImages.size > 0) {
                        const kb = Math.max(1, Math.round(shotRes.totalBytes / 1024));
                        this.onLog(
                            'info',
                            `已截取 ${questionImages.size}/${(msg.questions || []).length} 道高清题图（共 ${shotRes.sliceCount} 张 / ${kb} KB），交由视觉模型识题作答...`,
                        );
                    } else {
                        this.onLog('warn', '题图截取未命中可视区域，回退纯文本模式请求 DeepSeek');
                    }
                }
                const contextParts = [];
                const activeCourseTitle = this.courseName || this.config.lastCourseName || '';
                if (activeCourseTitle) contextParts.push(`课程：超星学习通《${activeCourseTitle}》`);
                if (msg.parentChapterTitle) contextParts.push(`所属大章：${msg.parentChapterTitle}`);
                const chTitle = msg.chapterTitle || msg.examTitle || this.latestTelemetry?.title || '';
                if (chTitle) contextParts.push(isExamMode ? `当前试卷：${chTitle}` : `当前小节：${chTitle}`);
                if (msg.chapterOutline) contextParts.push(`相邻章节大纲：${msg.chapterOutline}`);
                const dsOptions = {
                    onLog: (level, text) => this.onLog(level, text),
                    questionImages,
                    hasEncryptedFont: Boolean(msg.hasEncryptedFont),
                    courseContext: contextParts.join('；'),
                    isVideoQuiz,
                    examMode: isExamMode,
                };
                if (this._fetchImpl) dsOptions.fetchImpl = this._fetchImpl;
                const result = await requestDeepSeekAnswers(msg.questions, this.config.deepseek, dsOptions);
                const elapsedMs = Date.now() - reqStartedAt;
                const tokens = result.usage?.total_tokens ? `（tokens: ${result.usage.total_tokens}）` : '';
                const modeTag = result.usedVision ? ' · 视觉识题' : '';
                this.onLog('success', `AI（${result.model}${modeTag}）返回完整答案${tokens}`);
                const meta = {
                    model: result.model || this.config.deepseek?.model || '',
                    usedVision: Boolean(result.usedVision),
                    promptTokens: Number(result.usage?.prompt_tokens || 0),
                    completionTokens: Number(result.usage?.completion_tokens || 0),
                    totalTokens: Number(result.usage?.total_tokens || 0),
                    elapsedMs,
                };
                if (isExamMode) {
                    const stageUsages = Array.isArray(result.stageUsages) && result.stageUsages.length > 0
                        ? result.stageUsages
                        : [{ stage: 'primary', model: meta.model, questionCount: (msg.questions || []).length, usedVision: meta.usedVision, usage: result.usage }];
                    for (const su of stageUsages) {
                        const suTag = su.stage === 'escalation' ? '存疑复核' : '初选';
                        this.onQuizRecord({
                            kind: 'exam',
                            courseName: activeCourseTitle || '考试辅助',
                            chapterTitle: chTitle || '在线考试',
                            questionCount: Number(su.questionCount || (msg.questions || []).length),
                            score: null,
                            gradeText: msg.batchLabel ? `考试${suTag} (${msg.batchLabel})` : `考试${suTag}`,
                            model: su.model || meta.model,
                            usedVision: Boolean(su.usedVision),
                            promptTokens: Number(su.usage?.prompt_tokens || 0),
                            completionTokens: Number(su.usage?.completion_tokens || 0),
                            totalTokens: Number(su.usage?.total_tokens || 0),
                            elapsedMs: su.stage === 'primary' ? elapsedMs : 0,
                        });
                    }
                } else if (isVideoQuiz) {
                    this.onQuizRecord({
                        kind: 'video',
                        courseName: activeCourseTitle,
                        chapterTitle: chTitle,
                        questionCount: (msg.questions || []).length,
                        score: null,
                        gradeText: '视频弹题',
                        ...meta,
                    });
                } else {
                    this._lastQuizMeta = meta;
                }
                await this._resolveInPage(msg.requestId, result);
            } catch (err) {
                this.onLog('error', `DeepSeek 调用失败：${err.message}`);
                if (!isVideoQuiz && !isExamMode) {
                    this.onAlert('pausedOrError', `章节测验 DeepSeek 调用失败：${err.message}`);
                }
                await this._resolveInPage(msg.requestId, null, err.message);
            }
            return;
        }

        if (msg.type === 'prepareExamAttachment' && msg.requestId) {
            try {
                const res = await this._handlePrepareExamAttachment(msg);
                await this._resolveInPage(msg.requestId, res);
            } catch (err) {
                this.onLog('error', `附件题处理失败（第 ${msg.questionNo || '?'} 题）：${err?.message || err}`);
                await this._resolveInPage(msg.requestId, null, err?.message || String(err));
            }
            return;
        }

        if (msg.type === 'examAttachmentUploadedManual') {
            const sig = String(msg.signature || '').trim();
            const files = Array.isArray(msg.files) ? msg.files.filter(Boolean) : [];
            if (sig && this._examReviewMap.has(sig)) {
                const prev = this._examReviewMap.get(sig);
                if (prev.tier === 'upload_pending' || prev.tier === 'upload_manual') {
                    const updated = {
                        ...prev,
                        tier: 'upload_done',
                        status: 'upload_done',
                        answer: files.length ? `已传：${files.join(', ')}` : (prev.answer || '已手动上传'),
                        voteSummary: '已检测到手动上传附件',
                        error: '',
                        attachment: {
                            ...(prev.attachment || {}),
                            status: 'uploaded',
                            uploadedAt: new Date().toISOString(),
                        },
                    };
                    this._examReviewMap.set(sig, updated);
                    this._emitExamReviewReportUpdate();
                    this.onLog('success', `检测到第 ${prev.questionNo} 题已在考场手动上传附件（${files.join(', ') || '已上传'}）`);
                }
            }
            return;
        }

        if (msg.type === 'checkExamReadyToSubmit' && msg.requestId) {
            const counts = this.latestExamReport?.counts || { total: 0, error: 0, uploadUnfinished: 0, arbitrated: 0, majority: 0, unanimous: 0 };
            const requireNoError = this.config.deepseek?.examSubmitRequireNoError !== false;
            const totalCount = Number(counts.total || 0);
            const errorCount = Number(counts.error || 0);
            const uploadUnfinished = Number(counts.uploadUnfinished || ((counts.upload_manual || 0) + (counts.upload_pending || 0)));
            const allowSubmit = Boolean(this.config.deepseek?.examAutoSubmit === true)
                && !this._examSubmitted
                && totalCount > 0
                && uploadUnfinished === 0
                && (!requireNoError || errorCount === 0);
            let reason = '';
            if (!allowSubmit) {
                if (this._examSubmitted) reason = '已执行过交卷';
                else if (totalCount === 0) reason = '尚未积累已审核题目';
                else if (uploadUnfinished > 0) reason = `全卷仍有 ${uploadUnfinished} 道附件上传题尚未确认上传，已安全暂停自动交卷（请在考试核对副窗预览并上传后点「继续自动交卷」）`;
                else if (requireNoError && errorCount > 0) reason = `全卷仍有 ${errorCount} 道异常未填题，已安全拦截自动交卷`;
                else reason = '未启用自动交卷';
            }
            this._examAutoSubmittingNow = allowSubmit;
            await this._resolveInPage(msg.requestId, {
                allowSubmit,
                reason,
                counts,
            });
            return;
        }

        if (msg.type === 'examSubmitAborted') {
            this._examAutoSubmittingNow = false;
            this.onAlert('pausedOrError', msg.message || '自动交卷未通过安全检查，请人工核对交卷');
            return;
        }

        if (msg.type === 'examSubmitted') {
            if (this._examSubmitted) return;
            this._examSubmitted = true;
            this._examAutoSubmittingNow = false;
            const counts = this.latestExamReport?.counts || {};
            const summary = `考试已自动完成交卷（共 ${counts.total || 0} 题${counts.unanimous ? `，一致 ${counts.unanimous} 题` : ''}${msg.gradeText ? `，${msg.gradeText}` : ''}）`;
            this.onLog('success', summary);
            this.onCourseCompleted({ isExam: true, summary, counts, gradeText: msg.gradeText || '' });
            return;
        }

        if (msg.type === 'confirmQuizSubmit') {
            this.pendingConfirm = {
                requestId: msg.requestId,
                answers: msg.answers || [],
            };
            if (this.onQuizConfirmNeeded) {
                this.onQuizConfirmNeeded(this.pendingConfirm);
            } else {
                await this._resolveInPage(msg.requestId, { submit: true });
                this.pendingConfirm = null;
            }
        }
    }

    async resolvePendingConfirm(shouldSubmit) {
        if (!this.pendingConfirm) return false;
        const { requestId } = this.pendingConfirm;
        this.pendingConfirm = null;
        await this._resolveInPage(requestId, { submit: Boolean(shouldSubmit) });
        return true;
    }

    _emitExamReviewReportUpdate(extraMeta = {}) {
        const report = buildExamReviewReport(Array.from(this._examReviewMap.values()), {
            examTitle: extraMeta.examTitle || this.latestExamReport?.examTitle || this.courseName || '在线考试',
            model: extraMeta.model || this.latestExamReport?.model || this.config.deepseek?.model || '',
            usedVision: Boolean(extraMeta.usedVision || this.latestExamReport?.usedVision),
            updatedAt: new Date().toISOString(),
        });
        this.latestExamReport = report;
        this.onExamReviewReport(report);
        return report;
    }

    async _downloadExamMaterials(materialLinks = []) {
        const links = Array.isArray(materialLinks) ? materialLinks.slice(0, 3) : [];
        if (!links.length) return { materials: [], materialsText: '', hasUnsupportedBinary: false };

        let cookies = [];
        try {
            cookies = await this.browser?.getAllCookies?.();
        } catch { /* ignore */ }
        if (!Array.isArray(cookies) || !cookies.length) {
            cookies = loadSavedCookies(this.dataDir);
        }

        const fetchImpl = this._fetchImpl || fetch;
        const materials = [];
        const textBlocks = [];
        let hasUnsupportedBinary = false;

        for (const link of links) {
            const url = String(link?.url || '').trim();
            const fallbackName = String(link?.name || 'material').trim() || 'material';
            if (!/^https?:\/\//i.test(url)) continue;
            try {
                const cookieHeader = runnerCookieHeaderForUrl(cookies, url);
                const resp = await fetchImpl(url, {
                    method: 'GET',
                    headers: {
                        ...(cookieHeader ? { Cookie: cookieHeader } : {}),
                        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
                    },
                    signal: AbortSignal.timeout(20000),
                });
                if (!resp.ok) {
                    materials.push({ name: fallbackName, summary: `下载失败（HTTP ${resp.status}）`, supported: false });
                    continue;
                }
                const disp = String(resp.headers?.get?.('content-disposition') || '');
                const dispName = disp.match(/filename\*?=(?:UTF-8''|")?([^";\r\n]+)/i)?.[1] || '';
                let fileName = fallbackName;
                if (dispName) {
                    try { fileName = decodeURIComponent(dispName.replace(/"/g, '').trim()); } catch { fileName = dispName.replace(/"/g, '').trim(); }
                }
                const arrBuf = await resp.arrayBuffer();
                if (arrBuf.byteLength > 8 * 1024 * 1024) {
                    hasUnsupportedBinary = true;
                    materials.push({ name: fileName, summary: '素材超过 8MB，跳过自动解析', supported: false });
                    continue;
                }
                const buf = Buffer.from(arrBuf);
                const inspected = inspectMaterialFile(buf, fileName);
                materials.push({ name: inspected.filename, summary: inspected.summary, supported: inspected.supported });
                if (inspected.supported && inspected.text) {
                    textBlocks.push(`【素材文件：${inspected.filename}】\n${inspected.text}`);
                } else {
                    hasUnsupportedBinary = true;
                }
            } catch (err) {
                materials.push({ name: fallbackName, summary: `下载异常：${err?.message || err}`, supported: false });
            }
        }

        return {
            materials,
            materialsText: textBlocks.join('\n\n').slice(0, 12000),
            hasUnsupportedBinary,
        };
    }

    async _generateAndMaterializeAttachment(ctx, { userInstruction = '', forceUpload = false } = {}) {
        const qInfo = ctx.questionInfo || {};
        const reqStartedAt = Date.now();
        const attModel = resolveExamAttachmentModel(this.config.deepseek);
        this.onLog('info', `第 ${qInfo.questionNo || '?'} 题正在调用 ${attModel} 分析并生成考试附件...`);

        const dsOpts = {
            model: attModel,
            courseContext: ctx.courseContext || '',
            stemImageDataUrls: ctx.stemImageDataUrls || [],
            userInstruction,
        };
        if (this._fetchImpl) dsOpts.fetchImpl = this._fetchImpl;

        const gen = await requestExamAttachmentGeneration({
            ...qInfo,
            materialsText: ctx.materialsText || '',
        }, this.config.deepseek, dsOpts);

        if (gen.usage) {
            this.onQuizRecord({
                kind: 'exam',
                courseName: this.courseName || '考试辅助',
                chapterTitle: ctx.examTitle || '在线考试',
                questionCount: 1,
                score: null,
                gradeText: `考试附件生成(第${qInfo.questionNo || '?'}题)`,
                model: gen.model || attModel,
                usedVision: Boolean(gen.usedVision),
                promptTokens: Number(gen.usage.prompt_tokens || 0),
                completionTokens: Number(gen.usage.completion_tokens || 0),
                totalTokens: Number(gen.usage.total_tokens || 0),
                elapsedMs: Date.now() - reqStartedAt,
            });
        }

        // 双重判定确认：如果带文本框且 AI 判断不需要上传附件（重生成时强制保留附件流程）
        if (!forceUpload && !gen.requiresUpload && qInfo.hasTextField) {
            return {
                requiresUpload: false,
                companionText: gen.companionText || gen.summary || '',
                summary: gen.summary || '',
            };
        }

        const qDir = join(this._examAttachmentDir, `q${qInfo.questionNo || 'x'}_${Date.now()}`);
        const renderHtmlToPdf = this.browser?.browserCdp && !this.browser.browserCdp.closed
            ? (html) => this.browser.renderHtmlOffscreen(html, { mode: 'pdf' })
            : null;
        const renderHtmlToPng = this.browser?.browserCdp && !this.browser.browserCdp.closed
            ? (html, opts) => this.browser.renderHtmlOffscreen(html, { mode: opts?.format || 'png', width: opts?.width || 900, height: opts?.height || 640 })
            : null;

        if (gen.needsManual) {
            const attachment = {
                status: 'manual',
                format: gen.format || '',
                fileName: '',
                filePath: '',
                auxDxfPath: '',
                sizeBytes: 0,
                previewDataUrl: '',
                previewText: gen.summary || '',
                summary: gen.summary || '',
                complexity: gen.complexity || 'high',
                needsManual: true,
                manualReason: gen.manualReason || '本题图纸/工程过于复杂，建议人工绘制或制作后手动上传',
                selfCheckNote: '',
                odaConverted: false,
                model: gen.model || attModel,
                notes: [],
                materials: ctx.materials || [],
                userInstruction,
                companionText: gen.companionText || '',
            };
            ctx.spec = gen.spec;
            ctx.attachment = attachment;
            return {
                requiresUpload: true,
                tier: 'upload_manual',
                voteSummary: '复杂图纸/素材 · 建议人工上传',
                companionText: gen.companionText || '',
                attachment,
            };
        }

        let activeGen = gen;
        let currentSpec = {
            ...(gen.spec || {}),
            format: gen.format || gen.spec?.format || 'docx',
            filename: gen.filename || gen.spec?.filename || '',
            summary: gen.summary || gen.spec?.summary || '',
        };

        let mat = await materializeAttachmentSpec(currentSpec, {
            outDir: qDir,
            odaConverterPath: this.config.odaConverterPath || '',
            renderHtmlToPdf,
            renderHtmlToPng,
        });

        let selfCheckNote = '';
        let needsManualAfterCheck = false;
        let manualReasonAfterCheck = '';
        const isVisualFormat = ['dxf', 'dwg', 'cad', 'png', 'jpg', 'jpeg', 'image'].includes(mat.format);

        // CAD / 图表 1 轮视觉自检闭环
        if (isVisualFormat && /^data:image\/(png|jpe?g|webp);base64,/i.test(mat.previewDataUrl || '')) {
            this.onLog('info', `第 ${qInfo.questionNo || '?'} 题正在对生成的 ${mat.fileName} 执行 1 轮视觉自检...`);
            const checkOpts = { model: attModel };
            if (this._fetchImpl) checkOpts.fetchImpl = this._fetchImpl;
            const check = await requestExamAttachmentVisualCheck({
                question: qInfo.question,
                format: mat.format,
                summary: activeGen.summary,
                stemImageDataUrls: ctx.stemImageDataUrls || [],
                previewDataUrl: mat.previewDataUrl,
            }, this.config.deepseek, checkOpts);

            if (check.usage) {
                this.onQuizRecord({
                    kind: 'exam',
                    courseName: this.courseName || '考试辅助',
                    chapterTitle: ctx.examTitle || '在线考试',
                    questionCount: 1,
                    score: null,
                    gradeText: `附件视觉自检(第${qInfo.questionNo || '?'}题)`,
                    model: check.model || attModel,
                    usedVision: true,
                    promptTokens: Number(check.usage.prompt_tokens || 0),
                    completionTokens: Number(check.usage.completion_tokens || 0),
                    totalTokens: Number(check.usage.total_tokens || 0),
                    elapsedMs: 0,
                });
            }

            if (check.needsManual) {
                needsManualAfterCheck = true;
                manualReasonAfterCheck = check.issues || '视觉自检认为本题图形复杂度超出自动绘图边界，建议人工绘制';
                selfCheckNote = `视觉自检未通过：${manualReasonAfterCheck}`;
            } else if (!check.pass && check.fixPrompt) {
                this.onLog('warn', `第 ${qInfo.questionNo || '?'} 题视觉自检发现偏差（${check.issues || '需修正'}），正在自动修正 1 轮...`);
                try {
                    const revStartedAt = Date.now();
                    const revGen = await requestExamAttachmentGeneration({
                        ...qInfo,
                        materialsText: ctx.materialsText || '',
                    }, this.config.deepseek, {
                        ...dsOpts,
                        previousSpec: currentSpec,
                        visualFeedback: `${check.issues || ''}\n修正要求：${check.fixPrompt}`,
                    });
                    if (revGen.usage) {
                        this.onQuizRecord({
                            kind: 'exam',
                            courseName: this.courseName || '考试辅助',
                            chapterTitle: ctx.examTitle || '在线考试',
                            questionCount: 1,
                            score: null,
                            gradeText: `附件视觉修正(第${qInfo.questionNo || '?'}题)`,
                            model: revGen.model || attModel,
                            usedVision: Boolean(revGen.usedVision),
                            promptTokens: Number(revGen.usage.prompt_tokens || 0),
                            completionTokens: Number(revGen.usage.completion_tokens || 0),
                            totalTokens: Number(revGen.usage.total_tokens || 0),
                            elapsedMs: Date.now() - revStartedAt,
                        });
                    }
                    if (!revGen.needsManual && revGen.spec && Object.keys(revGen.spec).length > 0) {
                        activeGen = revGen;
                        currentSpec = {
                            ...revGen.spec,
                            format: revGen.format || currentSpec.format,
                            filename: revGen.filename || currentSpec.filename,
                            summary: revGen.summary || currentSpec.summary,
                        };
                        mat = await materializeAttachmentSpec(currentSpec, {
                            outDir: join(qDir, 'rev1'),
                            odaConverterPath: this.config.odaConverterPath || '',
                            renderHtmlToPdf,
                            renderHtmlToPng,
                        });
                        selfCheckNote = `视觉自检发现「${check.issues || '细节偏差'}」，已自动修正 1 轮（请核对预览图）`;
                    } else if (revGen.needsManual) {
                        activeGen = revGen;
                        needsManualAfterCheck = true;
                        manualReasonAfterCheck = revGen.manualReason || check.issues || '修正后仍建议人工绘制';
                        selfCheckNote = `视觉自检建议人工处理：${manualReasonAfterCheck}`;
                    }
                } catch {
                    selfCheckNote = `视觉自检提示：${check.issues || '请人工核对预览图'}`;
                }
            } else if (!check.skipped) {
                selfCheckNote = check.issues ? `视觉自检通过：${check.issues}` : '视觉自检通过：图面与题意一致';
            }
        }

        const wantDwgMissingOda = (activeGen.format === 'dwg' || /\.dwg$/i.test(activeGen.filename || '')) && !mat.odaConverted && /\.dxf$/i.test(mat.fileName);
        const tier = (needsManualAfterCheck || wantDwgMissingOda) ? 'upload_manual' : 'upload_pending';
        const attachment = {
            status: tier === 'upload_manual' ? 'manual' : 'ready',
            format: mat.format,
            fileName: mat.fileName,
            filePath: mat.filePath,
            auxDxfPath: mat.auxDxfPath || '',
            sizeBytes: mat.sizeBytes,
            previewDataUrl: mat.previewDataUrl,
            previewText: mat.previewText,
            summary: activeGen.summary || mat.previewText,
            complexity: activeGen.complexity || 'medium',
            needsManual: tier === 'upload_manual',
            manualReason: manualReasonAfterCheck || (wantDwgMissingOda ? '题目要求 .dwg 但本机未检测到 ODA File Converter，已先生成可预览的 .dxf 图纸（可在设置页安装 ODA 自动转 .dwg 或手动转换后上传）' : ''),
            selfCheckNote,
            odaConverted: Boolean(mat.odaConverted),
            model: activeGen.model || attModel,
            notes: mat.notes || [],
            materials: ctx.materials || [],
            userInstruction,
            companionText: activeGen.companionText || '',
        };
        ctx.spec = currentSpec;
        ctx.attachment = attachment;

        this.onLog(
            tier === 'upload_manual' ? 'warn' : 'success',
            `第 ${qInfo.questionNo || '?'} 题附件已生成：${mat.fileName}（${Math.max(1, Math.round(mat.sizeBytes / 1024))} KB）${tier === 'upload_manual' ? ' · 建议人工核对/转换' : ' · 请在副窗预览确认后上传'}`,
        );

        return {
            requiresUpload: true,
            tier,
            voteSummary: tier === 'upload_manual' ? '附件需人工核对/转换' : `已生成 ${mat.fileName} · 待确认上传`,
            companionText: activeGen.companionText || '',
            attachment,
        };
    }

    async _handlePrepareExamAttachment(msg) {
        const sig = String(msg.signature || '').trim();
        let stemImageDataUrls = [];
        const visionMode = this.config.deepseek?.visionQuiz || 'auto';
        if (
            visionMode !== 'off' &&
            (Boolean(msg.hasImage) || visionMode === 'always') &&
            this.browser?.pageCdp &&
            !this.browser.pageCdp.closed
        ) {
            const shotRes = await this._captureQuizQuestionImages([{ id: 1, hasImage: true }]).catch(() => null);
            const imgs = shotRes?.images?.get?.(1);
            if (Array.isArray(imgs) && imgs.length > 0) {
                stemImageDataUrls = imgs.map((b64) => (String(b64).startsWith('data:') ? b64 : `data:image/png;base64,${b64}`));
            }
        }

        const matRes = await this._downloadExamMaterials(msg.materialLinks || []);
        if (matRes.materials.length > 0) {
            this.onLog('info', `第 ${msg.questionNo || '?'} 题解析到 ${matRes.materials.length} 个题干素材：${matRes.materials.map((m) => `${m.name}(${m.summary})`).join('；')}`);
        }

        const ctx = {
            signature: sig,
            examTitle: msg.examTitle || this.latestExamReport?.examTitle || '在线考试',
            courseContext: [
                this.courseName ? `课程：超星学习通《${this.courseName}》` : '',
                msg.examTitle ? `当前试卷：${msg.examTitle}` : '',
            ].filter(Boolean).join('；'),
            questionInfo: {
                questionNo: msg.questionNo,
                type: msg.questionType || msg.kind || '操作题',
                question: msg.question,
                hasTextField: Boolean(msg.hasTextField),
                hasUploadControl: msg.hasUploadControl !== false,
                acceptExts: msg.acceptExts || [],
                uploadHints: msg.uploadHints || '',
            },
            stemImageDataUrls,
            materials: matRes.materials,
            materialsText: matRes.materialsText,
            hasUnsupportedBinary: matRes.hasUnsupportedBinary,
            spec: null,
            attachment: null,
        };
        this._examAttachmentState.set(sig, ctx);

        // 若题干唯一素材是无法解析的复杂二进制文件（例如原始 .dwg 模板），直接提示人工处理
        if (matRes.hasUnsupportedBinary && !matRes.materialsText && matRes.materials.some((m) => /\.(dwg|psd|rar|7z|sldprt)$/i.test(m.name))) {
            const badList = matRes.materials.filter((m) => !m.supported).map((m) => `${m.name}（${m.summary}）`).join('；');
            const attachment = {
                status: 'manual',
                format: '',
                fileName: '',
                filePath: '',
                auxDxfPath: '',
                sizeBytes: 0,
                previewDataUrl: '',
                previewText: badList,
                summary: `题干包含复杂二进制模板素材：${badList}`,
                complexity: 'high',
                needsManual: true,
                manualReason: `题干要求基于复杂二进制素材修改（${badList}），无法自动解析，请手动下载修改后上传`,
                selfCheckNote: '',
                odaConverted: false,
                model: '',
                notes: [],
                materials: matRes.materials,
                userInstruction: '',
                companionText: '',
            };
            ctx.attachment = attachment;
            return {
                requiresUpload: true,
                tier: 'upload_manual',
                voteSummary: '二进制模板素材 · 需人工处理',
                companionText: '',
                attachment,
            };
        }

        return await this._generateAndMaterializeAttachment(ctx);
    }

    async regenerateExamAttachment(signature, userInstruction = '') {
        const sig = String(signature || '').trim();
        const ctx = this._examAttachmentState.get(sig);
        if (!ctx) throw new Error('未找到该附件题的生成上下文，请重新进入考场或手动上传');
        const res = await this._generateAndMaterializeAttachment(ctx, {
            userInstruction: String(userInstruction || '').trim(),
            forceUpload: true,
        });
        const prev = this._examReviewMap.get(sig);
        if (prev) {
            this._examReviewMap.set(sig, {
                ...prev,
                tier: res.tier || 'upload_pending',
                status: res.tier || 'upload_pending',
                answer: res.attachment?.fileName || prev.answer,
                voteSummary: res.voteSummary || prev.voteSummary,
                analysis: res.attachment?.summary || res.attachment?.manualReason || prev.analysis,
                error: res.tier === 'upload_manual' ? (res.attachment?.manualReason || '') : '',
                attachment: {
                    ...(prev.attachment || {}),
                    ...(res.attachment || {}),
                },
            });
            this._emitExamReviewReportUpdate();
        }
        return res;
    }

    _assertSandboxedAttachmentPath(targetPath) {
        const root = resolve(this._examAttachmentDir);
        const resolved = resolve(String(targetPath || '').trim());
        const normalizedRoot = process.platform === 'win32' ? root.toLowerCase() : root;
        const normalizedTarget = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
        if (!normalizedTarget.startsWith(normalizedRoot + sep)) {
            throw new Error('拒绝访问附件沙箱目录以外的文件路径');
        }
        return resolved;
    }

    async setExamAttachmentLocalFile(signature, localFilePath) {
        const sig = String(signature || '').trim();
        const prev = this._examReviewMap.get(sig);
        if (!prev) throw new Error('未找到对应的考试附件题记录');
        const rawPath = String(localFilePath || '').trim();
        if (!rawPath) throw new Error('请选择有效的本地文件');
        const absPath = resolve(rawPath);
        if (!existsSync(absPath) || !statSync(absPath).isFile()) {
            throw new Error('选择的本地文件不存在');
        }
        const sizeBytes = statSync(absPath).size;
        if (sizeBytes > 15 * 1024 * 1024) {
            throw new Error('附件超过 15MB 大小限制');
        }
        const rawName = basename(absPath).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim() || 'upload.bin';
        const destDir = join(this._examAttachmentDir, `local_${Date.now()}`);
        mkdirSync(destDir, { recursive: true });
        const sandboxPath = join(destDir, rawName);
        copyFileSync(absPath, sandboxPath);

        const ext = extname(rawName).toLowerCase().replace(/^\./, '');
        let previewDataUrl = '';
        if (['png', 'jpg', 'jpeg', 'webp', 'svg'].includes(ext) && sizeBytes <= 4 * 1024 * 1024) {
            const mime = ext === 'svg' ? 'image/svg+xml' : (ext === 'jpg' ? 'image/jpeg' : `image/${ext}`);
            previewDataUrl = `data:${mime};base64,${readFileSync(sandboxPath).toString('base64')}`;
        }
        const nextAtt = {
            ...(prev.attachment || {}),
            status: 'ready',
            format: ext,
            fileName: rawName,
            filePath: sandboxPath,
            sizeBytes,
            previewDataUrl,
            needsManual: false,
            manualReason: '',
            notes: [`已切换为本机自选文件：${rawName}`],
        };
        const ctx = this._examAttachmentState.get(sig);
        if (ctx) ctx.attachment = nextAtt;
        this._examReviewMap.set(sig, {
            ...prev,
            tier: 'upload_pending',
            status: 'upload_pending',
            answer: rawName,
            voteSummary: `已选本地文件 ${rawName} · 待上传`,
            error: '',
            attachment: nextAtt,
        });
        this._emitExamReviewReportUpdate();
        this.onLog('info', `第 ${prev.questionNo} 题已切换为本地文件：${rawName}`);
        return nextAtt;
    }

    async setExamAttachmentBytes(signature, fileName, contentBase64) {
        const sig = String(signature || '').trim();
        const prev = this._examReviewMap.get(sig);
        if (!prev) throw new Error('未找到对应的考试附件题记录');
        const b64 = String(contentBase64 || '').replace(/^data:[^;]+;base64,/i, '').trim();
        if (!b64) throw new Error('上传的文件内容为空');
        const buf = Buffer.from(b64, 'base64');
        if (!buf.length) throw new Error('上传的文件内容无效');
        if (buf.length > 15 * 1024 * 1024) {
            throw new Error('附件超过 15MB 大小限制');
        }
        const safeName = basename(String(fileName || 'upload.bin')).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim() || 'upload.bin';
        const destDir = join(this._examAttachmentDir, `remote_${Date.now()}`);
        mkdirSync(destDir, { recursive: true });
        const sandboxPath = join(destDir, safeName);
        writeFileSync(sandboxPath, buf);

        const ext = extname(safeName).toLowerCase().replace(/^\./, '');
        let previewDataUrl = '';
        if (['png', 'jpg', 'jpeg', 'webp', 'svg'].includes(ext) && buf.length <= 4 * 1024 * 1024) {
            const mime = ext === 'svg' ? 'image/svg+xml' : (ext === 'jpg' ? 'image/jpeg' : `image/${ext}`);
            previewDataUrl = `data:${mime};base64,${buf.toString('base64')}`;
        }
        const nextAtt = {
            ...(prev.attachment || {}),
            status: 'ready',
            format: ext,
            fileName: safeName,
            filePath: sandboxPath,
            sizeBytes: buf.length,
            previewDataUrl,
            needsManual: false,
            manualReason: '',
            notes: [`已上传替换文件：${safeName}`],
        };
        const ctx = this._examAttachmentState.get(sig);
        if (ctx) ctx.attachment = nextAtt;
        this._examReviewMap.set(sig, {
            ...prev,
            tier: 'upload_pending',
            status: 'upload_pending',
            answer: safeName,
            voteSummary: `已替换文件 ${safeName} · 待上传`,
            error: '',
            attachment: nextAtt,
        });
        this._emitExamReviewReportUpdate();
        this.onLog('info', `第 ${prev.questionNo} 题已接收替换文件：${safeName}`);
        return nextAtt;
    }

    async uploadExamAttachmentToPage(signature) {
        const sig = String(signature || '').trim();
        const prev = this._examReviewMap.get(sig);
        if (!prev) throw new Error('未找到对应的考试附件题记录');
        const rawTarget = String(prev.attachment?.filePath || '').trim();
        if (!rawTarget) {
            throw new Error('当前题目没有可上传的本地文件，请先重新生成或选择本地文件');
        }
        const targetPath = this._assertSandboxedAttachmentPath(rawTarget);
        if (!existsSync(targetPath) || !statSync(targetPath).isFile()) {
            throw new Error('当前题目没有可上传的本地文件，请先重新生成或选择本地文件');
        }
        if (!this.browser?.pageCdp || this.browser.pageCdp.closed) {
            throw new Error('考场浏览器未连接，无法自动上传');
        }
        await this.browser.bringPrimaryTabToFront().catch(() => {});
        const sigLit = JSON.stringify(sig);
        const upRes = await this.browser.uploadFilesToExamQuestion([targetPath], {
            inputExpr: `window.__xxtDesktopAgent && window.__xxtDesktopAgent._findExamAttachmentFileInput(${sigLit})`,
            triggerClickExpr: `Boolean(window.__xxtDesktopAgent && window.__xxtDesktopAgent._clickExamAttachmentTrigger(${sigLit}))`,
        });
        await delayMs(700);
        const detected = await this.browser.pageCdp.evaluate(
            `(window.__xxtDesktopAgent && window.__xxtDesktopAgent._detectExamAttachmentUploaded(${sigLit})) || []`,
            { timeoutMs: 4000 },
        ).catch(() => []);
        await this.browser.pageCdp.evaluate(
            `window.__xxtDesktopAgent && window.__xxtDesktopAgent._markExamAttachmentAutoUploaded && window.__xxtDesktopAgent._markExamAttachmentAutoUploaded(${sigLit})`,
            { timeoutMs: 3000 },
        ).catch(() => {});
        const fileName = basename(targetPath);
        const uploadedAt = new Date().toISOString();
        const nextAtt = {
            ...(prev.attachment || {}),
            status: 'uploaded',
            fileName,
            filePath: targetPath,
            needsManual: false,
            uploadedAt,
        };
        const ctx = this._examAttachmentState.get(sig);
        if (ctx) ctx.attachment = nextAtt;
        this._examReviewMap.set(sig, {
            ...prev,
            tier: 'upload_done',
            status: 'upload_done',
            answer: `已上传：${fileName}`,
            voteSummary: upRes.method === 'file-chooser' ? '已通过选择器自动上传' : '已自动写入考场附件',
            error: '',
            attachment: nextAtt,
        });
        this._emitExamReviewReportUpdate();
        this.onLog('success', `第 ${prev.questionNo} 题附件已自动上传至考场：${fileName}${Array.isArray(detected) && detected.length ? `（页面已显示 ${detected.length} 个附件）` : ''}`);
        return { ok: true, fileName, method: upRes.method, detected };
    }

    async markExamAttachmentUploaded(signature) {
        const sig = String(signature || '').trim();
        const prev = this._examReviewMap.get(sig);
        if (!prev) throw new Error('未找到对应的考试附件题记录');
        const nextAtt = {
            ...(prev.attachment || {}),
            status: 'uploaded',
            needsManual: false,
            uploadedAt: new Date().toISOString(),
        };
        const ctx = this._examAttachmentState.get(sig);
        if (ctx) ctx.attachment = nextAtt;
        this._examReviewMap.set(sig, {
            ...prev,
            tier: 'upload_done',
            status: 'upload_done',
            answer: prev.attachment?.fileName ? `已确认上传：${prev.attachment.fileName}` : '已人工确认上传',
            voteSummary: '已人工确认上传',
            error: '',
            attachment: nextAtt,
        });
        this._emitExamReviewReportUpdate();
        if (this.browser?.pageCdp && !this.browser.pageCdp.closed) {
            await this.browser.pageCdp.evaluate(
                `window.__xxtDesktopAgent && window.__xxtDesktopAgent._markExamAttachmentAutoUploaded && window.__xxtDesktopAgent._markExamAttachmentAutoUploaded(${JSON.stringify(sig)})`,
                { timeoutMs: 3000 },
            ).catch(() => {});
        }
        this.onLog('success', `第 ${prev.questionNo} 题已人工标记为「附件已上传」`);
        return { ok: true };
    }

    async resumeExamAutoSubmit() {
        if (!this.browser?.pageCdp || this.browser.pageCdp.closed) {
            throw new Error('考场浏览器未连接');
        }
        const counts = this.latestExamReport?.counts || {};
        const uploadUnfinished = Number(counts.uploadUnfinished || ((counts.upload_manual || 0) + (counts.upload_pending || 0)));
        if (uploadUnfinished > 0) {
            throw new Error(`仍有 ${uploadUnfinished} 道附件题尚未确认上传，请先全部上传后再继续交卷`);
        }
        this._examAutoSubmittingNow = true;
        try {
            const res = await this.browser.pageCdp.evaluate(
                'window.__xxtDesktopAgent ? window.__xxtDesktopAgent._resumeExamAutoSubmitNow() : { submitted: false, reason: "页面控制器未就绪" }',
                { awaitPromise: true, timeoutMs: 35000 },
            );
            if (!res?.submitted) {
                this._examAutoSubmittingNow = false;
                throw new Error(res?.reason || '未能自动提交考卷，请在考场窗口手动点击交卷');
            }
            return res;
        } catch (err) {
            this._examAutoSubmittingNow = false;
            throw err;
        }
    }

    async _startLiveReplay(msg) {
        if (this.liveReplay || !this.running || this.stopping || !this.browser || this.browser.exited) return;
        const studyUrl = msg.studyUrl || this.lastKnownStudyUrl;
        if (studyUrl && /\/mycourse\/studentstudy/i.test(studyUrl)) {
            this.lastKnownStudyUrl = studyUrl;
        }
        const task = {
            studyUrl,
            liveUrl: String(msg.liveUrl || ''),
            liveInfoUrl: String(msg.liveInfoUrl || ''),
            cardsUrl: String(msg.cardsUrl || ''),
            jobid: String(msg.jobid || ''),
            title: String(msg.title || '直播回放'),
            chapterTitle: String(msg.chapterTitle || msg.title || '直播回放'),
            durationSec: Number(msg.durationSec || 0),
            rt: Number(msg.rt || 0.9),
            targetPercent: Number(msg.targetPercent || 90),
            initialPercent: Number(msg.percentValue || 0),
            currentPercent: Number(msg.percentValue || 0),
            timeLongValue: Number(msg.timeLongValue || 0),
            startedAt: Date.now(),
            videoStartedAt: 0,
            loggedPlaying: false,
            manualPaused: false,
            navigating: true,
            finishing: false,
            lastPollAt: Date.now(),
            lastLogAt: Date.now(),
            lastCurrentTime: -1,
            stallTicks: 0,
            errorTicks: 0,
            notRecordingTicks: 0,
            reloads: 0,
            recoveryAttempts: 0,
            lastRecoveryTarget: -1,
            pendingSeekSec: null,
            endedLoops: 0,
            meta: {
                chapterIndex: Number(msg.chapterIndex || 0),
                totalChapters: Number(msg.totalChapters || 0),
                unitIndex: Number(msg.unitIndex || 0),
                totalUnits: Number(msg.totalUnits || 0),
                completedUnits: Number(msg.completedUnits || 0),
                coursePercent: Number(msg.coursePercent || 0),
            },
        };
        if (!task.liveUrl) return;
        this.liveReplay = task;

        const durLabel = task.durationSec > 0 ? `总时长 ${runnerFormatDuration(task.durationSec)}，` : '';
        this.onLog(
            'info',
            `检测到可回放直播任务点「${task.title}」（${durLabel}当前记录 ${task.currentPercent}% / 需达 ${task.targetPercent}%），正在进入云视回放页 1x 前台静音观看...`,
        );
        this._emitLiveReplayTelemetry(task, null);

        try {
            await this.browser.bringPrimaryTabToFront().catch(() => {});
            await this.browser.navigate(task.liveUrl, 25000);
        } catch (err) {
            task.navigating = false;
            if (this.liveReplay !== task) return;
            this.onLog('warn', `打开直播回放页失败：${err.message}，正在返回课程页...`);
            await this._finishLiveReplay(false, '', true);
            return;
        } finally {
            task.navigating = false;
        }
    }

    _emitLiveReplayTelemetry(task, videoInfo) {
        if (!task) return;
        const found = Boolean(videoInfo?.found);
        const hasErr = Boolean(videoInfo?.errorCode);
        const paused = task.manualPaused || !found || hasErr || Boolean(videoInfo?.paused);
        const state = task.manualPaused
            ? 'paused'
            : (found && !hasErr && !videoInfo.paused && Number(videoInfo.duration || 0) > 0 ? 'playing' : 'loading');
        const tel = {
            type: 'telemetry',
            mode: this.config.mode,
            state,
            stepTitle: `直播回放 (${task.currentPercent}%)`,
            chapterIndex: task.meta.chapterIndex,
            totalChapters: task.meta.totalChapters,
            unitIndex: task.meta.unitIndex,
            totalUnits: task.meta.totalUnits,
            completedUnits: task.meta.completedUnits,
            coursePercent: task.meta.coursePercent,
            title: task.chapterTitle,
            playbackRate: 1.0,
            autoAdvanceNoVideo: this.config.autoAdvanceNoVideo,
            autoSubmit: this.config.deepseek.autoSubmit,
            manualPaused: task.manualPaused,
            url: task.studyUrl,
            video: found ? {
                found: true,
                paused,
                ended: Boolean(videoInfo.ended),
                readyState: Number(videoInfo.readyState || 0),
                currentTime: Number(videoInfo.currentTime || 0),
                duration: Number(videoInfo.duration || task.durationSec || 0),
                playbackRate: 1.0,
                muted: true,
            } : {
                found: false,
                paused: true,
                ended: false,
                readyState: 0,
                currentTime: 0,
                duration: Number(task.durationSec || 0),
                playbackRate: 1.0,
                muted: true,
            },
        };
        this.latestTelemetry = tel;
        this.onTelemetry(tel);
    }

    async _pollLiveReplayProgress(task) {
        if (!task || !this.browser || this.browser.exited) return null;
        let cookies = [];
        try {
            cookies = await this.browser.getAllCookies();
        } catch {
            cookies = loadSavedCookies(this.dataDir);
        }
        let percentValue = task.currentPercent;
        let timeLongValue = task.timeLongValue;
        let passed = false;

        if (task.liveInfoUrl) {
            try {
                const ck = runnerCookieHeaderForUrl(cookies, task.liveInfoUrl);
                const resp = await fetch(task.liveInfoUrl, {
                    headers: ck ? { Cookie: ck, 'User-Agent': 'Mozilla/5.0' } : { 'User-Agent': 'Mozilla/5.0' },
                    signal: AbortSignal.timeout(15000),
                });
                if (resp.ok) {
                    const data = await resp.json().catch(() => null);
                    const d = data?.temp?.data;
                    if (data?.status && d) {
                        percentValue = Number(d.percentValue ?? percentValue);
                        timeLongValue = Number(d.timeLongValue ?? timeLongValue);
                        if (Number(d.duration || 0) > task.durationSec) {
                            task.durationSec = Number(d.duration);
                        }
                        task.currentPercent = percentValue;
                        task.timeLongValue = timeLongValue;
                        if (percentValue >= task.targetPercent) {
                            passed = true;
                        }
                    }
                }
            } catch {
                // ignore transient network failure during background poll
            }
        }

        if (!passed && task.cardsUrl) {
            try {
                const ck = runnerCookieHeaderForUrl(cookies, task.cardsUrl);
                const resp = await fetch(task.cardsUrl, {
                    headers: ck ? { Cookie: ck, 'User-Agent': 'Mozilla/5.0' } : { 'User-Agent': 'Mozilla/5.0' },
                    signal: AbortSignal.timeout(15000),
                });
                if (resp.ok) {
                    const html = await resp.text();
                    const idx = html.indexOf('mArg = {');
                    if (idx >= 0 && task.jobid) {
                        const mArgObj = extractBalancedJsonObject(html, idx);
                        const attachments = Array.isArray(mArgObj?.attachments) ? mArgObj.attachments : [];
                        const targetJobId = String(task.jobid);
                        const matchedAtt = attachments.find(
                            (att) => String(att?.jobid || '') === targetJobId || String(att?.property?._jobid || '') === targetJobId,
                        );
                        if (matchedAtt && (Boolean(matchedAtt.isPassed) || !matchedAtt.job)) {
                            passed = true;
                            if (percentValue < task.targetPercent) {
                                percentValue = task.targetPercent;
                                task.currentPercent = percentValue;
                            }
                        }
                    }
                }
            } catch {
                // ignore
            }
        }

        return { percentValue, timeLongValue, passed };
    }

    async _tickLiveReplay() {
        const task = this.liveReplay;
        if (!task || task.navigating || task.finishing || !this.running || this.stopping || !this.browser || this.browser.exited) return;

        const currentUrl = await this.browser.getCurrentUrl().catch(() => '');
        if (/passport2\.chaoxing\.com\/login/i.test(currentUrl)) {
            const msg = '直播回放页跳转到了登录页，学习通登录态已失效，请重新扫码登录';
            this.onLog('error', msg);
            this.onAlert('loginExpired', msg);
            this.liveReplay = null;
            return;
        }

        const allowGateClick = (Date.now() - task.startedAt) > 12000;
        const evalExpr = `((manualPaused, allowGateClick) => {
            const vids = Array.from(document.querySelectorAll('video'));
            const v = vids.find((x) => x.id === 'RKLBVideo_localVideo_html5_api' && (x.currentSrc || x.src || x.duration > 0))
                || vids.find((x) => x.currentSrc || x.src || x.duration > 0)
                || null;
            if (v) {
                try { v.muted = true; v.volume = 0; } catch {}
                try {
                    if (Math.abs((v.playbackRate || 1) - 1.0) > 0.05) {
                        v.defaultPlaybackRate = 1.0;
                        v.playbackRate = 1.0;
                    }
                } catch {}
                const errCode = v.error ? Number(v.error.code || 0) : 0;
                const errMsg = v.error ? String(v.error.message || '') : '';
                if (manualPaused) {
                    if (!v.paused) { try { v.pause(); } catch {} }
                } else if (!errCode && !v.ended && v.paused) {
                    try { v.play().catch(() => {}); } catch {}
                    try {
                        const btn = document.querySelector('.vjs-big-play-button, .vjs-play-control.vjs-paused');
                        if (btn && btn.getClientRects().length > 0) btn.click();
                    } catch {}
                }
                return {
                    kind: 'video',
                    found: true,
                    id: v.id || '',
                    paused: Boolean(v.paused),
                    ended: Boolean(v.ended),
                    readyState: Number(v.readyState || 0),
                    currentTime: Number(v.currentTime || 0),
                    duration: Number.isFinite(v.duration) ? Number(v.duration) : 0,
                    playbackRate: Number(v.playbackRate || 1),
                    muted: Boolean(v.muted),
                    errorCode: errCode,
                    errorMessage: errMsg,
                };
            }
            if (allowGateClick) {
                const enterBtn = document.getElementById('enterRoomBtn');
                if (enterBtn && !enterBtn.disabled && enterBtn.getClientRects().length > 0) {
                    try { enterBtn.click(); } catch {}
                    return { kind: 'gate', clicked: true };
                }
            }
            if (window === window.top) {
                return {
                    kind: 'top',
                    hasZhiboState: typeof window.recordingSaveTimePc !== 'undefined' || typeof window.watchMomentValue !== 'undefined',
                    playing: Boolean(window.playing),
                    recordingSaveTimePc: Boolean(window.recordingSaveTimePc),
                    watchMomentValue: Number(window.watchMomentValue || 0),
                    duration: Number(window.duration || 0),
                };
            }
            return null;
        })(${JSON.stringify(Boolean(task.manualPaused))}, ${JSON.stringify(allowGateClick)})`;

        const frameResults = await this.browser.evaluateAllFrames(evalExpr).catch(() => []);
        const videoInfo = frameResults.find((f) => f.value?.kind === 'video')?.value || null;
        const topInfo = frameResults.find((f) => f.value?.kind === 'top')?.value || null;

        if (videoInfo && videoInfo.duration > task.durationSec) {
            task.durationSec = videoInfo.duration;
        }
        this._emitLiveReplayTelemetry(task, videoInfo);

        if (videoInfo && !task.manualPaused && !videoInfo.ended) {
            if (videoInfo.errorCode > 0) {
                task.errorTicks++;
                if (task.errorTicks >= 2) {
                    const detail = videoInfo.errorMessage ? `: ${videoInfo.errorMessage.slice(0, 60)}` : '';
                    if (task.recoveryAttempts < 8) {
                        await this._recoverLiveReplayStream(
                            task,
                            videoInfo.currentTime,
                            `遇到媒体解码报错（code=${videoInfo.errorCode}${detail}）`,
                        );
                    } else {
                        await this._finishLiveReplay(false, `直播回放连续多次媒体解码异常（code=${videoInfo.errorCode}），已返回课程页安全暂停`, true);
                    }
                    return;
                }
            } else {
                task.errorTicks = 0;
                if (!videoInfo.paused && videoInfo.readyState >= 2) {
                    if (!task.videoStartedAt) task.videoStartedAt = Date.now();
                    if (!task.loggedPlaying) {
                        task.loggedPlaying = true;
                        this.onLog('success', '直播回放开始前台静音播放（1x 实时计时，确保计入 90% 观看时长）');
                    }
                    if (task.pendingSeekSec !== null) {
                        const targetSec = task.pendingSeekSec;
                        task.pendingSeekSec = null;
                        if (Math.abs(videoInfo.currentTime - targetSec) > 15) {
                            await this.browser.evaluateAllFrames(`((sec) => {
                                const v = Array.from(document.querySelectorAll('video')).find((x) => x.currentSrc || x.src || x.duration > 0);
                                if (v && Number.isFinite(v.duration) && sec < v.duration - 5) {
                                    try { v.currentTime = sec; v.muted = true; v.playbackRate = 1.0; v.play().catch(() => {}); } catch {}
                                }
                            })(${Number(targetSec)})`).catch(() => {});
                        }
                    }
                    if (topInfo?.hasZhiboState && !topInfo.recordingSaveTimePc) {
                        task.notRecordingTicks++;
                        if (task.notRecordingTicks >= 12) {
                            task.notRecordingTicks = 0;
                            // 轻触暂停再播放，让云视播放器重新向父页发送 video_play 以恢复 30 秒打点定时器
                            await this.browser.evaluateAllFrames(`(() => {
                                const v = Array.from(document.querySelectorAll('video')).find((x) => x.currentSrc || x.src || x.duration > 0);
                                if (v && !v.paused && !v.ended) {
                                    v.pause();
                                    setTimeout(() => { v.muted = true; v.play().catch(() => {}); }, 250);
                                }
                            })()`).catch(() => {});
                        }
                    } else {
                        task.notRecordingTicks = 0;
                    }
                }
                // 无论视频是否暂停或处于缓冲状态，只要长时间停在原地不前进即触发跳过损坏分片并恢复
                if (Math.abs(videoInfo.currentTime - task.lastCurrentTime) < 0.2) {
                    task.stallTicks++;
                } else {
                    task.lastCurrentTime = videoInfo.currentTime;
                    task.stallTicks = 0;
                }
                if (task.stallTicks >= 12) {
                    if (task.recoveryAttempts < 8) {
                        await this._recoverLiveReplayStream(task, videoInfo.currentTime, '播放进度停滞超过 35 秒');
                    } else {
                        await this._finishLiveReplay(false, '直播回放多次停滞且自动恢复未成功，已返回课程页安全暂停', true);
                    }
                    return;
                }
            }
        } else if (!videoInfo && !task.manualPaused && Date.now() - task.startedAt > 90000) {
            if (task.reloads < 1) {
                task.reloads++;
                task.startedAt = Date.now();
                this.onLog('warn', '直播回放页加载超时（90秒未检测到视频播放器），正在重载重试...');
                await this.browser.navigate(task.liveUrl, 25000).catch(() => {});
                return;
            }
            await this._finishLiveReplay(false, '直播回放播放器加载超时，已返回课程页暂停', true);
            return;
        }

        const now = Date.now();
        const shouldPoll = Boolean(videoInfo?.ended) || (now - task.lastPollAt >= this.livePollIntervalMs);
        if (shouldPoll) {
            task.lastPollAt = now;
            const pollRes = await this._pollLiveReplayProgress(task);
            if (this.liveReplay !== task || task.finishing) return;
            if (pollRes?.passed) {
                await this._finishLiveReplay(
                    false,
                    `直播回放「${task.title}」观看进度已达标（${pollRes.percentValue}% ≥ ${task.targetPercent}%），正在返回课程页继续下一节...`,
                );
                return;
            }
            if (now - task.lastLogAt >= 5 * 60 * 1000 && videoInfo && !videoInfo.paused && !videoInfo.errorCode) {
                task.lastLogAt = now;
                this.onLog(
                    'info',
                    `直播回放进行中：${runnerFormatDuration(videoInfo.currentTime)} / ${runnerFormatDuration(videoInfo.duration || task.durationSec)}（学习通已记录进度 ${task.currentPercent}% / 目标 ${task.targetPercent}%）`,
                );
            }
        }

        if (videoInfo?.ended && !task.manualPaused) {
            const effectiveDur = Math.max(task.durationSec, videoInfo.duration || 0, 60);
            const activeWatchSec = task.videoStartedAt > 0 ? (Date.now() - task.videoStartedAt) / 1000 : 0;
            if (task.endedLoops < 2 && activeWatchSec < Math.max(effectiveDur * 1.35 + 300, 600)) {
                task.endedLoops++;
                task.lastCurrentTime = -1;
                task.stallTicks = 0;
                this.onLog(
                    'info',
                    `直播回放已播放至末尾，学习通当前同步进度 ${task.currentPercent}%（后台每 5 分钟刷新一次），自动续播补足计时并等待达标...`,
                );
                await this.browser.evaluateAllFrames(`(() => {
                    const v = Array.from(document.querySelectorAll('video')).find((x) => x.currentSrc || x.src || x.duration > 0);
                    if (v) {
                        v.muted = true;
                        v.currentTime = 0;
                        v.playbackRate = 1.0;
                        v.play().catch(() => {});
                    }
                })()`).catch(() => {});
            } else {
                await this._finishLiveReplay(
                    false,
                    `直播回放「${task.title}」已完整观看并补足时长，正在返回课程页核验任务点并继续...`,
                );
            }
        }
    }

    async _recoverLiveReplayStream(task, badTimeSec, reason) {
        if (!task || task.finishing || this.liveReplay !== task) return;
        const badTime = Math.max(0, Number(badTimeSec) || 0);
        const effectiveDur = Math.max(Number(task.durationSec || 0), badTime, 60);
        let nextTarget;
        if (task.recoveryAttempts % 3 === 2) {
            // 每 3 次恢复兜底回到 00:00（此前已验证可正常解码的片段），确保 30s 打点稳定补满 90%
            nextTarget = 0;
        } else {
            const jump = (task.lastRecoveryTarget >= 0 && Math.abs(badTime - task.lastRecoveryTarget) < 25) ? 45 : 25;
            nextTarget = (badTime + jump < effectiveDur - 20) ? Math.floor(badTime + jump) : 0;
        }
        task.recoveryAttempts++;
        task.lastRecoveryTarget = nextTarget;
        task.pendingSeekSec = nextTarget;
        task.loggedPlaying = false;
        task.stallTicks = 0;
        task.errorTicks = 0;
        task.notRecordingTicks = 0;
        task.lastCurrentTime = -1;
        task.startedAt = Date.now();

        this.onLog(
            'warn',
            `直播回放${reason}（卡在 ${runnerFormatDuration(badTime)}），自动跳过损坏分片至 ${runnerFormatDuration(nextTarget)} 并重载恢复（第 ${task.recoveryAttempts}/8 次）...`,
        );

        // 同时更新 zhibo.chaoxing.com 的本地断点缓存与服务端断点，避免重载后再次撞回同一个损坏分片
        await this.browser?.pageCdp?.evaluate(`((targetSec) => {
            try {
                if (typeof window.localStoreKey !== 'undefined' && window.localStoreKey) {
                    localStorage.setItem(window.localStoreKey, JSON.stringify({ watchMomentValue: targetSec, t: Date.now() }));
                }
                if (typeof window.handleWatchMoment === 'function') {
                    window.handleWatchMoment(targetSec);
                }
            } catch {}
        })(${Number(nextTarget)})`).catch(() => {});
        await delayMs(400);
        if (this.liveReplay !== task || task.finishing) return;
        await this.browser?.navigate(task.liveUrl, 25000).catch(() => {});
    }

    async _finishLiveReplay(forceSkipToNext, logMessage = '', pauseOnReturn = false) {
        const task = this.liveReplay;
        if (!task || task.finishing) return;
        task.finishing = true;
        if (logMessage) {
            this.onLog(pauseOnReturn ? 'warn' : 'success', logMessage);
        }
        if (forceSkipToNext && task.studyUrl) {
            this._skipLiveOnceUrl = task.studyUrl;
            this._skipLiveOnceAt = Date.now();
        }
        if (pauseOnReturn && task.studyUrl) {
            this._failedLiveUrls.add(task.studyUrl);
        }
        if (!this.running || this.stopping || !this.browser || this.browser.exited) {
            if (this.liveReplay === task) this.liveReplay = null;
            return;
        }
        try {
            if (task.studyUrl) {
                await this.browser.navigate(task.studyUrl, 25000);
                this._cdpUnresponsiveCount = 0;
                this._lastHostActivityAt = Date.now();
                this._silentReinjectedAt = 0;
                if (this.liveReplay === task) this.liveReplay = null;
                this.lastInjectedUrl = '';
                this.lastInjectedAt = 0;
                await this._bindPageEvents();
                if (!pauseOnReturn) {
                    await this._ensureAgentInjected(true);
                    if (forceSkipToNext) {
                        for (let i = 0; i < 10; i++) {
                            await delayMs(500);
                            const ready = await this.browser.pageCdp?.evaluate(
                                'Boolean(window.__xxtDesktopAgent)',
                            ).catch(() => false);
                            if (ready) {
                                await this.browser.pageCdp?.evaluate(
                                    'window.__xxtDesktopAgent && window.__xxtDesktopAgent.nextUnit(true)',
                                ).catch(() => {});
                                break;
                            }
                        }
                    }
                } else {
                    const pauseMsg = logMessage || '直播回放异常，已返回课程页安全暂停';
                    this.onAlert('pausedOrError', pauseMsg);
                }
            }
        } catch (err) {
            this.onLog('error', `返回课程页失败：${err.message}`);
        } finally {
            if (this.liveReplay === task) {
                this._lastHostActivityAt = Date.now();
                this._silentReinjectedAt = 0;
                this.liveReplay = null;
            }
        }
    }

    async nextUnit() {
        if (this.liveReplay) {
            await this._finishLiveReplay(true, '已手动跳过当前直播回放，正在返回课程页切换到下一节...');
            return;
        }
        if (!this.browser?.pageCdp || this.browser.pageCdp.closed) return;
        await this.browser.pageCdp.evaluate('window.__xxtDesktopAgent && window.__xxtDesktopAgent.nextUnit(true)');
    }

    async togglePause() {
        if (this.liveReplay) {
            this.liveReplay.manualPaused = !this.liveReplay.manualPaused;
            const paused = this.liveReplay.manualPaused;
            await this.browser?.evaluateAllFrames(`((paused) => {
                const v = Array.from(document.querySelectorAll('video')).find((x) => x.currentSrc || x.src || x.duration > 0);
                if (!v) return;
                if (paused) v.pause();
                else { v.muted = true; v.playbackRate = 1.0; v.play().catch(() => {}); }
            })(${JSON.stringify(paused)})`).catch(() => {});
            this.onLog('info', paused ? '已暂停直播回放' : '已继续直播回放');
            this._emitLiveReplayTelemetry(this.liveReplay, this.latestTelemetry?.video || null);
            return { paused };
        }
        if (!this.browser?.pageCdp || this.browser.pageCdp.closed) return null;
        return this.browser.pageCdp.evaluate('window.__xxtDesktopAgent ? window.__xxtDesktopAgent.togglePause() : null');
    }

    async rerun() {
        this._failedLiveUrls.clear();
        if (this.liveReplay && this.browser && !this.browser.exited) {
            const task = this.liveReplay;
            if (task.finishing || task.navigating) return;
            task.navigating = true;
            task.startedAt = Date.now();
            task.stallTicks = 0;
            task.errorTicks = 0;
            task.reloads = 0;
            task.recoveryAttempts = 0;
            task.lastCurrentTime = -1;
            task.notRecordingTicks = 0;
            this.onLog('info', '正在重新加载当前直播回放页面...');
            try {
                await this.browser.navigate(task.liveUrl, 25000).catch(() => {});
            } finally {
                task.navigating = false;
            }
            return;
        }
        if (this.config.mode !== 'exam' && this.browser?.pageCdp && !this.browser.pageCdp.closed) {
            const alive = await this.browser.pageCdp.evaluate('1', { timeoutMs: 5000 }).then(() => true).catch(() => false);
            if (!alive) {
                await this._triggerRendererRecovery('manual-rerun-unresponsive', '重新接管时检测到页面渲染进程假死');
                return;
            }
        }
        await this._ensureAgentInjected(true);
    }

    async inspectQuiz() {
        if (!this.browser?.pageCdp || this.browser.pageCdp.closed) return [];
        const res = await this.browser.pageCdp.evaluate('window.__xxtDesktopAgent ? window.__xxtDesktopAgent.inspectQuiz() : []');
        return Array.isArray(res) ? res : [];
    }

    async setSpeed(rate) {
        if (this.config.mode === 'full') {
            this.config.fullModePlaybackRate = rate;
        } else {
            this.config.playbackRate = rate;
        }
        if (this.liveReplay) {
            this.onLog('info', `已保存普通视频倍速为 ${rate}x（当前直播回放按真实时间打点，保持 1x 播放以确保计满 ${this.liveReplay.targetPercent}%）`);
            return;
        }
        if (this.browser?.pageCdp && !this.browser.pageCdp.closed) {
            await this.browser.pageCdp.evaluate(
                `window.__xxtDesktopAgent && window.__xxtDesktopAgent.setSpeed(${Number(rate)})`,
            ).catch(() => {});
        }
    }

    async switchMode(mode) {
        this.config.mode = mode;
        const speed = this.getEffectivePlaybackRate();
        if (this.browser?.pageCdp && !this.browser.pageCdp.closed) {
            await this.browser.pageCdp.evaluate(
                `window.__xxtDesktopAgent && (window.__xxtDesktopAgent.setMode(${JSON.stringify(mode)}), window.__xxtDesktopAgent.setSpeed(${Number(speed)}))`,
            ).catch(() => {});
        }
    }

    async toggleAutoAdvanceNoVideo() {
        this.config.autoAdvanceNoVideo = !this.config.autoAdvanceNoVideo;
        if (this.browser?.pageCdp && !this.browser.pageCdp.closed) {
            await this.browser.pageCdp.evaluate(
                `window.__xxtDesktopAgent && window.__xxtDesktopAgent.setAutoAdvanceNoVideo(${Boolean(this.config.autoAdvanceNoVideo)})`,
            ).catch(() => {});
        }
        return this.config.autoAdvanceNoVideo;
    }

    async setAutoCompleteDocAudio(flag) {
        this.config.autoCompleteDocAudio = Boolean(flag);
        if (this.browser?.pageCdp && !this.browser.pageCdp.closed) {
            await this.browser.pageCdp.evaluate(
                `window.__xxtDesktopAgent && window.__xxtDesktopAgent.setAutoCompleteDocAudio(${Boolean(flag)})`,
            ).catch(() => {});
        }
        return this.config.autoCompleteDocAudio;
    }

    async setAutoAdvanceNoVideo(flag) {
        this.config.autoAdvanceNoVideo = Boolean(flag);
        if (this.browser?.pageCdp && !this.browser.pageCdp.closed) {
            await this.browser.pageCdp.evaluate(
                `window.__xxtDesktopAgent && window.__xxtDesktopAgent.setAutoAdvanceNoVideo(${Boolean(flag)})`,
            ).catch(() => {});
        }
        return this.config.autoAdvanceNoVideo;
    }

    async setAutoSubmit(flag) {
        this.config.deepseek.autoSubmit = Boolean(flag);
        if (this.browser?.pageCdp && !this.browser.pageCdp.closed) {
            await this.browser.pageCdp.evaluate(
                `window.__xxtDesktopAgent && window.__xxtDesktopAgent.setAutoSubmit(${Boolean(flag)})`,
            ).catch(() => {});
        }
        return this.config.deepseek.autoSubmit;
    }

    async setConfirmSubjective(flag) {
        this.config.deepseek.confirmSubjective = Boolean(flag);
        if (this.browser?.pageCdp && !this.browser.pageCdp.closed) {
            await this.browser.pageCdp.evaluate(
                `window.__xxtDesktopAgent && window.__xxtDesktopAgent.setConfirmSubjective(${Boolean(flag)})`,
            ).catch(() => {});
        }
        return this.config.deepseek.confirmSubjective;
    }

    async _captureQuizQuestionImages(questions) {
        const images = new Map();
        let totalBytes = 0;
        let sliceCount = 0;
        if (!this.browser?.pageCdp || this.browser.pageCdp.closed) {
            return { images, totalBytes, sliceCount };
        }
        await this.browser.bringPrimaryTabToFront().catch(() => {});
        for (const q of questions) {
            const slices = [];
            let prevUnclippedTop = null;
            for (let slice = 0; slice < 3; slice++) {
                try {
                    const rect = await this.browser.pageCdp.evaluate(
                        `window.__xxtDesktopAgent ? window.__xxtDesktopAgent._prepareQuestionShot(${Number(q.id)}, ${slice}) : null`,
                        { timeoutMs: 5000 },
                    );
                    if (!rect || rect.width < 32 || rect.height < 20) break;
                    if (slice > 0 && prevUnclippedTop !== null && Math.abs((rect.unclippedTop ?? 0) - prevUnclippedTop) < 40) {
                        break;
                    }
                    prevUnclippedTop = rect.unclippedTop ?? null;
                    await delayMs(150);
                    const { data } = await this.browser.pageCdp.send('Page.captureScreenshot', {
                        format: 'png',
                        captureBeyondViewport: true,
                        clip: {
                            x: rect.pageX ?? rect.x,
                            y: rect.pageY ?? rect.y,
                            width: rect.width,
                            height: rect.height,
                            scale: 1.5,
                        },
                    }, 15000);
                    if (!data) break;
                    const byteLen = Math.floor((data.length * 3) / 4);
                    // 空白纯色 PNG（如未滚动到位导致的白边）通常小于 1200 字节，直接丢弃以免误导视觉模型
                    if (byteLen < 1200) {
                        this.onLog('warn', `第 ${q.id} 题第 ${slice + 1} 张题图疑似空白（仅 ${byteLen} B），已忽略`);
                        break;
                    }
                    slices.push(data);
                    totalBytes += byteLen;
                    sliceCount++;
                    if (!rect.hasMoreBelow) break;
                } catch {
                    // single-question screenshot failure gracefully falls back to DOM text
                    break;
                }
            }
            if (slices.length > 0) {
                images.set(q.id, slices);
            }
        }
        return { images, totalBytes, sliceCount };
    }

    async captureScreenshot() {
        const filePath = join(this.dataDir, `snapshot-${Date.now()}.png`);
        await this.browser.captureScreenshot(filePath);
        return filePath;
    }

    async stop() {
        this.stopping = true;
        this.running = false;
        this.pendingConfirm = null;
        this.liveReplay = null;
        this._skipLiveOnceUrl = '';
        this._skipLiveOnceAt = 0;
        this._examSolvedSignatures.clear();
        this._examReviewMap.clear();
        this._seenExamTabIds.clear();
        this._examLoginNoticeShown = false;
        this._examSubmitted = false;
        this._examAutoSubmittingNow = false;
        this.latestExamReport = null;
        if (this.watchdogTimer) {
            clearInterval(this.watchdogTimer);
            this.watchdogTimer = null;
        }
        for (const fn of this._cdpCleanup) {
            try { fn(); } catch { /* ignore */ }
        }
        this._cdpCleanup = [];
        const browser = this.browser;
        if (browser) {
            try {
                await raceWithTimeout(this._syncCookiesIfNeeded(true), 4000).catch(() => {});
                if (browser.pageCdp && !browser.pageCdp.closed) {
                    await browser.pageCdp.evaluate(
                        'window.__xxtDesktopAgent && window.__xxtDesktopAgent.destroy()',
                        { timeoutMs: 2500 },
                    ).catch(() => {});
                    await delayMs(150);
                }
            } finally {
                if (this.browser === browser) {
                    this.browser = null;
                }
                await browser.close().catch(() => {});
            }
        }
    }
}
