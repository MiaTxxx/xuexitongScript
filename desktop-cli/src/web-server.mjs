import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync, statfsSync } from 'node:fs';
import { createServer } from 'node:http';
import { cpus, freemem, loadavg, totalmem, uptime as osUptime } from 'node:os';
import { join } from 'node:path';
import { detectOdaConverterPath, ODA_DOWNLOAD_URL } from './attachment-gen.mjs';
import { browserDisplayName, findBrowserExecutable, ManagedBrowser } from './browser.mjs';
import {
    checkLoginStatus,
    fetchCourseChapters,
    fetchCourseExams,
    fetchEnrolledCourses,
    hasChaoxingAuthCookies,
    loginWithTerminalQr,
    scanUserCoursesOverview,
} from './chaoxing.mjs';
import {
    APP_NAME,
    APP_VERSION,
    appendQuizLedgerRecord,
    clampConcurrency,
    clampSpeed,
    clearQuizLedger,
    clearSavedCookies,
    ensureAdminUser,
    ensureServerSessionSecret,
    findServerUser,
    getUserDataDir,
    hashServerPassword,
    loadOverviewCache,
    loadQuizLedger,
    loadSavedCookies,
    loadUserPrefs,
    maskApiKey,
    removeUserDataDir,
    sanitizeUserId,
    saveConfig,
    saveCookies,
    saveOverviewCache,
    saveUserPrefs,
    verifyServerPassword,
} from './config.mjs';
import { formatAnswerBrief, testDeepSeekConnection } from './deepseek.mjs';
import { maskNotifyTarget, NOTIFY_PROVIDERS, sendNotification, testNotification } from './notifier.mjs';
import { CourseSessionRunner, hasDesktopDisplay } from './runner.mjs';

const WEB_SESSION_COOKIE = 'xxt_web_sid';
const WEB_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const WEB_MAX_BODY_BYTES = 1024 * 1024;
const WEB_PASS_ALPHABET = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function webGenerateFriendlyPassword(len = 10) {
    const bytes = randomBytes(len);
    let out = '';
    for (let i = 0; i < len; i++) {
        out += WEB_PASS_ALPHABET[bytes[i] % WEB_PASS_ALPHABET.length];
    }
    return out;
}

function webIsChaoxingUrl(url) {
    return /^https?:\/\/([a-z0-9-]+\.)*chaoxing\.com(\/|$|\?)/i.test(String(url || '').trim());
}

function webNowTimeStr() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

function webCreateEtaTracker() {
    return {
        startedAt: Date.now(),
        lastCompletedUnits: null,
        lastUnitCompletedAt: Date.now(),
        completedUnitSecs: [],
        observedVideoDurs: [],
        seenVideoKeys: new Set(),
    };
}

function webUpdateEtaTracker(tracker, snap) {
    if (!tracker || !snap) return;
    const now = Date.now();
    const done = Number(snap.completedUnits || 0);
    if (tracker.lastCompletedUnits === null) {
        tracker.lastCompletedUnits = done;
        tracker.lastUnitCompletedAt = now;
    } else if (done > tracker.lastCompletedUnits) {
        const deltaUnits = done - tracker.lastCompletedUnits;
        const elapsedSec = (now - tracker.lastUnitCompletedAt) / 1000;
        const perUnit = elapsedSec / deltaUnits;
        if (perUnit >= 30 && perUnit <= 7200) {
            tracker.completedUnitSecs.push(Math.round(perUnit));
            if (tracker.completedUnitSecs.length > 15) tracker.completedUnitSecs.shift();
        }
        tracker.lastCompletedUnits = done;
        tracker.lastUnitCompletedAt = now;
    }
    const v = snap.video;
    if (v?.found && Number.isFinite(v.duration) && v.duration >= 30 && v.duration <= 7200) {
        const key = `${snap.title || ''}#${Math.round(v.duration)}`;
        if (!tracker.seenVideoKeys.has(key)) {
            tracker.seenVideoKeys.add(key);
            tracker.observedVideoDurs.push(Math.round(v.duration));
            if (tracker.observedVideoDurs.length > 20) tracker.observedVideoDurs.shift();
        }
    }
}

export function computeSessionEta(telemetry, tracker = null, courseProgress = null, nowMs = Date.now()) {
    if (!telemetry) return null;
    if (telemetry.state === 'completed') {
        return {
            remainingSec: 0,
            finishAtMs: nowMs,
            remainingUnits: 0,
            perUnitSec: 0,
            activeVideoRemSec: 0,
            basis: 'done',
        };
    }
    const totalUnits = Number(telemetry.totalUnits || courseProgress?.totalUnits || 0);
    const completedUnits = Number(telemetry.completedUnits || 0);
    const v = telemetry.video;
    const rate = Math.max(
        0.5,
        Number(v?.found && v.playbackRate ? v.playbackRate : (telemetry.playbackRate || 1)) || 1,
    );
    const activeVideoRemSec = (v?.found && Number.isFinite(v.duration) && v.duration > 0)
        ? Math.max(0, (v.duration - Math.max(0, Number(v.currentTime || 0))) / rate)
        : 0;
    const remainingUnits = totalUnits > 0 ? Math.max(0, totalUnits - completedUnits) : 0;

    if (totalUnits > 0 && remainingUnits === 0 && activeVideoRemSec <= 1) {
        return {
            remainingSec: 0,
            finishAtMs: nowMs,
            remainingUnits: 0,
            perUnitSec: 0,
            activeVideoRemSec: 0,
            basis: 'done',
        };
    }

    const avg = (arr) => (arr && arr.length ? arr.reduce((a, b) => a + b, 0) / arr.length : 0);
    const overhead = telemetry.mode === 'full' ? 45 : 10;
    const measuredAvg = avg(tracker?.completedUnitSecs);
    const videoDurAvg = avg(tracker?.observedVideoDurs) || (v?.found && v.duration >= 30 ? v.duration : 0);
    const videoWallAvg = videoDurAvg > 0 ? (videoDurAvg / rate + overhead) : 0;

    let perUnitSec;
    let basis;
    if (measuredAvg > 0 && videoWallAvg > 0) {
        perUnitSec = Math.round(measuredAvg * 0.65 + videoWallAvg * 0.35);
        basis = 'measured';
    } else if (measuredAvg > 0) {
        perUnitSec = Math.round(measuredAvg);
        basis = 'measured';
    } else if (videoWallAvg > 0) {
        perUnitSec = Math.round(videoWallAvg);
        basis = 'video';
    } else {
        perUnitSec = Math.round(780 / rate + overhead);
        basis = 'rough';
    }

    let remainingSec;
    if (totalUnits <= 0) {
        remainingSec = Math.round(activeVideoRemSec);
    } else if (activeVideoRemSec > 0 && remainingUnits > 0) {
        const otherUnits = Math.max(0, remainingUnits - 1);
        const curQuizOverhead = telemetry.mode === 'full' ? 35 : 5;
        remainingSec = Math.round(activeVideoRemSec + curQuizOverhead + otherUnits * perUnitSec);
    } else {
        remainingSec = Math.round(remainingUnits * perUnitSec);
    }

    return {
        remainingSec,
        finishAtMs: nowMs + remainingSec * 1000,
        remainingUnits,
        perUnitSec,
        activeVideoRemSec: Math.round(activeVideoRemSec),
        basis,
    };
}

export function computeTotalQueueEta(activeEtas = [], pendingQueueItems = [], maxConcurrency = 3, nowMs = Date.now()) {
    const slotsCount = Math.max(1, Number(maxConcurrency) || 3);
    const validActive = activeEtas
        .map((x) => Math.max(0, Number(x?.remainingSec || 0)))
        .filter((n) => Number.isFinite(n));
    const slots = validActive.slice(0, slotsCount);
    while (slots.length < slotsCount) slots.push(0);
    slots.sort((a, b) => a - b);

    const activeCount = activeEtas.length;
    const nextSlotFreeSec = activeCount < slotsCount ? 0 : (slots[0] || 0);
    const allActiveDoneSec = validActive.length ? Math.max(...validActive) : 0;

    const avgPerUnit = activeEtas.length
        ? Math.round(activeEtas.reduce((s, x) => s + (Number(x?.perUnitSec) || 780), 0) / activeEtas.length)
        : 780;
    const defaultCourseSec = Math.max(3600, Math.min(18000, avgPerUnit * 18));

    const simSlots = slots.slice();
    const pendingList = Array.isArray(pendingQueueItems) ? pendingQueueItems.filter((q) => q && q.status !== 'failed') : [];
    const itemWaitSecs = {};
    for (const item of pendingList) {
        simSlots.sort((a, b) => a - b);
        const waitSec = simSlots[0] || 0;
        itemWaitSecs[item.id] = Math.round(waitSec);
        const estUnits = Number(item.estimatedRemainingUnits || 0);
        const estCourseSec = estUnits > 0 ? Math.round(estUnits * avgPerUnit) : defaultCourseSec;
        simSlots[0] = waitSec + estCourseSec;
    }

    const totalAllSec = simSlots.length ? Math.round(Math.max(...simSlots)) : 0;
    return {
        activeCount,
        pendingCount: pendingList.length,
        nextSlotFreeSec: Math.round(nextSlotFreeSec),
        allActiveDoneSec: Math.round(allActiveDoneSec),
        allActiveFinishAtMs: nowMs + Math.round(allActiveDoneSec) * 1000,
        totalAllSec,
        totalAllFinishAtMs: nowMs + totalAllSec * 1000,
        hasRoughQueueEstimate: pendingList.length > 0,
        itemWaitSecs,
    };
}

function webParseCookies(cookieHeader) {
    const out = Object.create(null);
    for (const part of String(cookieHeader || '').split(';')) {
        const idx = part.indexOf('=');
        if (idx <= 0) continue;
        const k = part.slice(0, idx).trim();
        const v = part.slice(idx + 1).trim();
        if (!k || k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
        try {
            out[k] = decodeURIComponent(v);
        } catch {
            out[k] = v;
        }
    }
    return out;
}

function webSignUserToken(secret, user, expMs) {
    const ver = String(user.passwordHash || '').slice(0, 12);
    const payload = Buffer.from(JSON.stringify({ uid: user.id, ver, exp: expMs }), 'utf8').toString('base64url');
    const sig = createHmac('sha256', secret).update(payload).digest('hex');
    return `${payload}.${sig}`;
}

function webVerifyUserToken(token, secret, config) {
    if (!token || !secret) return null;
    const parts = String(token).split('.');
    if (parts.length !== 2) return null;
    const [payload, sigHex] = parts;
    try {
        const expected = createHmac('sha256', secret).update(payload).digest();
        const actual = Buffer.from(sigHex, 'hex');
        if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return null;
        const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
        if (!data || typeof data.uid !== 'string' || !Number.isFinite(data.exp) || Date.now() > data.exp) {
            return null;
        }
        const user = findServerUser(config, data.uid);
        if (!user) return null;
        if (String(user.passwordHash || '').slice(0, 12) !== data.ver) return null;
        return user;
    } catch {
        return null;
    }
}

function webSendJson(res, status, data, extraHeaders = {}) {
    const body = JSON.stringify(data);
    res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        ...extraHeaders,
    });
    res.end(body);
}

function webReadJsonBody(req, maxBytes = WEB_MAX_BODY_BYTES) {
    return new Promise((resolve, reject) => {
        const chunks = [];
        let size = 0;
        let done = false;
        const fail = (message, statusCode) => {
            if (done) return;
            done = true;
            const err = new Error(message);
            err.statusCode = statusCode;
            reject(err);
        };
        const declaredLen = Number(req.headers['content-length']);
        if (Number.isFinite(declaredLen) && declaredLen > maxBytes) {
            // 排空少量缓冲数据避免 Windows TCP 关闭时发 RST 导致客户端看不到 413 JSON
            req.resume();
            fail('请求体过大', 413);
            return;
        }
        req.on('data', (chunk) => {
            if (done) return;
            size += chunk.length;
            if (size > maxBytes) {
                chunks.length = 0;
                req.resume();
                fail('请求体过大', 413);
                return;
            }
            chunks.push(chunk);
        });
        req.on('end', () => {
            if (done) return;
            const text = Buffer.concat(chunks).toString('utf8').trim();
            if (!text) {
                done = true;
                resolve({});
                return;
            }
            try {
                const parsed = JSON.parse(text);
                if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
                    fail('请求体必须是 JSON 对象', 400);
                    return;
                }
                done = true;
                resolve(parsed);
            } catch {
                fail('请求体不是合法 JSON', 400);
            }
        });
        req.on('error', (err) => {
            if (done) return;
            done = true;
            reject(err);
        });
    });
}

let webPrevCpuSample = null;

export function webReadSystemMetrics(activeSessions = 0) {
    const cpuCount = Math.max(1, cpus().length || 1);
    const loads = loadavg().map((n) => Math.round((Number(n) || 0) * 100) / 100);
    let cpuPercent = Math.min(100, Math.round(((loads[0] || 0) / cpuCount) * 1000) / 10);

    if (process.platform === 'linux') {
        try {
            const firstLine = readFileSync('/proc/stat', 'utf8').split('\n')[0] || '';
            const parts = firstLine.trim().split(/\s+/).slice(1).map((x) => Number(x) || 0);
            if (parts.length >= 4) {
                const idle = parts[3] + (parts[4] || 0);
                const total = parts.reduce((a, b) => a + b, 0);
                if (webPrevCpuSample && total > webPrevCpuSample.total) {
                    const totalDelta = total - webPrevCpuSample.total;
                    const idleDelta = Math.max(0, idle - webPrevCpuSample.idle);
                    cpuPercent = Math.max(0, Math.min(100, Math.round(((totalDelta - idleDelta) / totalDelta) * 1000) / 10));
                }
                webPrevCpuSample = { idle, total };
            }
        } catch {
            // fallback to loadavg estimate
        }
    }

    let memTotalMb = Math.round(totalmem() / 1048576);
    let memAvailableMb = Math.round(freemem() / 1048576);
    if (process.platform === 'linux') {
        try {
            const meminfo = readFileSync('/proc/meminfo', 'utf8');
            const mTotal = meminfo.match(/^MemTotal:\s+(\d+)\s+kB/m);
            const mAvail = meminfo.match(/^MemAvailable:\s+(\d+)\s+kB/m);
            if (mTotal) memTotalMb = Math.round(Number(mTotal[1]) / 1024);
            if (mAvail) memAvailableMb = Math.round(Number(mAvail[1]) / 1024);
        } catch {
            // fallback
        }
    }
    const memUsedMb = Math.max(0, memTotalMb - memAvailableMb);
    const memPercent = memTotalMb > 0 ? Math.min(100, Math.round((memUsedMb / memTotalMb) * 1000) / 10) : 0;

    const zram = { usedMb: 0, totalMb: 0 };
    const diskSwap = { usedMb: 0, totalMb: 0 };
    if (process.platform === 'linux') {
        try {
            const lines = readFileSync('/proc/swaps', 'utf8').split('\n').slice(1);
            for (const line of lines) {
                const cols = line.trim().split(/\s+/);
                if (cols.length < 4) continue;
                const dev = cols[0];
                const sizeMb = Math.round((Number(cols[2]) || 0) / 1024);
                const usedMb = Math.round(((Number(cols[3]) || 0) / 1024) * 10) / 10;
                if (/zram/i.test(dev)) {
                    zram.totalMb += sizeMb;
                    zram.usedMb = Math.round((zram.usedMb + usedMb) * 10) / 10;
                } else {
                    diskSwap.totalMb += sizeMb;
                    diskSwap.usedMb = Math.round((diskSwap.usedMb + usedMb) * 10) / 10;
                }
            }
        } catch {
            // ignore
        }
    }

    const disk = { totalGb: 0, freeGb: 0, usedGb: 0, percent: 0 };
    try {
        if (typeof statfsSync === 'function') {
            const st = statfsSync(process.platform === 'win32' ? process.cwd() : '/');
            const bsize = Number(st.bsize || 4096);
            const totalBytes = Number(st.blocks || 0) * bsize;
            const availBytes = Number(st.bavail || st.bfree || 0) * bsize;
            const usedBytes = Math.max(0, totalBytes - availBytes);
            disk.totalGb = Math.round((totalBytes / 1073741824) * 10) / 10;
            disk.freeGb = Math.round((availBytes / 1073741824) * 10) / 10;
            disk.usedGb = Math.round((usedBytes / 1073741824) * 10) / 10;
            disk.percent = totalBytes > 0 ? Math.min(100, Math.round((usedBytes / totalBytes) * 1000) / 10) : 0;
        }
    } catch {
        // ignore
    }

    return {
        platform: process.platform,
        cpuCount,
        cpuPercent,
        load1: loads[0] || 0,
        load5: loads[1] || 0,
        load15: loads[2] || 0,
        mem: {
            totalMb: memTotalMb,
            usedMb: memUsedMb,
            availableMb: memAvailableMb,
            percent: memPercent,
        },
        zram,
        diskSwap,
        disk,
        osUptimeSec: Math.floor(osUptime()),
        processUptimeSec: Math.floor(process.uptime()),
        nodeRssMb: Math.round(process.memoryUsage().rss / 1048576),
        activeSessions: Math.max(0, Number(activeSessions) || 0),
        timestamp: new Date().toISOString(),
    };
}

export function webBuildLedgerView(ledger, config, actorUser, filterUserId = '') {
    const isAdmin = actorUser?.role === 'admin';
    const effectiveUser = isAdmin
        ? (filterUserId ? (sanitizeUserId(filterUserId) || String(filterUserId).trim()) : '')
        : actorUser.id;
    const allRecords = Array.isArray(ledger?.records) ? ledger.records : [];
    const filtered = effectiveUser ? allRecords.filter((r) => r.userId === effectiveUser) : allRecords;
    const rawPrice = config?.server?.tokenPricePerMillionUsd;
    const pricePerMillionUsd = (rawPrice !== null && rawPrice !== undefined && rawPrice !== '' && Number.isFinite(Number(rawPrice)))
        ? Math.max(0, Number(rawPrice))
        : 0.025;

    let chapterQuizzes = 0;
    let videoQuizzes = 0;
    let examQuizzes = 0;
    let scoredCount = 0;
    let scoreSum = 0;
    let perfectCount = 0;
    let visionCount = 0;
    let promptTokens = 0;
    let completionTokens = 0;
    let totalTokens = 0;

    const userMap = new Map();
    for (const r of filtered) {
        if (r.kind === 'video') videoQuizzes++;
        else if (r.kind === 'exam') examQuizzes++;
        else chapterQuizzes++;
        if (r.usedVision) visionCount++;
        const pt = Number(r.promptTokens || 0);
        const ct = Number(r.completionTokens || 0);
        const tt = Number(r.totalTokens || (pt + ct));
        promptTokens += pt;
        completionTokens += ct;
        totalTokens += tt;
        const hasScore = r.kind === 'chapter' && typeof r.score === 'number' && Number.isFinite(r.score);
        if (hasScore) {
            scoredCount++;
            scoreSum += r.score;
            if (r.score >= 100) perfectCount++;
        }

        if (isAdmin && !effectiveUser) {
            const uid = r.userId || 'local';
            let entry = userMap.get(uid);
            if (!entry) {
                const uObj = findServerUser(config, uid);
                entry = {
                    userId: uid,
                    displayName: uObj?.displayName || uid,
                    chapterQuizzes: 0,
                    videoQuizzes: 0,
                    examQuizzes: 0,
                    scoredCount: 0,
                    scoreSum: 0,
                    perfectCount: 0,
                    visionCount: 0,
                    totalTokens: 0,
                };
                userMap.set(uid, entry);
            }
            if (r.kind === 'video') entry.videoQuizzes++;
            else if (r.kind === 'exam') entry.examQuizzes++;
            else entry.chapterQuizzes++;
            if (r.usedVision) entry.visionCount++;
            entry.totalTokens += tt;
            if (hasScore) {
                entry.scoredCount++;
                entry.scoreSum += r.score;
                if (r.score >= 100) entry.perfectCount++;
            }
        }
    }

    if (!effectiveUser && Number(ledger?.totals?.totalTokens || 0) > totalTokens) {
        totalTokens = Number(ledger.totals.totalTokens);
        promptTokens = Math.max(promptTokens, Number(ledger.totals.promptTokens || 0));
        completionTokens = Math.max(completionTokens, Number(ledger.totals.completionTokens || 0));
    }

    const estimatedUsd = Math.round((totalTokens / 1e6) * pricePerMillionUsd * 10000) / 10000;
    const estimatedCny = Math.round(estimatedUsd * 7.25 * 1000) / 1000;

    const byUser = Array.from(userMap.values())
        .map((e) => {
            const usd = (e.totalTokens / 1e6) * pricePerMillionUsd;
            return {
                userId: e.userId,
                displayName: e.displayName,
                chapterQuizzes: e.chapterQuizzes,
                videoQuizzes: e.videoQuizzes,
                examQuizzes: e.examQuizzes,
                scoredCount: e.scoredCount,
                avgScore: e.scoredCount > 0 ? Math.round((e.scoreSum / e.scoredCount) * 10) / 10 : null,
                perfectCount: e.perfectCount,
                perfectRate: e.scoredCount > 0 ? Math.round((e.perfectCount / e.scoredCount) * 100) : null,
                visionCount: e.visionCount,
                totalTokens: e.totalTokens,
                estimatedCny: Math.round(usd * 7.25 * 1000) / 1000,
            };
        })
        .sort((a, b) => (b.chapterQuizzes + b.videoQuizzes + b.examQuizzes) - (a.chapterQuizzes + a.videoQuizzes + a.examQuizzes));

    return {
        filterUser: effectiveUser,
        pricePerMillionUsd,
        summary: {
            chapterQuizzes,
            videoQuizzes,
            examQuizzes,
            totalQuizzes: filtered.length,
            scoredCount,
            avgScore: scoredCount > 0 ? Math.round((scoreSum / scoredCount) * 10) / 10 : null,
            perfectCount,
            perfectRate: scoredCount > 0 ? Math.round((perfectCount / scoredCount) * 100) : null,
            visionCount,
            textOnlyCount: Math.max(0, filtered.length - visionCount),
            promptTokens,
            completionTokens,
            totalTokens,
            estimatedUsd,
            estimatedCny,
        },
        byUser,
        records: filtered.slice(-100).reverse(),
    };
}

function webSafeConfigView(config, actorUser, targetPrefs, concurrency) {
    const browserPath = findBrowserExecutable(config.browserPath);
    const detectedOdaPath = detectOdaConverterPath(config.odaConverterPath);
    const isAdmin = actorUser?.role === 'admin';
    const view = {
        appName: APP_NAME,
        appVersion: APP_VERSION,
        platform: process.platform,
        hasDesktopDisplay: hasDesktopDisplay(),
        browserName: browserPath ? browserDisplayName(browserPath) : '未检测到浏览器',
        browserFound: Boolean(browserPath),
        odaConverter: {
            found: Boolean(detectedOdaPath),
            downloadUrl: ODA_DOWNLOAD_URL,
            ...(isAdmin ? {
                configuredPath: String(config.odaConverterPath || ''),
                detectedPath: detectedOdaPath,
            } : {}),
        },
        mode: targetPrefs.mode,
        playbackRate: targetPrefs.playbackRate,
        fullModePlaybackRate: targetPrefs.fullModePlaybackRate,
        autoAdvanceNoVideo: targetPrefs.autoAdvanceNoVideo,
        autoCompleteDocAudio: targetPrefs.autoCompleteDocAudio !== false,
        autoSubmit: targetPrefs.autoSubmit,
        confirmSubjective: targetPrefs.confirmSubjective === true,
        lastCourseUrl: targetPrefs.lastCourseUrl,
        lastCourseName: targetPrefs.lastCourseName,
        concurrency,
        deepseek: {
            configured: Boolean(config.deepseek?.apiKey),
            model: config.deepseek?.model || '',
            autoSubmit: targetPrefs.autoSubmit,
            confirmSubjective: targetPrefs.confirmSubjective === true,
            examDoubtReviewModels: Array.isArray(config.deepseek?.examDoubtReviewModels)
                ? config.deepseek.examDoubtReviewModels
                : ['glm-5.3-flash', 'minimax-m4'],
            examDoubtIncludeSubjective: config.deepseek?.examDoubtIncludeSubjective !== false,
            examAutoNext: config.deepseek?.examAutoNext !== false,
            examAutoSubmit: config.deepseek?.examAutoSubmit !== false,
            examSubmitRequireNoError: config.deepseek?.examSubmitRequireNoError !== false,
            examAttachmentModel: String(config.deepseek?.examAttachmentModel || ''),
        },
    };
    if (isAdmin) {
        const nCfg = config.server?.notify || {};
        view.deepseek.hasApiKey = Boolean(config.deepseek?.apiKey);
        view.deepseek.maskedApiKey = maskApiKey(config.deepseek?.apiKey);
        view.deepseek.baseUrl = config.deepseek?.baseUrl || '';
        view.deepseek.enableThinking = config.deepseek?.enableThinking !== false;
        view.deepseek.visionQuiz = config.deepseek?.visionQuiz || 'auto';
        view.deepseek.quizAccuracyMode = config.deepseek?.quizAccuracyMode === 'standard' ? 'standard' : 'high';
        view.server = {
            maxConcurrentSessions: config.server?.maxConcurrentSessions || 3,
            autoResumeOnBoot: config.server?.autoResumeOnBoot !== false,
            tokenPricePerMillionUsd: (
                config.server?.tokenPricePerMillionUsd !== undefined
                && Number.isFinite(Number(config.server.tokenPricePerMillionUsd))
                && Number(config.server.tokenPricePerMillionUsd) >= 0
            )
                ? Number(config.server.tokenPricePerMillionUsd)
                : 0.025,
            notify: {
                enabled: Boolean(nCfg.enabled),
                provider: NOTIFY_PROVIDERS.includes(nCfg.provider) ? nCfg.provider : 'pushplus',
                hasTarget: Boolean(nCfg.target),
                maskedTarget: maskNotifyTarget(nCfg.target),
                panelUrl: nCfg.panelUrl || '',
                events: {
                    courseCompleted: nCfg.events?.courseCompleted !== false,
                    queueDispatched: nCfg.events?.queueDispatched !== false,
                    subjectiveConfirm: nCfg.events?.subjectiveConfirm !== false,
                    pausedOrError: nCfg.events?.pausedOrError !== false,
                    loginExpired: nCfg.events?.loginExpired !== false,
                },
            },
        };
    }
    return view;
}

export function webBuildHtml() {
    return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width,initial-scale=1,maximum-scale=1" />
<title>${APP_NAME} · 多用户远程控制台</title>
<style>
  :root{--bg:#0b1220;--card:#111b2e;--border:#1e2d4a;--text:#e6edf7;--muted:#8fa3bf;--accent:#38bdf8;--green:#22c55e;--yellow:#f59e0b;--red:#ef4444;}
  *{box-sizing:border-box}
  body{margin:0;background:var(--bg);color:var(--text);font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;font-size:14px;line-height:1.5}
  .wrap{max-width:980px;margin:0 auto;padding:12px 14px 40px}
  .topbar{display:flex;flex-wrap:wrap;gap:8px;align-items:center;justify-content:space-between;background:var(--card);border:1px solid var(--border);border-radius:12px;padding:12px 14px;margin-bottom:12px}
  .brand{font-weight:700;font-size:16px;display:flex;flex-wrap:wrap;align-items:center;gap:8px}
  .pill{display:inline-flex;align-items:center;gap:5px;padding:3px 9px;border-radius:999px;font-size:12px;border:1px solid var(--border);background:#0f172a;color:var(--muted)}
  .pill.ok{color:#86efac;border-color:#14532d;background:#052e16}
  .pill.warn{color:#fde68a;border-color:#78350f;background:#451a03}
  .pill.err{color:#fca5a5;border-color:#7f1d1d;background:#450a0a}
  .pill.info{color:#7dd3fc;border-color:#075985;background:#082f49}
  .card{background:var(--card);border:1px solid var(--border);border-radius:12px;padding:14px;margin-bottom:12px}
  .card h2{margin:0 0 10px;font-size:15px;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px}
  .row{display:flex;flex-wrap:wrap;gap:8px;align-items:center}
  .col{display:flex;flex-direction:column;gap:8px}
  .grid2{display:grid;grid-template-columns:repeat(auto-fit,minmax(230px,1fr));gap:10px}
  .stat-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(135px,1fr));gap:8px;margin-bottom:10px}
  .stat-box{background:#09101d;border:1px solid var(--border);border-radius:9px;padding:9px 10px}
  .stat-k{font-size:11px;color:var(--muted)}
  .stat-v{font-size:16px;font-weight:700;margin-top:2px;color:var(--text)}
  .stat-sub{font-size:11px;color:var(--muted);margin-top:2px}
  button{cursor:pointer;border:1px solid var(--border);background:#1b2a47;color:var(--text);border-radius:8px;padding:8px 12px;font-size:13px;min-height:38px;transition:opacity .15s,background .15s}
  button:hover{background:#23375d}
  button:disabled{opacity:.45;cursor:not-allowed}
  button.primary{background:#0284c7;border-color:#0369a1;color:#fff;font-weight:600}
  button.primary:hover{background:#0369a1}
  button.good{background:#15803d;border-color:#166534;color:#fff;font-weight:600}
  button.warn{background:#b45309;border-color:#92400e;color:#fff}
  button.danger{background:#b91c1c;border-color:#991b1b;color:#fff}
  input,select,textarea{width:100%;background:#09101d;color:var(--text);border:1px solid var(--border);border-radius:8px;padding:9px 10px;font-size:14px}
  textarea{min-height:84px;font-family:ui-monospace,Consolas,monospace;font-size:12px}
  label.field{display:flex;flex-direction:column;gap:4px;font-size:12px;color:var(--muted)}
  label.check{display:inline-flex;align-items:center;gap:6px;cursor:pointer;color:var(--text);font-size:13px}
  label.check input{width:auto}
  .tabs{display:flex;gap:6px;margin-bottom:12px;overflow-x:auto;padding-bottom:2px}
  .tab{flex:1;min-width:86px;text-align:center;background:var(--card);border:1px solid var(--border);padding:9px 8px;border-radius:10px;font-weight:600}
  .tab.active{background:#0284c7;border-color:#38bdf8;color:#fff}
  .pbar-wrap{height:12px;background:#09101d;border:1px solid var(--border);border-radius:999px;overflow:hidden;margin:8px 0}
  .pbar{height:100%;background:linear-gradient(90deg,#22c55e,#38bdf8);width:0%;transition:width .35s}
  .meta{color:var(--muted);font-size:13px}
  .logs{background:#070d18;border:1px solid var(--border);border-radius:8px;padding:10px;height:250px;overflow-y:auto;font-family:ui-monospace,Consolas,monospace;font-size:12px;white-space:pre-wrap;word-break:break-word}
  .log-line{margin:0 0 3px}
  .log-info{color:#cbd5e1}.log-success{color:#4ade80}.log-warn{color:#fbbf24}.log-error{color:#f87171}
  .list{display:flex;flex-direction:column;gap:6px;max-height:360px;overflow-y:auto}
  .item{display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;padding:10px;border:1px solid var(--border);border-radius:9px;background:#0d1628}
  .item.rec{border-color:#0284c7;background:#0c1e38}
  .qr-box{display:flex;flex-direction:column;align-items:center;gap:10px;padding:14px;background:#09101d;border-radius:10px;border:1px solid var(--border)}
  .qr-img{width:240px;height:240px;background:#fff;padding:10px;border-radius:10px;object-fit:contain}
  .cred-box{background:#052e16;border:1px solid #16a34a;border-radius:10px;padding:12px;margin-top:10px;font-family:ui-monospace,Consolas,monospace;font-size:13px;white-space:pre-wrap;word-break:break-all}
  .hidden{display:none!important}
  .toast{position:fixed;left:50%;bottom:20px;transform:translateX(-50%);background:#1e293b;border:1px solid #38bdf8;color:#fff;padding:9px 16px;border-radius:999px;font-size:13px;z-index:99;max-width:92vw;box-shadow:0 8px 24px rgba(0,0,0,.45)}
  .modal-bg{position:fixed;inset:0;background:rgba(0,0,0,.72);display:flex;align-items:center;justify-content:center;padding:14px;z-index:80}
  .modal{background:var(--card);border:1px solid var(--border);border-radius:12px;max-width:92vw;max-height:90vh;overflow:auto;padding:14px}
  .modal img{max-width:100%;height:auto;border-radius:8px;display:block}
  .exam-item{display:flex;flex-direction:column;gap:5px;padding:10px 12px;border:1px solid var(--border);border-radius:9px;background:#0b1426}
  .exam-item.tier-error{border-color:#991b1b;background:#200d12}
  .exam-item.tier-arbitrated{border-color:#b45309;background:#221609}
  .exam-item.tier-majority{border-color:#92400e;background:#1a160c}
  .exam-item.tier-subjective{border-color:#075985;background:#0a1c2e}
  .exam-item.tier-skipped_draft{border-color:#334155;background:#0f172a}
  .exam-item.tier-unanimous{border-color:#14532d;background:#091a13}
  .exam-analysis{font-size:12px;color:#cbd5e1;line-height:1.45}
  .exam-cands{font-size:12px;color:#fde68a;background:#141a29;border:1px solid var(--border);border-radius:6px;padding:6px 8px;line-height:1.45}
</style>
</head>
<body>
<div class="wrap">
  <div id="authView" class="card" style="max-width:420px;margin:10vh auto">
    <h2>${APP_NAME} · 多用户远程控制台</h2>
    <p class="meta">每个用户独立隔离 Cookie、浏览器进程与任务，互不干扰。</p>
    <div class="col">
      <label class="field">用户名
        <input id="loginUser" value="admin" placeholder="输入分配给你的用户名（如 admin / friend1）" autocomplete="username" />
      </label>
      <label class="field">访问密码
        <input id="loginPwd" type="password" placeholder="输入访问密码" autocomplete="current-password" />
      </label>
      <button class="primary" onclick="doWebLogin()">登录控制台</button>
      <div id="authErr" class="log-error" style="font-size:13px"></div>
    </div>
  </div>

  <div id="appView" class="hidden">
    <div class="topbar">
      <div class="brand">
        <span>${APP_NAME}</span>
        <span id="userPill" class="pill info">用户</span>
        <span id="concPill" class="pill">并发: 0/3</span>
        <span id="queuePill" class="pill hidden" style="cursor:pointer" onclick="openQueuePanel()">排队: 0</span>
      </div>
      <div class="row">
        <select id="adminTargetSel" class="hidden" onchange="switchActAs(this.value)" style="width:auto;min-height:32px;padding:4px 8px;font-size:12px"></select>
        <span id="cxLoginPill" class="pill">学习通: 未检测</span>
        <button onclick="doWebLogout()" style="padding:5px 10px;min-height:30px;font-size:12px">退出登录</button>
      </div>
    </div>

    <div id="impersonateBanner" class="card hidden" style="border-color:var(--accent);background:#0c233c;padding:10px 14px">
      <div class="row" style="justify-content:space-between">
        <div><strong style="color:#7dd3fc">[管理员代管模式]</strong> 当前正在控制账号：<strong id="impersonateName">-</strong>（扫码、选课、进度与日志均针对该账号）</div>
        <button class="primary" onclick="switchActAs('admin')" style="min-height:30px;padding:4px 10px;font-size:12px">切回管理员自己</button>
      </div>
    </div>

    <div class="tabs">
      <button class="tab active" data-tab="dash" onclick="switchTab('dash')">实时进度</button>
      <button class="tab" data-tab="courses" onclick="switchTab('courses')">选课启动</button>
      <button class="tab" data-tab="overview" onclick="switchTab('overview')">课程体检</button>
      <button class="tab" data-tab="ledger" onclick="switchTab('ledger')">战绩账单</button>
      <button class="tab" data-tab="cxlogin" onclick="switchTab('cxlogin')">扫码登录</button>
      <button class="tab" data-tab="settings" onclick="switchTab('settings')">参数设置</button>
      <button id="adminTabBtn" class="tab hidden" data-tab="admin" onclick="switchTab('admin')">用户与接力</button>
    </div>

    <!-- 实时进度 -->
    <div id="tab-dash">
      <div id="confirmCard" class="card hidden" style="border-color:var(--yellow)">
        <h2 style="color:#fde68a">测验答案待你确认提交</h2>
        <div id="confirmList" class="list" style="max-height:220px;margin-bottom:10px"></div>
        <div class="row">
          <button class="good" onclick="sendControl('confirmQuiz',{submit:true})">确认提交测验</button>
          <button class="warn" onclick="sendControl('confirmQuiz',{submit:false})">跳过本次提交</button>
        </div>
      </div>

      <div id="examReviewCard" class="card hidden" style="border-color:var(--accent)">
        <h2>
          <span style="color:#7dd3fc">考试核对卡片（按风险置顶）</span>
          <label class="check" style="font-size:12px;color:var(--muted)"><input id="examOnlyRiskChk" type="checkbox" onchange="renderExamReviewCard()" /> 仅看需重点核对</label>
        </h2>
        <div class="meta" style="margin-bottom:8px">考场页面零 DOM 污染：请直接在弹出的本地浏览器窗口内核对并手动交卷；已处理题目已永久锁定，人工修改绝不会被覆写。</div>
        <div id="examReviewStats" class="row" style="margin-bottom:10px"></div>
        <div id="examReviewList" class="list" style="max-height:460px"></div>
      </div>

      <div class="card">
        <h2>
          <span id="dashCourse">当前空闲（未运行课程）</span>
          <span id="dashState" class="pill">空闲</span>
        </h2>
        <div class="meta" id="dashChapter">前往「选课启动」选择你的课程，电脑关机后也会在服务器持续运行。</div>
        <div class="meta" id="dashStep" style="margin-top:4px">步骤：-</div>
        <div style="margin-top:10px">
          <div class="row" style="justify-content:space-between">
            <span class="meta" style="color:#c4b5fd">课程总进度</span>
            <span id="dashCourseProg" class="meta">-</span>
          </div>
          <div class="pbar-wrap"><div id="dashCourseBar" class="pbar" style="background:linear-gradient(90deg,#8b5cf6,#38bdf8)"></div></div>
          <div class="row" style="justify-content:space-between;margin-top:4px">
            <span class="meta" style="color:#7dd3fc">预计总任务完成</span>
            <span id="dashCourseEta" class="meta" style="color:#bae6fd">-</span>
          </div>
        </div>
        <div style="margin-top:6px">
          <div class="row" style="justify-content:space-between">
            <span class="meta" style="color:#86efac">当前视频进度</span>
            <span id="dashTime" class="meta">00:00 / 00:00 (0%)</span>
          </div>
          <div class="pbar-wrap"><div id="dashBar" class="pbar"></div></div>
        </div>
        <div class="row" style="justify-content:flex-end;margin-bottom:10px">
          <span id="dashMeta" class="meta">倍速: - | 模式: -</span>
        </div>
        <div class="row">
          <button onclick="sendControl('pause')" id="btnPause" disabled>暂停 / 继续</button>
          <button onclick="sendControl('next')" id="btnNext" disabled>下一节</button>
          <button onclick="sendControl('rerun')" id="btnRerun" disabled>重新接管</button>
          <select id="speedSel" onchange="changeLiveSpeed(this.value)" style="width:auto;min-height:38px" disabled>
            <option value="1">1.0x</option>
            <option value="1.25">1.25x</option>
            <option value="1.5">1.5x</option>
            <option value="2">2.0x</option>
          </select>
          <button onclick="toggleLiveMode()" id="btnMode" disabled>切换模式</button>
          <button onclick="sendControl('autoAdvance')" id="btnAutoAdv" disabled>无视频跳节</button>
          <button onclick="openScreenshot()" id="btnShot" disabled>诊断截图</button>
          <button class="danger" onclick="stopSession()" id="btnStop" disabled>停止任务</button>
        </div>
      </div>

      <div class="card">
        <h2>
          <span>我的实时日志</span>
          <button onclick="clearLogView()" style="padding:4px 10px;min-height:28px;font-size:12px">清屏</button>
        </h2>
        <div id="logBox" class="logs"></div>
      </div>
    </div>

    <!-- 选课启动 -->
    <div id="tab-courses" class="hidden">
      <div id="myQueueCard" class="card hidden" style="border-color:#0ea5e9">
        <h2>
          <span>我的已确认排队课程</span>
          <button onclick="loadMyQueue()" style="padding:4px 10px;min-height:28px;font-size:12px">刷新</button>
        </h2>
        <div id="myQueueList" class="list"></div>
      </div>

      <div class="card">
        <h2>快速启动 / 粘贴链接</h2>
        <div class="col">
          <div class="row">
            <input id="customUrlInput" placeholder="粘贴学习通课程链接、播放页或考试页 URL（考试辅助模式可留空进入首页）" />
          </div>
          <div class="row">
            <label class="check"><input id="examModeChk" type="checkbox" /> 考试辅助模式（URL 可选，留空进入学习通首页；打开本地可见窗口，3路共识自动补答空白题，绝不覆写人工改动、绝不自动交卷）</label>
          </div>
          <div class="row">
            <button class="primary" onclick="loadChaptersFromUrl()">解析章节列表</button>
            <button class="good" onclick="startDirectUrl()">直接启动该链接</button>
            <button id="btnResumeLast" class="hidden" onclick="resumeLastCourse()">继续上次课程</button>
            <button id="btnQueueLast" class="hidden" onclick="queueLastCourse()">上次课加入排队</button>
          </div>
        </div>
      </div>

      <div class="card">
        <h2>
          <span>我的已选课程</span>
          <button class="primary" id="btnFetchCourses" onclick="fetchCourses()">拉取课程列表</button>
        </h2>
        <div id="coursesList" class="list"><div class="meta">点击「拉取课程列表」自动获取你本人学习通账号下的课程。</div></div>
      </div>

      <div id="chaptersCard" class="card hidden">
        <h2>
          <span id="chaptersTitle">章节列表</span>
          <div id="chaptersActionRow" class="row">
            <button class="good" onclick="startRecommendedChapter()">一键从推荐节开始</button>
            <button class="primary" onclick="queueCurrentCourse()">确认加入排队</button>
          </div>
        </h2>
        <div id="chaptersProgBox" class="hidden" style="margin-bottom:10px">
          <div class="row" style="justify-content:space-between">
            <span id="chaptersProgText" class="meta" style="color:#c4b5fd">课程进度</span>
            <span id="chaptersProgPct" class="pill info">0%</span>
          </div>
          <div class="pbar-wrap"><div id="chaptersProgBar" class="pbar" style="background:linear-gradient(90deg,#8b5cf6,#38bdf8)"></div></div>
        </div>
        <div id="chaptersList" class="list"></div>
      </div>
    </div>

    <!-- 多账号只读课程体检与考试倒计时 -->
    <div id="tab-overview" class="hidden">
      <div class="card" style="border-color:#0284c7">
        <h2>
          <span>课程进度总览 &amp; 考试解锁倒计时</span>
          <div class="row">
            <select id="ovScope" class="hidden" style="width:auto;min-height:32px;padding:4px 8px;font-size:12px">
              <option value="current">仅当前控制账号</option>
              <option value="all">扫描全部已登录账号</option>
            </select>
            <select id="ovMaxCourses" style="width:auto;min-height:32px;padding:4px 8px;font-size:12px">
              <option value="5">每号前 5 门</option>
              <option value="8" selected>每号前 8 门（推荐）</option>
              <option value="15">每号前 15 门</option>
              <option value="0">扫描全部课程</option>
            </select>
            <button class="primary" id="btnStartOverview" onclick="startOverviewScan()" style="min-height:32px;padding:4px 12px;font-size:12px">开始只读体检</button>
            <button onclick="loadOverview()" style="min-height:32px;padding:4px 10px;font-size:12px">刷新缓存</button>
          </div>
        </h2>
        <div class="meta" style="margin-bottom:8px">严格只读说明：仅通过单浏览器串行读取课程任务点进度、考试解锁门槛与剩余时间，<strong>绝不进入考场或触发考试作答</strong>；当课程达标后请自行前往学习通参加期末考试。</div>
        <div id="ovScanBanner" class="hidden" style="background:#0c233c;border:1px solid #0284c7;border-radius:8px;padding:8px 12px;margin-bottom:10px;font-size:13px;color:#7dd3fc">正在扫描中...</div>
        <div id="ovUpdatedAt" class="meta" style="margin-bottom:8px">上次体检时间：暂无记录</div>
        <div id="ovList" class="col"><div class="meta">点击右上角「开始只读体检」即可扫描课程任务点与考试倒计时。</div></div>
      </div>
    </div>

    <!-- DeepSeek 测验战绩与 Token 账单 -->
    <div id="tab-ledger" class="hidden">
      <div class="card">
        <h2>
          <span>DeepSeek 测验战绩 &amp; Token 费用账单</span>
          <div class="row">
            <select id="ledgerUserSel" class="hidden" onchange="loadLedger()" style="width:auto;min-height:32px;padding:4px 8px;font-size:12px">
              <option value="">全部账号汇总</option>
            </select>
            <button onclick="loadLedger()" style="min-height:32px;padding:4px 10px;font-size:12px">刷新</button>
            <button id="btnClearLedger" class="danger hidden" onclick="clearLedgerData()" style="min-height:32px;padding:4px 10px;font-size:12px">清空账单</button>
          </div>
        </h2>
        <div id="ledgerStats" class="stat-grid"></div>
        <div id="ledgerByUserCard" class="hidden" style="margin-bottom:12px">
          <div class="meta" style="margin-bottom:6px;color:#cbd5e1">按账号汇总</div>
          <div id="ledgerByUserList" class="list" style="max-height:220px"></div>
        </div>
        <div class="meta" style="margin-bottom:6px;color:#cbd5e1">最近测验记录（最多展示 100 条）</div>
        <div id="ledgerList" class="list"><div class="meta">暂无测验记录，完整版模式下每完成一次章节测验或视频弹题都会自动记账。</div></div>
      </div>
    </div>

    <!-- 学习通扫码登录 -->
    <div id="tab-cxlogin" class="hidden">
      <div class="card">
        <h2>我的学习通账号（独立隔离 · 免滑块扫码）</h2>
        <p class="meta">你的学习通 Cookie 仅保存在你自己的隔离目录中，不会影响其他用户。</p>
        <div class="row" style="margin-bottom:12px">
          <button onclick="checkCxLogin()">检测登录状态</button>
          <button class="primary" id="btnStartQr" onclick="startQrLogin()">获取登录二维码</button>
          <button id="btnRefreshQr" class="hidden" onclick="refreshQrLogin()">刷新二维码</button>
          <button id="btnCancelQr" class="warn hidden" onclick="cancelQrLogin()">取消扫码</button>
          <button class="danger" onclick="logoutChaoxing()">清除我的登录态</button>
        </div>
        <div id="qrBox" class="qr-box hidden">
          <img id="qrImg" class="qr-img" alt="学习通登录二维码" />
          <div id="qrStatusText" style="font-weight:600;color:#4ade80">正在加载二维码...</div>
          <div class="meta" style="text-align:center">提示：如果只有一台手机，请<strong>长按保存上方二维码图片</strong>，然后打开「学习通 APP → 扫一扫 → 右下角相册」选图即可完成登录。</div>
        </div>
      </div>

      <div class="card">
        <h2>备用：手动导入 cookies.json</h2>
        <div class="col">
          <textarea id="cookieImportInput" placeholder='粘贴本地 data/cookies.json 内容（JSON 数组）'></textarea>
          <div class="row"><button onclick="importCookies()">导入并保存我的 Cookie</button></div>
        </div>
      </div>
    </div>

    <!-- 参数设置 -->
    <div id="tab-settings" class="hidden">
      <div class="card">
        <h2>个人播放与测验偏好（仅对你生效）</h2>
        <div class="grid2">
          <label class="field">运行模式
            <select id="cfgMode">
              <option value="full">完整版（V3 视频 + DeepSeek 章节测验）</option>
              <option value="v3">V3 稳定版（仅视频 + 跳过测验）</option>
            </select>
          </label>
          <label class="field">默认播放倍速
            <select id="cfgSpeed">
              <option value="1">1.0x</option>
              <option value="1.25">1.25x</option>
              <option value="1.5">1.5x</option>
              <option value="2">2.0x（推荐）</option>
            </select>
          </label>
        </div>
        <div class="row" style="margin:12px 0">
          <label class="check"><input id="cfgAutoSubmit" type="checkbox" /> 客观题测验自动提交（关闭则所有测验提交前弹窗确认）</label>
          <label class="check"><input id="cfgConfirmSubj" type="checkbox" /> 含填空/简答题时提交前弹窗人工确认（默认关闭：AI 填完即自动提交）</label>
          <label class="check"><input id="cfgDocAudio" type="checkbox" /> 自动完成 PPT/PDF 文档与音频任务点（模拟人类翻页与静音播放）</label>
          <label class="check"><input id="cfgAutoAdv" type="checkbox" /> 无视频小节自动跳节</label>
        </div>
        <div class="meta" id="userDsStatus" style="margin-bottom:10px">DeepSeek 答题服务状态：检测中...</div>
        <div class="row">
          <button class="primary" onclick="savePersonalSettings()">保存个人设置</button>
        </div>
      </div>

      <div id="adminGlobalCard" class="card hidden">
        <h2>管理员：全局 DeepSeek 与服务器并发配置</h2>
        <div class="grid2">
          <label class="field">DeepSeek 模型名
            <input id="cfgModel" placeholder="deepseek-v4.1-flash" />
          </label>
          <label class="field">API Base URL
            <input id="cfgBaseUrl" placeholder="https://api.r4.codes/v1" />
          </label>
          <label class="field">DeepSeek API Key（留空保持不变，当前：<span id="cfgKeyMask">未配置</span>）
            <input id="cfgApiKey" type="password" placeholder="如需更换请粘贴新 Key" />
          </label>
          <label class="field">视觉识题策略（破解加密字体与看图答题）
            <select id="cfgVisionQuiz">
              <option value="auto">自动（检测到加密字体或含图题自动截图，推荐）</option>
              <option value="always">始终开启（所有测验均截图给视觉模型）</option>
              <option value="off">关闭（仅纯文本，适合纯文本模型）</option>
            </select>
          </label>
          <label class="field">章节测验精准度策略（仅用当前模型）
            <select id="cfgAccuracyMode">
              <option value="high">高精准复核（视觉转文字 + 3 路自洽投票 · 推荐）</option>
              <option value="standard">标准单次作答（最快最省 Token）</option>
            </select>
          </label>
          <label class="field">最大同时挂课人数（2核1.7G 建议 2-3）
            <select id="cfgMaxConc">
              <option value="1">1 人</option>
              <option value="2">2 人</option>
              <option value="3">3 人（推荐）</option>
              <option value="4">4 人</option>
              <option value="5">5 人（极限）</option>
            </select>
          </label>
          <label class="field">Token 估算单价（USD / 1M Tokens）
            <input id="cfgTokenPrice" type="number" step="0.001" min="0" placeholder="0.025" />
          </label>
          <label class="field">考试存疑接力复核模型（逗号分隔，按序串联）
            <input id="cfgExamDoubtModels" placeholder="glm-5.3-flash, minimax-m4" />
          </label>
        </div>
        <div class="row" style="margin:12px 0;flex-wrap:wrap;gap:14px">
          <label class="check"><input id="cfgThinking" type="checkbox" /> 开启低强度思考模式</label>
          <label class="check"><input id="cfgAutoResume" type="checkbox" /> 服务重启后自动恢复上次挂课（12 小时内有效）</label>
          <label class="check"><input id="cfgExamDoubtSubjective" type="checkbox" /> 主观题（简答/论述）也纳入存疑复核</label>
          <label class="check"><input id="cfgExamAutoNext" type="checkbox" /> 考试辅助：自动点击「下一题 / 下一页」</label>
          <label class="check"><input id="cfgExamAutoSubmit" type="checkbox" /> 考试辅助：复核达标后自动交卷</label>
          <label class="check"><input id="cfgExamRequireNoError" type="checkbox" /> 交卷前异常拦截（仍有未填 error 题时不强行交卷）</label>
        </div>

        <hr style="border:none;border-top:1px solid var(--border);margin:14px 0" />
        <h2 style="font-size:14px;margin-bottom:8px">手机推送通知（课程完成 / 接力 / 主观题确认 / 登录失效）</h2>
        <div class="row" style="margin-bottom:10px">
          <label class="check"><input id="cfgNotifyEnabled" type="checkbox" /> 启用手机推送通知</label>
        </div>
        <div class="grid2">
          <label class="field">推送通道
            <select id="cfgNotifyProvider">
              <option value="pushplus">PushPlus（微信推送 · 推荐）</option>
              <option value="serverchan">Server酱 Turbo（微信）</option>
              <option value="bark">Bark（iOS 极速推送）</option>
              <option value="feishu">飞书群机器人 Webhook</option>
              <option value="dingtalk">钉钉群机器人 Webhook</option>
              <option value="wecom">企业微信机器人 Webhook</option>
              <option value="webhook">通用自定义 JSON Webhook</option>
            </select>
          </label>
          <label class="field">Token / Webhook 地址（留空保持不变，当前：<span id="cfgNotifyMask">未配置</span>）
            <input id="cfgNotifyTarget" type="password" placeholder="填写 Token / SendKey / Bark Key 或完整 Webhook URL" />
          </label>
          <label class="field">控制台访问链接（可选，附带在推送消息末尾）
            <input id="cfgNotifyPanelUrl" placeholder="例如 http://你的服务器IP:8765" />
          </label>
        </div>
        <div class="row" style="margin:10px 0">
          <label class="check"><input id="cfgEvDone" type="checkbox" /> 课程 100% 完成</label>
          <label class="check"><input id="cfgEvQueue" type="checkbox" /> 自动接力启动下一账号</label>
          <label class="check"><input id="cfgEvSubj" type="checkbox" /> 主观题待确认提交</label>
          <label class="check"><input id="cfgEvErr" type="checkbox" /> 异常暂停/浏览器崩溃</label>
          <label class="check"><input id="cfgEvLogin" type="checkbox" /> 学习通登录态失效</label>
        </div>
        <div class="row">
          <button class="primary" onclick="saveAdminGlobalSettings()">保存全局配置</button>
          <button onclick="testDeepSeek()">测试 DeepSeek 连通性</button>
          <button class="good" onclick="testNotifyPush()">发送测试推送</button>
        </div>
      </div>
    </div>

    <!-- 管理员：用户管理与多账号自动接力 -->
    <div id="tab-admin" class="hidden">
      <div id="sysHealthCard" class="card" style="border-color:#22c55e">
        <h2>
          <span>服务器实时健康监控</span>
          <div class="row">
            <button class="warn" onclick="recycleAllBrowsers()" style="padding:5px 10px;min-height:30px;font-size:12px">释放全部浏览器内存</button>
            <button onclick="loadSystemHealth()" style="padding:5px 10px;min-height:30px;font-size:12px">刷新监控</button>
          </div>
        </h2>
        <div id="sysHealthGrid" class="stat-grid"><div class="meta">正在读取服务器指标...</div></div>
      </div>

      <div class="card" style="border-color:#0ea5e9">
        <h2>
          <span>多账号自动接力队列 &amp; 总任务预计耗时</span>
          <div class="row">
            <button id="btnToggleQueue" class="good" onclick="toggleAutoQueue()" style="padding:5px 10px;min-height:30px;font-size:12px">自动接力: 开启</button>
            <button class="primary" onclick="dispatchQueueNow()" style="padding:5px 10px;min-height:30px;font-size:12px">立即补位</button>
            <button onclick="loadAdminUsers()" style="padding:5px 10px;min-height:30px;font-size:12px">刷新</button>
          </div>
        </h2>
        <div id="queueGlobalEta" class="meta" style="color:#bae6fd;margin-bottom:8px">正在计算总任务预计耗时...</div>
        <div class="meta" style="margin-bottom:10px">使用方式：切换上方「控制账号」或在下方点「代管刷课」→「选课启动」→ 点课程旁的 <strong>「加入排队」</strong> 确认目标课程。任意运行中账号完成后会自动释放浏览器并顺延启动下一账号！</div>
        <div id="queueList" class="list"><div class="meta">当前暂无已确认排队任务</div></div>
        <div id="queueHistoryWrap" class="hidden" style="margin-top:10px">
          <div class="meta" style="margin-bottom:6px;color:#cbd5e1">最近接力动态</div>
          <div id="queueHistoryList" class="logs" style="height:120px"></div>
        </div>
      </div>

      <div class="card">
        <h2>
          <span>全部用户状态</span>
          <button onclick="loadAdminUsers()" style="padding:5px 10px;min-height:30px;font-size:12px">刷新列表</button>
        </h2>
        <div id="adminUsersList" class="list"><div class="meta">加载中...</div></div>
      </div>

      <div class="card">
        <h2>新增独立用户（给朋友分配账号）</h2>
        <div class="grid2">
          <label class="field">登录用户名（2-24位小写字母/数字）
            <input id="newUserId" placeholder="例如 friend1 或 xiaoming" />
          </label>
          <label class="field">备注昵称
            <input id="newUserName" placeholder="例如 室友A" />
          </label>
          <label class="field">访问密码（留空则自动生成强密码）
            <input id="newUserPwd" placeholder="留空自动生成" />
          </label>
        </div>
        <div class="row" style="margin-top:10px">
          <button class="good" onclick="createUser()">创建用户</button>
        </div>
        <div id="newCredBox" class="cred-box hidden"></div>
      </div>
    </div>
  </div>
</div>

<div id="shotModal" class="modal-bg hidden" onclick="this.classList.add('hidden')">
  <div class="modal" onclick="event.stopPropagation()">
    <div class="row" style="justify-content:space-between;margin-bottom:8px">
      <strong>后台无头浏览器实时截图</strong>
      <button onclick="document.getElementById('shotModal').classList.add('hidden')" style="min-height:30px;padding:4px 10px">关闭</button>
    </div>
    <img id="shotImg" alt="诊断截图" />
  </div>
</div>

<div id="toast" class="toast hidden"></div>

<script>
const $ = (id) => document.getElementById(id);
let state = null;
let loadedChapters = null;
let evtSrc = null;
let evtSeq = 0;
let toastTimer = null;
let settingsHydrated = false;
let actAsUserId = '';

function esc(s){return String(s??'').replace(/[&<>"']/g,(m)=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[m]))}
function fmtTime(sec){const t=Math.max(0,Math.floor(Number(sec)||0)),h=Math.floor(t/3600),m=Math.floor((t%3600)/60),s=t%60,p=n=>String(n).padStart(2,'0');return h>0?p(h)+':'+p(m)+':'+p(s):p(m)+':'+p(s)}
function fmtEtaDur(sec){
  const t = Math.max(0, Math.round(Number(sec) || 0));
  if (t < 60) return '不到 1 分钟';
  const d = Math.floor(t / 86400);
  const h = Math.floor((t % 86400) / 3600);
  const m = Math.floor((t % 3600) / 60);
  if (d > 0) return d + ' 天 ' + h + ' 小时 ' + m + ' 分';
  if (h > 0) return h + ' 小时 ' + m + ' 分';
  return m + ' 分钟';
}
function fmtEtaClock(ms){
  if (!ms || !Number.isFinite(ms)) return '';
  const now = new Date();
  const dt = new Date(ms);
  const p = n => String(n).padStart(2, '0');
  const dayDiff = Math.floor((new Date(dt.getFullYear(), dt.getMonth(), dt.getDate()) - new Date(now.getFullYear(), now.getMonth(), now.getDate())) / 86400000);
  const dayPrefix = dayDiff === 0 ? '' : (dayDiff === 1 ? '明天 ' : (dayDiff === 2 ? '后天 ' : ((dt.getMonth() + 1) + '/' + dt.getDate() + ' ')));
  return dayPrefix + p(dt.getHours()) + ':' + p(dt.getMinutes());
}
function fmtSessionEtaText(eta){
  if (!eta) return '计算中（等待视频加载）';
  if (eta.basis === 'done' || eta.remainingSec <= 0) return '已完成';
  const basisMap = { measured: '按实测进度估算', video: '按视频时长估算', rough: '粗略估算' };
  const tag = basisMap[eta.basis] || '估算';
  return '还需约 ' + fmtEtaDur(eta.remainingSec) + '（预计 ' + fmtEtaClock(eta.finishAtMs) + ' 完成 · ' + tag + '）';
}
function openQueuePanel(){
  if (state?.user?.role === 'admin') switchTab('admin');
  else switchTab('courses');
}
function toast(msg){const el=$('toast');el.textContent=msg;el.classList.remove('hidden');clearTimeout(toastTimer);toastTimer=setTimeout(()=>el.classList.add('hidden'),3400)}

function withAsQuery(path){
  if (!actAsUserId) return path;
  return path + (path.includes('?') ? '&' : '?') + 'as=' + encodeURIComponent(actAsUserId);
}

async function api(path, opts={}){
  const headers = {};
  if (opts.body) headers['Content-Type'] = 'application/json';
  if (actAsUserId && !path.startsWith('/api/auth/') && !path.startsWith('/api/admin/')) {
    headers['X-Act-As'] = actAsUserId;
  }
  const res = await fetch(path, {
    method: opts.method || 'GET',
    headers: Object.keys(headers).length ? headers : undefined,
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  const data = await res.json().catch(()=>({}));
  if (res.status === 401 && path !== '/api/auth/login') {
    showAuthView();
    throw new Error(data.error || '请先登录控制台');
  }
  if (!res.ok) throw new Error(data.error || ('请求失败 HTTP ' + res.status));
  return data;
}

function showAuthView(){
  if (evtSrc) { evtSrc.close(); evtSrc = null; }
  settingsHydrated = false;
  loadedChapters = null;
  actAsUserId = '';
  $('appView').classList.add('hidden');
  $('authView').classList.remove('hidden');
  $('loginPwd').focus();
}

function showAppView(){
  $('authView').classList.add('hidden');
  $('appView').classList.remove('hidden');
  connectEvents();
}

async function doWebLogin(){
  $('authErr').textContent = '';
  try {
    await api('/api/auth/login', {
      method:'POST',
      body:{ username: $('loginUser').value.trim() || 'admin', password: $('loginPwd').value },
    });
    $('loginPwd').value = '';
    actAsUserId = '';
    showAppView();
  } catch (e) {
    $('authErr').textContent = e.message;
  }
}
$('loginPwd').addEventListener('keydown', (e)=>{ if(e.key==='Enter') doWebLogin(); });
$('loginUser').addEventListener('keydown', (e)=>{ if(e.key==='Enter') $('loginPwd').focus(); });

async function doWebLogout(){
  await api('/api/auth/logout', { method:'POST' }).catch(()=>{});
  showAuthView();
}

function switchTab(name){
  for (const t of ['dash','courses','overview','ledger','cxlogin','settings','admin']) {
    $('tab-' + t).classList.toggle('hidden', t !== name);
  }
  document.querySelectorAll('.tab').forEach((b)=>b.classList.toggle('active', b.dataset.tab === name));
  if (name === 'settings') { settingsHydrated = false; if (state) renderState(state); }
  if (name === 'admin') { loadAdminUsers(); loadSystemHealth(); }
  if (name === 'courses') loadMyQueue();
  if (name === 'ledger') loadLedger();
  if (name === 'overview') loadOverview();
}

function switchActAs(userId, targetTab = ''){
  const nextId = String(userId || '').trim();
  actAsUserId = (nextId && nextId !== state?.user?.id) ? nextId : '';
  settingsHydrated = false;
  loadedChapters = null;
  window.__coursesCache = [];
  $('coursesList').innerHTML = '<div class="meta">已切换控制账号，点击「拉取课程列表」读取该账号的课程。</div>';
  $('chaptersCard').classList.add('hidden');
  $('customUrlInput').value = '';
  $('qrImg').dataset.rev = '';
  connectEvents();
  if (targetTab) switchTab(targetTab);
  toast(actAsUserId ? ('已切换控制账号：' + actAsUserId) : '已切回管理员自己');
}

function connectEvents(){
  if (evtSrc) evtSrc.close();
  const seq = ++evtSeq;
  evtSrc = new EventSource(withAsQuery('/api/events'));
  evtSrc.onmessage = (e) => {
    if (seq !== evtSeq) return;
    try { renderState(JSON.parse(e.data)); } catch {}
  };
  evtSrc.onerror = () => {
    fetch('/api/auth/status').then(r=>r.json()).then(d=>{ if (!d.authenticated) showAuthView(); }).catch(()=>{});
  };
}

function translateSt(st){
  const m={idle:'空闲',loading:'加载中',playing:'后台播放中',reading:'文档/音频自动完成中',paused:'已暂停',switching:'切换步骤中',quiz_loading:'测验读题中',quiz_thinking:'DeepSeek作答中',exam_waiting:'等待进入考场',exam_assist:'考试辅助(初选+存疑复核中)',exam_ready:'已完成当前屏(待核对或收尾)',exam_submitting:'复核通过·自动交卷中',exam_submitted:'考试已自动交卷完成',waiting_confirm:'等待确认提交',quiz_submitting:'测验提交中',stopped:'已暂停/停止',completed:'课程已全部完成',crashed:'浏览器已退出'};
  return m[st] || st || '空闲';
}

function renderExamReviewCard(){
  const rep = state?.session?.examReport;
  const card = $('examReviewCard');
  if (!rep || !Array.isArray(rep.items) || !rep.items.length) {
    card.classList.add('hidden');
    return;
  }
  card.classList.remove('hidden');
  const c = rep.counts || {};
  $('examReviewStats').innerHTML = [
    '<span class="pill info">总计 ' + (c.total || rep.items.length) + ' 题</span>',
    (c.upload_manual ? '<span class="pill err">附件需人工 ' + c.upload_manual + '</span>' : ''),
    (c.upload_pending ? '<span class="pill warn">附件待确认 ' + c.upload_pending + '</span>' : ''),
    (c.upload_done ? '<span class="pill ok">附件已传 ' + c.upload_done + '</span>' : ''),
    (c.error ? '<span class="pill err">异常未填 ' + c.error + '</span>' : ''),
    (c.arbitrated ? '<span class="pill err">平票仲裁 ' + c.arbitrated + '</span>' : ''),
    (c.majority ? '<span class="pill warn">2:1 多数决 ' + c.majority + '</span>' : ''),
    (c.subjective ? '<span class="pill info">主观题 ' + c.subjective + '</span>' : ''),
    (c.skipped_draft ? '<span class="pill">草稿跳过 ' + c.skipped_draft + '</span>' : ''),
    '<span class="pill ok">3:0 全一致 ' + (c.unanimous || 0) + '</span>',
  ].filter(Boolean).join('');

  const onlyRisk = Boolean($('examOnlyRiskChk')?.checked);
  const visibleItems = onlyRisk
    ? rep.items.filter(it => it.tier !== 'unanimous' && it.tier !== 'skipped_draft' && it.tier !== 'upload_done')
    : rep.items;
  if (!visibleItems.length) {
    $('examReviewList').innerHTML = '<div class="meta">当前没有高风险或存疑题目（全部为 3:0 全一致、已传附件或草稿跳过）。</div>';
    return;
  }
  const pillClsMap = {
    upload_manual: 'err',
    upload_pending: 'warn',
    upload_done: 'ok',
    error: 'err',
    arbitrated: 'err',
    majority: 'warn',
    subjective: 'info',
    skipped_draft: '',
    unanimous: 'ok',
  };
  $('examReviewList').innerHTML = visibleItems.map(it => {
    const pCls = pillClsMap[it.tier] || '';
    const ansPill = it.tier === 'error'
      ? '<span class="pill err">未填' + (it.answer ? ('（候选：' + esc(it.answer) + '）') : '') + '</span>'
      : (it.tier === 'upload_manual'
        ? '<span class="pill err">待人工上传' + (it.answer ? ('：' + esc(it.answer)) : '') + '</span>'
        : (it.tier === 'upload_pending'
          ? '<span class="pill warn">待确认上传：' + esc(it.answer || '附件就绪') + '</span>'
          : (it.tier === 'upload_done'
            ? '<span class="pill ok">' + esc(it.answer || '已上传') + '</span>'
            : (it.tier === 'skipped_draft'
              ? '<span class="pill">保留草稿：' + esc(it.answer || '已有内容') + '</span>'
              : '<span class="pill ok">已填：' + esc(it.answer || '-') + '</span>'))));
    const errHtml = it.error ? '<div class="log-error" style="font-size:12px">异常原因：' + esc(it.error) + '</div>' : '';
    const analysisHtml = it.analysis ? '<div class="exam-analysis"><strong>依据：</strong>' + esc(it.analysis) + '</div>' : '';
    const chainHtml = it.reviewChain ? '<div class="meta" style="margin-top:4px;color:#93c5fd"><strong>复核链路：</strong>' + esc(it.reviewChain) + '</div>' : '';
    let candsHtml = '';
    if (Array.isArray(it.candidates) && it.candidates.length > 1) {
      candsHtml = '<div class="exam-cands"><strong>分歧候选：</strong>' +
        it.candidates.map(cd => '<span style="margin-right:10px"><strong>' + esc(cd.answer) + '</strong>（' + (cd.votes || 0) + '票' + (cd.analysis ? ('：' + esc(cd.analysis)) : '') + '）</span>').join('') +
        '</div>';
    }
    return '<div class="exam-item tier-' + esc(it.tier) + '">' +
      '<div class="row" style="justify-content:space-between">' +
        '<div><strong>第 ' + esc(it.questionNo) + ' 题</strong> <span class="meta">[' + esc(it.type || '未知') + ']</span></div>' +
        '<div class="row"><span class="pill ' + pCls + '">' + esc(it.voteSummary || it.tierLabel || it.tier) + '</span>' + ansPill + '</div>' +
      '</div>' +
      '<div class="meta" style="color:#e2e8f0">' + esc(it.question || '') + '</div>' +
      errHtml + chainHtml + analysisHtml + candsHtml +
    '</div>';
  }).join('');
}

function renderState(s){
  state = s;
  const u = s.user || {};
  const tu = s.targetUser || u;
  const isAdmin = u.role === 'admin';
  const isImpersonating = isAdmin && tu.id && tu.id !== u.id;
  const cfg = s.config || {};
  const conc = cfg.concurrency || { active: 0, max: 3 };

  $('userPill').textContent = (u.displayName || u.id || '用户') + (isAdmin ? ' (管理员)' : '');
  $('concPill').textContent = '并发: ' + conc.active + '/' + conc.max;
  $('concPill').className = 'pill ' + (conc.active >= conc.max ? 'warn' : 'ok');

  const qb = s.queueBrief || { enabled: true, myPending: 0, allPending: 0 };
  const qCount = isAdmin ? qb.allPending : qb.myPending;
  const qPill = $('queuePill');
  qPill.classList.toggle('hidden', !isAdmin && qCount === 0);
  qPill.textContent = '排队: ' + qCount + (qb.enabled ? '' : '(已暂停)');
  qPill.className = 'pill ' + (qCount > 0 ? (qb.enabled ? 'info' : 'warn') : '');

  $('adminTabBtn').classList.toggle('hidden', !isAdmin);
  $('adminGlobalCard').classList.toggle('hidden', !isAdmin);
  $('ovScope').classList.toggle('hidden', !isAdmin);
  $('ledgerUserSel').classList.toggle('hidden', !isAdmin);
  $('btnClearLedger').classList.toggle('hidden', !isAdmin);
  $('impersonateBanner').classList.toggle('hidden', !isImpersonating);
  if (isImpersonating) {
    $('impersonateName').textContent = (tu.displayName || tu.id) + ' (' + tu.id + ')';
  }
  if (isAdmin && Array.isArray(s.adminUserOptions)) {
    const sel = $('adminTargetSel');
    sel.classList.remove('hidden');
    const desired = tu.id || u.id;
    const sig = s.adminUserOptions.map(x => x.id + ':' + x.active).join('|');
    if (sel.dataset.sig !== sig) {
      sel.dataset.sig = sig;
      sel.innerHTML = s.adminUserOptions.map(x =>
        '<option value="' + esc(x.id) + '">控制: ' + esc(x.displayName || x.id) + ' (' + esc(x.id) + ')' + (x.active ? ' [挂课中]' : '') + '</option>'
      ).join('');
      const lsel = $('ledgerUserSel');
      const curLVal = lsel.value;
      lsel.innerHTML = '<option value="">全部账号汇总</option>' + s.adminUserOptions.map(x =>
        '<option value="' + esc(x.id) + '">' + esc(x.displayName || x.id) + ' (' + esc(x.id) + ')</option>'
      ).join('');
      lsel.value = curLVal;
    }
    if (sel.value !== desired) sel.value = desired;
  } else {
    $('adminTargetSel').classList.add('hidden');
  }

  const lg = s.login || {};
  if (lg.loggedIn) {
    $('cxLoginPill').textContent = '学习通: ' + (lg.userName || '已登录');
    $('cxLoginPill').className = 'pill ok';
  } else if (lg.hasLocalCookies) {
    $('cxLoginPill').textContent = '学习通: 已存Cookie';
    $('cxLoginPill').className = 'pill';
  } else {
    $('cxLoginPill').textContent = '学习通: 未登录';
    $('cxLoginPill').className = 'pill warn';
  }

  if (cfg.lastCourseUrl) {
    $('btnResumeLast').classList.remove('hidden');
    $('btnResumeLast').textContent = '继续上次：' + (cfg.lastCourseName || '上次课程');
    $('btnQueueLast').classList.remove('hidden');
  } else {
    $('btnResumeLast').classList.add('hidden');
    $('btnQueueLast').classList.add('hidden');
  }

  $('userDsStatus').textContent = cfg.deepseek?.configured
    ? ('全局 DeepSeek 测验服务已就绪（模型：' + (cfg.deepseek.model || '默认') + '）')
    : '管理员尚未配置全局 DeepSeek API Key（可使用 V3 纯视频模式）';

  if (!settingsHydrated) {
    settingsHydrated = true;
    $('cfgMode').value = cfg.mode || 'full';
    const effRate = cfg.mode === 'full' ? cfg.fullModePlaybackRate : cfg.playbackRate;
    $('cfgSpeed').value = String(effRate || 2);
    $('cfgAutoSubmit').checked = cfg.autoSubmit !== false;
    $('cfgConfirmSubj').checked = cfg.confirmSubjective === true;
    $('cfgDocAudio').checked = cfg.autoCompleteDocAudio !== false;
    $('cfgAutoAdv').checked = Boolean(cfg.autoAdvanceNoVideo);
    if (isAdmin) {
      $('cfgModel').value = cfg.deepseek?.model || '';
      $('cfgBaseUrl').value = cfg.deepseek?.baseUrl || '';
      $('cfgThinking').checked = cfg.deepseek?.enableThinking !== false;
      $('cfgVisionQuiz').value = cfg.deepseek?.visionQuiz || 'auto';
      $('cfgAccuracyMode').value = cfg.deepseek?.quizAccuracyMode === 'standard' ? 'standard' : 'high';
      $('cfgExamDoubtModels').value = Array.isArray(cfg.deepseek?.examDoubtReviewModels) ? cfg.deepseek.examDoubtReviewModels.join(', ') : 'glm-5.3-flash, minimax-m4';
      $('cfgExamDoubtSubjective').checked = cfg.deepseek?.examDoubtIncludeSubjective !== false;
      $('cfgExamAutoNext').checked = cfg.deepseek?.examAutoNext !== false;
      $('cfgExamAutoSubmit').checked = cfg.deepseek?.examAutoSubmit !== false;
      $('cfgExamRequireNoError').checked = cfg.deepseek?.examSubmitRequireNoError !== false;
      $('cfgMaxConc').value = String(cfg.server?.maxConcurrentSessions || 3);
      $('cfgAutoResume').checked = cfg.server?.autoResumeOnBoot !== false;
      $('cfgTokenPrice').value = String(cfg.server?.tokenPricePerMillionUsd ?? 0.025);
      const nc = cfg.server?.notify || {};
      $('cfgNotifyEnabled').checked = Boolean(nc.enabled);
      $('cfgNotifyProvider').value = nc.provider || 'pushplus';
      $('cfgNotifyPanelUrl').value = nc.panelUrl || '';
      $('cfgEvDone').checked = nc.events?.courseCompleted !== false;
      $('cfgEvQueue').checked = nc.events?.queueDispatched !== false;
      $('cfgEvSubj').checked = nc.events?.subjectiveConfirm !== false;
      $('cfgEvErr').checked = nc.events?.pausedOrError !== false;
      $('cfgEvLogin').checked = nc.events?.loginExpired !== false;
    }
  }
  if (isAdmin) {
    $('cfgKeyMask').textContent = cfg.deepseek?.maskedApiKey || '未配置';
    $('cfgNotifyMask').textContent = cfg.server?.notify?.maskedTarget || '未配置';
  }

  const sess = s.session || {};
  const running = Boolean(sess.active);
  const tel = sess.telemetry;
  const isExamSess = running && (sess.mode === 'exam' || tel?.mode === 'exam');
  $('dashCourse').textContent = running ? (sess.courseName || (isExamSess ? '考试辅助' : '正在运行学习通课程')) : '当前空闲（未运行课程）';
  const st = sess.crashed ? 'crashed' : (running ? (tel?.state || 'loading') : 'idle');
  $('dashState').textContent = translateSt(st);
  $('dashState').className = 'pill ' + (st==='playing'||st==='reading'||st==='completed'||st==='exam_ready' ? 'ok' : (st==='crashed'||st==='stopped' ? 'err' : (running ? 'warn' : '')));

  if (running && isExamSess) {
    const repCounts = sess.examReport?.counts;
    $('dashChapter').textContent = tel?.title ? ('当前窗口：' + tel.title) : '本地可见浏览器窗口已打开，请在窗口内登录并进入考场。';
    $('dashStep').textContent = '当前步骤：' + (tel?.stepTitle || translateSt(st));
    $('dashCourseBar').style.width = repCounts?.total > 0 ? '100%' : '0%';
    $('dashCourseProg').textContent = repCounts?.total > 0
      ? ('已处理 ' + repCounts.total + ' 题（需重点核对 ' + (repCounts.needAttention || 0) + ' 题 · 草稿跳过 ' + (repCounts.skipped_draft || 0) + ' 题）')
      : '等待进入考场或识别题目...';
    $('dashCourseEta').textContent = (cfg?.deepseek?.examAutoSubmit !== false)
      ? '考试辅助：DeepSeek初选 + 存疑双模型复核 → 自动下一题/交卷（未填异常自动拦截）'
      : '考试辅助仅补答空白题，绝不覆写人工改动、绝不自动交卷';
    $('dashBar').style.width = '0%';
    $('dashTime').textContent = '考试辅助模式（本地完整浏览器窗口）';
    $('dashMeta').textContent = '模式: 考试辅助（3路共识 · 零DOM污染）';
  } else if (running && tel) {
    const uTotal = tel.totalUnits || 0;
    const uDone = tel.completedUnits || 0;
    const uPct = typeof tel.coursePercent === 'number' ? tel.coursePercent : (uTotal > 0 ? Math.round((uDone / uTotal) * 100) : 0);
    const curUnitNo = tel.unitIndex || 1;
    $('dashChapter').textContent = '第 ' + (tel.chapterIndex || 1) + '/' + (tel.totalChapters || '?') + ' 章 | ' + (tel.title || '加载中');
    $('dashStep').textContent = '当前步骤：' + (tel.stepTitle || '识别中');
    if (uTotal > 0) {
      $('dashCourseBar').style.width = uPct + '%';
      const taskHint = sess.courseProgress?.tasksTotal > 0
        ? ('（启动时任务点 ' + sess.courseProgress.tasksCompleted + '/' + sess.courseProgress.tasksTotal + '）')
        : '';
      $('dashCourseProg').textContent = '已完成 ' + uDone + ' / ' + uTotal + ' 节 (' + uPct + '%) · 当前第 ' + curUnitNo + ' 节' + taskHint;
    } else {
      $('dashCourseBar').style.width = '0%';
      $('dashCourseProg').textContent = '正在读取课程目录...';
    }
    $('dashCourseEta').textContent = fmtSessionEtaText(sess.eta);
    const v = tel.video;
    if (v?.found && v.duration > 0) {
      const pct = Math.max(0, Math.min(100, Math.round((v.currentTime / v.duration) * 100)));
      $('dashBar').style.width = pct + '%';
      $('dashTime').textContent = fmtTime(v.currentTime) + ' / ' + fmtTime(v.duration) + ' (' + pct + '%)';
    } else if (v?.found) {
      $('dashBar').style.width = '0%';
      $('dashTime').textContent = '视频缓冲加载中...';
    } else {
      $('dashBar').style.width = '0%';
      $('dashTime').textContent = '当前步骤无活动视频';
    }
    const curSpeed = v?.found && v.playbackRate ? v.playbackRate : (tel.playbackRate || 2);
    $('dashMeta').textContent = '倍速: ' + curSpeed + 'x | 模式: ' + (tel.mode === 'exam' ? '考试辅助' : (tel.mode === 'full' ? '完整版' : 'V3纯视频')) + ' | 无视频跳节: ' + (tel.autoAdvanceNoVideo ? '开' : '关');
    if (['1','1.25','1.5','2'].includes(String(curSpeed))) $('speedSel').value = String(curSpeed);
  } else if (running) {
    $('dashChapter').textContent = '正在后台初始化你的独立无头浏览器与学习页面...';
    $('dashStep').textContent = '当前步骤：初始化中';
    $('dashCourseBar').style.width = '0%';
    $('dashCourseProg').textContent = '正在加载课程总进度...';
    $('dashCourseEta').textContent = '初始化后自动计算预计时长...';
    $('dashBar').style.width = '0%';
    $('dashTime').textContent = '等待视频就绪...';
    $('dashMeta').textContent = '倍速: ' + (cfg.mode === 'full' ? cfg.fullModePlaybackRate : cfg.playbackRate) + 'x';
  } else {
    const lc = sess.lastCompleted;
    if (lc && lc.courseName) {
      $('dashCourse').textContent = '已完成：《' + lc.courseName + '》';
      $('dashState').textContent = '已完成';
      $('dashState').className = 'pill ok';
      $('dashChapter').textContent = '完成时间：' + (lc.completedTime || '') + '。可在「选课启动」开启下一门课，或前往「用户与接力」配置自动排队。';
      $('dashCourseBar').style.width = '100%';
      $('dashCourseProg').textContent = '上次课程已 100% 完成';
    } else {
      $('dashChapter').textContent = '前往「选课启动」选择你的课程，电脑关机后也会在服务器持续运行。';
      $('dashCourseBar').style.width = '0%';
      $('dashCourseProg').textContent = '未运行课程';
    }
    $('dashStep').textContent = '当前步骤：-';
    $('dashCourseEta').textContent = qCount > 0 ? ('当前有 ' + qCount + ' 个已确认排队任务等待接力') : '启动课程后自动估算总剩余时长';
    $('dashBar').style.width = '0%';
    $('dashTime').textContent = '00:00 / 00:00 (0%)';
    $('dashMeta').textContent = '默认倍速: ' + (cfg.mode === 'full' ? cfg.fullModePlaybackRate : cfg.playbackRate) + 'x | 模式: ' + (cfg.mode === 'full' ? '完整版' : 'V3纯视频');
  }

  for (const id of ['btnPause','btnNext','speedSel','btnMode','btnAutoAdv']) {
    $(id).disabled = !running || isExamSess;
  }
  for (const id of ['btnRerun','btnShot','btnStop']) {
    $(id).disabled = !running;
  }
  $('btnPause').textContent = (running && tel?.manualPaused) ? '继续播放' : '暂停 / 继续';
  renderExamReviewCard();

  const pc = sess.pendingConfirm;
  if (pc && Array.isArray(pc.answers) && pc.answers.length) {
    $('confirmCard').classList.remove('hidden');
    $('confirmList').innerHTML = pc.answers.map(a => {
      let ansHtml = '';
      if (Array.isArray(a.letters) && a.letters.length) {
        ansHtml = '<span class="pill ok">' + esc(a.letters.join('')) + '</span>';
      } else if (Array.isArray(a.blanks) && a.blanks.length) {
        ansHtml = '<div class="meta" style="color:#86efac;width:100%;margin-top:4px">' +
          a.blanks.map((b, idx) => '空' + (idx + 1) + ': ' + esc(b)).join(' ｜ ') + '</div>';
      } else if (a.text) {
        ansHtml = '<div class="meta" style="color:#86efac;width:100%;margin-top:4px;white-space:pre-wrap">' + esc(a.text) + '</div>';
      }
      return '<div class="item"><div><strong>' + a.id + '. [' + esc(a.type) + ']</strong> ' + esc(a.question) + '</div>' + ansHtml + '</div>';
    }).join('');
  } else {
    $('confirmCard').classList.add('hidden');
  }

  const qr = s.qr || {};
  $('btnStartQr').disabled = Boolean(qr.active);
  $('btnRefreshQr').classList.toggle('hidden', !qr.active);
  $('btnCancelQr').classList.toggle('hidden', !qr.active);
  if (qr.active) {
    $('qrBox').classList.remove('hidden');
    $('qrStatusText').textContent = qr.status || '等待扫码...';
    $('qrStatusText').style.color = qr.expired ? '#fbbf24' : '#4ade80';
    if (qr.imageRev > 0) {
      const targetSrc = withAsQuery('/api/login/qr.png?rev=' + qr.imageRev);
      if ($('qrImg').dataset.rev !== targetSrc) {
        $('qrImg').dataset.rev = targetSrc;
        $('qrImg').src = targetSrc;
      }
    }
  } else {
    $('qrBox').classList.add('hidden');
  }

  const logBox = $('logBox');
  const nearBottom = logBox.scrollHeight - logBox.scrollTop - logBox.clientHeight < 60;
  logBox.innerHTML = (s.logs || []).map(l =>
    '<div class="log-line log-' + esc(l.level) + '">[' + esc(l.time) + '] ' + esc(l.message) + '</div>'
  ).join('');
  if (nearBottom) logBox.scrollTop = logBox.scrollHeight;
}

function clearLogView(){ $('logBox').innerHTML = ''; }

async function checkCxLogin(){
  toast('正在检测你的学习通登录态...');
  try {
    const res = await api('/api/login/status');
    toast(res.loggedIn ? ('已登录：' + res.userName) : '当前未登录或登录态已过期');
  } catch(e){ toast(e.message); }
}
async function startQrLogin(){
  try { await api('/api/login/qr/start', { method:'POST' }); toast('正在获取你的专属学习通二维码...'); } catch(e){ toast(e.message); }
}
async function refreshQrLogin(){
  try { await api('/api/login/qr/refresh', { method:'POST' }); toast('正在刷新二维码...'); } catch(e){ toast(e.message); }
}
async function cancelQrLogin(){
  try { await api('/api/login/qr/cancel', { method:'POST' }); toast('已取消扫码'); } catch(e){ toast(e.message); }
}
async function logoutChaoxing(){
  if (!confirm('确认清除你自己的学习通登录态？（不影响其他用户）')) return;
  try { await api('/api/login/logout', { method:'POST' }); toast('已清除你的登录态'); } catch(e){ toast(e.message); }
}
async function importCookies(){
  try {
    const raw = JSON.parse($('cookieImportInput').value.trim());
    const res = await api('/api/login/cookies', { method:'POST', body:{ cookies: raw } });
    $('cookieImportInput').value = '';
    toast('已导入 ' + res.count + ' 条 Cookie 到你的隔离空间');
  } catch(e){ toast('导入失败：' + e.message); }
}

async function fetchCourses(){
  const btn = $('btnFetchCourses');
  btn.disabled = true; btn.textContent = '读取中...';
  try {
    const res = await api('/api/courses');
    const list = res.courses || [];
    if (!list.length) {
      $('coursesList').innerHTML = '<div class="meta">未解析到课程，请确认已扫码登录或直接粘贴课程链接。</div>';
    } else {
      $('coursesList').innerHTML = list.map((c, idx) =>
        '<div class="item"><div><strong>' + esc(c.name) + '</strong><div class="meta">' + esc(c.teacher || '') + '</div></div>' +
        '<div class="row"><button class="primary" onclick="loadCourseChapters(' + idx + ')">查看章节</button>' +
        '<button onclick="loadCourseExams(' + idx + ')">查看考试</button>' +
        '<button class="good" onclick="queueCourseFromList(' + idx + ')">加入排队</button></div></div>'
      ).join('');
      window.__coursesCache = list;
    }
  } catch(e){ toast(e.message); }
  finally { btn.disabled = false; btn.textContent = '拉取课程列表'; }
}

async function loadCourseChapters(idx){
  const c = (window.__coursesCache || [])[idx];
  if (!c) return;
  $('customUrlInput').value = c.url;
  await fetchChaptersApi(c.url, c.name);
}

async function loadCourseExams(idx){
  const c = (window.__coursesCache || [])[idx];
  if (!c) return;
  toast('正在读取《' + c.name + '》的考试列表...');
  try {
    const res = await api('/api/exams', { method:'POST', body:{ courseUrl: c.url, courseName: c.name } });
    const exams = res.exams || [];
    loadedChapters = null;
    $('chaptersCard').classList.remove('hidden');
    $('chaptersProgBox').classList.add('hidden');
    $('chaptersActionRow').classList.add('hidden');
    $('chaptersTitle').textContent = (res.courseTitle || c.name) + ' — 考试列表（共 ' + exams.length + ' 场）';
    window.__examsCache = { courseUrl: c.url, courseName: res.courseTitle || c.name, exams };
    if (!exams.length) {
      $('chaptersList').innerHTML = '<div class="meta">当前课程暂无考试。</div>';
      return;
    }
    $('chaptersList').innerHTML = exams.map((ex, i) => {
      const badge = ex.status === 'ready' ? '<span class="pill ok">可参加</span>'
        : ex.status === 'completed' ? '<span class="pill info">已完成' + (ex.scoreText ? ' ' + esc(ex.scoreText) : '') + '</span>'
        : ex.status === 'locked' ? '<span class="pill warn">未解锁</span>'
        : '<span class="pill">' + esc(ex.status || '其他') + '</span>';
      const meta = [ex.condition, ex.deadline].filter(Boolean).join(' · ');
      return '<div class="item"><div><strong>' + esc(ex.title || '在线考试') + '</strong> ' + badge +
        (meta ? '<div class="meta">' + esc(meta) + '</div>' : '') + '</div>' +
        '<div class="row"><button class="primary" onclick="startExamFromList(' + i + ')">一键开考</button></div></div>';
    }).join('');
  } catch(e){ toast(e.message); }
}

async function startExamFromList(idx){
  const cache = window.__examsCache;
  const ex = cache?.exams?.[idx];
  if (!ex) return;
  if (!confirm('确认启动考试辅助进入《' + (ex.title || cache.courseName) + '》？（服务端无头模式将自动进入、答题、复核并在达标后按配置交卷）')) return;
  try {
    await api('/api/session/start', {
      method: 'POST',
      body: {
        mode: 'exam',
        examUrl: ex.examUrl || '',
        courseUrl: cache.courseUrl || '',
        examTitle: ex.title || '',
        courseName: ex.title || cache.courseName || '考试辅助',
        autoEnterExam: true,
      },
    });
    toast('已启动考试辅助，请在实时进度查看核对卡片与诊断截图');
    switchTab('dash');
  } catch(e){ toast(e.message); }
}

async function loadChaptersFromUrl(){
  const url = $('customUrlInput').value.trim();
  if (!url) return toast('请先粘贴学习通课程链接');
  await fetchChaptersApi(url, '');
}

async function fetchChaptersApi(courseUrl, courseName){
  toast('正在解析课程章节列表...');
  try {
    const res = await api('/api/chapters', { method:'POST', body:{ courseUrl, courseName } });
    loadedChapters = res;
    if (res.directStudyUrl) {
      if (confirm('这是课程播放页直链，是否立即启动后台学习？')) {
        await startSession({ studyUrl: res.directStudyUrl, courseName: res.courseTitle || courseName || '自定义课程' });
      }
      return;
    }
    const chs = res.chapters || [];
    const cp = res.courseProgress;
    $('chaptersCard').classList.remove('hidden');
    $('chaptersActionRow').classList.remove('hidden');
    $('chaptersTitle').textContent = (res.courseTitle || courseName || '课程') + ' · 已解锁 ' + chs.length + ' 节';
    if (cp && (cp.tasksTotal > 0 || cp.totalUnits > 0)) {
      $('chaptersProgBox').classList.remove('hidden');
      const parts = [];
      if (cp.tasksTotal > 0) parts.push('官方任务点：' + cp.tasksCompleted + ' / ' + cp.tasksTotal);
      if (cp.totalUnits > 0) parts.push('已完成小节：' + cp.completedUnits + ' / ' + cp.totalUnits + ' 节');
      $('chaptersProgText').textContent = parts.join(' ｜ ');
      $('chaptersProgPct').textContent = (cp.percent || 0) + '%';
      $('chaptersProgBar').style.width = (cp.percent || 0) + '%';
    } else {
      $('chaptersProgBox').classList.add('hidden');
    }
    const recIdx = chs.findIndex(c => !c.locked && (!c.completed || c.unfinishedCount > 0));
    loadedChapters.recommendedIndex = recIdx >= 0 ? recIdx : 0;
    $('chaptersList').innerHTML = chs.map((ch, i) => {
      const badge = ch.locked ? '<span class="pill">未解锁</span>'
        : (ch.unfinishedCount > 0 ? '<span class="pill warn">未完成:' + ch.unfinishedCount + '</span>'
        : (ch.completed ? '<span class="pill ok">已完成</span>' : '<span class="pill">待确认</span>'));
      const isRec = i === loadedChapters.recommendedIndex;
      return '<div class="item ' + (isRec ? 'rec' : '') + '"><div>' + badge + ' ' + esc(ch.title) + (isRec ? ' <strong style="color:#38bdf8">推荐</strong>' : '') + '</div>' +
        '<button class="' + (isRec ? 'good' : '') + '" onclick="startChapterIndex(' + i + ')">开始</button></div>';
    }).join('');
    toast('已解析 ' + chs.length + ' 个可点击小节');
  } catch(e){ toast(e.message); }
}

async function startChapterIndex(idx){
  if (!loadedChapters) return;
  const ch = (loadedChapters.chapters || [])[idx];
  if (!ch) return;
  await startSession({
    courseUrl: loadedChapters.courseUrl,
    courseName: loadedChapters.courseTitle || '学习通课程',
    chapterIndex: idx,
    chapterTitle: ch.title,
  });
}
async function startRecommendedChapter(){ if (loadedChapters) await startChapterIndex(loadedChapters.recommendedIndex || 0); }
async function startDirectUrl(){
  const url = $('customUrlInput').value.trim();
  if ($('examModeChk').checked) {
    if (!confirm('考试辅助将在本地打开可见浏览器窗口，使用 3 路共识自动补答空白题（跳过已有草稿、绝不覆写人工改动、绝不自动交卷）。核对与交卷请直接在弹出的浏览器窗口中手动操作。继续？')) return;
    await startSession({ examUrl: url, mode: 'exam', courseName: '考试辅助' });
    return;
  }
  if (!url) return toast('请先粘贴学习通链接');
  await startSession({
    courseUrl: /\\/mycourse\\/studentstudy/i.test(url) ? '' : url,
    studyUrl: /\\/mycourse\\/studentstudy/i.test(url) ? url : '',
    courseName: '自定义课程',
  });
}
async function resumeLastCourse(){
  const url = state?.config?.lastCourseUrl;
  if (!url) return;
  await startSession({
    courseUrl: /\\/mycourse\\/studentstudy/i.test(url) ? '' : url,
    studyUrl: /\\/mycourse\\/studentstudy/i.test(url) ? url : '',
    courseName: state?.config?.lastCourseName || '上次课程',
  });
}

async function queueCourseFromList(idx){
  const c = (window.__coursesCache || [])[idx];
  if (!c) return;
  const uid = state?.targetUser?.id || state?.user?.id || '当前账号';
  if (!confirm('确认将账号「' + uid + '」的课程《' + c.name + '》加入自动接力队列？\\n（空出并发槽位且该账号空闲时将自动开刷）')) return;
  await addCourseToQueue({ userId: uid, courseUrl: c.url, courseName: c.name });
}
async function queueCurrentCourse(){
  if (!loadedChapters) return;
  const uid = state?.targetUser?.id || state?.user?.id || '当前账号';
  const name = loadedChapters.courseTitle || '学习通课程';
  const chs = loadedChapters.chapters || [];
  const remUnits = chs.filter(c => !c.locked && (!c.completed || c.unfinishedCount > 0)).length;
  const recCh = chs[loadedChapters.recommendedIndex || 0];
  if (!confirm('确认将账号「' + uid + '」的课程《' + name + '》（剩余约 ' + (remUnits || chs.length) + ' 节）加入自动接力队列？')) return;
  await addCourseToQueue({
    userId: uid,
    courseUrl: loadedChapters.courseUrl,
    courseName: name,
    chapterIndex: loadedChapters.recommendedIndex ?? null,
    chapterTitle: recCh?.title || '',
    estimatedRemainingUnits: remUnits || chs.length || 0,
  });
}
async function queueLastCourse(){
  const url = state?.config?.lastCourseUrl;
  const name = state?.config?.lastCourseName || '上次课程';
  const uid = state?.targetUser?.id || state?.user?.id || '当前账号';
  if (!url) return;
  if (!confirm('确认将账号「' + uid + '」的上次课程《' + name + '》加入自动接力队列？')) return;
  await addCourseToQueue({ userId: uid, courseUrl: url, courseName: name });
}
async function loadMyQueue(){
  try {
    const q = await api('/api/queue');
    const targetId = state?.targetUser?.id || state?.user?.id || '';
    const mine = (q.items || []).filter(it => it.userId === targetId);
    const card = $('myQueueCard');
    if (!mine.length) {
      card.classList.add('hidden');
      return;
    }
    card.classList.remove('hidden');
    $('myQueueList').innerHTML = mine.map((it, idx) => {
      const stPill = it.status === 'failed'
        ? '<span class="pill err">启动失败: ' + esc(it.lastError || '') + '</span>'
        : '<span class="pill warn">排队中' + (typeof it.estimatedWaitSec === 'number' && it.estimatedWaitSec > 0 ? (' · 预计等约 ' + fmtEtaDur(it.estimatedWaitSec)) : '') + '</span>';
      return '<div class="item"><div><strong>#' + (idx + 1) + ' 《' + esc(it.courseName) + '》</strong><div class="row" style="margin-top:4px">' + stPill + '</div></div>' +
        '<div class="row">' +
        (it.status === 'failed' ? '<button class="good" onclick="retryQueueItem(\\'' + esc(it.id) + '\\').then(loadMyQueue)">重试</button>' : '') +
        '<button class="danger" onclick="removeQueueItem(\\'' + esc(it.id) + '\\').then(loadMyQueue)">移除</button></div></div>';
    }).join('');
  } catch { /* ignore */ }
}
async function addCourseToQueue(payload){
  try {
    const res = await api('/api/queue/add', { method:'POST', body: payload });
    if (res.dispatched && res.dispatched.length) {
      toast('当前正好有空位，已自动启动《' + payload.courseName + '》！');
    } else {
      toast('已确认加入排队：' + (payload.userId || '') + ' - 《' + payload.courseName + '》');
    }
    loadMyQueue();
    if (state?.user?.role === 'admin' && !$('tab-admin').classList.contains('hidden')) {
      loadAdminUsers();
    }
  } catch(e){ toast('入队失败：' + e.message); }
}
async function startSession(payload){
  toast(payload.mode === 'exam' ? '正在打开本地可见浏览器启动考试辅助（3路共识补答）...' : '正在为你启动独立后台挂课任务...');
  switchTab('dash');
  try {
    await api('/api/session/start', { method:'POST', body: payload });
    payload.mode === 'exam'
      ? toast('考试辅助已启动：请在弹出的本地浏览器窗口内核对并手动交卷，本页「考试核对卡片」将实时刷新')
      : toast('后台挂课已启动，现在可以关闭电脑或退出网页');
  } catch(e){
    if (payload.mode === 'exam') {
      toast('启动失败：' + e.message);
      return;
    }
    if (/已达上限|429/.test(String(e.message || ''))) {
      const uid = payload.targetUserId || actAsUserId || state?.targetUser?.id || state?.user?.id || '';
      const cname = payload.courseName || '学习通课程';
      const curl = payload.courseUrl || payload.studyUrl || '';
      if (curl && confirm(e.message + '\\n\\n是否将账号「' + uid + '」的《' + cname + '》加入自动接力队列？等有空位时自动开刷！')) {
        await addCourseToQueue({
          userId: uid,
          courseUrl: curl,
          courseName: cname,
          chapterIndex: payload.chapterIndex ?? null,
          chapterTitle: payload.chapterTitle || '',
          autoStartIfFree: false,
        });
        return;
      }
    }
    toast('启动失败：' + e.message);
  }
}
async function stopSession(){
  try { await api('/api/session/stop', { method:'POST' }); toast('已停止你的挂课任务'); } catch(e){ toast(e.message); }
}
async function sendControl(action, payload={}){
  try { await api('/api/session/control', { method:'POST', body:{ action, ...payload } }); } catch(e){ toast(e.message); }
}
async function changeLiveSpeed(val){
  await sendControl('speed', { rate: Number(val) });
  toast('已调整倍速为 ' + val + 'x');
}
async function toggleLiveMode(){
  const curMode = state?.session?.telemetry?.mode || state?.config?.mode || 'full';
  const next = curMode === 'full' ? 'v3' : 'full';
  await sendControl('mode', { mode: next });
  toast('已切换为 ' + (next === 'full' ? '完整版' : 'V3 纯视频版'));
}
let lastShotBlobUrl = '';
async function openScreenshot(){
  toast('正在截取后台页面...');
  try {
    const res = await fetch(withAsQuery('/api/session/screenshot?t=' + Date.now()));
    if (!res.ok) {
      const errData = await res.json().catch(() => ({}));
      throw new Error(errData.error || ('截图失败 HTTP ' + res.status));
    }
    const blob = await res.blob();
    if (lastShotBlobUrl) URL.revokeObjectURL(lastShotBlobUrl);
    lastShotBlobUrl = URL.createObjectURL(blob);
    $('shotImg').src = lastShotBlobUrl;
    $('shotModal').classList.remove('hidden');
  } catch(e){ toast(e.message); }
}

async function savePersonalSettings(){
  const rate = Number($('cfgSpeed').value) || 2;
  try {
    await api('/api/config', {
      method:'POST',
      body:{
        mode: $('cfgMode').value,
        playbackRate: rate,
        fullModePlaybackRate: rate,
        autoAdvanceNoVideo: $('cfgAutoAdv').checked,
        autoCompleteDocAudio: $('cfgDocAudio').checked,
        autoSubmit: $('cfgAutoSubmit').checked,
        confirmSubjective: $('cfgConfirmSubj').checked,
      },
    });
    toast('个人偏好已保存');
  } catch(e){ toast(e.message); }
}

async function saveAdminGlobalSettings(){
  const rawPrice = $('cfgTokenPrice').value.trim();
  const parsedPrice = rawPrice === '' ? 0.025 : Number(rawPrice);
  const body = {
    maxConcurrentSessions: Number($('cfgMaxConc').value) || 3,
    autoResumeOnBoot: $('cfgAutoResume').checked,
    tokenPricePerMillionUsd: Number.isFinite(parsedPrice) && parsedPrice >= 0 ? parsedPrice : 0.025,
    notify: {
      enabled: $('cfgNotifyEnabled').checked,
      provider: $('cfgNotifyProvider').value,
      panelUrl: $('cfgNotifyPanelUrl').value.trim(),
      events: {
        courseCompleted: $('cfgEvDone').checked,
        queueDispatched: $('cfgEvQueue').checked,
        subjectiveConfirm: $('cfgEvSubj').checked,
        pausedOrError: $('cfgEvErr').checked,
        loginExpired: $('cfgEvLogin').checked,
      },
    },
    deepseek: {
      model: $('cfgModel').value.trim(),
      baseUrl: $('cfgBaseUrl').value.trim(),
      enableThinking: $('cfgThinking').checked,
      visionQuiz: $('cfgVisionQuiz').value,
      quizAccuracyMode: $('cfgAccuracyMode').value,
      examDoubtReviewModels: $('cfgExamDoubtModels').value.split(/[,\\n，]+/).map(s => s.trim()).filter(Boolean),
      examDoubtIncludeSubjective: $('cfgExamDoubtSubjective').checked,
      examAutoNext: $('cfgExamAutoNext').checked,
      examAutoSubmit: $('cfgExamAutoSubmit').checked,
      examSubmitRequireNoError: $('cfgExamRequireNoError').checked,
    },
  };
  const newKey = $('cfgApiKey').value.trim();
  if (newKey) body.deepseek.apiKey = newKey;
  const newTarget = $('cfgNotifyTarget').value.trim();
  if (newTarget) body.notify.target = newTarget;
  try {
    await api('/api/config', { method:'POST', body });
    $('cfgApiKey').value = '';
    $('cfgNotifyTarget').value = '';
    toast('全局配置与推送设置已保存');
  } catch(e){ toast(e.message); }
}

async function testNotifyPush(){
  toast('正在发送测试推送...');
  try {
    const body = {
      provider: $('cfgNotifyProvider').value,
      panelUrl: $('cfgNotifyPanelUrl').value.trim(),
    };
    const t = $('cfgNotifyTarget').value.trim();
    if (t) body.target = t;
    const res = await api('/api/admin/notify/test', { method:'POST', body });
    toast('测试推送成功！（通道：' + (res.provider || body.provider) + '）');
  } catch(e){ toast('测试推送失败：' + e.message); }
}

// ===== 服务器实时健康监控 =====
function fmtUptime(sec){
  const t = Math.max(0, Math.floor(Number(sec) || 0));
  const d = Math.floor(t / 86400);
  const h = Math.floor((t % 86400) / 3600);
  const m = Math.floor((t % 3600) / 60);
  if (d > 0) return d + '天 ' + h + '小时';
  if (h > 0) return h + '小时 ' + m + '分';
  return m + '分钟';
}
async function loadSystemHealth(){
  if (state?.user?.role !== 'admin') return;
  try {
    const m = await api('/api/admin/system');
    const cpuCls = m.cpuPercent >= 85 ? 'color:#f87171' : (m.cpuPercent >= 60 ? 'color:#fbbf24' : 'color:#4ade80');
    const memCls = m.mem.percent >= 88 ? 'color:#f87171' : (m.mem.percent >= 75 ? 'color:#fbbf24' : 'color:#4ade80');
    const swapCls = m.diskSwap.usedMb >= 500 ? 'color:#fbbf24' : 'color:#4ade80';
    $('sysHealthGrid').innerHTML = [
      '<div class="stat-box"><div class="stat-k">CPU 使用率 (' + m.cpuCount + ' 核)</div><div class="stat-v" style="' + cpuCls + '">' + m.cpuPercent + '%</div><div class="stat-sub">Load: ' + m.load1 + ' / ' + m.load5 + '</div></div>',
      '<div class="stat-box"><div class="stat-k">物理内存</div><div class="stat-v" style="' + memCls + '">' + m.mem.usedMb + ' / ' + m.mem.totalMb + ' MB</div><div class="stat-sub">可用 ' + m.mem.availableMb + ' MB (' + m.mem.percent + '%)</div></div>',
      '<div class="stat-box"><div class="stat-k">zram 压缩内存</div><div class="stat-v" style="color:#7dd3fc">' + m.zram.usedMb + ' / ' + m.zram.totalMb + ' MB</div><div class="stat-sub">磁盘 Swap: <span style="' + swapCls + '">' + m.diskSwap.usedMb + ' MB</span></div></div>',
      '<div class="stat-box"><div class="stat-k">磁盘剩余空间</div><div class="stat-v">' + m.disk.freeGb + ' GB</div><div class="stat-sub">总计 ' + m.disk.totalGb + ' GB (已用 ' + m.disk.percent + '%)</div></div>',
      '<div class="stat-box"><div class="stat-k">活动浏览器 / 服务</div><div class="stat-v" style="color:#c4b5fd">' + m.activeSessions + ' 个挂课</div><div class="stat-sub">Node ' + m.nodeRssMb + ' MB · 运行 ' + fmtUptime(m.processUptimeSec) + '</div></div>',
      '<div class="stat-box"><div class="stat-k">系统运行时间</div><div class="stat-v">' + fmtUptime(m.osUptimeSec) + '</div><div class="stat-sub">平台: ' + esc(m.platform) + '</div></div>',
    ].join('');
  } catch(e){
    $('sysHealthGrid').innerHTML = '<div class="log-error">' + esc(e.message) + '</div>';
  }
}
async function recycleAllBrowsers(){
  if (!confirm('确认对所有非答题中的挂课会话执行一次无缝浏览器重启以释放内存？')) return;
  try {
    const res = await api('/api/admin/recycle-all', { method:'POST', body:{} });
    const msg = '已触发释放：' + (res.recycled?.length || 0) + ' 个会话' + (res.skipped?.length ? ('（跳过答题中 ' + res.skipped.length + ' 个）') : '');
    toast(msg);
    setTimeout(loadSystemHealth, 4000);
  } catch(e){ toast(e.message); }
}

// ===== 测验战绩与 Token 账单 =====
async function loadLedger(){
  try {
    const uid = state?.user?.role === 'admin' ? ($('ledgerUserSel').value || '') : '';
    const qs = uid ? ('?userId=' + encodeURIComponent(uid)) : '';
    const d = await api('/api/ledger' + qs);
    const s = d.summary || {};
    const avgText = s.avgScore !== null && s.avgScore !== undefined ? (s.avgScore + ' 分') : '-';
    const perfText = s.perfectRate !== null && s.perfectRate !== undefined ? (s.perfectRate + '% (' + s.perfectCount + '/' + s.scoredCount + ')') : '-';
    $('ledgerStats').innerHTML = [
      '<div class="stat-box"><div class="stat-k">累计测验/考试次数</div><div class="stat-v">' + (s.totalQuizzes || 0) + '</div><div class="stat-sub">章节 ' + (s.chapterQuizzes || 0) + ' · 弹题 ' + (s.videoQuizzes || 0) + ' · 考试 ' + (s.examQuizzes || 0) + '</div></div>',
      '<div class="stat-box"><div class="stat-k">章节测验均分</div><div class="stat-v" style="color:#4ade80">' + avgText + '</div><div class="stat-sub">满分率: ' + perfText + '</div></div>',
      '<div class="stat-box"><div class="stat-k">识题方式分布</div><div class="stat-v" style="color:#7dd3fc">视觉 ' + (s.visionCount || 0) + ' 次</div><div class="stat-sub">纯文本 ' + (s.textOnlyCount || 0) + ' 次</div></div>',
      '<div class="stat-box"><div class="stat-k">累计 Token 消耗</div><div class="stat-v">' + Number(s.totalTokens || 0).toLocaleString() + '</div><div class="stat-sub">估算费用 ≈ ¥' + Number(s.estimatedCny || 0).toFixed(3) + ' ($' + Number(s.estimatedUsd || 0).toFixed(4) + ')</div></div>',
    ].join('');

    const byUser = d.byUser || [];
    if (state?.user?.role === 'admin' && !uid && byUser.length > 0) {
      $('ledgerByUserCard').classList.remove('hidden');
      $('ledgerByUserList').innerHTML = byUser.map(u => {
        const sc = u.avgScore !== null ? ('均分 ' + u.avgScore + '（满分 ' + u.perfectCount + '/' + u.scoredCount + '）') : '暂无分数';
        return '<div class="item"><div><strong>' + esc(u.displayName) + '</strong> <span class="meta">(' + esc(u.userId) + ')</span></div>' +
          '<div class="row"><span class="pill info">章节 ' + u.chapterQuizzes + ' · 弹题 ' + u.videoQuizzes + ' · 考试 ' + (u.examQuizzes || 0) + '</span>' +
          '<span class="pill ok">' + esc(sc) + '</span>' +
          '<span class="pill">' + Number(u.totalTokens || 0).toLocaleString() + ' tok · ¥' + Number(u.estimatedCny || 0).toFixed(3) + '</span></div></div>';
      }).join('');
    } else {
      $('ledgerByUserCard').classList.add('hidden');
    }

    const recs = d.records || [];
    if (!recs.length) {
      $('ledgerList').innerHTML = '<div class="meta">暂无测验记录。开启「完整版」模式刷课或使用考试辅助后，每次作答与 Token 都会自动入账。</div>';
    } else {
      $('ledgerList').innerHTML = recs.map(r => {
        const dt = r.timestamp ? new Date(r.timestamp).toLocaleString('zh-CN', { hour12: false }) : '';
        let scorePill = r.kind === 'video'
          ? '<span class="pill ok">' + esc(r.gradeText || '弹题已通过') + '</span>'
          : (r.kind === 'exam'
            ? '<span class="pill info">' + esc(r.gradeText || '考试辅助') + '</span>'
            : '<span class="pill">' + esc(r.gradeText || '已提交') + '</span>');
        if (r.kind === 'chapter' && typeof r.score === 'number') {
          const cls = r.score >= 90 ? 'ok' : (r.score >= 60 ? 'warn' : 'err');
          scorePill = '<span class="pill ' + cls + '">' + r.score + ' 分</span>';
        }
        const modePill = r.usedVision ? '<span class="pill info">视觉</span>' : '<span class="pill">文本</span>';
        const kindPill = r.kind === 'video'
          ? '<span class="pill">弹题</span>'
          : (r.kind === 'exam' ? '<span class="pill warn">考试</span>' : '<span class="pill">章节</span>');
        return '<div class="item"><div><strong>' + esc(r.courseName || '未知课程') + '</strong>' +
          (r.chapterTitle ? (' <span class="meta">· ' + esc(r.chapterTitle) + '</span>') : '') +
          '<div class="meta">' + esc(dt) + ' · 账号 ' + esc(r.userId) + ' · ' + (r.questionCount || 0) + ' 题 · ' + Number(r.totalTokens || 0).toLocaleString() + ' tok' + (r.elapsedMs ? (' · ' + (r.elapsedMs / 1000).toFixed(1) + 's') : '') + '</div></div>' +
          '<div class="row">' + kindPill + modePill + scorePill + '</div></div>';
      }).join('');
    }
  } catch(e){ $('ledgerList').innerHTML = '<div class="log-error">' + esc(e.message) + '</div>'; }
}
async function clearLedgerData(){
  if (!confirm('确认清空全部历史测验账单记录？（不影响已刷课程进度）')) return;
  try { await api('/api/admin/ledger/clear', { method:'POST', body:{} }); toast('已清空测验账单'); loadLedger(); } catch(e){ toast(e.message); }
}

// ===== 多账号只读课程体检与考试倒计时 =====
let ovPollTimer = null;
async function loadOverview(){
  try {
    const d = await api('/api/overview');
    const sc = d.scanning || {};
    const banner = $('ovScanBanner');
    $('btnStartOverview').disabled = Boolean(sc.busy);
    if (sc.busy) {
      banner.classList.remove('hidden');
      banner.textContent = (sc.progress || '正在扫描...') + '（已完成 ' + (sc.doneUsers || 0) + '/' + (sc.totalUsers || 1) + ' 个账号）';
      clearTimeout(ovPollTimer);
      ovPollTimer = setTimeout(() => { if (!$('tab-overview').classList.contains('hidden')) loadOverview(); }, 2500);
    } else {
      banner.classList.add('hidden');
      clearTimeout(ovPollTimer);
    }
    $('ovUpdatedAt').textContent = d.updatedAt
      ? ('上次体检更新时间：' + new Date(d.updatedAt).toLocaleString('zh-CN', { hour12: false }))
      : '尚未执行过课程体检，点击右上角「开始只读体检」获取各账号真实进度与考试倒计时。';

    const usersObj = d.users || {};
    const entries = Object.values(usersObj);
    window.__ovCoursesCache = [];
    if (!entries.length) {
      $('ovList').innerHTML = '<div class="meta">暂无可展示的账号数据。</div>';
      return;
    }
    const blocks = entries.map(u => {
      const scanTime = u.scannedAt ? new Date(u.scannedAt).toLocaleString('zh-CN', { hour12: false }) : '未体检';
      let bodyHtml = '';
      if (u.error) {
        bodyHtml = '<div class="log-error">体检异常：' + esc(u.error) + '</div>';
      } else if (!u.courses || !u.courses.length) {
        bodyHtml = '<div class="meta">' + (u.hasChaoxingCookies ? '暂无体检缓存，请点击「开始只读体检」' : '尚未扫码登录学习通') + '</div>';
      } else {
        bodyHtml = '<div class="list" style="max-height:none">' + u.courses.map(c => {
          const idx = window.__ovCoursesCache.push({ userId: u.userId, ...c }) - 1;
          const progDesc = c.tasksTotal > 0
            ? ('任务点 ' + c.tasksCompleted + '/' + c.tasksTotal + ' (' + c.percent + '%)')
            : (c.totalUnits > 0 ? ('章节 ' + c.completedUnits + '/' + c.totalUnits + ' (' + c.percent + '%)') : '进度待确认');
          let examPill = '<span class="pill">暂无考试</span>';
          if (c.examStatus === 'completed') examPill = '<span class="pill ok">考试已完成</span>';
          else if (c.examStatus === 'ready') examPill = '<span class="pill ok">已达标 · 可前往学习通参加考试' + (c.examCondition ? ('（' + esc(c.examCondition) + '）') : '') + '</span>';
          else if (c.examStatus === 'locked') examPill = '<span class="pill warn">考试未解锁：' + esc(c.examCondition || '需先刷完任务点') + '</span>';
          else if (c.examStatus === 'upcoming') examPill = '<span class="pill info">考试未开放</span>';
          else if (c.examStatus === 'expired') examPill = '<span class="pill err">考试已截止</span>';
          const dlPill = c.examDeadline ? '<span class="pill warn">' + esc(c.examDeadline) + '</span>' : '';
          const barColor = c.percent >= 100 ? 'background:#22c55e' : 'background:linear-gradient(90deg,#8b5cf6,#38bdf8)';
          return '<div class="item" style="align-items:flex-start"><div style="flex:1;min-width:220px"><strong>' + esc(c.name) + '</strong>' +
            (c.teacher ? (' <span class="meta">· ' + esc(c.teacher) + '</span>') : '') +
            '<div class="pbar-wrap" style="height:8px;margin:6px 0"><div class="pbar" style="width:' + (c.percent || 0) + '%;' + barColor + '"></div></div>' +
            '<div class="row"><span class="pill info">' + esc(progDesc) + '</span>' + examPill + dlPill + (c.error ? '<span class="pill err">' + esc(c.error) + '</span>' : '') + '</div></div>' +
            '<div class="row">' +
            '<button class="primary" onclick="ovStartCourse(' + idx + ')">立即开刷</button>' +
            '<button class="good" onclick="ovQueueCourse(' + idx + ')">加入接力队列</button>' +
            '</div></div>';
        }).join('') + '</div>';
      }
      return '<div class="card" style="margin-bottom:8px;background:#0d1628"><h2 style="font-size:14px"><span>' + esc(u.displayName || u.userId) + ' <span class="meta">(' + esc(u.userId) + ')</span></span><span class="meta">已扫 ' + (u.scannedCount || 0) + '/' + (u.totalCourses || 0) + ' 门 · ' + esc(scanTime) + '</span></h2>' + bodyHtml + '</div>';
    });
    $('ovList').innerHTML = blocks.join('');
  } catch(e){ $('ovList').innerHTML = '<div class="log-error">' + esc(e.message) + '</div>'; }
}
async function startOverviewScan(){
  const scope = state?.user?.role === 'admin' ? $('ovScope').value : 'current';
  const maxCourses = Number($('ovMaxCourses').value);
  try {
    await api('/api/overview/scan', { method:'POST', body:{ scope, maxCourses } });
    toast('已启动后台单浏览器只读体检，请稍候...');
    loadOverview();
  } catch(e){ toast(e.message); }
}
async function ovStartCourse(idx){
  const c = (window.__ovCoursesCache || [])[idx];
  if (!c) return;
  if (state?.user?.role === 'admin' && c.userId !== (actAsUserId || state?.targetUser?.id || state?.user?.id)) {
    actAsUserId = c.userId === state?.user?.id ? '' : c.userId;
    settingsHydrated = false;
    connectEvents();
  }
  await startSession({ courseUrl: c.url, courseName: c.name, targetUserId: c.userId });
}
async function ovQueueCourse(idx){
  const c = (window.__ovCoursesCache || [])[idx];
  if (!c) return;
  if (!confirm('确认将账号「' + c.userId + '」的课程《' + c.name + '》加入自动接力队列？')) return;
  await addCourseToQueue({
    userId: c.userId,
    courseUrl: c.url,
    courseName: c.name,
    estimatedRemainingUnits: c.remainingUnits || 0,
  });
}

async function testDeepSeek(){
  toast('正在测试 DeepSeek 连通性...');
  try {
    const res = await api('/api/deepseek/test', { method:'POST' });
    toast('连接成功！模型: ' + res.model + '，耗时 ' + res.latencyMs + 'ms');
  } catch(e){ toast('测试失败：' + e.message); }
}

// ===== 管理员用户管理与多账号自动接力 =====
function renderAdminQueue(q){
  if (!q) return;
  const enabled = q.enabled !== false;
  const tbtn = $('btnToggleQueue');
  tbtn.textContent = enabled ? '自动接力: 开启' : '自动接力: 已暂停';
  tbtn.className = enabled ? 'good' : 'warn';

  const te = q.totalEta || {};
  const etaParts = [];
  if (te.activeCount > 0) {
    etaParts.push('当前 ' + te.activeCount + ' 个运行中');
    if (te.nextSlotFreeSec > 0) {
      etaParts.push('最快约 ' + fmtEtaDur(te.nextSlotFreeSec) + ' 空出下个槽位');
    } else {
      etaParts.push('当前有空闲槽位');
    }
    etaParts.push('运行中全部完成还需约 ' + fmtEtaDur(te.allActiveDoneSec) + '（预计 ' + fmtEtaClock(te.allActiveFinishAtMs) + '）');
  } else {
    etaParts.push('当前无运行中任务');
  }
  if (te.pendingCount > 0) {
    etaParts.push('含 ' + te.pendingCount + ' 个排队任务总计预计约 ' + fmtEtaDur(te.totalAllSec) + '（预计 ' + fmtEtaClock(te.totalAllFinishAtMs) + ' 全部结束）');
  }
  $('queueGlobalEta').textContent = etaParts.join(' ｜ ');

  const items = q.items || [];
  if (!items.length) {
    $('queueList').innerHTML = '<div class="meta">当前暂无已确认的排队任务。请先点下方某账号的「代管刷课」→「选课启动」→ 点课程旁的「加入排队」确认目标课程。</div>';
  } else {
    $('queueList').innerHTML = items.map((it, idx) => {
      const stPill = it.starting
        ? '<span class="pill info">启动中...</span>'
        : (it.status === 'failed'
          ? '<span class="pill err">启动失败: ' + esc(it.lastError || '请检查登录态') + '</span>'
          : '<span class="pill warn">等待接力' + (typeof it.estimatedWaitSec === 'number' && it.estimatedWaitSec > 0 ? (' · 预计等约 ' + fmtEtaDur(it.estimatedWaitSec)) : '') + '</span>');
      const btns = [
        it.status === 'failed' ? '<button class="good" onclick="retryQueueItem(\\'' + esc(it.id) + '\\')">重试</button>' : '',
        idx > 0 ? '<button onclick="moveQueueItem(\\'' + esc(it.id) + '\\', \\'top\\')">置顶</button>' : '',
        idx > 0 ? '<button onclick="moveQueueItem(\\'' + esc(it.id) + '\\', \\'up\\')">上移</button>' : '',
        idx + 1 < items.length ? '<button onclick="moveQueueItem(\\'' + esc(it.id) + '\\', \\'down\\')">下移</button>' : '',
        '<button class="danger" onclick="removeQueueItem(\\'' + esc(it.id) + '\\')">移除</button>',
      ].filter(Boolean).join(' ');
      return '<div class="item"><div><strong>#' + (idx + 1) + ' ' + esc(it.displayName || it.userId) + '</strong> <span class="meta">(' + esc(it.userId) + ')</span> → <strong style="color:#7dd3fc">《' + esc(it.courseName) + '》</strong>' +
        (it.chapterTitle ? '<span class="meta"> · 从 ' + esc(it.chapterTitle) + '</span>' : '') +
        '<div class="row" style="margin-top:4px">' + stPill + '</div></div><div class="row">' + btns + '</div></div>';
    }).join('');
  }

  const hist = q.history || [];
  if (hist.length > 0) {
    $('queueHistoryWrap').classList.remove('hidden');
    $('queueHistoryList').innerHTML = hist.map(h => {
      const cls = h.type === 'error' ? 'log-error' : (h.type === 'started' || h.type === 'completed' ? 'log-success' : 'log-info');
      return '<div class="log-line ' + cls + '">[' + esc(h.time) + '] ' + esc(h.message) + '</div>';
    }).join('');
  } else {
    $('queueHistoryWrap').classList.add('hidden');
  }
}

async function toggleAutoQueue(){
  try {
    const res = await api('/api/queue/toggle', { method:'POST', body:{} });
    renderAdminQueue(res.queue);
    toast(res.queue?.enabled ? '已开启自动接力调度' : '已暂停自动接力调度');
  } catch(e){ toast(e.message); }
}
async function dispatchQueueNow(){
  try {
    const res = await api('/api/queue/dispatch', { method:'POST', body:{} });
    renderAdminQueue(res.queue);
    loadAdminUsers();
    toast(res.dispatched?.length ? ('已自动补位启动 ' + res.dispatched.length + ' 个任务') : '当前无空位或无可启动排队项');
  } catch(e){ toast(e.message); }
}
async function moveQueueItem(id, direction){
  try {
    const res = await api('/api/queue/move', { method:'POST', body:{ id, direction } });
    renderAdminQueue(res.queue);
  } catch(e){ toast(e.message); }
}
async function removeQueueItem(id){
  try {
    const res = await api('/api/queue/remove', { method:'POST', body:{ id } });
    renderAdminQueue(res.queue);
    toast('已移出排队队列');
  } catch(e){ toast(e.message); }
}
async function retryQueueItem(id){
  try {
    const res = await api('/api/queue/retry', { method:'POST', body:{ id } });
    renderAdminQueue(res.queue);
    loadAdminUsers();
    toast('已重新加入排队并尝试补位');
  } catch(e){ toast(e.message); }
}
async function adminQueueUserLastByIndex(idx){
  const u = (window.__adminUsersCache || [])[idx];
  if (!u || !u.lastCourseUrl || !u.lastCourseName) return;
  if (!confirm('确认将账号「' + u.id + '」的上次课程《' + u.lastCourseName + '》加入自动接力队列？')) return;
  await addCourseToQueue({ userId: u.id, courseUrl: u.lastCourseUrl, courseName: u.lastCourseName });
  loadAdminUsers();
}

async function loadAdminUsers(){
  try {
    const res = await api('/api/admin/users');
    if (res.queue) renderAdminQueue(res.queue);
    const list = res.users || [];
    window.__adminUsersCache = list;
    $('adminUsersList').innerHTML = list.map((u, idx) => {
      const cxTag = u.hasChaoxingCookies ? '<span class="pill ok">已存学习通Cookie</span>' : '<span class="pill">未扫码</span>';
      const courseProgText = u.totalUnits > 0
        ? (' · 课程 ' + u.completedUnits + '/' + u.totalUnits + '节(' + (u.coursePercent || 0) + '%)')
        : '';
      const pctText = typeof u.progressPct === 'number' ? (' · 视频 ' + u.progressPct + '%') : '';
      const etaText = (u.sessionActive && u.eta && u.eta.remainingSec > 0)
        ? (' · 剩约 ' + fmtEtaDur(u.eta.remainingSec))
        : '';
      const runTag = u.sessionActive
        ? '<span class="pill ok">挂课中: ' + esc(u.courseName || '进行中') + courseProgText + pctText + etaText + '</span>'
        : '<span class="pill">空闲' + (u.lastCourseName ? (' · 上次: ' + esc(u.lastCourseName)) : '') + '</span>';
      const roleTag = u.role === 'admin' ? '<span class="pill info">管理员</span>' : '';
      const isCur = (state?.targetUser?.id || state?.user?.id) === u.id;
      const actions = [
        '<button class="primary" onclick="switchActAs(\\'' + esc(u.id) + '\\', \\'dash\\')">' + (isCur ? '当前控制中' : '代管刷课') + '</button>',
        (!u.sessionActive && u.hasChaoxingCookies && u.lastCourseUrl && u.lastCourseName)
          ? '<button class="good" onclick="adminQueueUserLastByIndex(' + idx + ')">上次课入队</button>'
          : '',
        '<button onclick="resetUserPwd(\\'' + esc(u.id) + '\\')">重置密码</button>',
        u.sessionActive ? '<button class="warn" onclick="adminStopUser(\\'' + esc(u.id) + '\\')">停止挂课</button>' : '',
        u.id !== 'admin' ? '<button class="danger" onclick="deleteUser(\\'' + esc(u.id) + '\\')">删除</button>' : '',
      ].filter(Boolean).join(' ');
      return '<div class="item ' + (isCur ? 'rec' : '') + '"><div><strong>' + esc(u.displayName || u.id) + '</strong> <span class="meta">(' + esc(u.id) + ')</span> ' + roleTag + '<div class="row" style="margin-top:4px">' + cxTag + runTag + '</div></div><div class="row">' + actions + '</div></div>';
    }).join('');
  } catch(e){ $('adminUsersList').innerHTML = '<div class="log-error">' + esc(e.message) + '</div>'; }
}

async function createUser(){
  const id = $('newUserId').value.trim();
  const displayName = $('newUserName').value.trim();
  const password = $('newUserPwd').value.trim();
  if (!id) return toast('请先输入用户名（如 friend1）');
  try {
    const res = await api('/api/admin/users', { method:'POST', body:{ id, displayName, password } });
    $('newUserId').value = '';
    $('newUserName').value = '';
    $('newUserPwd').value = '';
    const box = $('newCredBox');
    box.textContent = '创建成功！可将以下专属信息发给朋友（每人完全隔离互不影响）：\\n' +
      '登录地址：' + location.origin + '\\n' +
      '用户名：' + res.user.id + '\\n' +
      '访问密码：' + res.password + '\\n' +
      '提示：登录后先点「扫码登录」绑定他自己的学习通即可开刷。';
    box.classList.remove('hidden');
    loadAdminUsers();
    toast('已创建用户：' + res.user.id);
  } catch(e){ toast(e.message); }
}

async function resetUserPwd(id){
  const pwd = prompt('输入给用户「' + id + '」设置的新密码（留空则自动生成强密码）：', '');
  if (pwd === null) return;
  try {
    const res = await api('/api/admin/users/reset-password', { method:'POST', body:{ id, password: pwd.trim() } });
    const box = $('newCredBox');
    box.textContent = '密码已重置（原登录会话已自动失效）：\\n用户名：' + res.id + '\\n新密码：' + res.password;
    box.classList.remove('hidden');
    toast('已重置 ' + id + ' 的密码');
  } catch(e){ toast(e.message); }
}

async function adminStopUser(id){
  if (!confirm('确认停止用户「' + id + '」正在运行的挂课任务？')) return;
  try { await api('/api/admin/users/stop', { method:'POST', body:{ id } }); loadAdminUsers(); toast('已停止 ' + id + ' 的任务'); } catch(e){ toast(e.message); }
}

async function deleteUser(id){
  if (!confirm('确认删除用户「' + id + '」及其隔离的 Cookie 与日志？')) return;
  try {
    await api('/api/admin/users', { method:'DELETE', body:{ id } });
    if (actAsUserId === id) switchActAs('admin', 'admin');
    else loadAdminUsers();
    toast('已删除用户 ' + id);
  } catch(e){ toast(e.message); }
}

fetch('/api/auth/status').then(r=>r.json()).then(d=>{
  if (d.authenticated) showAppView(); else showAuthView();
}).catch(()=>showAuthView());
setInterval(() => {
  if (state?.user?.role === 'admin' && !$('tab-admin').classList.contains('hidden')) {
    loadAdminUsers();
    loadSystemHealth();
  }
}, 10000);
</script>
</body>
</html>`;
}

export async function startWebServer(config, options = {}) {
    const host = options.host || config.server?.host || '0.0.0.0';
    const port = Number.isInteger(options.port) ? options.port : (config.server?.port ?? 8765);
    const sessionSecret = ensureServerSessionSecret(config);
    const { generatedPassword } = ensureAdminUser(config, options.setPassword || '');

    const userRuntimes = new Map();
    const loginAttempts = new Map();
    const inFlightQueueIds = new Set();
    const queueHistory = [];
    let queueDispatchBusy = false;
    let queueDispatchPending = false;
    let queueDispatchPendingTrigger = '';
    let queueDispatchPendingExclude = '';
    let closingServer = false;
    let pendingBootSessions = (
        !options.disableBootAutoResume
        && config.server?.autoResumeOnBoot !== false
        && Array.isArray(config.server?.lastActiveSessions)
    )
        ? config.server.lastActiveSessions.slice()
        : [];
    const overviewScanState = {
        busy: false,
        scope: '',
        startedAt: '',
        progress: '',
        currentUserId: '',
        doneUsers: 0,
        totalUsers: 0,
        lastError: '',
    };

    const fireNotify = (eventObj) => {
        sendNotification(config.server?.notify, eventObj, { fetchImpl: options.notifyFetchImpl })
            .catch(() => {});
    };

    const saveActiveSessionsSnapshot = () => {
        const entries = [];
        const seenUsers = new Set();
        for (const rt of userRuntimes.values()) {
            if (!rt.activeRunner && !rt.sessionStarting) continue;
            if (rt.activeRunner?.config?.mode === 'exam' || rt.activeMode === 'exam') continue;
            const url = rt.activeCourseUrl || rt.prefs.lastCourseUrl || '';
            if (!webIsChaoxingUrl(url)) continue;
            seenUsers.add(rt.userId);
            entries.push({
                userId: rt.userId,
                courseUrl: url,
                courseName: rt.activeCourseName || rt.prefs.lastCourseName || '学习通课程',
                savedAt: new Date().toISOString(),
            });
        }
        for (const item of pendingBootSessions) {
            if (item?.userId && !seenUsers.has(item.userId) && webIsChaoxingUrl(item.courseUrl)) {
                seenUsers.add(item.userId);
                entries.push(item);
            }
        }
        config.server.lastActiveSessions = entries;
        try {
            saveConfig(config);
        } catch {
            // ignore
        }
        return entries;
    };

    const pushQueueHistory = (type, userId, courseName, message) => {
        queueHistory.push({
            time: webNowTimeStr(),
            type: String(type || 'info'),
            userId: String(userId || ''),
            courseName: String(courseName || ''),
            message: String(message || ''),
        });
        if (queueHistory.length > 30) queueHistory.shift();
    };

    const getTaskQueueList = () => {
        if (!Array.isArray(config.server.taskQueue)) config.server.taskQueue = [];
        return config.server.taskQueue;
    };

    const countActiveSessions = (excludeUserId = '') => {
        let count = 0;
        for (const [uid, rt] of userRuntimes.entries()) {
            if (uid === excludeUserId) continue;
            if (rt.activeRunner || rt.sessionStarting) count++;
        }
        return count;
    };

    const getConcurrencyInfo = () => ({
        active: countActiveSessions(),
        max: config.server?.maxConcurrentSessions || 3,
    });

    const getOrCreateRuntime = (userId) => {
        const id = sanitizeUserId(userId);
        if (!id) throw new Error('无效用户 ID');
        let rt = userRuntimes.get(id);
        if (!rt) {
            rt = {
                userId: id,
                dataDir: getUserDataDir(id),
                prefs: loadUserPrefs(id, config),
                sseClients: new Set(),
                logs: [],
                activeRunner: null,
                activeMode: '',
                examOverrides: null,
                activeCourseName: '',
                activeCourseUrl: '',
                courseProgress: null,
                etaTracker: null,
                latestTelemetry: null,
                pendingConfirm: null,
                examReport: null,
                sessionCrashed: false,
                sessionStarting: false,
                startSeq: 0,
                lookupBusy: false,
                completedHandled: false,
                lastCompletedCourse: null,
                loginState: { checked: false, loggedIn: false, userName: '' },
                qrState: {
                    active: false,
                    cancelled: false,
                    refreshRequested: false,
                    status: '',
                    expired: false,
                    pngPath: '',
                    imageRev: 0,
                    promise: null,
                },
                broadcastTimer: null,
            };
            userRuntimes.set(id, rt);
        }
        return rt;
    };

    const getAdminUserOptions = () => (config.server.users || []).map((u) => {
        const urt = userRuntimes.get(u.id);
        return {
            id: u.id,
            displayName: u.displayName || u.id,
            role: u.role,
            active: Boolean(urt && (urt.activeRunner || urt.sessionStarting)),
        };
    });

    const buildQueueSummary = (actorUser) => {
        const list = getTaskQueueList();
        const isAdmin = actorUser?.role === 'admin';
        const visibleItems = isAdmin ? list : list.filter((it) => it.userId === actorUser?.id);
        const activeEntries = [];
        for (const u of (config.server.users || [])) {
            const urt = userRuntimes.get(u.id);
            if (!urt || (!urt.activeRunner && !urt.sessionStarting)) continue;
            const eta = computeSessionEta(urt.latestTelemetry, urt.etaTracker, urt.courseProgress);
            activeEntries.push({
                userId: u.id,
                displayName: u.displayName || u.id,
                courseName: urt.activeCourseName || '进行中',
                state: urt.latestTelemetry?.state || (urt.sessionStarting ? 'loading' : 'idle'),
                completedUnits: urt.latestTelemetry?.completedUnits || 0,
                totalUnits: urt.latestTelemetry?.totalUnits || urt.courseProgress?.totalUnits || 0,
                coursePercent: urt.latestTelemetry?.coursePercent || 0,
                eta,
            });
        }
        const totalEta = computeTotalQueueEta(
            activeEntries.map((e) => e.eta || { remainingSec: 3600, perUnitSec: 780 }),
            list,
            config.server?.maxConcurrentSessions || 3,
        );
        return {
            enabled: config.server.autoQueueEnabled !== false,
            totalPendingCount: list.filter((x) => x.status !== 'failed').length,
            items: visibleItems.map((it) => {
                const u = findServerUser(config, it.userId);
                return {
                    ...it,
                    displayName: u?.displayName || it.userId,
                    starting: inFlightQueueIds.has(it.id),
                    estimatedWaitSec: totalEta.itemWaitSecs[it.id] ?? null,
                };
            }),
            runningSummary: isAdmin ? activeEntries : activeEntries.filter((e) => e.userId === actorUser?.id),
            totalEta,
            history: isAdmin ? queueHistory.slice(-20).reverse() : queueHistory.filter((h) => h.userId === actorUser?.id).slice(-10).reverse(),
        };
    };

    const buildUserPublicState = (actorUser, targetUser, rt) => {
        const sessionEta = (rt.activeRunner || rt.sessionStarting)
            ? computeSessionEta(rt.latestTelemetry, rt.etaTracker, rt.courseProgress)
            : null;
        const qList = getTaskQueueList();
        const myPending = qList.filter((it) => it.userId === targetUser.id && it.status !== 'failed').length;
        const allPending = qList.filter((it) => it.status !== 'failed').length;
        const stateObj = {
            user: {
                id: actorUser.id,
                displayName: actorUser.displayName || actorUser.id,
                role: actorUser.role,
            },
            targetUser: {
                id: targetUser.id,
                displayName: targetUser.displayName || targetUser.id,
                role: targetUser.role,
            },
            config: webSafeConfigView(config, actorUser, rt.prefs, getConcurrencyInfo()),
            login: {
                ...rt.loginState,
                hasLocalCookies: hasChaoxingAuthCookies(loadSavedCookies(rt.dataDir)),
            },
            session: {
                active: Boolean(rt.activeRunner || rt.sessionStarting),
                starting: rt.sessionStarting,
                mode: rt.activeRunner?.config?.mode || rt.activeMode || rt.prefs.mode,
                courseName: rt.activeCourseName,
                courseProgress: rt.courseProgress,
                eta: sessionEta,
                telemetry: rt.latestTelemetry,
                pendingConfirm: rt.pendingConfirm,
                examReport: rt.examReport,
                crashed: rt.sessionCrashed,
                lastCompleted: rt.lastCompletedCourse,
            },
            queueBrief: {
                enabled: config.server.autoQueueEnabled !== false,
                myPending,
                allPending,
            },
            qr: {
                active: rt.qrState.active,
                status: rt.qrState.status,
                expired: rt.qrState.expired,
                imageRev: rt.qrState.imageRev,
            },
            logs: rt.logs.slice(-150),
        };
        if (actorUser.role === 'admin') {
            stateObj.adminUserOptions = getAdminUserOptions();
        }
        return stateObj;
    };

    const scheduleUserBroadcast = (rt) => {
        if (rt.broadcastTimer) return;
        rt.broadcastTimer = setTimeout(() => {
            rt.broadcastTimer = null;
            if (rt.sseClients.size === 0) return;
            const targetUser = findServerUser(config, rt.userId);
            if (!targetUser) return;
            for (const sub of Array.from(rt.sseClients)) {
                const actorUser = findServerUser(config, sub.actorUserId);
                if (!actorUser) {
                    rt.sseClients.delete(sub);
                    try { sub.res.end(); } catch { /* ignore */ }
                    continue;
                }
                const payload = `data: ${JSON.stringify(buildUserPublicState(actorUser, targetUser, rt))}\n\n`;
                try {
                    sub.res.write(payload);
                } catch {
                    rt.sseClients.delete(sub);
                }
            }
        }, 100);
    };

    const broadcastAllConcurrency = () => {
        for (const rt of userRuntimes.values()) {
            if (rt.sseClients.size > 0) scheduleUserBroadcast(rt);
        }
    };

    const pushUserLog = (rt, level, message) => {
        rt.logs.push({ time: webNowTimeStr(), level: String(level || 'info'), message: String(message || '') });
        if (rt.logs.length > 200) rt.logs.shift();
        scheduleUserBroadcast(rt);
    };

    const buildRunnerConfigForUser = (rt) => {
        const preserveExam = rt.activeMode === 'exam' || rt.activeRunner?.config?.mode === 'exam';
        return {
            ...config,
            mode: preserveExam ? 'exam' : rt.prefs.mode,
            playbackRate: rt.prefs.playbackRate,
            fullModePlaybackRate: rt.prefs.fullModePlaybackRate,
            autoAdvanceNoVideo: rt.prefs.autoAdvanceNoVideo,
            autoCompleteDocAudio: rt.prefs.autoCompleteDocAudio !== false,
            lastCourseName: rt.activeCourseName || rt.prefs.lastCourseName || '',
            lastCourseUrl: rt.prefs.lastCourseUrl || '',
            deepseek: {
                ...config.deepseek,
                autoSubmit: rt.prefs.autoSubmit,
                confirmSubjective: rt.prefs.confirmSubjective === true,
                ...(preserveExam && rt.examOverrides ? rt.examOverrides : {}),
            },
        };
    };

    const stopUserRunner = async (rt, { bumpStartSeq = true, clearExamReport = true } = {}) => {
        if (bumpStartSeq) {
            rt.startSeq = (rt.startSeq || 0) + 1;
        }
        const runner = rt.activeRunner;
        rt.activeRunner = null;
        rt.activeMode = '';
        rt.examOverrides = null;
        rt.activeCourseName = '';
        rt.activeCourseUrl = '';
        rt.courseProgress = null;
        rt.etaTracker = null;
        rt.latestTelemetry = null;
        rt.pendingConfirm = null;
        if (clearExamReport) {
            rt.examReport = null;
        }
        rt.sessionCrashed = false;
        rt.completedHandled = false;
        if (runner) {
            try {
                await runner.stop();
            } catch {
                // ignore
            }
        }
        if (!closingServer) {
            saveActiveSessionsSnapshot();
        }
        broadcastAllConcurrency();
    };

    const cancelUserQr = async (rt) => {
        if (!rt.qrState.active) return;
        rt.qrState.cancelled = true;
        rt.qrState.status = '正在取消扫码...';
        scheduleUserBroadcast(rt);
        if (rt.qrState.promise) {
            await rt.qrState.promise.catch(() => {});
        }
    };

    const startUserSession = async (rt, body) => {
        if (rt.sessionStarting) {
            throw new Error('你的课程正在启动中，请稍候');
        }
        const studyUrl = String(body.studyUrl || '').trim();
        const courseUrl = String(body.courseUrl || '').trim();
        const examUrl = String(body.examUrl || '').trim();
        const isExam = body.mode === 'exam';
        const targetUrl = examUrl || studyUrl || courseUrl;
        if (isExam) {
            if (targetUrl && !webIsChaoxingUrl(targetUrl)) {
                const err = new Error('考试辅助链接仅支持学习通（chaoxing.com）域名，或留空默认进入学习通首页');
                err.statusCode = 400;
                throw err;
            }
        } else if (!webIsChaoxingUrl(targetUrl)) {
            const err = new Error('仅支持学习通（chaoxing.com）课程链接');
            err.statusCode = 400;
            throw err;
        }
        const maxConc = config.server?.maxConcurrentSessions || 3;
        const othersActive = countActiveSessions(rt.userId);
        if (othersActive >= maxConc) {
            const err = new Error(`服务器当前同时挂课人数已达上限（${othersActive}/${maxConc}），请稍候再试或联系管理员调整并发上限`);
            err.statusCode = 429;
            throw err;
        }

        rt.sessionStarting = true;
        const myStartSeq = ++rt.startSeq;
        rt.etaTracker = webCreateEtaTracker();
        rt.completedHandled = false;
        rt.lastCompletedCourse = null;
        broadcastAllConcurrency();
        let activeRunnerRef = null;
        const ensureStillActive = async (runner) => {
            if (closingServer || rt.startSeq !== myStartSeq || rt.activeRunner !== runner || !findServerUser(config, rt.userId)) {
                await runner.stop().catch(() => {});
                const err = new Error('会话已被取消或账号已移除');
                err.statusCode = 409;
                throw err;
            }
        };
        try {
            if (rt.qrState.active) {
                await cancelUserQr(rt);
            }
            if (closingServer || rt.startSeq !== myStartSeq || !findServerUser(config, rt.userId)) {
                const err = new Error('会话已取消、服务正在关闭或账号已移除');
                err.statusCode = 409;
                throw err;
            }
            await stopUserRunner(rt, { bumpStartSeq: false });
            if (closingServer || rt.startSeq !== myStartSeq || !findServerUser(config, rt.userId)) {
                const err = new Error('会话已取消、服务正在关闭或账号已移除');
                err.statusCode = 409;
                throw err;
            }
            rt.etaTracker = webCreateEtaTracker();
            const courseName = String(body.courseName || (isExam ? '考试辅助' : '学习通课程')).trim();
            rt.activeMode = isExam ? 'exam' : rt.prefs.mode;
            rt.activeCourseName = courseName;
            rt.activeCourseUrl = targetUrl;

            rt.examOverrides = null;
            if (isExam) {
                const overrides = {};
                if (typeof body.examAutoNext === 'boolean') overrides.examAutoNext = body.examAutoNext;
                if (typeof body.examAutoSubmit === 'boolean') overrides.examAutoSubmit = body.examAutoSubmit;
                if (typeof body.examSubmitRequireNoError === 'boolean') overrides.examSubmitRequireNoError = body.examSubmitRequireNoError;
                if (typeof body.examDoubtIncludeSubjective === 'boolean') overrides.examDoubtIncludeSubjective = body.examDoubtIncludeSubjective;
                if (Object.keys(overrides).length > 0) rt.examOverrides = overrides;
            }
            const runnerConfig = buildRunnerConfigForUser(rt);
            const runner = new CourseSessionRunner({
                config: runnerConfig,
                dataDir: rt.dataDir,
                courseName,
                onLog: (lvl, msg) => pushUserLog(rt, lvl, msg),
                onTelemetry: (snap) => {
                    rt.latestTelemetry = snap;
                    webUpdateEtaTracker(rt.etaTracker, snap);
                    scheduleUserBroadcast(rt);
                },
                onQuizAnswers: (answers, model) => {
                    const brief = answers.map((a) => `${a.id}:${formatAnswerBrief(a, 28)}`).join('  ');
                    pushUserLog(rt, 'success', `DeepSeek(${model || config.deepseek.model}) 答案：${brief}`);
                },
                onExamReviewReport: (report) => {
                    rt.examReport = report;
                    scheduleUserBroadcast(rt);
                },
                onQuizRecord: (rec) => {
                    try {
                        appendQuizLedgerRecord({
                            ...rec,
                            userId: rt.userId,
                            courseName: rec?.courseName || rt.activeCourseName || rt.prefs.lastCourseName || '',
                        });
                    } catch {
                        // ignore ledger write errors
                    }
                },
                onAlert: (alertType, message) => {
                    const isLogin = alertType === 'loginExpired';
                    fireNotify({
                        event: isLogin ? 'loginExpired' : 'pausedOrError',
                        userId: rt.userId,
                        courseName: rt.activeCourseName || rt.prefs.lastCourseName || '',
                        dedupTag: String(alertType || 'alert'),
                        title: isLogin ? `[${rt.userId}] 学习通登录态已失效` : `[${rt.userId}] 挂课异常提醒`,
                        message: `课程《${rt.activeCourseName || rt.prefs.lastCourseName || '当前课程'}》：${message || ''}`,
                    });
                },
                onQuizConfirmNeeded: (confirmInfo) => {
                    rt.pendingConfirm = confirmInfo;
                    scheduleUserBroadcast(rt);
                    fireNotify({
                        event: 'subjectiveConfirm',
                        userId: rt.userId,
                        courseName: rt.activeCourseName || rt.prefs.lastCourseName || '',
                        dedupTag: 'confirm',
                        title: `[${rt.userId}] 测验含主观题待确认提交`,
                        message: `课程《${rt.activeCourseName || '当前课程'}》共 ${confirmInfo?.answers?.length || 0} 道题，已自动填好答案，请前往控制台确认是否提交。`,
                    });
                },
                onCourseCompleted: (extra = {}) => {
                    if (rt.completedHandled) return;
                    rt.completedHandled = true;
                    const doneCourse = rt.activeCourseName || rt.prefs.lastCourseName || '当前课程';
                    rt.lastCompletedCourse = { courseName: doneCourse, completedTime: webNowTimeStr() };
                    const isExamDone = Boolean(extra?.isExam || isExam);
                    if (isExamDone) {
                        const msg = extra?.summary || `考试《${doneCourse}》已自动交卷完成`;
                        pushUserLog(rt, 'success', `${msg}，3 秒后自动停止考试辅助并关闭浏览器（核对报告仍可查看）...`);
                        fireNotify({
                            event: 'courseCompleted',
                            userId: rt.userId,
                            courseName: doneCourse,
                            title: `[${rt.userId}] 考试已自动交卷完成`,
                            message: `${msg}。系统将在 3 秒后自动结束考试辅助，外部核对报告已保留。`,
                        });
                        scheduleUserBroadcast(rt);
                        setTimeout(() => {
                            if (rt.activeRunner !== runner) return;
                            stopUserRunner(rt, { clearExamReport: false }).catch(() => {});
                        }, 3000);
                        return;
                    }
                    pushUserLog(rt, 'success', `课程《${doneCourse}》全部章节已完成！3 秒后自动释放浏览器并检查排队接力...`);
                    pushQueueHistory('completed', rt.userId, doneCourse, `${rt.userId} 已完成《${doneCourse}》`);
                    fireNotify({
                        event: 'courseCompleted',
                        userId: rt.userId,
                        courseName: doneCourse,
                        title: `[${rt.userId}] 课程已 100% 完成`,
                        message: `账号 ${rt.userId} 的课程《${doneCourse}》已全部刷完！系统将在 3 秒后自动释放浏览器并检查排队接力。`,
                    });
                    scheduleUserBroadcast(rt);
                    setTimeout(() => {
                        if (rt.activeRunner !== runner) return;
                        stopUserRunner(rt)
                            .then(() => dispatchTaskQueue('course-completed'))
                            .catch(() => {});
                    }, 3000);
                },
                onBrowserCrashed: () => {
                    const crashedCourse = rt.activeCourseName || rt.prefs.lastCourseName || '当前课程';
                    if (isExam) {
                        pushUserLog(rt, 'info', '考试辅助浏览器窗口已关闭，会话已结束');
                    } else {
                        fireNotify({
                            event: 'pausedOrError',
                            userId: rt.userId,
                            courseName: crashedCourse,
                            dedupTag: 'browser-crashed',
                            title: `[${rt.userId}] 后台浏览器异常退出`,
                            message: `课程《${crashedCourse}》的无头浏览器连续自动恢复失败已停止，已释放并发槽位，请登录控制台排查。`,
                        });
                    }
                    if (rt.activeRunner === runner) {
                        stopUserRunner(rt)
                            .then(() => {
                                if (!isExam) rt.sessionCrashed = true;
                                scheduleUserBroadcast(rt);
                                return dispatchTaskQueue('browser-crashed', rt.userId);
                            })
                            .catch(() => {});
                    } else {
                        if (!isExam) rt.sessionCrashed = true;
                        scheduleUserBroadcast(rt);
                    }
                },
            });
            activeRunnerRef = runner;
            rt.activeRunner = runner;

            if (isExam) {
                const dsExamCfg = runner.config?.deepseek || {};
                const autoFlowDesc = dsExamCfg.examAutoSubmit
                    ? '存疑复核达标后自动下一题并自动交卷'
                    : (dsExamCfg.examAutoNext ? '自动下一题，交卷仍需人工确认' : '绝不自动翻页/交卷');
                const hostKindDesc = hasDesktopDisplay() ? '本地可见窗口' : '服务端无头浏览器';
                pushUserLog(rt, 'warn', `考试辅助模式：${hostKindDesc} + DeepSeek 初选（存疑题接力 ${(dsExamCfg.examDoubtReviewModels || []).join(' → ') || '无'}）· ${autoFlowDesc}`);
                const examTitle = String(body.examTitle || '').trim();
                const autoEnterExam = typeof body.autoEnterExam === 'boolean' ? body.autoEnterExam : undefined;
                await runner.startExamAssist(examUrl, {
                    courseUrl: examUrl ? '' : (studyUrl || courseUrl),
                    examTitle,
                    autoEnterExam,
                });
                await ensureStillActive(runner);
                broadcastAllConcurrency();
                return { started: true };
            }

            if (studyUrl || /\/mycourse\/studentstudy/i.test(targetUrl)) {
                await runner.startWithStudyUrl(targetUrl);
                await ensureStillActive(runner);
                rt.prefs.lastCourseUrl = targetUrl;
                rt.prefs.lastCourseName = courseName;
                rt.prefs = saveUserPrefs(rt.userId, rt.prefs);
            } else {
                pushUserLog(rt, 'info', '正在后台读取你的课程章节列表...');
                const loaded = await runner.loadChapters(courseUrl);
                await ensureStillActive(runner);
                rt.courseProgress = loaded.courseProgress || null;
                if (loaded.courseTitle && !/用户登录|登录/i.test(loaded.courseTitle) && (!courseName || courseName === '自定义课程' || courseName === '学习通课程')) {
                    rt.activeCourseName = loaded.courseTitle;
                    runner.courseName = loaded.courseTitle;
                }

                if (
                    body.fromQueue &&
                    loaded.courseProgress?.tasksTotal > 0 &&
                    loaded.courseProgress.tasksCompleted >= loaded.courseProgress.tasksTotal
                ) {
                    const doneName = rt.activeCourseName || courseName;
                    pushUserLog(
                        rt,
                        'success',
                        `[自动接力] 课程《${doneName}》官方任务点已 100% 完成（${loaded.courseProgress.tasksCompleted}/${loaded.courseProgress.tasksTotal}），自动跳过并接力下一任务`,
                    );
                    pushQueueHistory('completed', rt.userId, doneName, `${rt.userId}《${doneName}》任务点已满，自动跳过`);
                    await stopUserRunner(rt);
                    return { skippedCompleted: true };
                }

                if (loaded.directStudyUrl) {
                    await runner.startWithStudyUrl(loaded.directStudyUrl);
                    await ensureStillActive(runner);
                    rt.prefs.lastCourseUrl = courseUrl;
                    rt.prefs.lastCourseName = rt.activeCourseName;
                    rt.prefs = saveUserPrefs(rt.userId, rt.prefs);
                } else if (loaded.chapters.length > 0) {
                    let chosen = null;
                    if (Number.isInteger(body.chapterIndex) && loaded.chapters[body.chapterIndex]) {
                        chosen = loaded.chapters[body.chapterIndex];
                    }
                    if (!chosen && body.chapterTitle) {
                        chosen = loaded.chapters.find((c) => c.title === body.chapterTitle) || null;
                    }
                    if (!chosen) {
                        chosen = loaded.chapters.find((c) => !c.locked && (!c.completed || c.unfinishedCount > 0))
                            || loaded.chapters[0];
                    }
                    await runner.startWithChapter(chosen);
                    await ensureStillActive(runner);
                    rt.prefs.lastCourseUrl = courseUrl;
                    rt.prefs.lastCourseName = rt.activeCourseName;
                    rt.prefs = saveUserPrefs(rt.userId, rt.prefs);
                } else {
                    throw new Error('未能从课程页提取到章节列表，请确认你已扫码登录学习通，且该课程属于当前账号（建议重新点「拉取课程列表」选课）');
                }
            }
            saveActiveSessionsSnapshot();
            broadcastAllConcurrency();
            return { started: true };
        } catch (err) {
            pushUserLog(rt, 'error', `启动失败：${err?.message || err}`);
            if (activeRunnerRef && rt.activeRunner === activeRunnerRef) {
                await stopUserRunner(rt);
            } else if (activeRunnerRef) {
                await activeRunnerRef.stop().catch(() => {});
            }
            throw err;
        } finally {
            rt.sessionStarting = false;
            broadcastAllConcurrency();
            if (!rt.activeRunner && !closingServer && !body.fromQueue) {
                dispatchTaskQueue('session-start-ended', rt.userId).catch(() => {});
            }
        }
    };

    const dispatchTaskQueue = async (trigger = 'manual', excludeUserId = '') => {
        if (config.server.autoQueueEnabled === false || closingServer) {
            return { started: [] };
        }
        if (queueDispatchBusy) {
            if (!queueDispatchPending) {
                queueDispatchPending = true;
                queueDispatchPendingExclude = excludeUserId || '';
            } else if (queueDispatchPendingExclude !== (excludeUserId || '')) {
                queueDispatchPendingExclude = '';
            }
            queueDispatchPendingTrigger = trigger || 'pending';
            return { started: [] };
        }
        queueDispatchBusy = true;
        const started = [];
        try {
            let guard = 0;
            while (!closingServer && config.server.autoQueueEnabled !== false && countActiveSessions() < (config.server?.maxConcurrentSessions || 3) && guard < 20) {
                guard++;
                const list = getTaskQueueList();
                const candidate = list.find((item) => {
                    if (!item || item.status !== 'pending' || inFlightQueueIds.has(item.id)) return false;
                    if (excludeUserId && item.userId === excludeUserId) return false;
                    if (!findServerUser(config, item.userId)) return false;
                    const urt = userRuntimes.get(item.userId);
                    if (urt && (urt.activeRunner || urt.sessionStarting || urt.qrState.active)) return false;
                    return true;
                });
                if (!candidate) break;

                const urt = getOrCreateRuntime(candidate.userId);
                if (!hasChaoxingAuthCookies(loadSavedCookies(urt.dataDir))) {
                    candidate.status = 'failed';
                    candidate.lastError = '该账号尚未扫码登录学习通，无法自动启动';
                    saveConfig(config);
                    pushQueueHistory('error', candidate.userId, candidate.courseName, `自动接力跳过：${candidate.userId} 未扫码登录学习通`);
                    pushUserLog(urt, 'warn', `[自动接力] 排队课程《${candidate.courseName}》启动失败：尚未扫码登录学习通`);
                    broadcastAllConcurrency();
                    continue;
                }

                inFlightQueueIds.add(candidate.id);
                broadcastAllConcurrency();
                try {
                    const isStudy = /\/mycourse\/studentstudy/i.test(candidate.courseUrl);
                    const startFn = typeof options.sessionStarter === 'function' ? options.sessionStarter : startUserSession;
                    const resStart = await startFn(urt, {
                        courseUrl: isStudy ? '' : candidate.courseUrl,
                        studyUrl: isStudy ? candidate.courseUrl : '',
                        courseName: candidate.courseName,
                        chapterIndex: candidate.chapterIndex,
                        chapterTitle: candidate.chapterTitle,
                        fromQueue: true,
                    });
                    const idxNow = list.findIndex((x) => x.id === candidate.id);
                    if (idxNow >= 0) list.splice(idxNow, 1);
                    saveConfig(config);
                    if (!resStart?.skippedCompleted) {
                        started.push({ id: candidate.id, userId: candidate.userId, courseName: candidate.courseName });
                        pushQueueHistory('started', candidate.userId, candidate.courseName, `自动接力启动（${trigger}）：${candidate.userId} - 《${candidate.courseName}》`);
                        pushUserLog(urt, 'success', `[自动接力] 已自动启动你确认的课程：《${candidate.courseName}》`);
                        fireNotify({
                            event: 'queueDispatched',
                            userId: candidate.userId,
                            courseName: candidate.courseName,
                            title: `[${candidate.userId}] 自动接力已开刷`,
                            message: `空出并发槽位，已自动为账号 ${candidate.userId} 启动课程《${candidate.courseName}》（触发：${trigger}）。`,
                        });
                    }
                } catch (err) {
                    candidate.status = 'failed';
                    candidate.lastError = String(err?.message || err).slice(0, 200);
                    saveConfig(config);
                    pushQueueHistory('error', candidate.userId, candidate.courseName, `自动接力失败（${candidate.userId}）：${candidate.lastError}`);
                    pushUserLog(urt, 'error', `[自动接力] 启动《${candidate.courseName}》失败：${candidate.lastError}`);
                } finally {
                    inFlightQueueIds.delete(candidate.id);
                    broadcastAllConcurrency();
                }
            }
        } finally {
            queueDispatchBusy = false;
            broadcastAllConcurrency();
            if (queueDispatchPending && !closingServer && config.server.autoQueueEnabled !== false) {
                const nextTrigger = queueDispatchPendingTrigger || 'pending';
                const nextExclude = queueDispatchPendingExclude;
                queueDispatchPending = false;
                queueDispatchPendingTrigger = '';
                queueDispatchPendingExclude = '';
                setImmediate(() => {
                    dispatchTaskQueue(nextTrigger, nextExclude).catch(() => {});
                });
            }
        }
        return { started };
    };

    const getAuthenticatedUser = (req) => {
        const cookies = webParseCookies(req.headers.cookie);
        return webVerifyUserToken(cookies[WEB_SESSION_COOKIE], sessionSecret, config);
    };

    const checkLoginRateLimit = (req) => {
        const ip = req.socket?.remoteAddress || 'unknown';
        const now = Date.now();
        const entry = loginAttempts.get(ip);
        if (!entry || now > entry.resetAt) return { allowed: true, ip };
        return { allowed: entry.count < 15, ip };
    };

    const recordLoginFailure = (ip) => {
        const now = Date.now();
        if (loginAttempts.size > 200) {
            for (const [k, v] of loginAttempts.entries()) {
                if (now > v.resetAt) loginAttempts.delete(k);
            }
        }
        const entry = loginAttempts.get(ip);
        if (!entry || now > entry.resetAt) {
            loginAttempts.set(ip, { count: 1, resetAt: now + 5 * 60 * 1000 });
        } else {
            entry.count++;
        }
    };

    const htmlPage = webBuildHtml();

    const server = createServer(async (req, res) => {
        let reqUrl;
        try {
            reqUrl = new URL(req.url || '/', 'http://127.0.0.1');
        } catch {
            webSendJson(res, 400, { error: '无效请求地址' });
            return;
        }
        const pathname = reqUrl.pathname;
        const method = req.method || 'GET';

        try {
            if (method === 'GET' && pathname === '/') {
                res.writeHead(200, {
                    'Content-Type': 'text/html; charset=utf-8',
                    'Cache-Control': 'no-store',
                });
                res.end(htmlPage);
                return;
            }

            if (method === 'GET' && pathname === '/api/health') {
                webSendJson(res, 200, { ok: true, app: APP_NAME, version: APP_VERSION, multiUser: true });
                return;
            }

            if (method === 'GET' && pathname === '/api/auth/status') {
                const authedUser = getAuthenticatedUser(req);
                webSendJson(res, 200, {
                    authenticated: Boolean(authedUser),
                    user: authedUser ? { id: authedUser.id, displayName: authedUser.displayName, role: authedUser.role } : null,
                });
                return;
            }

            if (method === 'POST' && pathname === '/api/auth/login') {
                const limit = checkLoginRateLimit(req);
                if (!limit.allowed) {
                    webSendJson(res, 429, { error: '密码尝试次数过多，请 5 分钟后再试' });
                    return;
                }
                const body = await webReadJsonBody(req);
                const userId = sanitizeUserId(body.username || 'admin');
                const user = userId ? findServerUser(config, userId) : null;
                if (!user || !verifyServerPassword(body.password, user)) {
                    recordLoginFailure(limit.ip);
                    webSendJson(res, 401, { error: '用户名或访问密码不正确' });
                    return;
                }
                loginAttempts.delete(limit.ip);
                const token = webSignUserToken(sessionSecret, user, Date.now() + WEB_SESSION_TTL_MS);
                const cookie = `${WEB_SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(WEB_SESSION_TTL_MS / 1000)}`;
                webSendJson(
                    res,
                    200,
                    { ok: true, user: { id: user.id, displayName: user.displayName, role: user.role } },
                    { 'Set-Cookie': cookie },
                );
                return;
            }

            if (method === 'POST' && pathname === '/api/auth/logout') {
                const cookie = `${WEB_SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`;
                webSendJson(res, 200, { ok: true }, { 'Set-Cookie': cookie });
                return;
            }

            const currentUser = getAuthenticatedUser(req);
            if (!currentUser) {
                webSendJson(res, 401, { error: '未登录控制台，请先输入用户名与访问密码' });
                return;
            }

            // ===== 管理员专属接口 =====
            if (pathname.startsWith('/api/admin/')) {
                if (currentUser.role !== 'admin') {
                    webSendJson(res, 403, { error: '仅管理员可执行该操作' });
                    return;
                }

                if (method === 'GET' && pathname === '/api/admin/users') {
                    const list = (config.server.users || []).map((u) => {
                        const urt = userRuntimes.get(u.id);
                        const uDir = getUserDataDir(u.id);
                        const uPrefs = urt?.prefs || loadUserPrefs(u.id, config);
                        const v = urt?.latestTelemetry?.video;
                        const progressPct = (v?.found && v.duration > 0)
                            ? Math.max(0, Math.min(100, Math.round((v.currentTime / v.duration) * 100)))
                            : null;
                        const sessionActive = Boolean(urt && (urt.activeRunner || urt.sessionStarting));
                        const eta = sessionActive
                            ? computeSessionEta(urt.latestTelemetry, urt.etaTracker, urt.courseProgress)
                            : null;
                        return {
                            id: u.id,
                            displayName: u.displayName || u.id,
                            role: u.role,
                            createdAt: u.createdAt || '',
                            hasChaoxingCookies: hasChaoxingAuthCookies(loadSavedCookies(uDir)),
                            sessionActive,
                            courseName: urt?.activeCourseName || '',
                            lastCourseName: uPrefs.lastCourseName || '',
                            lastCourseUrl: uPrefs.lastCourseUrl || '',
                            sessionState: urt?.latestTelemetry?.state || '',
                            progressPct,
                            completedUnits: urt?.latestTelemetry?.completedUnits || 0,
                            totalUnits: urt?.latestTelemetry?.totalUnits || 0,
                            coursePercent: urt?.latestTelemetry?.coursePercent || 0,
                            eta,
                        };
                    });
                    webSendJson(res, 200, {
                        users: list,
                        concurrency: getConcurrencyInfo(),
                        queue: buildQueueSummary(currentUser),
                    });
                    return;
                }

                if (method === 'POST' && pathname === '/api/admin/users') {
                    const body = await webReadJsonBody(req);
                    const id = sanitizeUserId(body.id);
                    if (!id) {
                        webSendJson(res, 400, { error: '用户名需为 2-24 位小写字母、数字、下划线或短横线，且以字母或数字开头' });
                        return;
                    }
                    if (findServerUser(config, id)) {
                        webSendJson(res, 409, { error: `用户名「${id}」已存在` });
                        return;
                    }
                    const displayName = String(body.displayName || id).trim().slice(0, 32) || id;
                    const plainPassword = String(body.password || '').trim() || webGenerateFriendlyPassword(10);
                    if (plainPassword.length < 4) {
                        webSendJson(res, 400, { error: '访问密码至少需要 4 位字符' });
                        return;
                    }
                    const { salt, hash } = hashServerPassword(plainPassword);
                    const newUser = {
                        id,
                        displayName,
                        role: 'user',
                        passwordSalt: salt,
                        passwordHash: hash,
                        createdAt: new Date().toISOString(),
                    };
                    config.server.users.push(newUser);
                    saveConfig(config);
                    getUserDataDir(id);
                    broadcastAllConcurrency();
                    webSendJson(res, 200, {
                        ok: true,
                        user: { id: newUser.id, displayName: newUser.displayName, role: newUser.role },
                        password: plainPassword,
                    });
                    return;
                }

                if (method === 'POST' && pathname === '/api/admin/users/reset-password') {
                    const body = await webReadJsonBody(req);
                    const target = findServerUser(config, body.id);
                    if (!target) {
                        webSendJson(res, 404, { error: '用户不存在' });
                        return;
                    }
                    const plainPassword = String(body.password || '').trim() || webGenerateFriendlyPassword(10);
                    if (plainPassword.length < 4) {
                        webSendJson(res, 400, { error: '访问密码至少需要 4 位字符' });
                        return;
                    }
                    const { salt, hash } = hashServerPassword(plainPassword);
                    target.passwordSalt = salt;
                    target.passwordHash = hash;
                    if (target.id === 'admin') {
                        config.server.passwordSalt = salt;
                        config.server.passwordHash = hash;
                    }
                    saveConfig(config);
                    for (const urt of userRuntimes.values()) {
                        for (const sub of Array.from(urt.sseClients)) {
                            if (sub.actorUserId === target.id) {
                                try { sub.res.end(); } catch { /* ignore */ }
                                urt.sseClients.delete(sub);
                            }
                        }
                    }
                    webSendJson(res, 200, { ok: true, id: target.id, password: plainPassword });
                    return;
                }

                if (method === 'POST' && pathname === '/api/admin/users/stop') {
                    const body = await webReadJsonBody(req);
                    const targetId = sanitizeUserId(body.id);
                    const targetRt = targetId ? userRuntimes.get(targetId) : null;
                    if (targetRt) {
                        await stopUserRunner(targetRt);
                        pushUserLog(targetRt, 'warn', '管理员已停止该账号的后台挂课任务');
                        dispatchTaskQueue('admin-stop', targetId).catch(() => {});
                    }
                    webSendJson(res, 200, { ok: true });
                    return;
                }

                if (method === 'DELETE' && pathname === '/api/admin/users') {
                    const body = await webReadJsonBody(req);
                    const targetId = sanitizeUserId(body.id);
                    if (!targetId || targetId === 'admin') {
                        webSendJson(res, 400, { error: '不能删除管理员账号' });
                        return;
                    }
                    const idx = config.server.users.findIndex((u) => u.id === targetId);
                    if (idx < 0) {
                        webSendJson(res, 404, { error: '用户不存在' });
                        return;
                    }
                    // 先移除用户配置与排队项，确保并发 SSE/startUserSession 立刻感知用户已删除
                    config.server.users.splice(idx, 1);
                    config.server.taskQueue = getTaskQueueList().filter((item) => item.userId !== targetId);
                    saveConfig(config);
                    const targetRt = userRuntimes.get(targetId);
                    const hadActive = Boolean(targetRt && (targetRt.activeRunner || targetRt.sessionStarting));
                    if (targetRt) {
                        for (const sub of Array.from(targetRt.sseClients)) {
                            try { sub.res.end(); } catch { /* ignore */ }
                        }
                        targetRt.sseClients.clear();
                        await cancelUserQr(targetRt);
                        await stopUserRunner(targetRt);
                        userRuntimes.delete(targetId);
                    }
                    removeUserDataDir(targetId);
                    broadcastAllConcurrency();
                    if (hadActive) {
                        dispatchTaskQueue('admin-delete', targetId).catch(() => {});
                    }
                    webSendJson(res, 200, { ok: true });
                    return;
                }

                if (method === 'GET' && pathname === '/api/admin/system') {
                    webSendJson(res, 200, webReadSystemMetrics(countActiveSessions()));
                    return;
                }

                if (method === 'POST' && pathname === '/api/admin/recycle-all') {
                    const recycled = [];
                    const skipped = [];
                    for (const rtItem of userRuntimes.values()) {
                        if (!rtItem.activeRunner || rtItem.activeRunner.recycling) continue;
                        const st = rtItem.latestTelemetry?.state || '';
                        if (rtItem.activeRunner.config?.mode === 'exam' || ['quiz_loading', 'quiz_thinking', 'waiting_confirm', 'quiz_submitting', 'exam_waiting', 'exam_assist', 'exam_ready'].includes(st)) {
                            skipped.push(rtItem.userId);
                            continue;
                        }
                        recycled.push(rtItem.userId);
                        pushUserLog(rtItem, 'info', '管理员触发内存清理：正在无缝重启后台无头浏览器...');
                        rtItem.activeRunner._recycleBrowser('manual-memory-cleanup').catch((err) => {
                            pushUserLog(rtItem, 'warn', `手动内存释放失败：${err?.message || err}`);
                        });
                    }
                    webSendJson(res, 200, { ok: true, recycled, skipped });
                    return;
                }

                if (method === 'POST' && pathname === '/api/admin/notify/test') {
                    const body = await webReadJsonBody(req);
                    const savedNotify = config.server?.notify || {};
                    const effective = {
                        ...savedNotify,
                        enabled: true,
                        provider: NOTIFY_PROVIDERS.includes(body.provider) ? body.provider : (savedNotify.provider || 'pushplus'),
                        target: (typeof body.target === 'string' && body.target.trim()) ? body.target.trim() : (savedNotify.target || ''),
                        panelUrl: typeof body.panelUrl === 'string' ? body.panelUrl.trim() : (savedNotify.panelUrl || ''),
                    };
                    const resNotify = await testNotification(effective, { fetchImpl: options.notifyFetchImpl });
                    webSendJson(res, 200, { ok: true, ...resNotify });
                    return;
                }

                if (method === 'POST' && pathname === '/api/admin/ledger/clear') {
                    clearQuizLedger();
                    webSendJson(res, 200, { ok: true });
                    return;
                }

                webSendJson(res, 404, { error: 'Not Found' });
                return;
            }

            // 解析实际被操作的目标用户：管理员可通过 X-Act-As 或 ?as=<id> 代管任意用户刷课，普通用户严禁跨账号
            const rawActAs = String(req.headers['x-act-as'] || reqUrl.searchParams.get('as') || '').trim();
            let targetUser = currentUser;
            if (rawActAs && sanitizeUserId(rawActAs) !== currentUser.id) {
                if (currentUser.role !== 'admin') {
                    webSendJson(res, 403, { error: '仅管理员可代管其他用户' });
                    return;
                }
                const foundTarget = findServerUser(config, rawActAs);
                if (!foundTarget) {
                    webSendJson(res, 404, { error: `目标用户「${rawActAs}」不存在` });
                    return;
                }
                targetUser = foundTarget;
            }
            const rt = getOrCreateRuntime(targetUser.id);

            // ===== 目标用户隔离接口（管理员代管时作用于 targetUser） =====
            if (method === 'GET' && pathname === '/api/events') {
                res.writeHead(200, {
                    'Content-Type': 'text/event-stream; charset=utf-8',
                    'Cache-Control': 'no-cache, no-transform',
                    Connection: 'keep-alive',
                });
                res.write(`data: ${JSON.stringify(buildUserPublicState(currentUser, targetUser, rt))}\n\n`);
                const sub = { res, actorUserId: currentUser.id };
                rt.sseClients.add(sub);
                const keepAlive = setInterval(() => {
                    try { res.write(': ping\n\n'); } catch { /* ignore */ }
                }, 20000);
                req.on('close', () => {
                    clearInterval(keepAlive);
                    rt.sseClients.delete(sub);
                });
                return;
            }

            if (method === 'GET' && pathname === '/api/state') {
                webSendJson(res, 200, buildUserPublicState(currentUser, targetUser, rt));
                return;
            }

            if (method === 'GET' && pathname === '/api/login/status') {
                if (rt.lookupBusy) {
                    webSendJson(res, 429, { error: '该账号正在检测登录态或读取课程，请稍候完成后再试' });
                    return;
                }
                rt.lookupBusy = true;
                try {
                    const st = await checkLoginStatus(config, { dataDir: rt.dataDir });
                    rt.loginState.checked = true;
                    rt.loginState.loggedIn = st.loggedIn;
                    rt.loginState.userName = st.userName;
                    scheduleUserBroadcast(rt);
                    webSendJson(res, 200, st);
                } finally {
                    rt.lookupBusy = false;
                }
                return;
            }

            if (method === 'POST' && pathname === '/api/login/qr/start') {
                if (rt.activeRunner || rt.sessionStarting) {
                    webSendJson(res, 409, { error: '你当前正在后台挂课，请先停止自己的挂课任务再扫码登录' });
                    return;
                }
                if (rt.qrState.active) {
                    webSendJson(res, 200, { ok: true, active: true });
                    return;
                }
                rt.qrState.active = true;
                rt.qrState.cancelled = false;
                rt.qrState.refreshRequested = false;
                rt.qrState.status = '正在后台获取学习通登录二维码...';
                rt.qrState.expired = false;
                rt.qrState.pngPath = join(rt.dataDir, 'login-qr.png');
                rt.qrState.imageRev = 0;
                pushUserLog(rt, 'info', '启动网页扫码登录流程...');
                scheduleUserBroadcast(rt);

                rt.qrState.promise = loginWithTerminalQr(config, {
                    dataDir: rt.dataDir,
                    onQrReady: ({ pngPath }) => {
                        rt.qrState.pngPath = pngPath;
                        rt.qrState.imageRev++;
                        rt.qrState.status = '请用手机学习通 APP 扫一扫（单手机可长按保存后从相册扫码）';
                        rt.qrState.expired = false;
                        scheduleUserBroadcast(rt);
                    },
                    onScanStatus: (text, expired) => {
                        rt.qrState.status = text;
                        rt.qrState.expired = Boolean(expired);
                        scheduleUserBroadcast(rt);
                    },
                    isCancelled: () => rt.qrState.cancelled,
                    consumeRefresh: () => {
                        if (!rt.qrState.refreshRequested) return false;
                        rt.qrState.refreshRequested = false;
                        return true;
                    },
                }).then((resLogin) => {
                    if (resLogin.loggedIn) {
                        rt.loginState.checked = true;
                        rt.loginState.loggedIn = true;
                        rt.loginState.userName = resLogin.userName;
                        pushUserLog(rt, 'success', `学习通扫码登录成功（${resLogin.userName}），已保存到你的独立空间`);
                    } else if (resLogin.timeout) {
                        pushUserLog(rt, 'warn', '扫码登录等待超时，请重新获取二维码');
                    } else if (resLogin.cancelled) {
                        pushUserLog(rt, 'info', '已取消扫码登录');
                    }
                }).catch((err) => {
                    pushUserLog(rt, 'error', `扫码登录失败：${err.message}`);
                }).finally(() => {
                    rt.qrState.active = false;
                    rt.qrState.promise = null;
                    scheduleUserBroadcast(rt);
                });

                webSendJson(res, 200, { ok: true });
                return;
            }

            if (method === 'POST' && pathname === '/api/login/qr/refresh') {
                if (!rt.qrState.active) {
                    webSendJson(res, 400, { error: '当前没有进行中的扫码会话' });
                    return;
                }
                rt.qrState.refreshRequested = true;
                rt.qrState.status = '正在刷新二维码...';
                rt.qrState.expired = false;
                scheduleUserBroadcast(rt);
                webSendJson(res, 200, { ok: true });
                return;
            }

            if (method === 'POST' && pathname === '/api/login/qr/cancel') {
                await cancelUserQr(rt);
                webSendJson(res, 200, { ok: true });
                return;
            }

            if (method === 'GET' && pathname === '/api/login/qr.png') {
                const imgPath = rt.qrState.pngPath || join(rt.dataDir, 'login-qr.png');
                if (!existsSync(imgPath)) {
                    webSendJson(res, 404, { error: '二维码尚未生成' });
                    return;
                }
                const buf = readFileSync(imgPath);
                res.writeHead(200, {
                    'Content-Type': 'image/png',
                    'Cache-Control': 'no-store',
                });
                res.end(buf);
                return;
            }

            if (method === 'POST' && pathname === '/api/login/cookies') {
                const body = await webReadJsonBody(req);
                if (!Array.isArray(body.cookies)) {
                    webSendJson(res, 400, { error: 'cookies 必须是 JSON 数组' });
                    return;
                }
                const saved = saveCookies(body.cookies, rt.dataDir);
                rt.loginState.checked = false;
                rt.loginState.loggedIn = false;
                rt.loginState.userName = '';
                pushUserLog(rt, 'success', `已导入 ${saved.length} 条学习通 Cookie 到你的隔离空间`);
                scheduleUserBroadcast(rt);
                webSendJson(res, 200, { ok: true, count: saved.length });
                return;
            }

            if (method === 'POST' && pathname === '/api/login/logout') {
                clearSavedCookies(rt.dataDir);
                rt.loginState.checked = true;
                rt.loginState.loggedIn = false;
                rt.loginState.userName = '';
                pushUserLog(rt, 'warn', '已清除你自己的学习通 Cookie');
                scheduleUserBroadcast(rt);
                webSendJson(res, 200, { ok: true });
                return;
            }

            if (method === 'GET' && pathname === '/api/courses') {
                if (rt.lookupBusy) {
                    webSendJson(res, 429, { error: '正在读取该账号的课程/章节列表，请勿重复点击' });
                    return;
                }
                rt.lookupBusy = true;
                try {
                    const courses = await fetchEnrolledCourses(config, { dataDir: rt.dataDir });
                    if (courses.length > 0) {
                        rt.loginState.checked = true;
                        rt.loginState.loggedIn = true;
                        if (!rt.loginState.userName) rt.loginState.userName = '已登录';
                        scheduleUserBroadcast(rt);
                    }
                    webSendJson(res, 200, { courses });
                } finally {
                    rt.lookupBusy = false;
                }
                return;
            }

            if (method === 'POST' && pathname === '/api/chapters') {
                const body = await webReadJsonBody(req);
                const courseUrl = String(body.courseUrl || '').trim();
                if (!webIsChaoxingUrl(courseUrl)) {
                    webSendJson(res, 400, { error: '仅支持学习通（chaoxing.com）课程链接' });
                    return;
                }
                if (/\/mycourse\/studentstudy/i.test(courseUrl)) {
                    webSendJson(res, 200, { courseUrl, courseTitle: body.courseName || '', directStudyUrl: courseUrl, chapters: [] });
                    return;
                }
                if (rt.lookupBusy) {
                    webSendJson(res, 429, { error: '正在读取该账号的课程/章节列表，请勿重复点击' });
                    return;
                }
                rt.lookupBusy = true;
                const browser = new ManagedBrowser({
                    browserPath: config.browserPath,
                    cookies: loadSavedCookies(rt.dataDir),
                    headless: true,
                    startUrl: 'about:blank',
                });
                try {
                    await browser.launch();
                    const resChapters = await fetchCourseChapters(browser, courseUrl);
                    const safeChapters = resChapters.chapters.map((ch) => ({
                        index: ch.index,
                        title: ch.title,
                        studyUrl: ch.studyUrl,
                        unfinishedCount: ch.unfinishedCount,
                        locked: Boolean(ch.locked),
                        completed: Boolean(ch.completed),
                    }));
                    webSendJson(res, 200, {
                        courseUrl,
                        courseTitle: resChapters.courseTitle || body.courseName || '',
                        directStudyUrl: resChapters.directStudyUrl || '',
                        chapters: safeChapters,
                        courseProgress: resChapters.courseProgress || null,
                    });
                } finally {
                    rt.lookupBusy = false;
                    await browser.close();
                }
                return;
            }

            if (method === 'POST' && pathname === '/api/exams') {
                const body = await webReadJsonBody(req);
                const courseUrl = String(body.courseUrl || '').trim();
                if (!webIsChaoxingUrl(courseUrl)) {
                    webSendJson(res, 400, { error: '仅支持学习通（chaoxing.com）课程链接' });
                    return;
                }
                if (rt.lookupBusy) {
                    webSendJson(res, 429, { error: '正在读取该账号的课程/考试列表，请勿重复点击' });
                    return;
                }
                rt.lookupBusy = true;
                const browser = new ManagedBrowser({
                    browserPath: config.browserPath,
                    cookies: loadSavedCookies(rt.dataDir),
                    headless: true,
                    startUrl: 'about:blank',
                });
                try {
                    await browser.launch();
                    const resExams = await fetchCourseExams(browser, courseUrl);
                    webSendJson(res, 200, {
                        courseUrl,
                        courseTitle: resExams.courseTitle || body.courseName || '',
                        exams: resExams.exams || [],
                    });
                } finally {
                    rt.lookupBusy = false;
                    await browser.close();
                }
                return;
            }

            if (method === 'POST' && pathname === '/api/session/start') {
                const body = await webReadJsonBody(req);
                await startUserSession(rt, body);
                webSendJson(res, 200, { ok: true });
                return;
            }

            if (method === 'POST' && pathname === '/api/session/stop') {
                await stopUserRunner(rt);
                pushUserLog(rt, 'warn', '已停止你的后台挂课任务');
                dispatchTaskQueue('user-stop', rt.userId).catch(() => {});
                webSendJson(res, 200, { ok: true });
                return;
            }

            if (method === 'POST' && pathname === '/api/session/control') {
                const body = await webReadJsonBody(req);
                if (!rt.activeRunner) {
                    webSendJson(res, 400, { error: '你当前没有运行中的课程任务' });
                    return;
                }
                const action = String(body.action || '');
                const isExamSession = rt.activeMode === 'exam' || rt.activeRunner.config?.mode === 'exam';
                if (isExamSession && action !== 'rerun') {
                    webSendJson(res, 400, { error: '考试辅助模式下仅支持重新接管操作' });
                    return;
                }
                if (action === 'pause') {
                    await rt.activeRunner.togglePause();
                } else if (action === 'next') {
                    pushUserLog(rt, 'info', '远程触发：切换到下一节');
                    await rt.activeRunner.nextUnit();
                } else if (action === 'rerun') {
                    rt.pendingConfirm = null;
                    rt.activeRunner.pendingConfirm = null;
                    pushUserLog(rt, 'info', '远程触发：重新注入接管页面');
                    await rt.activeRunner.rerun();
                } else if (action === 'speed') {
                    const rate = clampSpeed(body.rate, 2.0);
                    await rt.activeRunner.setSpeed(rate);
                    if (rt.prefs.mode === 'full') rt.prefs.fullModePlaybackRate = rate;
                    else rt.prefs.playbackRate = rate;
                    rt.prefs = saveUserPrefs(rt.userId, rt.prefs);
                } else if (action === 'mode') {
                    const nextMode = body.mode === 'v3' ? 'v3' : 'full';
                    rt.prefs.mode = nextMode;
                    rt.prefs = saveUserPrefs(rt.userId, rt.prefs);
                    await rt.activeRunner.switchMode(nextMode);
                } else if (action === 'autoAdvance') {
                    const flag = await rt.activeRunner.toggleAutoAdvanceNoVideo();
                    rt.prefs.autoAdvanceNoVideo = Boolean(flag);
                    rt.prefs = saveUserPrefs(rt.userId, rt.prefs);
                } else if (action === 'confirmQuiz') {
                    rt.pendingConfirm = null;
                    await rt.activeRunner.resolvePendingConfirm(Boolean(body.submit));
                } else {
                    webSendJson(res, 400, { error: `不支持的操作：${action}` });
                    return;
                }
                scheduleUserBroadcast(rt);
                webSendJson(res, 200, { ok: true });
                return;
            }

            // ===== 多账号确认课程自动接力队列接口 =====
            if (method === 'GET' && pathname === '/api/queue') {
                webSendJson(res, 200, buildQueueSummary(currentUser));
                return;
            }

            if (method === 'POST' && pathname === '/api/queue/add') {
                const body = await webReadJsonBody(req);
                const reqUid = body.userId ? sanitizeUserId(body.userId) : targetUser.id;
                if (!reqUid) {
                    webSendJson(res, 400, { error: '无效目标用户名' });
                    return;
                }
                if (reqUid !== currentUser.id && currentUser.role !== 'admin') {
                    webSendJson(res, 403, { error: '仅管理员可为其他账号添加排队课程' });
                    return;
                }
                if (!findServerUser(config, reqUid)) {
                    webSendJson(res, 404, { error: `目标用户「${reqUid}」不存在` });
                    return;
                }
                const courseUrl = String(body.courseUrl || body.studyUrl || '').trim();
                const courseName = String(body.courseName || '').trim().slice(0, 120);
                if (!webIsChaoxingUrl(courseUrl)) {
                    webSendJson(res, 400, { error: '请先明确选择有效的学习通（chaoxing.com）课程后再加入队列' });
                    return;
                }
                if (!courseName) {
                    webSendJson(res, 400, { error: '请先确认课程名称后再加入队列' });
                    return;
                }
                const list = getTaskQueueList();
                const dup = list.find((it) => it.userId === reqUid && it.courseUrl === courseUrl && it.status !== 'failed');
                if (dup) {
                    webSendJson(res, 409, { error: `账号「${reqUid}」的《${courseName}》已在排队队列中` });
                    return;
                }
                const item = {
                    id: `q_${Date.now()}_${randomBytes(3).toString('hex')}`,
                    userId: reqUid,
                    courseName,
                    courseUrl,
                    chapterTitle: String(body.chapterTitle || '').trim().slice(0, 120),
                    chapterIndex: Number.isInteger(body.chapterIndex) ? body.chapterIndex : null,
                    estimatedRemainingUnits: Number.isInteger(body.estimatedRemainingUnits) && body.estimatedRemainingUnits > 0
                        ? body.estimatedRemainingUnits
                        : 0,
                    addedAt: new Date().toISOString(),
                    status: 'pending',
                    lastError: '',
                };
                list.push(item);
                saveConfig(config);
                pushQueueHistory('queued', reqUid, courseName, `已确认加入排队：${reqUid} - 《${courseName}》`);
                broadcastAllConcurrency();

                let dispatched = { started: [] };
                if (body.autoStartIfFree !== false && config.server.autoQueueEnabled !== false) {
                    dispatched = await dispatchTaskQueue('queue-add').catch(() => ({ started: [] }));
                }
                webSendJson(res, 200, {
                    ok: true,
                    item,
                    dispatched: dispatched.started,
                    queue: buildQueueSummary(currentUser),
                });
                return;
            }

            if (method === 'POST' && pathname === '/api/queue/remove') {
                const body = await webReadJsonBody(req);
                const id = String(body.id || '').trim();
                const list = getTaskQueueList();
                const idx = list.findIndex((it) => it.id === id);
                if (idx < 0) {
                    webSendJson(res, 404, { error: '排队项不存在' });
                    return;
                }
                if (list[idx].userId !== currentUser.id && currentUser.role !== 'admin') {
                    webSendJson(res, 403, { error: '无权移除其他用户的排队项' });
                    return;
                }
                list.splice(idx, 1);
                saveConfig(config);
                broadcastAllConcurrency();
                webSendJson(res, 200, { ok: true, queue: buildQueueSummary(currentUser) });
                return;
            }

            if (method === 'POST' && pathname === '/api/queue/move') {
                const body = await webReadJsonBody(req);
                const id = String(body.id || '').trim();
                const direction = String(body.direction || '').trim();
                const list = getTaskQueueList();
                const idx = list.findIndex((it) => it.id === id);
                if (idx < 0) {
                    webSendJson(res, 404, { error: '排队项不存在' });
                    return;
                }
                if (currentUser.role !== 'admin' && list[idx].userId !== currentUser.id) {
                    webSendJson(res, 403, { error: '无权调整该排队项顺序' });
                    return;
                }
                if (currentUser.role === 'admin') {
                    if (direction === 'up' && idx > 0) {
                        const tmp = list[idx - 1];
                        list[idx - 1] = list[idx];
                        list[idx] = tmp;
                    } else if (direction === 'down' && idx + 1 < list.length) {
                        const tmp = list[idx + 1];
                        list[idx + 1] = list[idx];
                        list[idx] = tmp;
                    } else if (direction === 'top' && idx > 0) {
                        const [picked] = list.splice(idx, 1);
                        list.unshift(picked);
                    }
                } else {
                    const ownPositions = [];
                    for (let i = 0; i < list.length; i++) {
                        if (list[i]?.userId === currentUser.id) ownPositions.push(i);
                    }
                    const posInOwn = ownPositions.indexOf(idx);
                    if (direction === 'up' && posInOwn > 0) {
                        const swapIdx = ownPositions[posInOwn - 1];
                        const tmp = list[swapIdx];
                        list[swapIdx] = list[idx];
                        list[idx] = tmp;
                    } else if (direction === 'down' && posInOwn >= 0 && posInOwn + 1 < ownPositions.length) {
                        const swapIdx = ownPositions[posInOwn + 1];
                        const tmp = list[swapIdx];
                        list[swapIdx] = list[idx];
                        list[idx] = tmp;
                    } else if (direction === 'top' && posInOwn > 0) {
                        const target = list[idx];
                        for (let k = posInOwn; k > 0; k--) {
                            list[ownPositions[k]] = list[ownPositions[k - 1]];
                        }
                        list[ownPositions[0]] = target;
                    }
                }
                saveConfig(config);
                broadcastAllConcurrency();
                webSendJson(res, 200, { ok: true, queue: buildQueueSummary(currentUser) });
                return;
            }

            if (method === 'POST' && pathname === '/api/queue/toggle') {
                if (currentUser.role !== 'admin') {
                    webSendJson(res, 403, { error: '仅管理员可切换自动接力开关' });
                    return;
                }
                const body = await webReadJsonBody(req);
                config.server.autoQueueEnabled = typeof body.enabled === 'boolean'
                    ? body.enabled
                    : (config.server.autoQueueEnabled === false);
                saveConfig(config);
                broadcastAllConcurrency();
                if (config.server.autoQueueEnabled) {
                    await dispatchTaskQueue('toggle-on').catch(() => {});
                }
                webSendJson(res, 200, { ok: true, queue: buildQueueSummary(currentUser) });
                return;
            }

            if (method === 'POST' && pathname === '/api/queue/retry') {
                const body = await webReadJsonBody(req);
                const id = String(body.id || '').trim();
                const list = getTaskQueueList();
                const item = list.find((it) => it.id === id);
                if (!item) {
                    webSendJson(res, 404, { error: '排队项不存在' });
                    return;
                }
                if (item.userId !== currentUser.id && currentUser.role !== 'admin') {
                    webSendJson(res, 403, { error: '无权重试其他用户的排队项' });
                    return;
                }
                item.status = 'pending';
                item.lastError = '';
                saveConfig(config);
                broadcastAllConcurrency();
                await dispatchTaskQueue('retry').catch(() => {});
                webSendJson(res, 200, { ok: true, queue: buildQueueSummary(currentUser) });
                return;
            }

            if (method === 'POST' && pathname === '/api/queue/dispatch') {
                if (currentUser.role !== 'admin') {
                    webSendJson(res, 403, { error: '仅管理员可手动触发队列补位' });
                    return;
                }
                const dispatched = await dispatchTaskQueue('manual');
                webSendJson(res, 200, { ok: true, dispatched: dispatched.started, queue: buildQueueSummary(currentUser) });
                return;
            }

            if (method === 'GET' && pathname === '/api/session/screenshot') {
                if (!rt.activeRunner?.browser?.pageCdp || rt.activeRunner.browser.pageCdp.closed) {
                    webSendJson(res, 400, { error: '你当前没有活动中的后台浏览器' });
                    return;
                }
                await rt.activeRunner.browser.bringPrimaryTabToFront().catch(() => {});
                const { data } = await rt.activeRunner.browser.pageCdp.send('Page.captureScreenshot', { format: 'png' }, 15000);
                res.writeHead(200, {
                    'Content-Type': 'image/png',
                    'Cache-Control': 'no-store',
                });
                res.end(Buffer.from(data, 'base64'));
                return;
            }

            // ===== 测验战绩与 Token 账单 =====
            if (method === 'GET' && pathname === '/api/ledger') {
                const ledger = loadQuizLedger();
                const filterUid = reqUrl.searchParams.get('userId') || '';
                webSendJson(res, 200, webBuildLedgerView(ledger, config, currentUser, filterUid));
                return;
            }

            // ===== 多账号只读课程体检与考试倒计时 =====
            if (method === 'GET' && pathname === '/api/overview') {
                const cache = loadOverviewCache();
                const usersOut = {};
                const visibleUsers = currentUser.role === 'admin'
                    ? (config.server.users || [])
                    : [currentUser];
                for (const u of visibleUsers) {
                    const uDir = getUserDataDir(u.id);
                    const cached = cache.users?.[u.id];
                    if (cached) {
                        usersOut[u.id] = {
                            ...cached,
                            userId: u.id,
                            displayName: u.displayName || u.id,
                            hasChaoxingCookies: hasChaoxingAuthCookies(loadSavedCookies(uDir)),
                        };
                    } else {
                        usersOut[u.id] = {
                            userId: u.id,
                            displayName: u.displayName || u.id,
                            hasChaoxingCookies: hasChaoxingAuthCookies(loadSavedCookies(uDir)),
                            scannedAt: '',
                            totalCourses: 0,
                            scannedCount: 0,
                            courses: [],
                            error: '',
                        };
                    }
                }
                const isOwnScan = overviewScanState.scope === currentUser.id;
                const scanningView = currentUser.role === 'admin'
                    ? { ...overviewScanState }
                    : {
                        busy: overviewScanState.busy,
                        scope: isOwnScan ? currentUser.id : (overviewScanState.busy ? 'other' : ''),
                        startedAt: isOwnScan ? overviewScanState.startedAt : '',
                        currentUserId: overviewScanState.currentUserId === currentUser.id ? currentUser.id : '',
                        doneUsers: isOwnScan ? overviewScanState.doneUsers : 0,
                        totalUsers: isOwnScan ? overviewScanState.totalUsers : 0,
                        lastError: isOwnScan ? overviewScanState.lastError : '',
                        progress: overviewScanState.currentUserId && overviewScanState.currentUserId !== currentUser.id
                            ? (overviewScanState.busy ? '后台正在体检其他账号...' : '')
                            : (isOwnScan ? overviewScanState.progress : ''),
                    };
                webSendJson(res, 200, {
                    updatedAt: cache.updatedAt || '',
                    scanning: scanningView,
                    users: usersOut,
                });
                return;
            }

            if (method === 'POST' && pathname === '/api/overview/scan') {
                if (overviewScanState.busy) {
                    webSendJson(res, 409, { error: '已有只读课程体检任务正在运行，请稍候完成后再扫描' });
                    return;
                }
                const body = await webReadJsonBody(req);
                if (overviewScanState.busy) {
                    webSendJson(res, 409, { error: '已有只读课程体检任务正在运行，请稍候完成后再扫描' });
                    return;
                }
                const wantAll = currentUser.role === 'admin' && body.scope === 'all';
                let targetUsers = wantAll
                    ? (config.server.users || []).slice()
                    : [targetUser];
                const rawMax = Number(body.maxCourses);
                const maxCourses = Number.isInteger(rawMax) && rawMax >= 0 && rawMax <= 30 ? rawMax : 8;

                if (!wantAll) {
                    const uDir = getUserDataDir(targetUser.id);
                    if (!hasChaoxingAuthCookies(loadSavedCookies(uDir)) && typeof options.overviewScanner !== 'function') {
                        webSendJson(res, 400, { error: `账号「${targetUser.id}」尚未扫码登录学习通，无法进行课程体检` });
                        return;
                    }
                } else {
                    targetUsers = targetUsers.filter((u) => (
                        typeof options.overviewScanner === 'function' ||
                        hasChaoxingAuthCookies(loadSavedCookies(getUserDataDir(u.id)))
                    ));
                    if (targetUsers.length === 0) {
                        webSendJson(res, 400, { error: '当前没有已扫码登录学习通的账号可供体检' });
                        return;
                    }
                }

                overviewScanState.busy = true;
                overviewScanState.scope = wantAll ? 'all' : targetUser.id;
                overviewScanState.startedAt = new Date().toISOString();
                overviewScanState.doneUsers = 0;
                overviewScanState.totalUsers = targetUsers.length;
                overviewScanState.currentUserId = targetUsers[0]?.id || '';
                overviewScanState.lastError = '';
                overviewScanState.progress = '正在启动单浏览器串行只读体检...';

                const scanFn = typeof options.overviewScanner === 'function' ? options.overviewScanner : scanUserCoursesOverview;
                (async () => {
                    const cache = loadOverviewCache();
                    try {
                        for (let i = 0; i < targetUsers.length; i++) {
                            if (closingServer) break;
                            const u = targetUsers[i];
                            overviewScanState.currentUserId = u.id;
                            overviewScanState.progress = `正在体检 ${u.displayName || u.id}（${i + 1}/${targetUsers.length}）...`;
                            const uDir = getUserDataDir(u.id);
                            try {
                                const resScan = await scanFn(config, {
                                    dataDir: uDir,
                                    maxCourses,
                                    onProgress: ({ current, total, courseName }) => {
                                        overviewScanState.progress = `正在体检 ${u.displayName || u.id}（${i + 1}/${targetUsers.length}）：第 ${current}/${total} 门《${courseName}》`;
                                    },
                                });
                                cache.users[u.id] = {
                                    userId: u.id,
                                    displayName: u.displayName || u.id,
                                    ...resScan,
                                    error: '',
                                };
                            } catch (err) {
                                cache.users[u.id] = {
                                    userId: u.id,
                                    displayName: u.displayName || u.id,
                                    scannedAt: new Date().toISOString(),
                                    totalCourses: 0,
                                    scannedCount: 0,
                                    courses: [],
                                    error: String(err?.message || err).slice(0, 120),
                                };
                            }
                            cache.updatedAt = new Date().toISOString();
                            saveOverviewCache(cache);
                            overviewScanState.doneUsers = i + 1;
                        }
                    } catch (err) {
                        overviewScanState.lastError = String(err?.message || err).slice(0, 120);
                    } finally {
                        overviewScanState.busy = false;
                        overviewScanState.currentUserId = '';
                        overviewScanState.progress = '';
                    }
                })();

                webSendJson(res, 200, { ok: true, scanning: { ...overviewScanState } });
                return;
            }

            if (method === 'GET' && pathname === '/api/config') {
                webSendJson(res, 200, webSafeConfigView(config, currentUser, rt.prefs, getConcurrencyInfo()));
                return;
            }

            if (method === 'POST' && pathname === '/api/config') {
                const body = await webReadJsonBody(req);
                // 个人偏好（任何用户只能修改自己的 prefs.json）
                if (body.mode === 'v3' || body.mode === 'full') rt.prefs.mode = body.mode;
                if (body.playbackRate !== undefined) rt.prefs.playbackRate = clampSpeed(body.playbackRate, rt.prefs.playbackRate);
                if (body.fullModePlaybackRate !== undefined) rt.prefs.fullModePlaybackRate = clampSpeed(body.fullModePlaybackRate, rt.prefs.fullModePlaybackRate);
                if (typeof body.autoAdvanceNoVideo === 'boolean') rt.prefs.autoAdvanceNoVideo = body.autoAdvanceNoVideo;
                if (typeof body.autoCompleteDocAudio === 'boolean') rt.prefs.autoCompleteDocAudio = body.autoCompleteDocAudio;
                if (typeof body.autoSubmit === 'boolean') rt.prefs.autoSubmit = body.autoSubmit;
                if (typeof body.confirmSubjective === 'boolean') rt.prefs.confirmSubjective = body.confirmSubjective;
                rt.prefs = saveUserPrefs(rt.userId, rt.prefs);

                // 全局配置（仅管理员可修改）
                if (currentUser.role === 'admin') {
                    let globalChanged = false;
                    if (body.maxConcurrentSessions !== undefined) {
                        config.server.maxConcurrentSessions = clampConcurrency(body.maxConcurrentSessions, config.server.maxConcurrentSessions);
                        globalChanged = true;
                    }
                    if (typeof body.autoResumeOnBoot === 'boolean') {
                        config.server.autoResumeOnBoot = body.autoResumeOnBoot;
                        if (!body.autoResumeOnBoot) {
                            pendingBootSessions = [];
                        }
                        globalChanged = true;
                    }
                    if (body.tokenPricePerMillionUsd !== undefined) {
                        const priceNum = Number(body.tokenPricePerMillionUsd);
                        if (Number.isFinite(priceNum) && priceNum >= 0 && priceNum <= 100) {
                            config.server.tokenPricePerMillionUsd = Math.round(priceNum * 10000) / 10000;
                            globalChanged = true;
                        }
                    }
                    if (body.notify && typeof body.notify === 'object') {
                        if (!config.server.notify || typeof config.server.notify !== 'object') {
                            config.server.notify = { enabled: false, provider: 'pushplus', target: '', panelUrl: '', events: {} };
                        }
                        if (typeof body.notify.enabled === 'boolean') {
                            config.server.notify.enabled = body.notify.enabled;
                            globalChanged = true;
                        }
                        if (NOTIFY_PROVIDERS.includes(body.notify.provider)) {
                            config.server.notify.provider = body.notify.provider;
                            globalChanged = true;
                        }
                        if (body.notify.clearTarget === true) {
                            config.server.notify.target = '';
                            globalChanged = true;
                        } else if (typeof body.notify.target === 'string' && body.notify.target.trim()) {
                            config.server.notify.target = body.notify.target.trim();
                            globalChanged = true;
                        }
                        if (typeof body.notify.panelUrl === 'string') {
                            config.server.notify.panelUrl = body.notify.panelUrl.trim();
                            globalChanged = true;
                        }
                        if (body.notify.events && typeof body.notify.events === 'object') {
                            if (!config.server.notify.events || typeof config.server.notify.events !== 'object') {
                                config.server.notify.events = {};
                            }
                            for (const evKey of ['courseCompleted', 'queueDispatched', 'subjectiveConfirm', 'pausedOrError', 'loginExpired']) {
                                if (typeof body.notify.events[evKey] === 'boolean') {
                                    config.server.notify.events[evKey] = body.notify.events[evKey];
                                    globalChanged = true;
                                }
                            }
                        }
                    }
                    if (body.deepseek && typeof body.deepseek === 'object') {
                        if (typeof body.deepseek.apiKey === 'string' && body.deepseek.apiKey.trim()) {
                            config.deepseek.apiKey = body.deepseek.apiKey.trim();
                            globalChanged = true;
                        }
                        if (typeof body.deepseek.baseUrl === 'string' && body.deepseek.baseUrl.trim()) {
                            config.deepseek.baseUrl = body.deepseek.baseUrl.trim().replace(/\/+$/, '');
                            globalChanged = true;
                        }
                        if (typeof body.deepseek.model === 'string' && body.deepseek.model.trim()) {
                            config.deepseek.model = body.deepseek.model.trim();
                            globalChanged = true;
                        }
                        if (typeof body.deepseek.enableThinking === 'boolean') {
                            config.deepseek.enableThinking = body.deepseek.enableThinking;
                            globalChanged = true;
                        }
                        if (['auto', 'always', 'off'].includes(body.deepseek.visionQuiz)) {
                            config.deepseek.visionQuiz = body.deepseek.visionQuiz;
                            globalChanged = true;
                        }
                        if (['high', 'standard'].includes(body.deepseek.quizAccuracyMode)) {
                            config.deepseek.quizAccuracyMode = body.deepseek.quizAccuracyMode;
                            globalChanged = true;
                        }
                        if (Array.isArray(body.deepseek.examDoubtReviewModels)) {
                            config.deepseek.examDoubtReviewModels = body.deepseek.examDoubtReviewModels
                                .map((m) => String(m || '').trim())
                                .filter(Boolean);
                            globalChanged = true;
                        } else if (typeof body.deepseek.examDoubtReviewModels === 'string') {
                            config.deepseek.examDoubtReviewModels = body.deepseek.examDoubtReviewModels
                                .split(/[,\n，]+/)
                                .map((m) => m.trim())
                                .filter(Boolean);
                            globalChanged = true;
                        }
                        if (typeof body.deepseek.examDoubtIncludeSubjective === 'boolean') {
                            config.deepseek.examDoubtIncludeSubjective = body.deepseek.examDoubtIncludeSubjective;
                            globalChanged = true;
                        }
                        if (typeof body.deepseek.examAutoNext === 'boolean') {
                            config.deepseek.examAutoNext = body.deepseek.examAutoNext;
                            globalChanged = true;
                        }
                        if (typeof body.deepseek.examAutoSubmit === 'boolean') {
                            config.deepseek.examAutoSubmit = body.deepseek.examAutoSubmit;
                            globalChanged = true;
                        }
                        if (typeof body.deepseek.examSubmitRequireNoError === 'boolean') {
                            config.deepseek.examSubmitRequireNoError = body.deepseek.examSubmitRequireNoError;
                            globalChanged = true;
                        }
                        if (typeof body.deepseek.examAttachmentModel === 'string') {
                            config.deepseek.examAttachmentModel = body.deepseek.examAttachmentModel.trim();
                            globalChanged = true;
                        }
                    }
                    if (typeof body.odaConverterPath === 'string') {
                        config.odaConverterPath = body.odaConverterPath.trim();
                        globalChanged = true;
                    }
                    if (globalChanged) {
                        saveConfig(config);
                        for (const urt of userRuntimes.values()) {
                            if (urt.activeRunner) {
                                urt.activeRunner.config = buildRunnerConfigForUser(urt);
                            }
                        }
                        broadcastAllConcurrency();
                        if (body.maxConcurrentSessions !== undefined) {
                            dispatchTaskQueue('concurrency-increased').catch(() => {});
                        }
                    }
                }

                const runner = rt.activeRunner;
                if (runner && !runner.stopping) {
                    runner.config = buildRunnerConfigForUser(rt);
                    const isExamSession = rt.activeMode === 'exam' || runner.config?.mode === 'exam';
                    if (!isExamSession) {
                        if (body.mode === 'v3' || body.mode === 'full') {
                            await runner.switchMode(rt.prefs.mode).catch(() => {});
                        }
                        if (rt.activeRunner === runner && !runner.stopping && (body.playbackRate !== undefined || body.fullModePlaybackRate !== undefined || body.mode === 'v3' || body.mode === 'full')) {
                            await runner.setSpeed(runner.getEffectivePlaybackRate()).catch(() => {});
                        }
                        if (rt.activeRunner === runner && !runner.stopping && typeof body.autoCompleteDocAudio === 'boolean') {
                            await runner.setAutoCompleteDocAudio(rt.prefs.autoCompleteDocAudio !== false).catch(() => {});
                        }
                        if (rt.activeRunner === runner && !runner.stopping && typeof body.autoAdvanceNoVideo === 'boolean') {
                            await runner.setAutoAdvanceNoVideo(Boolean(rt.prefs.autoAdvanceNoVideo)).catch(() => {});
                        }
                        if (rt.activeRunner === runner && !runner.stopping && typeof body.autoSubmit === 'boolean') {
                            await runner.setAutoSubmit(rt.prefs.autoSubmit !== false).catch(() => {});
                        }
                        if (rt.activeRunner === runner && !runner.stopping && typeof body.confirmSubjective === 'boolean') {
                            await runner.setConfirmSubjective(rt.prefs.confirmSubjective === true).catch(() => {});
                        }
                    }
                }
                scheduleUserBroadcast(rt);
                webSendJson(res, 200, webSafeConfigView(config, currentUser, rt.prefs, getConcurrencyInfo()));
                return;
            }

            if (method === 'POST' && pathname === '/api/deepseek/test') {
                if (currentUser.role !== 'admin') {
                    webSendJson(res, 403, { error: '仅管理员可测试全局 DeepSeek 连接' });
                    return;
                }
                const resTest = await testDeepSeekConnection(config.deepseek);
                webSendJson(res, 200, resTest);
                return;
            }

            // ===== 考试附件上传与 ODA 状态接口 =====
            if (method === 'GET' && pathname === '/api/exam/oda-status') {
                if (currentUser.role !== 'admin') {
                    webSendJson(res, 403, { error: '仅管理员可探测服务器 ODA File Converter 路径' });
                    return;
                }
                const probePath = reqUrl.searchParams.get('path') ?? config.odaConverterPath ?? '';
                const detectedPath = detectOdaConverterPath(probePath);
                webSendJson(res, 200, {
                    found: Boolean(detectedPath),
                    detectedPath,
                    configuredPath: String(config.odaConverterPath || ''),
                    downloadUrl: ODA_DOWNLOAD_URL,
                });
                return;
            }

            if (method === 'POST' && pathname === '/api/exam/attachment/regenerate') {
                const body = await webReadJsonBody(req);
                const sig = String(body.signature || '').trim();
                const instruction = String(body.instruction || '').trim();
                if (!rt.activeRunner || rt.activeMode !== 'exam') {
                    webSendJson(res, 400, { error: '当前没有运行中的考试辅助任务' });
                    return;
                }
                const result = await rt.activeRunner.regenerateExamAttachment(sig, instruction);
                scheduleUserBroadcast(rt);
                webSendJson(res, 200, { ok: true, result });
                return;
            }

            if (method === 'POST' && pathname === '/api/exam/attachment/replace-file') {
                const body = await webReadJsonBody(req, 22 * 1024 * 1024);
                const sig = String(body.signature || '').trim();
                if (!rt.activeRunner || rt.activeMode !== 'exam') {
                    webSendJson(res, 400, { error: '当前没有运行中的考试辅助任务' });
                    return;
                }
                const isLoopbackServer = host === '127.0.0.1' || host === '::1' || host === 'localhost';
                let attachment = null;
                if (typeof body.contentBase64 === 'string' && body.contentBase64.trim()) {
                    const fileName = String(body.fileName || 'upload.bin').trim();
                    attachment = await rt.activeRunner.setExamAttachmentBytes(sig, fileName, body.contentBase64);
                } else if (typeof body.filePath === 'string' && body.filePath.trim()) {
                    if (!isLoopbackServer) {
                        webSendJson(res, 403, { error: '远程服务器禁止按服务器路径替换附件，请通过客户端上传文件内容' });
                        return;
                    }
                    attachment = await rt.activeRunner.setExamAttachmentLocalFile(sig, body.filePath.trim());
                } else {
                    webSendJson(res, 400, { error: '请提供待替换的文件内容或本地路径' });
                    return;
                }
                scheduleUserBroadcast(rt);
                webSendJson(res, 200, { ok: true, attachment });
                return;
            }

            if (method === 'POST' && pathname === '/api/exam/attachment/upload') {
                const body = await webReadJsonBody(req);
                const sig = String(body.signature || '').trim();
                if (!rt.activeRunner || rt.activeMode !== 'exam') {
                    webSendJson(res, 400, { error: '当前没有运行中的考试辅助任务' });
                    return;
                }
                const result = await rt.activeRunner.uploadExamAttachmentToPage(sig);
                scheduleUserBroadcast(rt);
                webSendJson(res, 200, { ok: true, ...result });
                return;
            }

            if (method === 'POST' && pathname === '/api/exam/attachment/mark-uploaded') {
                const body = await webReadJsonBody(req);
                const sig = String(body.signature || '').trim();
                if (!rt.activeRunner || rt.activeMode !== 'exam') {
                    webSendJson(res, 400, { error: '当前没有运行中的考试辅助任务' });
                    return;
                }
                await rt.activeRunner.markExamAttachmentUploaded(sig);
                scheduleUserBroadcast(rt);
                webSendJson(res, 200, { ok: true });
                return;
            }

            if (method === 'POST' && pathname === '/api/exam/resume-submit') {
                if (!rt.activeRunner || rt.activeMode !== 'exam') {
                    webSendJson(res, 400, { error: '当前没有运行中的考试辅助任务' });
                    return;
                }
                const result = await rt.activeRunner.resumeExamAutoSubmit();
                scheduleUserBroadcast(rt);
                webSendJson(res, 200, { ok: true, ...result });
                return;
            }

            webSendJson(res, 404, { error: 'Not Found' });
        } catch (err) {
            const status = Number.isInteger(err?.statusCode) ? err.statusCode : 500;
            const extraHeaders = status === 413 ? { Connection: 'close' } : {};
            webSendJson(res, status, { error: err?.message || String(err) }, extraHeaders);
        }
    });

    await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, host, () => {
            server.off('error', reject);
            resolve();
        });
    });

    const address = server.address();
    const actualPort = typeof address === 'object' && address ? address.port : port;

    const runBootAutoResume = async () => {
        if (closingServer) return { resumed: [] };
        const resumed = [];
        if (config.server.autoResumeOnBoot !== false && Array.isArray(config.server.lastActiveSessions) && config.server.lastActiveSessions.length > 0) {
            const snapshot = config.server.lastActiveSessions.slice();
            pendingBootSessions = snapshot.slice();
            const now = Date.now();
            const maxConc = config.server?.maxConcurrentSessions || 3;
            const startFn = typeof options.sessionStarter === 'function' ? options.sessionStarter : startUserSession;
            try {
                for (const item of snapshot) {
                    if (closingServer) break;
                    pendingBootSessions = pendingBootSessions.filter((p) => p !== item);
                    if (countActiveSessions() >= maxConc) continue;
                    if (!item || !item.userId || !webIsChaoxingUrl(item.courseUrl)) continue;
                    const savedTs = Date.parse(item.savedAt || '');
                    if (!Number.isFinite(savedTs) || now - savedTs > 12 * 3600 * 1000) continue;
                    if (!findServerUser(config, item.userId)) continue;
                    const urt = getOrCreateRuntime(item.userId);
                    if (urt.activeRunner || urt.sessionStarting) continue;
                    if (typeof options.sessionStarter !== 'function' && !hasChaoxingAuthCookies(loadSavedCookies(urt.dataDir))) {
                        continue;
                    }
                    try {
                        const isStudy = /\/mycourse\/studentstudy/i.test(item.courseUrl);
                        await startFn(urt, {
                            courseUrl: isStudy ? '' : item.courseUrl,
                            studyUrl: isStudy ? item.courseUrl : '',
                            courseName: item.courseName || '上次课程',
                            fromBootResume: true,
                        });
                        resumed.push({ userId: item.userId, courseName: item.courseName });
                        pushQueueHistory('started', item.userId, item.courseName, `服务重启自动恢复：${item.userId} - 《${item.courseName}》`);
                        pushUserLog(urt, 'success', `[开机自动恢复] 服务重启后已自动恢复挂课：《${item.courseName}》`);
                    } catch (err) {
                        pushQueueHistory('error', item.userId, item.courseName, `重启自动恢复失败（${item.userId}）：${String(err?.message || err).slice(0, 120)}`);
                        pushUserLog(urt, 'warn', `[开机自动恢复] 恢复《${item.courseName}》失败：${err?.message || err}`);
                    }
                }
            } finally {
                if (!closingServer) {
                    pendingBootSessions = [];
                    saveActiveSessionsSnapshot();
                }
            }
        }
        if (!closingServer && config.server.autoQueueEnabled !== false && getTaskQueueList().some((x) => x.status === 'pending')) {
            await dispatchTaskQueue('server-boot').catch(() => {});
        }
        return { resumed };
    };

    let bootDispatchTimer = null;
    const hasPendingBootWork = (
        (config.server.autoResumeOnBoot !== false && Array.isArray(config.server.lastActiveSessions) && config.server.lastActiveSessions.length > 0) ||
        (config.server.autoQueueEnabled !== false && getTaskQueueList().some((x) => x.status === 'pending'))
    );
    if (!options.disableBootAutoResume && hasPendingBootWork) {
        const delayBoot = Number.isFinite(options.bootDelayMs) ? Math.max(0, options.bootDelayMs) : 5000;
        bootDispatchTimer = setTimeout(() => {
            bootDispatchTimer = null;
            runBootAutoResume().catch(() => {});
        }, delayBoot);
    }

    const close = async () => {
        if (bootDispatchTimer) {
            clearTimeout(bootDispatchTimer);
            bootDispatchTimer = null;
        }
        if (config.server.autoResumeOnBoot !== false && !closingServer) {
            saveActiveSessionsSnapshot();
        }
        closingServer = true;
        const stopTasks = [];
        for (const rt of userRuntimes.values()) {
            if (rt.broadcastTimer) {
                clearTimeout(rt.broadcastTimer);
                rt.broadcastTimer = null;
            }
            for (const sub of Array.from(rt.sseClients)) {
                try { sub.res.end(); } catch { /* ignore */ }
            }
            rt.sseClients.clear();
            stopTasks.push(
                Promise.race([
                    (async () => {
                        await cancelUserQr(rt).catch(() => {});
                        await stopUserRunner(rt).catch(() => {});
                    })(),
                    new Promise((r) => setTimeout(r, 8000)),
                ]),
            );
        }
        await Promise.allSettled(stopTasks);
        if (typeof server.closeAllConnections === 'function') {
            try { server.closeAllConnections(); } catch { /* ignore */ }
        }
        await Promise.race([
            new Promise((resolve) => server.close(() => resolve())),
            new Promise((resolve) => setTimeout(resolve, 2000)),
        ]);
    };

    return {
        server,
        host,
        port: actualPort,
        generatedPassword,
        close,
        dispatchTaskQueue,
        runBootAutoResume,
    };
}
