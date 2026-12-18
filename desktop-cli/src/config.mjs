import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import sea from 'node:sea';

export const APP_NAME = '学习通桌面 CLI';
export const APP_VERSION = '1.0.0';

export const DEFAULT_CONFIG = {
    mode: 'full', // 'v3' | 'full'
    playbackRate: 2.0, // V3 模式倍速（学习通最高稳定支持 2x）
    fullModePlaybackRate: 2.0, // 完整模式倍速（默认 2x，可随时按 +/- 调整）
    autoAdvanceNoVideo: false,
    deepseek: {
        apiKey: '',
        baseUrl: 'https://api.r4.codes/v1',
        model: 'deepseek-v4.1-flash',
        autoSubmit: true,
        confirmSubjective: false, // 默认含填空/简答题也由 AI 填完后全自动提交（可在控制台参数设置里改回人工确认）
        enableThinking: true,
        visionQuiz: 'auto', // 'auto' | 'always' | 'off'
        quizAccuracyMode: 'high', // 'high' | 'standard'
        examReview: true, // 考试辅助：首轮填写后再由大模型逐题独立复审
        examDoubtReviewModels: ['glm-5.3-flash', 'minimax-m4'], // 仅存疑题串联复核模型列表
        examDoubtIncludeSubjective: true, // 简答/论述等主观题是否也纳入存疑模型复核
        examAutoNext: true, // 考试辅助：当前页确认回填后自动点击「下一题 / 下一页」
        examAutoSubmit: true, // 考试辅助：全部题目审核回填达标后自动交卷
        examSubmitRequireNoError: true, // 自动交卷守门：仅在无异常未填题(error=0)时自动交卷
        examAttachmentModel: '', // 可选：附件/CAD/代码/文档生成专用模型（留空自动复用最强已配模型）
    },
    browserPath: '',
    odaConverterPath: '', // 可选：本机 ODA File Converter 路径（留空自动探测，用于 .dxf -> .dwg）
    lastCourseUrl: '',
    lastCourseName: '',
    server: {
        host: '0.0.0.0',
        port: 8765,
        maxConcurrentSessions: 3,
        autoQueueEnabled: true,
        autoResumeOnBoot: true,
        tokenPricePerMillionUsd: 0.025,
        notify: {
            enabled: false,
            provider: 'pushplus',
            target: '',
            panelUrl: '',
            events: {
                courseCompleted: true,
                queueDispatched: true,
                subjectiveConfirm: true,
                pausedOrError: true,
                loginExpired: true,
            },
        },
        lastActiveSessions: [],
        taskQueue: [],
        passwordHash: '',
        passwordSalt: '',
        sessionSecret: '',
        users: [],
    },
};

export function isRunningAsExe() {
    try {
        return typeof sea?.isSea === 'function' && sea.isSea();
    } catch {
        return false;
    }
}

export function getAppBaseDir() {
    if (isRunningAsExe()) {
        return dirname(process.execPath);
    }
    try {
        const currentFile = fileURLToPath(import.meta.url);
        return resolve(dirname(currentFile), '..');
    } catch {
        return process.cwd();
    }
}

export function getDataDir() {
    const dir = join(getAppBaseDir(), 'data');
    mkdirSync(dir, { recursive: true });
    return dir;
}

export function getConfigPath() {
    return join(getDataDir(), 'config.json');
}

export function getCookiesPath(baseDir = '') {
    const dir = baseDir || getDataDir();
    mkdirSync(dir, { recursive: true });
    return join(dir, 'cookies.json');
}

export function getLogFilePath(baseDir = '') {
    const dir = baseDir || getDataDir();
    mkdirSync(dir, { recursive: true });
    return join(dir, 'latest.log');
}

export function sanitizeUserId(raw) {
    const cleaned = String(raw || '').trim().toLowerCase();
    return /^[a-z0-9][a-z0-9_-]{1,23}$/.test(cleaned) ? cleaned : '';
}

export function getUserDataDir(userId) {
    const safeId = sanitizeUserId(userId);
    if (!safeId) throw new Error('用户名仅支持 2-24 位小写字母、数字、下划线或短横线');
    const dir = join(getDataDir(), 'users', safeId);
    mkdirSync(dir, { recursive: true });
    return dir;
}

export function removeUserDataDir(userId) {
    const safeId = sanitizeUserId(userId);
    if (!safeId) return;
    const dir = join(getDataDir(), 'users', safeId);
    if (existsSync(dir)) {
        try {
            rmSync(dir, { recursive: true, force: true });
        } catch {
            // ignore
        }
    }
}

export function clearSavedCookies(baseDir = '') {
    const cookiesPath = getCookiesPath(baseDir);
    if (existsSync(cookiesPath)) {
        try {
            unlinkSync(cookiesPath);
        } catch {
            // ignore
        }
    }
}

export function loadSavedCookies(baseDir = '') {
    const cookiesPath = getCookiesPath(baseDir);
    if (!existsSync(cookiesPath)) return [];
    try {
        const parsed = JSON.parse(readFileSync(cookiesPath, 'utf8'));
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

function writeJsonAtomic(filePath, data) {
    mkdirSync(dirname(filePath), { recursive: true });
    const content = `${JSON.stringify(data, null, 2)}\n`;
    const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
    writeFileSync(tmpPath, content, 'utf8');
    try {
        renameSync(tmpPath, filePath);
    } catch {
        writeFileSync(filePath, content, 'utf8');
        try { rmSync(tmpPath, { force: true }); } catch { /* ignore */ }
    }
}

function backupCorruptFile(filePath) {
    try {
        if (existsSync(filePath)) {
            copyFileSync(filePath, `${filePath}.corrupt.${Date.now()}`);
        }
    } catch {
        // ignore backup failure
    }
}

export function saveCookies(cookies, baseDir = '') {
    const cookiesPath = getCookiesPath(baseDir);
    const filtered = (Array.isArray(cookies) ? cookies : []).filter((c) =>
        c && c.name && /(^|\.)chaoxing\.com$/i.test(String(c.domain || '')),
    );
    writeJsonAtomic(cookiesPath, filtered);
    return filtered;
}

export function loadUserPrefs(userId, fallbackConfig = DEFAULT_CONFIG) {
    const dir = getUserDataDir(userId);
    const prefsPath = join(dir, 'prefs.json');
    const defaults = {
        mode: fallbackConfig?.mode === 'v3' ? 'v3' : 'full',
        playbackRate: clampSpeed(fallbackConfig?.playbackRate, 2.0),
        fullModePlaybackRate: clampSpeed(fallbackConfig?.fullModePlaybackRate, 2.0),
        autoAdvanceNoVideo: Boolean(fallbackConfig?.autoAdvanceNoVideo),
        autoCompleteDocAudio: true,
        autoSubmit: fallbackConfig?.deepseek?.autoSubmit !== false,
        confirmSubjective: fallbackConfig?.deepseek?.confirmSubjective === true,
        lastCourseUrl: '',
        lastCourseName: '',
    };
    if (!existsSync(prefsPath)) return defaults;
    try {
        const parsed = JSON.parse(readFileSync(prefsPath, 'utf8'));
        return {
            ...defaults,
            mode: parsed?.mode === 'v3' || parsed?.mode === 'full' ? parsed.mode : defaults.mode,
            playbackRate: clampSpeed(parsed?.playbackRate, defaults.playbackRate),
            fullModePlaybackRate: clampSpeed(parsed?.fullModePlaybackRate, defaults.fullModePlaybackRate),
            autoAdvanceNoVideo: typeof parsed?.autoAdvanceNoVideo === 'boolean' ? parsed.autoAdvanceNoVideo : defaults.autoAdvanceNoVideo,
            autoCompleteDocAudio: typeof parsed?.autoCompleteDocAudio === 'boolean' ? parsed.autoCompleteDocAudio : defaults.autoCompleteDocAudio,
            autoSubmit: typeof parsed?.autoSubmit === 'boolean' ? parsed.autoSubmit : defaults.autoSubmit,
            confirmSubjective: typeof parsed?.confirmSubjective === 'boolean' ? parsed.confirmSubjective : defaults.confirmSubjective,
            lastCourseUrl: typeof parsed?.lastCourseUrl === 'string' ? parsed.lastCourseUrl : '',
            lastCourseName: typeof parsed?.lastCourseName === 'string' ? parsed.lastCourseName : '',
        };
    } catch {
        return defaults;
    }
}

export function saveUserPrefs(userId, prefs) {
    const dir = getUserDataDir(userId);
    const prefsPath = join(dir, 'prefs.json');
    const normalized = {
        mode: prefs?.mode === 'v3' ? 'v3' : 'full',
        playbackRate: clampSpeed(prefs?.playbackRate, 2.0),
        fullModePlaybackRate: clampSpeed(prefs?.fullModePlaybackRate, 2.0),
        autoAdvanceNoVideo: Boolean(prefs?.autoAdvanceNoVideo),
        autoCompleteDocAudio: prefs?.autoCompleteDocAudio !== false,
        autoSubmit: prefs?.autoSubmit !== false,
        confirmSubjective: prefs?.confirmSubjective === true,
        lastCourseUrl: typeof prefs?.lastCourseUrl === 'string' ? prefs.lastCourseUrl : '',
        lastCourseName: typeof prefs?.lastCourseName === 'string' ? prefs.lastCourseName : '',
    };
    writeJsonAtomic(prefsPath, normalized);
    return normalized;
}

function mergeConfig(raw) {
    const parsed = raw && typeof raw === 'object' ? raw : {};
    const deepseek = parsed.deepseek && typeof parsed.deepseek === 'object' ? parsed.deepseek : {};
    const server = parsed.server && typeof parsed.server === 'object' ? parsed.server : {};
    return {
        ...DEFAULT_CONFIG,
        ...parsed,
        mode: parsed.mode === 'v3' || parsed.mode === 'full' ? parsed.mode : DEFAULT_CONFIG.mode,
        playbackRate: clampSpeed(parsed.playbackRate, DEFAULT_CONFIG.playbackRate),
        fullModePlaybackRate: clampSpeed(parsed.fullModePlaybackRate, DEFAULT_CONFIG.fullModePlaybackRate),
        autoAdvanceNoVideo: Boolean(parsed.autoAdvanceNoVideo),
        browserPath: typeof parsed.browserPath === 'string' ? parsed.browserPath : '',
        odaConverterPath: typeof parsed.odaConverterPath === 'string' ? parsed.odaConverterPath.trim() : '',
        lastCourseUrl: typeof parsed.lastCourseUrl === 'string' ? parsed.lastCourseUrl : '',
        lastCourseName: typeof parsed.lastCourseName === 'string' ? parsed.lastCourseName : '',
        deepseek: {
            ...DEFAULT_CONFIG.deepseek,
            ...deepseek,
            apiKey: typeof deepseek.apiKey === 'string' ? deepseek.apiKey.trim() : '',
            baseUrl: typeof deepseek.baseUrl === 'string' && deepseek.baseUrl.trim()
                ? deepseek.baseUrl.trim().replace(/\/+$/, '')
                : DEFAULT_CONFIG.deepseek.baseUrl,
            model: typeof deepseek.model === 'string' && deepseek.model.trim()
                ? deepseek.model.trim()
                : DEFAULT_CONFIG.deepseek.model,
            autoSubmit: deepseek.autoSubmit !== false,
            confirmSubjective: deepseek.confirmSubjective === true,
            enableThinking: deepseek.enableThinking !== false,
            visionQuiz: ['auto', 'always', 'off'].includes(deepseek.visionQuiz) ? deepseek.visionQuiz : 'auto',
            quizAccuracyMode: ['high', 'standard'].includes(deepseek.quizAccuracyMode) ? deepseek.quizAccuracyMode : 'high',
            examReview: deepseek.examReview !== false,
            examDoubtReviewModels: Array.isArray(deepseek.examDoubtReviewModels)
                ? deepseek.examDoubtReviewModels.map((m) => String(m || '').trim()).filter(Boolean)
                : (typeof deepseek.examDoubtReviewModels === 'string'
                    ? deepseek.examDoubtReviewModels.split(/[,\n，]+/).map((m) => m.trim()).filter(Boolean)
                    : DEFAULT_CONFIG.deepseek.examDoubtReviewModels.slice()),
            examDoubtIncludeSubjective: deepseek.examDoubtIncludeSubjective !== false,
            examAutoNext: deepseek.examAutoNext !== false,
            examAutoSubmit: deepseek.examAutoSubmit !== false,
            examSubmitRequireNoError: deepseek.examSubmitRequireNoError !== false,
            examAttachmentModel: typeof deepseek.examAttachmentModel === 'string' ? deepseek.examAttachmentModel.trim() : '',
        },
        server: {
            ...DEFAULT_CONFIG.server,
            ...server,
            host: typeof server.host === 'string' && server.host.trim() ? server.host.trim() : DEFAULT_CONFIG.server.host,
            port: clampPort(server.port, DEFAULT_CONFIG.server.port),
            maxConcurrentSessions: clampConcurrency(server.maxConcurrentSessions, DEFAULT_CONFIG.server.maxConcurrentSessions),
            autoQueueEnabled: server.autoQueueEnabled !== false,
            autoResumeOnBoot: server.autoResumeOnBoot !== false,
            tokenPricePerMillionUsd: (
                server.tokenPricePerMillionUsd !== null &&
                server.tokenPricePerMillionUsd !== undefined &&
                server.tokenPricePerMillionUsd !== '' &&
                Number.isFinite(Number(server.tokenPricePerMillionUsd)) &&
                Number(server.tokenPricePerMillionUsd) >= 0 &&
                Number(server.tokenPricePerMillionUsd) <= 100
            )
                ? Number(server.tokenPricePerMillionUsd)
                : DEFAULT_CONFIG.server.tokenPricePerMillionUsd,
            notify: {
                enabled: Boolean(server.notify?.enabled),
                provider: ['pushplus', 'serverchan', 'bark', 'feishu', 'dingtalk', 'wecom', 'webhook'].includes(server.notify?.provider)
                    ? server.notify.provider
                    : 'pushplus',
                target: typeof server.notify?.target === 'string' ? server.notify.target.trim() : '',
                panelUrl: typeof server.notify?.panelUrl === 'string' ? server.notify.panelUrl.trim().replace(/\/+$/, '') : '',
                events: {
                    courseCompleted: server.notify?.events?.courseCompleted !== false,
                    queueDispatched: server.notify?.events?.queueDispatched !== false,
                    subjectiveConfirm: server.notify?.events?.subjectiveConfirm !== false,
                    pausedOrError: server.notify?.events?.pausedOrError !== false,
                    loginExpired: server.notify?.events?.loginExpired !== false,
                },
            },
            lastActiveSessions: Array.isArray(server.lastActiveSessions)
                ? server.lastActiveSessions
                    .map((s) => ({
                        userId: sanitizeUserId(s?.userId),
                        courseName: String(s?.courseName || '').trim().slice(0, 120),
                        courseUrl: String(s?.courseUrl || '').trim(),
                        studyUrl: String(s?.studyUrl || '').trim(),
                        savedAt: typeof s?.savedAt === 'string' ? s.savedAt : '',
                    }))
                    .filter((s) => s.userId && (s.courseUrl || s.studyUrl))
                : [],
            taskQueue: Array.isArray(server.taskQueue)
                ? server.taskQueue
                    .map((item) => ({
                        id: String(item?.id || '').trim().slice(0, 48),
                        userId: sanitizeUserId(item?.userId),
                        courseName: String(item?.courseName || '').trim().slice(0, 120),
                        courseUrl: String(item?.courseUrl || '').trim(),
                        chapterTitle: String(item?.chapterTitle || '').trim().slice(0, 120),
                        chapterIndex: Number.isInteger(item?.chapterIndex) ? item.chapterIndex : null,
                        estimatedRemainingUnits: Number.isInteger(item?.estimatedRemainingUnits) && item.estimatedRemainingUnits > 0
                            ? item.estimatedRemainingUnits
                            : 0,
                        addedAt: typeof item?.addedAt === 'string' ? item.addedAt : '',
                        status: item?.status === 'failed' ? 'failed' : 'pending',
                        lastError: String(item?.lastError || '').trim().slice(0, 200),
                    }))
                    .filter((item) => item.id && item.userId && item.courseUrl && item.courseName)
                : [],
            passwordHash: typeof server.passwordHash === 'string' ? server.passwordHash.trim() : '',
            passwordSalt: typeof server.passwordSalt === 'string' ? server.passwordSalt.trim() : '',
            sessionSecret: typeof server.sessionSecret === 'string' ? server.sessionSecret.trim() : '',
            users: Array.isArray(server.users)
                ? server.users
                    .map((u) => ({
                        id: sanitizeUserId(u?.id),
                        displayName: String(u?.displayName || u?.id || '').trim().slice(0, 32),
                        role: u?.role === 'admin' ? 'admin' : 'user',
                        passwordSalt: typeof u?.passwordSalt === 'string' ? u.passwordSalt.trim() : '',
                        passwordHash: typeof u?.passwordHash === 'string' ? u.passwordHash.trim() : '',
                        createdAt: typeof u?.createdAt === 'string' ? u.createdAt : '',
                    }))
                    .filter((u) => u.id && u.passwordSalt && u.passwordHash)
                : [],
        },
    };
}

export function clampConcurrency(value, fallback = 3) {
    const num = Number(value);
    if (!Number.isInteger(num) || num < 1 || num > 5) return fallback;
    return num;
}

export function findServerUser(config, userId) {
    const id = sanitizeUserId(userId);
    if (!id) return null;
    return (config?.server?.users || []).find((u) => u.id === id) || null;
}

export function ensureAdminUser(config, overridePassword = '') {
    if (!config.server) config.server = mergeConfig({}).server;
    if (!Array.isArray(config.server.users)) config.server.users = [];

    let generatedPassword = '';
    let changed = false;
    let admin = config.server.users.find((u) => u.id === 'admin');

    if (!admin) {
        let salt = config.server.passwordSalt || '';
        let hash = config.server.passwordHash || '';
        if (overridePassword) {
            ({ salt, hash } = hashServerPassword(overridePassword));
        } else if (!salt || !hash) {
            generatedPassword = randomBytes(9).toString('base64url');
            ({ salt, hash } = hashServerPassword(generatedPassword));
        }
        admin = {
            id: 'admin',
            displayName: '管理员',
            role: 'admin',
            passwordSalt: salt,
            passwordHash: hash,
            createdAt: new Date().toISOString(),
        };
        config.server.users.unshift(admin);
        config.server.passwordSalt = salt;
        config.server.passwordHash = hash;
        changed = true;
    } else if (overridePassword) {
        const { salt, hash } = hashServerPassword(overridePassword);
        admin.passwordSalt = salt;
        admin.passwordHash = hash;
        admin.role = 'admin';
        config.server.passwordSalt = salt;
        config.server.passwordHash = hash;
        changed = true;
    }

    // 平滑迁移旧版单用户 Cookie 与上次课程到 admin 独立目录
    const adminDir = getUserDataDir('admin');
    const adminCookiesPath = join(adminDir, 'cookies.json');
    const legacyCookiesPath = join(getDataDir(), 'cookies.json');
    if (!existsSync(adminCookiesPath) && existsSync(legacyCookiesPath)) {
        try {
            copyFileSync(legacyCookiesPath, adminCookiesPath);
        } catch {
            // ignore
        }
    }
    const adminPrefsPath = join(adminDir, 'prefs.json');
    if (!existsSync(adminPrefsPath) && (config.lastCourseUrl || config.lastCourseName)) {
        saveUserPrefs('admin', {
            mode: config.mode,
            playbackRate: config.playbackRate,
            fullModePlaybackRate: config.fullModePlaybackRate,
            autoAdvanceNoVideo: config.autoAdvanceNoVideo,
            autoSubmit: config.deepseek?.autoSubmit !== false,
            lastCourseUrl: config.lastCourseUrl || '',
            lastCourseName: config.lastCourseName || '',
        });
    }

    if (changed) saveConfig(config);
    return { admin, generatedPassword };
}

export function clampPort(value, fallback = 8765) {
    const num = Number(value);
    if (!Number.isInteger(num) || num < 1 || num > 65535) return fallback;
    return num;
}

export function hashServerPassword(password, saltHex = '') {
    const salt = saltHex || randomBytes(16).toString('hex');
    const hash = scryptSync(String(password || ''), salt, 32).toString('hex');
    return { salt, hash };
}

export function verifyServerPassword(password, serverCfg) {
    if (!serverCfg?.passwordHash || !serverCfg?.passwordSalt) return false;
    const hashHex = String(serverCfg.passwordHash).trim();
    if (!/^[0-9a-f]{64}$/i.test(hashHex)) return false;
    try {
        const expected = Buffer.from(hashHex, 'hex');
        if (expected.length !== 32) return false;
        const actual = scryptSync(String(password || ''), serverCfg.passwordSalt, expected.length);
        return expected.length === actual.length && timingSafeEqual(expected, actual);
    } catch {
        return false;
    }
}

export function ensureServerSessionSecret(config) {
    if (!config.server) config.server = mergeConfig({}).server;
    if (!config.server.sessionSecret) {
        config.server.sessionSecret = randomBytes(32).toString('hex');
        saveConfig(config);
    }
    return config.server.sessionSecret;
}

export function clampSpeed(value, fallback = 1.0) {
    const num = Number(value);
    if (!Number.isFinite(num) || num < 0.5 || num > 16) return fallback;
    return Math.round(num * 100) / 100;
}

export function loadConfig() {
    const configPath = getConfigPath();
    if (!existsSync(configPath)) {
        const cfg = mergeConfig({});
        saveConfig(cfg);
        return cfg;
    }
    try {
        const text = readFileSync(configPath, 'utf8');
        return mergeConfig(JSON.parse(text));
    } catch {
        backupCorruptFile(configPath);
        return mergeConfig({});
    }
}

export function saveConfig(config) {
    const normalized = mergeConfig(config);
    const configPath = getConfigPath();
    writeJsonAtomic(configPath, normalized);
    return normalized;
}

export function maskApiKey(apiKey) {
    const key = String(apiKey || '').trim();
    if (!key) return '未配置';
    if (key.length <= 10) return `${key.slice(0, 2)}***${key.slice(-2)}`;
    return `${key.slice(0, 6)}...${key.slice(-4)}`;
}

export function getQuizLedgerPath() {
    return join(getDataDir(), 'quiz-ledger.json');
}

export function loadQuizLedger() {
    const ledgerPath = getQuizLedgerPath();
    const empty = {
        totals: {
            chapterQuizzes: 0,
            videoQuizzes: 0,
            examQuizzes: 0,
            totalTokens: 0,
            promptTokens: 0,
            completionTokens: 0,
        },
        records: [],
    };
    if (!existsSync(ledgerPath)) return empty;
    const toNonNeg = (v) => (Number.isFinite(Number(v)) ? Math.max(0, Number(v)) : 0);
    try {
        const parsed = JSON.parse(readFileSync(ledgerPath, 'utf8'));
        return {
            totals: {
                chapterQuizzes: toNonNeg(parsed?.totals?.chapterQuizzes),
                videoQuizzes: toNonNeg(parsed?.totals?.videoQuizzes),
                examQuizzes: toNonNeg(parsed?.totals?.examQuizzes),
                totalTokens: toNonNeg(parsed?.totals?.totalTokens),
                promptTokens: toNonNeg(parsed?.totals?.promptTokens),
                completionTokens: toNonNeg(parsed?.totals?.completionTokens),
            },
            records: Array.isArray(parsed?.records) ? parsed.records : [],
        };
    } catch {
        backupCorruptFile(ledgerPath);
        return empty;
    }
}

export function appendQuizLedgerRecord(entry) {
    const ledger = loadQuizLedger();
    const toNonNeg = (v) => (Number.isFinite(Number(v)) ? Math.max(0, Number(v)) : 0);
    const kind = entry?.kind === 'video' ? 'video' : (entry?.kind === 'exam' ? 'exam' : 'chapter');
    const promptTokens = toNonNeg(entry?.promptTokens);
    const completionTokens = toNonNeg(entry?.completionTokens);
    const rawTotal = entry?.totalTokens;
    const totalTokens = (rawTotal !== undefined && rawTotal !== null && rawTotal !== '' && Number.isFinite(Number(rawTotal)))
        ? Math.max(0, Number(rawTotal))
        : (promptTokens + completionTokens);
    const rawScore = entry?.score;
    const parsedScore = (
        kind === 'chapter' &&
        rawScore !== null &&
        rawScore !== undefined &&
        rawScore !== '' &&
        Number.isFinite(Number(rawScore))
    )
        ? Number(rawScore)
        : null;
    const record = {
        id: `qz_${Date.now()}_${randomBytes(3).toString('hex')}`,
        timestamp: entry?.timestamp || new Date().toISOString(),
        userId: sanitizeUserId(entry?.userId) || String(entry?.userId || 'local'),
        courseName: String(entry?.courseName || '').trim().slice(0, 120),
        chapterTitle: String(entry?.chapterTitle || '').trim().slice(0, 120),
        kind,
        questionCount: toNonNeg(entry?.questionCount),
        score: parsedScore,
        gradeText: String(entry?.gradeText || '').trim().slice(0, 60),
        model: String(entry?.model || '').trim().slice(0, 60),
        usedVision: Boolean(entry?.usedVision),
        promptTokens,
        completionTokens,
        totalTokens,
        elapsedMs: toNonNeg(entry?.elapsedMs),
    };
    if (kind === 'video') ledger.totals.videoQuizzes++;
    else if (kind === 'exam') ledger.totals.examQuizzes++;
    else ledger.totals.chapterQuizzes++;
    ledger.totals.promptTokens += promptTokens;
    ledger.totals.completionTokens += completionTokens;
    ledger.totals.totalTokens += totalTokens;
    ledger.records.push(record);
    if (ledger.records.length > 1000) {
        ledger.records = ledger.records.slice(-1000);
    }
    const ledgerPath = getQuizLedgerPath();
    writeJsonAtomic(ledgerPath, ledger);
    return { record, ledger };
}

export function clearQuizLedger() {
    const empty = {
        totals: { chapterQuizzes: 0, videoQuizzes: 0, examQuizzes: 0, totalTokens: 0, promptTokens: 0, completionTokens: 0 },
        records: [],
    };
    const ledgerPath = getQuizLedgerPath();
    writeJsonAtomic(ledgerPath, empty);
    return empty;
}

export function getOverviewCachePath() {
    return join(getDataDir(), 'overview-cache.json');
}

export function loadOverviewCache() {
    const p = getOverviewCachePath();
    if (!existsSync(p)) return { updatedAt: '', users: {} };
    try {
        const parsed = JSON.parse(readFileSync(p, 'utf8'));
        return {
            updatedAt: typeof parsed?.updatedAt === 'string' ? parsed.updatedAt : '',
            users: parsed?.users && typeof parsed.users === 'object' ? parsed.users : {},
        };
    } catch {
        return { updatedAt: '', users: {} };
    }
}

export function saveOverviewCache(cache) {
    const p = getOverviewCachePath();
    const normalized = {
        updatedAt: cache?.updatedAt || new Date().toISOString(),
        users: cache?.users && typeof cache.users === 'object' ? cache.users : {},
    };
    writeJsonAtomic(p, normalized);
    return normalized;
}
