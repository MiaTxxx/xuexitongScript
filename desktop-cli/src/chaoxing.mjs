import { renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ManagedBrowser } from './browser.mjs';
import { getDataDir, loadSavedCookies, saveCookies } from './config.mjs';

const LOGIN_URL = 'https://passport2.chaoxing.com/login?fid=&refer=https%3A%2F%2Fi.chaoxing.com%2Fbase';
const HOME_URL = 'https://i.chaoxing.com/base';
const MOOC2_COURSES_URL =
    'https://mooc2-ans.chaoxing.com/mooc2-ans/visit/courses/list?v=202005161653&rss=1&start=0&size=500&catalogId=0&searchname=';

function sleepDelay(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

export function hasChaoxingAuthCookies(cookies) {
    const names = new Set(
        (cookies || [])
            .filter((c) => /chaoxing\.com$/i.test(String(c.domain || '')))
            .map((c) => c.name),
    );
    return (names.has('_uid') || names.has('UID')) && (names.has('vc3') || names.has('uf') || names.has('FID'));
}

async function extractUserName(browser) {
    const frames = await browser.evaluateAllFrames(`(() => {
        const selectors = [
            '.user-name', '.personalName', '#space_nickname',
            '.head_name', '[class*="userName"]', '.personal_name'
        ];
        for (const sel of selectors) {
            const el = document.querySelector(sel);
            const text = (el?.textContent || '').replace(/\\s+/g, ' ').trim();
            if (text && text.length <= 40) return text;
        }
        return '';
    })()`).catch(() => []);
    for (const f of frames) {
        if (f.value && typeof f.value === 'string') return f.value;
    }
    return '';
}

/**
 * 纯 ASCII 空格背景色块渲染二维码：
 * 彻底不使用 Unicode 方块字（▀ ▄ █ ░），在中文 Windows conhost.exe（新宋体）下绝不出现 □ 乱码。
 */
export function renderQrGridToTerminal(grid, quietZone = 1) {
    if (!Array.isArray(grid) || !grid.length) return '';
    const n = grid.length;
    const total = n + quietZone * 2;
    const isDark = (r, c) => {
        const gr = r - quietZone;
        const gc = c - quietZone;
        if (gr < 0 || gr >= n || gc < 0 || gc >= n) return false;
        return grid[gr][gc] === '1';
    };

    const lines = [];
    for (let r = 0; r < total; r++) {
        let row = '  ';
        let lastDark = null;
        for (let c = 0; c < total; c++) {
            const dark = isDark(r, c);
            if (dark !== lastDark) {
                row += dark ? '\x1b[40m' : '\x1b[107m';
                lastDark = dark;
            }
            row += '  ';
        }
        row += '\x1b[0m';
        lines.push(row);
    }
    return lines.join('\n');
}

async function extractLoginQrData(pageCdp) {
    for (let attempt = 0; attempt < 20; attempt++) {
        const qr = await pageCdp.evaluate(`(() => {
            const img = document.getElementById('quickCode');
            if (!img || !img.complete || !img.naturalWidth || !img.naturalHeight) return null;
            const w = img.naturalWidth, h = img.naturalHeight;
            const canvas = document.createElement('canvas');
            canvas.width = w;
            canvas.height = h;
            const ctx = canvas.getContext('2d');
            ctx.drawImage(img, 0, 0);
            const data = ctx.getImageData(0, 0, w, h).data;
            const isDark = (x, y) => {
                const idx = (y * w + x) * 4;
                const lum = data[idx] * 0.299 + data[idx + 1] * 0.587 + data[idx + 2] * 0.114;
                return lum < 128;
            };
            let minX = w, minY = h, maxX = -1, maxY = -1;
            for (let y = 0; y < h; y++) {
                for (let x = 0; x < w; x++) {
                    if (isDark(x, y)) {
                        if (x < minX) minX = x;
                        if (x > maxX) maxX = x;
                        if (y < minY) minY = y;
                        if (y > maxY) maxY = y;
                    }
                }
            }
            if (maxX <= minX || maxY <= minY) return null;
            const bw = maxX - minX + 1;
            const bh = maxY - minY + 1;
            let finderRun = 0;
            for (let x = minX; x <= maxX; x++) {
                if (isDark(x, minY)) finderRun++;
                else break;
            }
            if (finderRun < 7) return null;
            const modSize = finderRun / 7;
            const rawCount = Math.round(bw / modSize);
            const version = Math.max(1, Math.round((rawCount - 17) / 4));
            const n = version * 4 + 17;
            const stepX = bw / n;
            const stepY = bh / n;
            const grid = [];
            for (let r = 0; r < n; r++) {
                let row = '';
                for (let c = 0; c < n; c++) {
                    const sx = Math.min(w - 1, Math.floor(minX + (c + 0.5) * stepX));
                    const sy = Math.min(h - 1, Math.floor(minY + (r + 0.5) * stepY));
                    row += isDark(sx, sy) ? '1' : '0';
                }
                grid.push(row);
            }
            const dataUrl = canvas.toDataURL('image/png');
            return { n, grid, dataUrl };
        })()`).catch(() => null);

        if (qr && Array.isArray(qr.grid) && qr.grid.length >= 21) {
            return qr;
        }
        await sleepDelay(400);
    }
    throw new Error('未能从学习通登录页加载二维码图像，请检查网络连接');
}

export async function checkLoginStatus(config, options = {}) {
    const dataDir = options.dataDir || '';
    const saved = loadSavedCookies(dataDir);
    if (!hasChaoxingAuthCookies(saved)) {
        return { loggedIn: false, userName: '', currentUrl: '' };
    }

    const browser = new ManagedBrowser({
        browserPath: config.browserPath,
        cookies: saved,
        headless: true,
        startUrl: 'about:blank',
    });

    try {
        await browser.launch();
        await browser.navigate(HOME_URL, 15000);
        await sleepDelay(1000);

        const currentUrl = await browser.getCurrentUrl();
        const cookies = await browser.getAllCookies();
        const onLoginPage = /passport2\.chaoxing\.com\/login/i.test(currentUrl);
        const loggedIn = !onLoginPage && hasChaoxingAuthCookies(cookies);

        let userName = '';
        if (loggedIn) {
            saveCookies(cookies, dataDir);
            userName = await extractUserName(browser);
        }

        return {
            loggedIn,
            userName: userName || (loggedIn ? '已登录用户' : ''),
            currentUrl,
        };
    } finally {
        await browser.close();
    }
}

export async function loginWithPassword(config, phone, password, onStatus = () => {}, options = {}) {
    const dataDir = options.dataDir || '';
    const account = String(phone || '').trim();
    const pwd = String(password || '');
    if (!account || !pwd) {
        return { loggedIn: false, error: '账号或密码不能为空' };
    }

    const browser = new ManagedBrowser({
        browserPath: config.browserPath,
        headless: true,
        startUrl: 'about:blank',
    });

    try {
        onStatus('正在后台连接学习通登录服务...');
        await browser.launch();
        await browser.navigate(LOGIN_URL, 15000);
        await sleepDelay(800);

        onStatus('正在提交账号与密码（并勾选 7 天保持登录）...');
        const submitted = await browser.pageCdp.evaluate(`((u, p) => {
            const phoneEl = document.getElementById('phone');
            const pwdEl = document.getElementById('pwd');
            const btn = document.getElementById('loginBtn');
            if (!phoneEl || !pwdEl || !btn) return { ok: false, error: '未找到学习通账号密码输入框' };

            const setVal = (el, val) => {
                el.focus();
                el.value = val;
                el.dispatchEvent(new Event('input', { bubbles: true }));
                el.dispatchEvent(new Event('change', { bubbles: true }));
            };
            setVal(phoneEl, u);
            setVal(pwdEl, p);

            // 真实“下次自动登录（保持7天）”控件是 .auto-lg-next .check-input
            const autoCheck = document.querySelector('.auto-lg-next .check-input, .auto-lg-next');
            const retainInput = document.getElementById('retainlogin');
            if (autoCheck) {
                const alreadyChecked = /checked|cur|active|on/i.test(autoCheck.className || '') || retainInput?.value === '1';
                if (!alreadyChecked) {
                    autoCheck.click();
                }
            }

            btn.click();
            return { ok: true };
        })(${JSON.stringify(account)}, ${JSON.stringify(pwd)})`);

        if (!submitted?.ok) {
            return { loggedIn: false, error: submitted?.error || '登录表单提交失败' };
        }

        for (let i = 0; i < 35; i++) {
            await sleepDelay(450);
            if (browser.exited || !browser.pageCdp || browser.pageCdp.closed) {
                return { loggedIn: false, error: '浏览器意外关闭，登录已中止' };
            }
            const currentUrl = await browser.getCurrentUrl().catch(() => '');
            const cookies = await browser.getAllCookies().catch(() => []);
            const onLoginPage = /passport2\.chaoxing\.com\/login/i.test(currentUrl);

            if (!onLoginPage && /chaoxing\.com/i.test(currentUrl) && hasChaoxingAuthCookies(cookies)) {
                onStatus('登录成功，正在保存本地登录态...');
                await sleepDelay(1000);
                const freshCookies = await browser.getAllCookies().catch(() => cookies);
                saveCookies(freshCookies, dataDir);
                const userName = await extractUserName(browser);
                return { loggedIn: true, userName: userName || account };
            }

            const pageState = await browser.pageCdp.evaluate(`(() => {
                const clean = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
                const visible = (el) => Boolean(
                    el && el.getClientRects().length > 0 &&
                    getComputedStyle(el).display !== 'none' &&
                    getComputedStyle(el).visibility !== 'hidden',
                );
                const errSelectors = ['#err-txt', '#phoneMsg', '#pwdMsg', '.pop-tip', '.layui-layer-content', '#popcontent', '.error-tip'];
                for (const sel of errSelectors) {
                    const el = document.querySelector(sel);
                    const text = clean(el?.textContent);
                    if (text && visible(el)) return { error: text };
                }
                const captchaEl = document.querySelector('.cx_captcha, #captcha, iframe[src*="captcha"], .nc_scale, .yidun_popup, .captcha-box');
                if (captchaEl && visible(captchaEl)) {
                    return { captcha: true };
                }
                return {};
            })()`).catch(() => ({}));

            if (pageState?.error) {
                return { loggedIn: false, error: pageState.error };
            }
            if (pageState?.captcha) {
                return {
                    loggedIn: false,
                    captchaRequired: true,
                    error: '学习通触发了滑块/图形验证，请改用「扫码登录」方式（无需验证）',
                };
            }
        }

        return { loggedIn: false, error: '登录等待超时，请检查账号密码或改用扫码登录' };
    } finally {
        await browser.close();
    }
}

export async function loginWithTerminalQr(config, callbacks = {}) {
    const dataDir = callbacks.dataDir || '';
    const onQrReady = typeof callbacks.onQrReady === 'function' ? callbacks.onQrReady : () => {};
    const onScanStatus = typeof callbacks.onScanStatus === 'function' ? callbacks.onScanStatus : () => {};
    const isCancelled = typeof callbacks.isCancelled === 'function' ? callbacks.isCancelled : () => false;
    const consumeRefresh = typeof callbacks.consumeRefresh === 'function' ? callbacks.consumeRefresh : () => false;

    const browser = new ManagedBrowser({
        browserPath: config.browserPath,
        headless: true,
        startUrl: 'about:blank',
    });

    const loadAndEmitQr = async () => {
        await browser.navigate(LOGIN_URL, 15000);
        await sleepDelay(800);
        const qr = await extractLoginQrData(browser.pageCdp);
        const pngPath = join(dataDir || getDataDir(), 'login-qr.png');
        const tmpPngPath = `${pngPath}.tmp`;
        const base64 = qr.dataUrl.replace(/^data:image\/png;base64,/, '');
        writeFileSync(tmpPngPath, Buffer.from(base64, 'base64'));
        renameSync(tmpPngPath, pngPath);
        const terminalArt = renderQrGridToTerminal(qr.grid, 1);
        onQrReady({ terminalArt, matrixSize: qr.n, pngPath });
    };

    try {
        await browser.launch();
        await loadAndEmitQr();

        let lastMsg = '';
        let lastExpired = false;
        let deadline = Date.now() + 3 * 60 * 1000;

        while (Date.now() < deadline) {
            if (isCancelled()) {
                return { loggedIn: false, cancelled: true, userName: '' };
            }
            if (consumeRefresh()) {
                lastMsg = '';
                lastExpired = false;
                deadline = Date.now() + 3 * 60 * 1000;
                await loadAndEmitQr();
                continue;
            }

            await sleepDelay(900);
            if (browser.exited || !browser.pageCdp || browser.pageCdp.closed) {
                return { loggedIn: false, cancelled: false, error: '浏览器意外关闭，扫码登录已中止', userName: '' };
            }

            let currentUrl = '';
            try {
                currentUrl = await browser.getCurrentUrl();
            } catch {
                continue;
            }
            const cookies = await browser.getAllCookies().catch(() => []);
            const onLoginPage = /passport2\.chaoxing\.com\/login/i.test(currentUrl);

            if (!onLoginPage && /chaoxing\.com/i.test(currentUrl) && hasChaoxingAuthCookies(cookies)) {
                await sleepDelay(1000);
                const freshCookies = await browser.getAllCookies().catch(() => cookies);
                saveCookies(freshCookies, dataDir);
                const userName = await extractUserName(browser);
                return { loggedIn: true, cancelled: false, userName: userName || '已登录用户' };
            }

            const status = await browser.pageCdp.evaluate(`(() => {
                const clean = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
                const visible = (el) => Boolean(el && el.getClientRects().length > 0 && getComputedStyle(el).display !== 'none' && getComputedStyle(el).visibility !== 'hidden');
                const msg = clean(document.getElementById('quickCodeMsg')?.textContent);
                const expired = visible(document.querySelector('.ewmDisable'));
                return { msg, expired };
            })()`).catch(() => ({ msg: '', expired: false }));

            if (status.msg !== lastMsg || status.expired !== lastExpired) {
                lastMsg = status.msg;
                lastExpired = status.expired;
                onScanStatus(status.expired ? '二维码已失效，请按 r 刷新二维码' : (status.msg || '使用学习通 APP 扫码登录'), status.expired);
            }
        }

        return { loggedIn: false, cancelled: false, timeout: true, userName: '' };
    } finally {
        await browser.close();
    }
}

const COURSE_EXTRACT_EXPR = `(() => {
    const clean = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
    const firstMatch = (root, selectors) => {
        for (const sel of selectors) {
            const el = root.querySelector(sel);
            if (el) return el;
        }
        return null;
    };
    const items = [];
    const seen = new Set();

    const pushCourse = (name, teacher, href, extra = {}) => {
        const title = clean(name);
        if (!title || !href || /^javascript:/i.test(href)) return;
        let fullUrl = href;
        try { fullUrl = new URL(href, location.href).href; } catch {}
        if (seen.has(fullUrl)) return;
        seen.add(fullUrl);
        items.push({ name: title, teacher: clean(teacher), url: fullUrl, ...extra });
    };

    for (const card of document.querySelectorAll('.course-list .course, li.course, .Mconright, .course_item')) {
        const link = firstMatch(card, [
            'a.color1[href]',
            'a[href*="stucoursemiddle"]',
            'a[href*="mycourse/stu"]',
            'a[href*="mycourse/studentcourse"]',
            'a[href*="course"]',
        ]);
        const nameEl = firstMatch(card, [
            '.course-name',
            '.courseName',
            '.line1',
            'h3 a',
            'h3',
            'a.color1',
        ]);
        const metaParts = [];
        for (const el of card.querySelectorAll('.course-info p, .line2, .line3, .teacher')) {
            const t = clean(el.getAttribute('title') || el.textContent);
            if (!t || /^(Opening time|Open time|开课时间|Class[:：]|班级[:：])/i.test(t)) continue;
            if (!metaParts.includes(t)) metaParts.push(t);
            if (metaParts.length >= 2) break;
        }
        const teacherText = metaParts.join(' · ') || clean(firstMatch(card, ['.color2', 'p[title]'])?.textContent);
        const courseId = card.querySelector('input.courseId')?.value || card.getAttribute('courseid') || '';
        const clazzId = card.querySelector('input.clazzId')?.value || card.getAttribute('clazzid') || '';
        const cpi = card.querySelector('input.cpi')?.value || card.getAttribute('personid') || '';
        let href = link?.getAttribute('href') || '';
        if ((!href || /^javascript:/i.test(href)) && courseId && clazzId) {
            href = 'https://mooc2-ans.chaoxing.com/mooc2-ans/mycourse/stu?courseid=' + courseId + '&clazzid=' + clazzId + (cpi ? '&cpi=' + cpi : '');
        }
        const nameText = clean(nameEl?.getAttribute('title') || nameEl?.textContent);
        pushCourse(nameText, teacherText, href, { courseId, clazzId, cpi });
    }

    if (!items.length) {
        for (const a of document.querySelectorAll('a[href*="stucoursemiddle"], a[href*="mycourse/studentcourse"], a[href*="mycourse/stu"]')) {
            const container = a.closest('li, .Mcon1img, .course, div');
            const name = clean(a.getAttribute('title') || a.textContent || container?.querySelector('.course-name, h3, .courseName')?.textContent);
            const teacher = container?.querySelector('p[title], .teacher, .line2')?.textContent || '';
            pushCourse(name, teacher, a.getAttribute('href'));
        }
    }
    return items;
})()`;

export async function fetchEnrolledCourses(config, options = {}) {
    const dataDir = options.dataDir || '';
    const saved = loadSavedCookies(dataDir);
    if (!hasChaoxingAuthCookies(saved)) {
        throw new Error('尚未登录学习通，请先登录');
    }

    const browser = new ManagedBrowser({
        browserPath: config.browserPath,
        cookies: saved,
        headless: true,
        startUrl: 'about:blank',
    });

    try {
        await browser.launch();
        await browser.navigate(MOOC2_COURSES_URL, 15000);
        await sleepDelay(1200);

        const currentUrl = await browser.getCurrentUrl();
        if (/passport2\.chaoxing\.com\/login/i.test(currentUrl)) {
            throw new Error('登录态已过期，请重新登录学习通');
        }

        const freshCookies = await browser.getAllCookies().catch(() => []);
        if (hasChaoxingAuthCookies(freshCookies)) {
            saveCookies(freshCookies, dataDir);
        }

        const collectCourses = async () => {
            const frameResults = await browser.evaluateAllFrames(COURSE_EXTRACT_EXPR);
            const merged = [];
            const seen = new Set();
            for (const fr of frameResults) {
                if (!Array.isArray(fr.value)) continue;
                for (const item of fr.value) {
                    if (!item?.url || seen.has(item.url)) continue;
                    seen.add(item.url);
                    merged.push(item);
                }
            }
            return merged;
        };

        let courses = await collectCourses();
        if (courses.length === 0) {
            await browser.navigate(HOME_URL, 15000);
            await sleepDelay(2200);
            courses = await collectCourses();
        }

        return courses;
    } finally {
        await browser.close();
    }
}

const CHAPTER_EXTRACT_EXPR = `(() => {
    const clean = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
    const found = [];
    const seen = new Set();

    // 1. 新版 mooc2 章节项：只提取真正可点击的小节（有 onclick 或 studentstudy 链接），跳过无 onclick 的大章标题行
    const mooc2Items = Array.from(document.querySelectorAll('.chapter_item'));
    mooc2Items.forEach((item, domIndex) => {
        const onclick = (item.getAttribute('onclick') || '').trim();
        const directLink = item.querySelector('a[href*="studentstudy"]');
        const href = (directLink?.getAttribute('href') || '').trim();
        if (!onclick && !href) return;

        const titleEl = item.querySelector('.catalog_name, .clicktitle, .chapter_title, a');
        const title = clean(titleEl?.textContent || item.getAttribute('title') || '');
        if (!title || title.length > 120) return;

        let studyUrl = '';
        if (href && !/^javascript:/i.test(href)) {
            try { studyUrl = new URL(href, location.href).href; } catch {}
        }

        const jobInput = item.querySelector('input.knowledgeJobCount');
        const unfinishedEl = item.querySelector('.catalog_points_yi, .orangeNew, .catalog_task .orange, .roundpointStudent.orange01');
        const unfinishedCount = jobInput && jobInput.value !== ''
            ? Number(jobInput.value) || 0
            : Number(clean(unfinishedEl?.textContent).match(/\\d+/)?.[0] || 0);
        // 注意：.catalog_points_sa 是闯关锁定图标（需完成之前闯关任务点），不能作为已完成标志！
        const taskText = clean(item.querySelector('.catalog_task')?.textContent);
        const locked = Boolean(item.querySelector('.catalog_points_sa')) || /需完成之前闯关/.test(taskText);
        const completed = !locked && (
            Boolean(item.querySelector('.icon_yiwanc, .icon_Completed, .catalog_jindu .green')) ||
            /已完成/.test(taskText)
        );
        const itemId = item.id || '';
        const key = studyUrl || itemId || onclick || (title + '#' + domIndex);
        if (seen.has(key)) return;
        seen.add(key);

        found.push({
            title,
            studyUrl,
            unfinishedCount,
            locked,
            completed: completed && unfinishedCount === 0,
            clickStrategy: 'mooc2_item',
            itemId,
            domIndex,
            selectorHint: onclick,
        });
    });

    // 2. 旧版 mooc1 直接指向 studentstudy 的链接
    if (!found.length) {
        Array.from(document.querySelectorAll('a[href*="studentstudy"]')).forEach((a, domIndex) => {
            const title = clean(a.getAttribute('title') || a.textContent);
            const href = a.getAttribute('href') || '';
            if (!title || !href || /^javascript:/i.test(href)) return;
            let studyUrl = href;
            try { studyUrl = new URL(href, location.href).href; } catch {}
            if (seen.has(studyUrl)) return;
            seen.add(studyUrl);
            const row = a.closest('h3, li, div');
            const unfinished = Boolean(row?.querySelector('.orange, .orangeNew, .roundpointStudent.orange01'));
            found.push({
                title,
                studyUrl,
                unfinishedCount: unfinished ? 1 : 0,
                locked: false,
                completed: !unfinished,
                clickStrategy: 'direct_url',
                itemId: '',
                domIndex,
                selectorHint: '',
            });
        });
    }

    return found;
})()`;

export async function fetchCourseChapters(browser, courseUrl) {
    if (/\/mycourse\/studentstudy/i.test(courseUrl)) {
        return { directStudyUrl: courseUrl, chapters: [] };
    }

    await browser.navigate(courseUrl, 18000);
    await sleepDelay(1500);

    const checkLoginRedirect = async () => {
        const curUrl = await browser.getCurrentUrl().catch(() => '');
        if (/passport2\.chaoxing\.com\/login/i.test(curUrl)) {
            throw new Error('学习通跳转到了登录页（可能是登录态已过期，或该课程链接属于其他账号）。请先点「拉取课程列表」选本账号自己的课程，或去「扫码登录」重试');
        }
    };
    await checkLoginRedirect();

    // 如果是 mooc2 课程首页，点击“章节”标签确保加载章节子帧
    await browser.evaluateAllFrames(`(() => {
        const tabs = Array.from(document.querySelectorAll('a, li, span, div'));
        const chapterTab = tabs.find((el) => {
            const text = (el.textContent || '').replace(/\\s+/g, '');
            return text === '章节' && el.getClientRects().length > 0;
        });
        if (chapterTab && !document.querySelector('iframe#frame_content-zj, .chapter_item, a[href*="studentstudy"]')) {
            chapterTab.click();
        }
    })()`).catch(() => {});

    let chapters = [];
    for (let attempt = 0; attempt < 25; attempt++) {
        const frameResults = await browser.evaluateAllFrames(CHAPTER_EXTRACT_EXPR).catch(() => []);
        const merged = [];
        const seen = new Set();
        for (const fr of frameResults) {
            if (!Array.isArray(fr.value) || !fr.value.length) continue;
            for (const ch of fr.value) {
                const key = ch.studyUrl || `${fr.url}#${ch.domIndex}#${ch.title}`;
                if (seen.has(key)) continue;
                seen.add(key);
                merged.push({
                    index: merged.length,
                    ...ch,
                    frameRef: {
                        frameId: fr.frameId,
                        contextId: fr.contextId,
                        targetId: fr.targetId,
                        wsUrl: fr.wsUrl || '',
                        url: fr.url || '',
                    },
                });
            }
        }
        if (merged.length > 0) {
            chapters = merged;
            break;
        }
        if (attempt === 2 || attempt === 6) {
            await checkLoginRedirect();
        }
        await sleepDelay(800);
    }

    await checkLoginRedirect();

    const courseTitle = await browser.pageCdp.evaluate(`(() => {
        const clean = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
        for (const sel of ['.coursename_text', '.courseName', '.course-title', 'h1', 'title']) {
            const el = document.querySelector(sel);
            const t = clean(el?.getAttribute?.('title') || el?.textContent);
            if (t && t !== '学生学习页面' && t !== '课程详情' && t !== '用户登录' && !/登录|login/i.test(t) && t.length <= 60) return t;
        }
        return '';
    })()`).catch(() => '');

    // 提取学习通官方课程总任务点与小节总进度
    const progressFrames = await browser.evaluateAllFrames(`(() => {
        const clean = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
        let tasksCompleted = 0;
        let tasksTotal = 0;
        const headEls = Array.from(document.querySelectorAll('.chapter_head, .catalog_top, [class*="progress"], [class*="jindu"]'));
        for (const el of headEls) {
            const txt = clean(el.innerText);
            const m = txt.match(/(?:已完成任务点|任务点完成|已完成|Tasks\\s+Completed)\\s*[:：]?\\s*(\\d+)\\s*\\/\\s*(\\d+)/i);
            if (m) {
                tasksCompleted = Number(m[1]) || 0;
                tasksTotal = Number(m[2]) || 0;
                break;
            }
        }
        const leafItems = Array.from(document.querySelectorAll('.chapter_item'))
            .filter((it) => !it.parentElement?.classList?.contains('chapter_unit'));
        let completedUnits = 0;
        let unlockedUnits = 0;
        for (const it of leafItems) {
            const onclick = (it.getAttribute('onclick') || '').trim();
            const href = (it.querySelector('a[href*="studentstudy"]')?.getAttribute('href') || '').trim();
            if (onclick || href) unlockedUnits++;
            const taskText = clean(it.querySelector('.catalog_task')?.textContent);
            const locked = Boolean(it.querySelector('.catalog_points_sa')) || /需完成之前闯关|unlocked/i.test(taskText);
            const done = !locked && (Boolean(it.querySelector('.icon_yiwanc, .icon_Completed')) || /已完成|Completed/i.test(taskText));
            if (done) completedUnits++;
        }
        if (tasksTotal === 0 && leafItems.length === 0) return null;
        return {
            tasksCompleted,
            tasksTotal,
            completedUnits,
            unlockedUnits,
            totalUnits: leafItems.length,
        };
    })()`).catch(() => []);

    const bestProg = progressFrames
        .map((f) => f.value)
        .filter(Boolean)
        .sort((a, b) => (b.tasksTotal + b.totalUnits) - (a.tasksTotal + a.totalUnits))[0] || null;

    const totalUnits = bestProg?.totalUnits || chapters.length;
    const completedUnits = bestProg?.completedUnits ?? chapters.filter((c) => c.completed).length;
    const tasksCompleted = bestProg?.tasksCompleted || 0;
    const tasksTotal = bestProg?.tasksTotal || 0;
    const percent = tasksTotal > 0
        ? Math.min(100, Math.round((tasksCompleted / tasksTotal) * 100))
        : (totalUnits > 0 ? Math.min(100, Math.round((completedUnits / totalUnits) * 100)) : 0);

    return {
        directStudyUrl: '',
        courseTitle,
        chapters,
        courseProgress: {
            tasksCompleted,
            tasksTotal,
            completedUnits,
            unlockedUnits: bestProg?.unlockedUnits || chapters.length,
            totalUnits,
            percent,
        },
    };
}

export async function openChapterStudyUrl(browser, chapter) {
    const waitForStudyReady = async () => {
        for (let i = 0; i < 70; i++) {
            await sleepDelay(500);
            if (browser.exited || !browser.pageCdp || browser.pageCdp.closed) {
                throw new Error('浏览器连接已断开，无法打开章节页面');
            }
            const cur = await browser.getCurrentUrl().catch(() => '');
            if (/passport2\.chaoxing\.com\/login/i.test(cur)) {
                return cur;
            }
            if (/\/mycourse\/studentstudy/i.test(cur)) {
                const hasTree = await browser.pageCdp.evaluate('Boolean(document.querySelector("#coursetree"))').catch(() => false);
                if (hasTree) return cur;
            }
        }
        return browser.getCurrentUrl().catch(() => '');
    };

    if (chapter?.studyUrl && !/^javascript:/i.test(chapter.studyUrl)) {
        await browser.navigate(chapter.studyUrl, 20000);
        return waitForStudyReady();
    }

    const beforePages = await browser.listPages();
    const beforeIds = new Set(beforePages.map((p) => p.id));

    const clickExpr = `((itemId, domIndex, hint, titleText) => {
        const clean = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
        let target = itemId ? document.getElementById(itemId) : null;
        const items = Array.from(document.querySelectorAll('.chapter_item[onclick]'));
        if (!target && hint) {
            target = items.find((el) => (el.getAttribute('onclick') || '').trim() === hint);
        }
        if (!target && typeof domIndex === 'number') {
            const allItems = Array.from(document.querySelectorAll('.chapter_item'));
            if (allItems[domIndex]?.getAttribute('onclick')) target = allItems[domIndex];
        }
        if (!target && titleText) {
            target = items.find((el) => clean(el.textContent).includes(titleText));
        }
        if (!target) return false;
        target.scrollIntoView({ block: 'center' });
        target.click();
        return true;
    })(${JSON.stringify(chapter?.itemId || '')}, ${JSON.stringify(chapter?.domIndex ?? -1)}, ${JSON.stringify(chapter?.selectorHint || '')}, ${JSON.stringify(chapter?.title || '')})`;

    let clicked = false;
    if (chapter?.frameRef) {
        clicked = await browser.evaluateInFrameTarget(chapter.frameRef, clickExpr).catch(() => false);
    }
    if (!clicked) {
        const results = await browser.evaluateAllFrames(clickExpr).catch(() => []);
        clicked = results.some((r) => r.value === true);
    }
    if (!clicked) {
        throw new Error(`未能触发章节「${chapter?.title || ''}」的点击事件`);
    }

    for (let i = 0; i < 70; i++) {
        await sleepDelay(500);
        if (browser.exited || !browser.pageCdp || browser.pageCdp.closed) {
            throw new Error('浏览器连接已断开，无法打开章节页面');
        }
        const cur = await browser.getCurrentUrl().catch(() => '');
        if (/passport2\.chaoxing\.com\/login/i.test(cur)) {
            return cur;
        }
        if (/\/mycourse\/studentstudy/i.test(cur)) {
            const hasTree = await browser.pageCdp.evaluate('Boolean(document.querySelector("#coursetree"))').catch(() => false);
            if (hasTree) return cur;
        }

        const pages = await browser.listPages().catch(() => []);
        const newStudyTab = pages.find((p) => !beforeIds.has(p.id) && /\/mycourse\/studentstudy/i.test(p.url || ''));
        if (newStudyTab) {
            await browser.attachToTarget(newStudyTab);
            return waitForStudyReady();
        }
    }

    return browser.getCurrentUrl().catch(() => '');
}

const EXAM_STATUS_READONLY_EXPR = `(() => {
    const clean = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
    const visible = (el) => Boolean(el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden');
    const bodyText = clean(document.body?.innerText || '');
    if (!bodyText || bodyText.length < 4) return null;

    // 仅在考试列表页进行只读文本提取，绝不点击任何“进入考试/开始考试”按钮
    const examItems = Array.from(document.querySelectorAll('.bottomList li, .examList li, .ulDiv li, .content_list li, .exam_item, tr')).filter((el) => {
        if (!visible(el)) return false;
        const t = clean(el.innerText);
        return t.length >= 6 && t.length <= 500 && /(待做|已完成|已过期|未开始|剩余|任务点可参加考试|分数|考试|Exam)/i.test(t);
    });

    const records = [];
    const seen = new Set();
    for (const el of examItems) {
        const txt = clean(el.innerText);
        if (seen.has(txt)) continue;
        seen.add(txt);
        const condMatch = txt.match(/(完成\\s*\\d+(?:\\.\\d+)?%\\s*任务点可参加考试|需完成[^\\s。；;]{2,24}参加考试)/);
        const remainMatch = txt.match(/(剩余\\s*\\d+\\s*(?:天|小时|分钟)[^\\s。；;]*|截止时间\\s*[:：]?\\s*[\\d\\-/: ]{8,20})/);
        const scoreMatch = txt.match(/(?:成绩|得分|分数)\\s*[:：]?\\s*(\\d+(?:\\.\\d+)?\\s*分)(?!钟)/)
            || (!/(?:满分|总分)\\s*[:：]?\\s*\\d+(?:\\.\\d+)?\\s*分/.test(txt)
                ? txt.match(/(?:^|[\\s，,；;（(])(\\d+(?:\\.\\d+)?\\s*分)(?!钟)/)
                : null);
        let status = 'ready';
        if (/已完成|已提交|已批阅/.test(txt)) status = 'completed';
        else if (condMatch) status = 'locked';
        else if (/已过期|已结束|已截止/.test(txt)) status = 'expired';
        else if (/未开始|未开放/.test(txt)) status = 'upcoming';
        else if (/待做|去考试|进入考试|继续考试/.test(txt)) status = 'ready';
        else if (scoreMatch) status = 'completed';
        const titleEl = el.querySelector('.overHidden2, .tit, h3, a, p, span');
        const title = clean(titleEl?.textContent || txt.slice(0, 40)).slice(0, 60);
        records.push({
            title,
            status,
            condition: condMatch ? condMatch[1] : '',
            deadline: remainMatch ? remainMatch[1] : '',
            scoreText: scoreMatch ? scoreMatch[1] : '',
        });
        if (records.length >= 3) break;
    }

    if (records.length > 0) return { found: true, exams: records };
    if (/暂无考试|还没有考试|没有考试|No exam/i.test(bodyText)) {
        return { found: true, exams: [] };
    }
    return null;
})()`;

const COURSE_EXAMS_DETAIL_EXPR = `(() => {
    const clean = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
    const visible = (el) => Boolean(el && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden');
    const bodyText = clean(document.body?.innerText || '');
    if (!bodyText || bodyText.length < 4) return null;

    const examItems = Array.from(document.querySelectorAll('.bottomList li, .examList li, .ulDiv li, .content_list li, .exam_item, tr')).filter((el) => {
        if (!visible(el)) return false;
        const t = clean(el.innerText);
        return t.length >= 6 && t.length <= 600 && /(待做|已完成|已过期|未开始|剩余|任务点可参加考试|分数|去考试|进入考试|继续考试|考试|Exam)/i.test(t);
    });

    const records = [];
    const seen = new Set();
    for (const el of examItems) {
        const txt = clean(el.innerText);
        if (seen.has(txt)) continue;
        seen.add(txt);
        const condMatch = txt.match(/(完成\\s*\\d+(?:\\.\\d+)?%\\s*任务点可参加考试|需完成[^\\s。；;]{2,24}参加考试)/);
        const remainMatch = txt.match(/(剩余\\s*\\d+\\s*(?:天|小时|分钟)[^\\s。；;]*|截止时间\\s*[:：]?\\s*[\\d\\-/: ]{8,20})/);
        const scoreMatch = txt.match(/(?:成绩|得分|分数)\\s*[:：]?\\s*(\\d+(?:\\.\\d+)?\\s*分)(?!钟)/)
            || (!/(?:满分|总分)\\s*[:：]?\\s*\\d+(?:\\.\\d+)?\\s*分/.test(txt)
                ? txt.match(/(?:^|[\\s，,；;（(])(\\d+(?:\\.\\d+)?\\s*分)(?!钟)/)
                : null);
        let status = 'ready';
        if (/已完成|已提交|已批阅/.test(txt)) status = 'completed';
        else if (condMatch) status = 'locked';
        else if (/已过期|已结束|已截止/.test(txt)) status = 'expired';
        else if (/未开始|未开放/.test(txt)) status = 'upcoming';
        else if (/待做|去考试|进入考试|继续考试/.test(txt)) status = 'ready';
        else if (scoreMatch) status = 'completed';

        let title = '';
        for (const sel of ['.overHidden2', '.tit', 'h3', 'a', 'p', 'span']) {
            const node = el.querySelector(sel);
            const cand = clean(node?.textContent || '');
            if (cand && cand.length >= 2 && !/^(?:待做|已完成|已提交|未开始|已过期|去考试|进入考试)$/.test(cand)) {
                title = cand.slice(0, 80);
                break;
            }
        }
        if (!title) title = clean(txt.slice(0, 48)).slice(0, 80);

        let examUrl = '';
        const linkCandidates = [el, ...Array.from(el.querySelectorAll('a[href], [data], [data-url], [onclick]'))];
        for (const node of linkCandidates) {
            const raw = (node.getAttribute?.('data-url') || node.getAttribute?.('href') || node.getAttribute?.('data') || '').trim();
            if (raw && !/^(?:javascript:|#)/i.test(raw) && (/^(?:https?:\\/\\/|\\/)/i.test(raw) || raw.includes('/') || raw.includes('?'))) {
                try {
                    const abs = new URL(raw, location.href).href;
                    if (/chaoxing\\.com/i.test(abs)) {
                        examUrl = abs;
                        break;
                    }
                } catch { /* ignore */ }
            }
            const oc = String(node.getAttribute?.('onclick') || '');
            const urlInOc = oc.match(/['"](https?:\\/\\/[^'"]*chaoxing\\.com[^'"]*|\\/[^'"]*exam[^'"]*)['"]/i)?.[1] || '';
            if (urlInOc) {
                try {
                    examUrl = new URL(urlInOc, location.href).href;
                    break;
                } catch { /* ignore */ }
            }
        }

        records.push({
            title,
            status,
            condition: condMatch ? condMatch[1] : '',
            deadline: remainMatch ? remainMatch[1] : '',
            scoreText: scoreMatch ? scoreMatch[1] : '',
            examUrl,
        });
        if (records.length >= 25) break;
    }

    if (records.length > 0) return { found: true, exams: records };
    if (/暂无考试|还没有考试|没有考试|No exam/i.test(bodyText)) {
        return { found: true, exams: [] };
    }
    return null;
})()`;

/**
 * 读取指定课程下的考试列表（严格只读，绝不点击进入考场）
 */
export async function fetchCourseExams(browser, courseUrl) {
    if (!courseUrl || !/^https?:\/\//i.test(courseUrl)) {
        throw new Error('缺少有效的学习通课程链接');
    }
    await browser.navigate(courseUrl, 25000);
    const landed = await browser.getCurrentUrl().catch(() => courseUrl);
    if (/passport2\.chaoxing\.com\/login/i.test(landed)) {
        throw new Error('学习通登录态已失效，请先重新扫码登录');
    }
    const courseTitle = String(
        await browser.pageCdp?.evaluate('document.title || ""', { timeoutMs: 4000 }).catch(() => '') || '',
    ).replace(/\s*[-_|].*$/, '').trim();

    const clickedExamTab = await browser.evaluateAllFrames(`(() => {
        const navs = Array.from(document.querySelectorAll('a, li, span, div')).filter((el) => {
            if (!el.getClientRects().length) return false;
            const txt = (el.textContent || '').replace(/\\s+/g, '');
            return txt === '考试';
        });
        const target = navs.find((el) => el.tagName === 'A' && el.closest('.nav-content, .left, nav, ul, .menu, .course_nav'))
            || navs.find((el) => el.closest('.nav-content, .left, nav, ul, .menu, .course_nav'))
            || navs[0];
        if (target) { (target.querySelector?.('a') || target).click(); return true; }
        return false;
    })()`, { timeoutMs: 4000 }).catch(() => []);

    if (!clickedExamTab.some((r) => r.value === true)) {
        return { courseUrl, courseTitle, exams: [] };
    }

    for (let attempt = 0; attempt < 6; attempt++) {
        await sleepDelay(700);
        const examFrames = await browser.evaluateAllFrames(COURSE_EXAMS_DETAIL_EXPR, { timeoutMs: 5000 }).catch(() => []);
        const hit = examFrames.map((f) => f.value).find((v) => v && v.found);
        if (hit) {
            return {
                courseUrl,
                courseTitle,
                exams: Array.isArray(hit.exams) ? hit.exams : [],
            };
        }
    }
    return { courseUrl, courseTitle, exams: [] };
}

/**
 * 单浏览器串行只读体检：扫描指定用户的课程任务点进度及考试解锁/截止倒计时（严禁进入考场或触发任何作答）。
 */
export async function scanUserCoursesOverview(config, options = {}) {
    const dataDir = options.dataDir || '';
    const maxCourses = Number.isInteger(options.maxCourses) ? options.maxCourses : 8;
    const onProgress = typeof options.onProgress === 'function' ? options.onProgress : () => {};
    const saved = loadSavedCookies(dataDir);
    if (!hasChaoxingAuthCookies(saved)) {
        throw new Error('该账号尚未扫码登录学习通');
    }

    const browser = new ManagedBrowser({
        browserPath: config.browserPath,
        cookies: saved,
        headless: true,
        startUrl: 'about:blank',
    });

    try {
        await browser.launch();
        await browser.navigate(MOOC2_COURSES_URL, 15000);
        await sleepDelay(1200);

        const curUrl = await browser.getCurrentUrl();
        if (/passport2\.chaoxing\.com\/login/i.test(curUrl)) {
            throw new Error('学习通登录态已过期，请先重新扫码登录');
        }

        const freshCookies = await browser.getAllCookies().catch(() => []);
        if (hasChaoxingAuthCookies(freshCookies)) {
            saveCookies(freshCookies, dataDir);
        }

        const collectCourses = async () => {
            const frameResults = await browser.evaluateAllFrames(COURSE_EXTRACT_EXPR).catch(() => []);
            const merged = [];
            const seen = new Set();
            for (const fr of frameResults) {
                if (!Array.isArray(fr.value)) continue;
                for (const item of fr.value) {
                    if (!item?.url || seen.has(item.url)) continue;
                    seen.add(item.url);
                    merged.push(item);
                }
            }
            return merged;
        };

        let allCourses = await collectCourses();
        if (allCourses.length === 0) {
            await browser.navigate(HOME_URL, 15000);
            await sleepDelay(2000);
            allCourses = await collectCourses();
        }

        const targets = maxCourses > 0 ? allCourses.slice(0, maxCourses) : allCourses;
        const scanned = [];

        for (let i = 0; i < targets.length; i++) {
            const c = targets[i];
            onProgress({ current: i + 1, total: targets.length, courseName: c.name });
            const entry = {
                name: c.name,
                teacher: c.teacher || '',
                url: c.url,
                tasksCompleted: 0,
                tasksTotal: 0,
                completedUnits: 0,
                totalUnits: 0,
                percent: 0,
                remainingUnits: 0,
                examStatus: 'none', // 'none' | 'locked' | 'ready' | 'completed' | 'expired' | 'upcoming'
                examCondition: '',
                examDeadline: '',
                examTitle: '',
                error: '',
            };

            try {
                await browser.navigate(c.url, 15000);
                await sleepDelay(1200);
                const landed = await browser.getCurrentUrl().catch(() => '');
                if (/passport2\.chaoxing\.com\/login/i.test(landed)) {
                    entry.error = '跳转登录页';
                    scanned.push(entry);
                    continue;
                }

                // 1. 确保处于“章节”视图读取官方任务点进度
                await browser.evaluateAllFrames(`(() => {
                    const tabs = Array.from(document.querySelectorAll('a, li, span, div'));
                    const chTab = tabs.find((el) => (el.textContent || '').replace(/\\s+/g, '') === '章节' && el.getClientRects().length > 0);
                    if (chTab && !document.querySelector('iframe#frame_content-zj, .chapter_item, a[href*="studentstudy"]')) {
                        chTab.click();
                    }
                })()`).catch(() => {});

                let bestProg = null;
                for (let attempt = 0; attempt < 8; attempt++) {
                    const progFrames = await browser.evaluateAllFrames(`(() => {
                        const clean = (s) => String(s || '').replace(/\\s+/g, ' ').trim();
                        let tasksCompleted = 0;
                        let tasksTotal = 0;
                        for (const el of document.querySelectorAll('.chapter_head, .catalog_top, [class*="progress"], [class*="jindu"]')) {
                            const m = clean(el.innerText).match(/(?:已完成任务点|任务点完成|已完成|Tasks\\s+Completed)\\s*[:：]?\\s*(\\d+)\\s*\\/\\s*(\\d+)/i);
                            if (m) {
                                tasksCompleted = Number(m[1]) || 0;
                                tasksTotal = Number(m[2]) || 0;
                                break;
                            }
                        }
                        const items = Array.from(document.querySelectorAll('.chapter_item'));
                        let totalUnits = 0;
                        let completedUnits = 0;
                        for (const item of items) {
                            const hasClick = Boolean((item.getAttribute('onclick') || '').trim() || item.querySelector('a[href*="studentstudy"]'));
                            const isLocked = Boolean(item.querySelector('.catalog_points_sa'));
                            if (!hasClick && !isLocked) continue;
                            totalUnits++;
                            const jobInput = item.querySelector('input.knowledgeJobCount');
                            const unfEl = item.querySelector('.catalog_points_yi, .orangeNew, .catalog_task .orange');
                            const unf = jobInput && jobInput.value !== ''
                                ? Number(jobInput.value) || 0
                                : Number(clean(unfEl?.textContent).match(/\\d+/)?.[0] || 0);
                            const isDone = !isLocked && unf === 0 && (Boolean(item.querySelector('.icon_yiwanc, .icon_Completed, .catalog_jindu .green')) || /已完成/.test(clean(item.querySelector('.catalog_task')?.textContent)));
                            if (isDone) completedUnits++;
                        }
                        if (!tasksTotal && !totalUnits) return null;
                        return { tasksCompleted, tasksTotal, completedUnits, totalUnits };
                    })()`).catch(() => []);
                    bestProg = progFrames
                        .map((f) => f.value)
                        .filter(Boolean)
                        .sort((a, b) => (b.tasksTotal + b.totalUnits) - (a.tasksTotal + a.totalUnits))[0] || null;
                    if (bestProg && (bestProg.tasksTotal > 0 || bestProg.totalUnits > 0)) break;
                    await sleepDelay(700);
                }

                if (bestProg) {
                    entry.tasksCompleted = bestProg.tasksCompleted || 0;
                    entry.tasksTotal = bestProg.tasksTotal || 0;
                    entry.completedUnits = bestProg.completedUnits || 0;
                    entry.totalUnits = bestProg.totalUnits || 0;
                    entry.remainingUnits = Math.max(0, entry.totalUnits - entry.completedUnits);
                    entry.percent = entry.tasksTotal > 0
                        ? Math.min(100, Math.round((entry.tasksCompleted / entry.tasksTotal) * 100))
                        : (entry.totalUnits > 0 ? Math.min(100, Math.round((entry.completedUnits / entry.totalUnits) * 100)) : 0);
                }

                // 2. 只读点击左侧“考试”列表页签读取解锁条件与截止倒计时（绝不进入考场！）
                const clickedExamTab = await browser.evaluateAllFrames(`(() => {
                    const navs = Array.from(document.querySelectorAll('a, li, span, div')).filter((el) => {
                        if (!el.getClientRects().length) return false;
                        const txt = (el.textContent || '').replace(/\\s+/g, '');
                        return txt === '考试';
                    });
                    const target = navs.find((el) => el.closest('.nav-content, .left, nav, ul, .menu, .course_nav')) || navs[0];
                    if (target) { target.click(); return true; }
                    return false;
                })()`).catch(() => []);

                if (clickedExamTab.some((r) => r.value === true)) {
                    for (let attempt = 0; attempt < 5; attempt++) {
                        await sleepDelay(700);
                        const examFrames = await browser.evaluateAllFrames(EXAM_STATUS_READONLY_EXPR).catch(() => []);
                        const hit = examFrames.map((f) => f.value).find((v) => v && v.found);
                        if (hit) {
                            const examsList = Array.isArray(hit.exams) ? hit.exams : [];
                            const primary = examsList.find((e) => e.status === 'ready')
                                || examsList.find((e) => e.status === 'locked')
                                || examsList.find((e) => e.status === 'upcoming')
                                || examsList[0];
                            if (primary) {
                                entry.examStatus = primary.status || 'ready';
                                entry.examTitle = primary.title || '';
                                entry.examCondition = primary.condition || '';
                                entry.examDeadline = primary.deadline || '';
                                if (entry.examStatus === 'locked' && entry.examCondition) {
                                    const reqMatch = entry.examCondition.match(/(\d+(?:\.\d+)?)%/);
                                    if (reqMatch && entry.percent >= Number(reqMatch[1]) && (entry.tasksTotal > 0 || entry.totalUnits > 0)) {
                                        entry.examStatus = 'ready';
                                    }
                                }
                            } else {
                                entry.examStatus = 'none';
                            }
                            break;
                        }
                    }
                }
            } catch (err) {
                entry.error = String(err?.message || err).slice(0, 80);
            }

            scanned.push(entry);
        }

        return {
            scannedAt: new Date().toISOString(),
            totalCourses: allCourses.length,
            scannedCount: scanned.length,
            courses: scanned,
        };
    } finally {
        await browser.close();
    }
}
