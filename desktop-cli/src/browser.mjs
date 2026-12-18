import { spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const activeBrowsers = new Set();
let exitHooksInstalled = false;

function installExitHooks() {
    if (exitHooksInstalled) return;
    exitHooksInstalled = true;
    const cleanupAll = () => {
        for (const browser of Array.from(activeBrowsers)) {
            browser.forceKillSync();
        }
    };
    process.on('exit', cleanupAll);
}

export function findBrowserExecutable(customPath = '') {
    if (customPath && existsSync(customPath)) {
        return customPath;
    }

    let candidates = [];
    if (process.platform === 'win32') {
        const localAppData = process.env.LOCALAPPDATA || '';
        candidates = [
            'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
            'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
            localAppData ? join(localAppData, 'Microsoft', 'Edge', 'Application', 'msedge.exe') : '',
            'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
            'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
            localAppData ? join(localAppData, 'Google', 'Chrome', 'Application', 'chrome.exe') : '',
        ].filter(Boolean);
    } else if (process.platform === 'darwin') {
        candidates = [
            '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
            '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
            '/Applications/Chromium.app/Contents/MacOS/Chromium',
        ];
    } else {
        candidates = [
            '/usr/bin/google-chrome-stable',
            '/usr/bin/google-chrome',
            '/usr/bin/microsoft-edge-stable',
            '/usr/bin/microsoft-edge',
            '/usr/bin/chromium',
            '/usr/bin/chromium-browser',
            '/snap/bin/chromium',
        ];
    }

    for (const candidate of candidates) {
        if (existsSync(candidate)) {
            return candidate;
        }
    }

    if (process.platform !== 'win32') {
        for (const bin of ['google-chrome-stable', 'google-chrome', 'microsoft-edge-stable', 'microsoft-edge', 'chromium', 'chromium-browser']) {
            const res = spawnSync('which', [bin], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
            const found = (res.stdout || '').trim().split(/\r?\n/)[0];
            if (found && existsSync(found)) return found;
        }
    }
    return '';
}

export function browserDisplayName(exePath) {
    const lower = String(exePath || '').toLowerCase();
    if (lower.includes('msedge') || lower.includes('microsoft-edge') || lower.includes('microsoft edge')) return 'Microsoft Edge';
    if (lower.includes('chromium')) return 'Chromium';
    if (lower.includes('chrome')) return 'Google Chrome';
    return exePath || '未知浏览器';
}

function sleepMs(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

export class CdpClient {
    constructor(wsUrl) {
        this.wsUrl = wsUrl;
        this.ws = null;
        this.nextId = 1;
        this.pending = new Map();
        this.listeners = new Map();
        this.closed = false;
    }

    async connect(timeoutMs = 10000) {
        return new Promise((resolve, reject) => {
            let settled = false;
            let ws = null;
            const timer = setTimeout(() => {
                if (settled) return;
                settled = true;
                this.closed = true;
                if (ws) {
                    try { ws.close(); } catch { /* ignore */ }
                }
                reject(new Error(`连接 CDP 超时（${this.wsUrl}）`));
            }, timeoutMs);

            try {
                ws = new WebSocket(this.wsUrl);
            } catch (err) {
                settled = true;
                clearTimeout(timer);
                this.closed = true;
                reject(err);
                return;
            }
            this.ws = ws;

            ws.onopen = () => {
                if (settled || this.closed) {
                    try { ws.close(); } catch { /* ignore */ }
                    if (!settled) {
                        settled = true;
                        clearTimeout(timer);
                        reject(new Error('CDP 连接已关闭'));
                    }
                    return;
                }
                settled = true;
                clearTimeout(timer);
                this.closed = false;
                resolve(this);
            };

            ws.onerror = (event) => {
                if (settled) return;
                settled = true;
                clearTimeout(timer);
                this.closed = true;
                reject(new Error(`CDP WebSocket 错误：${event?.message || '连接失败'}`));
            };

            ws.onclose = () => {
                this.closed = true;
                if (!settled) {
                    settled = true;
                    clearTimeout(timer);
                    reject(new Error('CDP 连接已关闭'));
                }
                for (const [, entry] of this.pending) {
                    clearTimeout(entry.timer);
                    entry.reject(new Error('CDP 连接已关闭'));
                }
                this.pending.clear();
                this._emit('__close', {});
            };

            ws.onmessage = (event) => {
                let msg;
                try {
                    msg = JSON.parse(typeof event.data === 'string' ? event.data : String(event.data));
                } catch {
                    return;
                }
                if (typeof msg.id === 'number') {
                    const entry = this.pending.get(msg.id);
                    if (!entry) return;
                    this.pending.delete(msg.id);
                    clearTimeout(entry.timer);
                    if (msg.error) {
                        entry.reject(new Error(`CDP ${entry.method} 失败：${msg.error.message || JSON.stringify(msg.error)}`));
                    } else {
                        entry.resolve(msg.result || {});
                    }
                    return;
                }
                if (msg.method) {
                    this._emit(msg.method, msg.params || {});
                }
            };
        });
    }

    on(eventName, handler) {
        if (!this.listeners.has(eventName)) {
            this.listeners.set(eventName, new Set());
        }
        this.listeners.get(eventName).add(handler);
        return () => this.off(eventName, handler);
    }

    off(eventName, handler) {
        const set = this.listeners.get(eventName);
        if (set) set.delete(handler);
    }

    _emit(eventName, params) {
        const set = this.listeners.get(eventName);
        if (!set) return;
        for (const handler of Array.from(set)) {
            try {
                handler(params);
            } catch {
                // ignore listener errors
            }
        }
    }

    send(method, params = {}, timeoutMs = 30000) {
        if (this.closed || !this.ws || this.ws.readyState !== WebSocket.OPEN) {
            return Promise.reject(new Error(`CDP 未连接，无法调用 ${method}`));
        }
        const id = this.nextId++;
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                this.pending.delete(id);
                reject(new Error(`CDP 调用 ${method} 超时（${timeoutMs}ms）`));
            }, timeoutMs);

            this.pending.set(id, { resolve, reject, timer, method });
            try {
                this.ws.send(JSON.stringify({ id, method, params }));
            } catch (err) {
                clearTimeout(timer);
                this.pending.delete(id);
                reject(err);
            }
        });
    }

    async evaluate(expression, options = {}) {
        const params = {
            expression,
            returnByValue: options.returnByValue !== false,
            awaitPromise: Boolean(options.awaitPromise),
            userGesture: Boolean(options.userGesture),
        };
        if (typeof options.contextId === 'number') {
            params.contextId = options.contextId;
        }
        const result = await this.send('Runtime.evaluate', params, options.timeoutMs || 30000);

        if (result?.exceptionDetails) {
            const desc = result.exceptionDetails.exception?.description ||
                result.exceptionDetails.text || '页面执行异常';
            throw new Error(desc);
        }
        return result?.result?.value;
    }

    async close() {
        this.closed = true;
        for (const [, entry] of this.pending) {
            clearTimeout(entry.timer);
            entry.reject(new Error('CDP 连接已关闭'));
        }
        this.pending.clear();
        this.listeners.clear();
        if (this.ws && (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)) {
            try {
                this.ws.close();
            } catch {
                // ignore
            }
        }
    }
}

export class ManagedBrowser {
    constructor(options = {}) {
        this.executablePath = findBrowserExecutable(options.browserPath);
        this.ephemeralProfile = !options.profileDir;
        this.profileDir = options.profileDir || mkdtempSync(join(tmpdir(), 'xxt-edge-'));
        this.initialCookies = Array.isArray(options.cookies) ? options.cookies : [];
        this.headless = options.headless !== false;
        this.appMode = options.appMode !== false;
        this.startUrl = options.startUrl || 'about:blank';
        this.windowSize = options.windowSize || (this.headless ? '1280,1080' : (this.appMode ? '1020,760' : '1280,900'));
        this.child = null;
        this.debugPort = 0;
        this.browserWsUrl = '';
        this.browserCdp = null;
        this.pageCdp = null;
        this.currentTargetId = '';
        this.decoyTargetId = '';
        this.inLowCpuBgMode = false;
        this.executionContexts = new Map();
        this.exited = false;
        this._exitPromise = null;
        this._exitListeners = new Set();
    }

    onExit(handler) {
        this._exitListeners.add(handler);
        return () => this._exitListeners.delete(handler);
    }

    async launch(timeoutMs = 20000) {
        if (!this.executablePath) {
            if (this.ephemeralProfile && this.profileDir) {
                try { rmSync(this.profileDir, { recursive: true, force: true }); } catch { /* ignore */ }
            }
            throw new Error('未在本机找到 Microsoft Edge 或 Google Chrome，请在设置中指定浏览器路径');
        }
        installExitHooks();

        const args = [
            '--lang=zh-CN',
            '--remote-debugging-port=0',
            `--user-data-dir=${this.profileDir}`,
            '--no-first-run',
            '--no-default-browser-check',
            '--disable-popup-blocking',
            '--disable-background-mode',
            '--disable-extensions',
            '--disable-sync',
            '--no-service-autorun',
            `--window-size=${this.windowSize}`,
        ];

        if (process.platform === 'win32') {
            args.unshift('--edge-skip-compat-layer-relaunch', '--do-not-de-elevate');
        }

        const disabledFeatures = [];
        if (process.platform === 'linux') {
            args.push('--disable-dev-shm-usage');
            if (this.headless) {
                args.push(
                    '--disable-gpu',
                    '--disable-gpu-compositing',
                    '--disable-software-rasterizer',
                    '--renderer-process-limit=2',
                    '--js-flags=--max-old-space-size=256',
                    '--disk-cache-size=10485760',
                    '--media-cache-size=10485760',
                    '--aggressive-cache-discard',
                    '--disable-gpu-shader-disk-cache',
                    '--disable-component-update',
                    '--disable-domain-reliability',
                );
            }
            disabledFeatures.push('TranslateUI', 'MediaRouter', 'OptimizationHints');
            if (typeof process.getuid === 'function' && process.getuid() === 0) {
                args.push('--no-sandbox', '--disable-setuid-sandbox');
            }
        }

        if (this.headless) {
            args.push(
                '--headless=new',
                '--mute-audio',
                '--autoplay-policy=no-user-gesture-required',
                '--disable-background-timer-throttling',
            );
            if (disabledFeatures.length) {
                args.push(`--disable-features=${disabledFeatures.join(',')}`);
            }
            args.push(this.startUrl);
        } else {
            if (disabledFeatures.length) {
                args.push(`--disable-features=${disabledFeatures.join(',')}`);
            }
            args.push(this.appMode ? `--app=${this.startUrl}` : this.startUrl);
        }

        this.child = spawn(this.executablePath, args, {
            stdio: ['ignore', 'ignore', 'pipe'],
            windowsHide: this.headless,
            detached: process.platform !== 'win32',
        });
        activeBrowsers.add(this);

        let launching = true;
        let exitNotified = false;
        const notifyBrowserExit = (code, signal) => {
            if (exitNotified) return;
            exitNotified = true;
            this.exited = true;
            activeBrowsers.delete(this);
            for (const fn of Array.from(this._exitListeners)) {
                try { fn({ code, signal }); } catch { /* ignore */ }
            }
        };

        this._exitPromise = new Promise((resolve) => {
            let resolved = false;
            const done = (payload) => {
                if (resolved) return;
                resolved = true;
                resolve(payload);
            };
            this.child.once('exit', (code, signal) => {
                if (!(launching && code === 0)) {
                    notifyBrowserExit(code, signal);
                }
                done({ code, signal });
            });
            this.child.once('error', () => {
                notifyBrowserExit(-1, 'SPAWN_ERROR');
                done({ code: -1, signal: 'SPAWN_ERROR' });
            });
        });

        let stderrBuf = '';
        let launcherExitedZero = false;
        const wsPromise = new Promise((resolve, reject) => {
            let settled = false;
            let exitGraceTimer = null;

            const onStderr = (chunk) => {
                if (settled) return;
                stderrBuf += chunk.toString('utf8');
                if (stderrBuf.length > 32768) {
                    stderrBuf = stderrBuf.slice(-16384);
                }
                const match = stderrBuf.match(/DevTools listening on (ws:\/\/[^\r\n]+)/);
                if (match) {
                    finishOk(match[1].trim());
                }
            };

            const cleanupTimers = () => {
                clearInterval(pollTimer);
                clearTimeout(timer);
                if (exitGraceTimer) {
                    clearTimeout(exitGraceTimer);
                    exitGraceTimer = null;
                }
                if (this.child?.stderr) {
                    this.child.stderr.off('data', onStderr);
                    this.child.stderr.resume();
                }
                stderrBuf = '';
            };

            const finishOk = (wsUrl) => {
                if (settled) return;
                settled = true;
                cleanupTimers();
                resolve(wsUrl);
            };

            const finishErr = (err) => {
                if (settled) return;
                settled = true;
                cleanupTimers();
                reject(err);
            };

            const timer = setTimeout(() => {
                finishErr(new Error(`启动浏览器调试端口超时（${timeoutMs}ms）。请确认没有其他程序占用配置目录。`));
            }, timeoutMs);

            const pollTimer = setInterval(() => {
                const portFile = join(this.profileDir, 'DevToolsActivePort');
                if (!existsSync(portFile)) return;
                try {
                    const lines = readFileSync(portFile, 'utf8').trim().split(/\r?\n/);
                    const port = Number(lines[0]);
                    const pathPart = lines[1] || '/devtools/browser';
                    if (Number.isInteger(port) && port > 0) {
                        finishOk(`ws://127.0.0.1:${port}${pathPart}`);
                    }
                } catch {
                    // keep polling
                }
            }, 250);

            this.child.stderr.on('data', onStderr);

            this.child.once('error', (err) => {
                finishErr(new Error(`启动浏览器失败：${err.message}`));
            });

            this.child.once('exit', (code) => {
                if (settled) return;
                if (code === 0) {
                    launcherExitedZero = true;
                    // 某些环境下浏览器首进程会派生子进程再以 0 退出，给予宽限期等待 DevToolsActivePort
                    exitGraceTimer = setTimeout(() => {
                        finishErr(new Error(`浏览器提前退出（code=${code}）${stderrBuf ? `：${stderrBuf.slice(-300)}` : ''}`));
                    }, 4000);
                    return;
                }
                finishErr(new Error(`浏览器提前退出（code=${code}）${stderrBuf ? `：${stderrBuf.slice(-300)}` : ''}`));
            });
        });

        try {
            this.browserWsUrl = await wsPromise;
            launching = false;
            this.debugPort = Number(new URL(this.browserWsUrl).port);

            this.browserCdp = new CdpClient(this.browserWsUrl);
            await this.browserCdp.connect();
            if (launcherExitedZero) {
                // 首进程已以 0 退出并交由派生子进程接管：清除已死亡的旧 PID 避免误杀复用 PID，改由 browserCdp 关闭信号追踪退出
                this.child = null;
                this._exitPromise = new Promise((resolve) => {
                    this.browserCdp.on('__close', () => {
                        notifyBrowserExit(0, 'CDP_CLOSE');
                        resolve({ code: 0, signal: 'CDP_CLOSE' });
                    });
                });
            }

            await this.attachPrimaryPage();
            if (this.initialCookies.length > 0) {
                await this.setCookies(this.initialCookies);
            }
            return this;
        } catch (err) {
            launching = false;
            if (launcherExitedZero) notifyBrowserExit(0, null);
            await this.close().catch(() => {});
            throw err;
        }
    }

    async setCookies(cookies) {
        if (!this.pageCdp || this.pageCdp.closed || !Array.isArray(cookies) || !cookies.length) return;
        const normalized = cookies
            .filter((c) => c && c.name && c.domain)
            .map((c) => {
                const item = {
                    name: String(c.name),
                    value: String(c.value ?? ''),
                    domain: String(c.domain),
                    path: String(c.path || '/'),
                    secure: Boolean(c.secure),
                    httpOnly: Boolean(c.httpOnly),
                };
                if (typeof c.expires === 'number' && c.expires > 0) {
                    item.expires = c.expires;
                }
                if (c.sameSite === 'Strict' || c.sameSite === 'Lax') {
                    item.sameSite = c.sameSite;
                } else if (c.sameSite === 'None' && item.secure) {
                    item.sameSite = 'None';
                }
                return item;
            });
        if (!normalized.length) return;
        try {
            await this.pageCdp.send('Network.setCookies', { cookies: normalized });
        } catch {
            // 批量注入如遇个别异常 Cookie 拒绝，降级为逐条写入避免阻断启动
            for (const item of normalized) {
                await this.pageCdp.send('Network.setCookie', item).catch(() => {});
            }
        }
    }

    async listTargets() {
        const res = await fetch(`http://127.0.0.1:${this.debugPort}/json/list`, {
            signal: AbortSignal.timeout(5000),
        });
        const list = await res.json();
        return Array.isArray(list) ? list : [];
    }

    async listPages() {
        const list = await this.listTargets();
        return list.filter((item) => item.type === 'page');
    }

    async attachPrimaryPage(preferPredicate = null) {
        let pages = [];
        for (let i = 0; i < 20; i++) {
            pages = await this.listPages();
            if (pages.length > 0) break;
            await sleepMs(200);
        }
        if (!pages.length) {
            throw new Error('未找到可用的浏览器页面目标');
        }
        const candidates = this.decoyTargetId
            ? pages.filter((p) => p.id !== this.decoyTargetId)
            : pages;
        const pool = candidates.length > 0 ? candidates : pages;
        const target = (preferPredicate ? pool.find(preferPredicate) : null) || pool[0];
        return this.attachToTarget(target);
    }

    async attachToTarget(target) {
        if (!target?.webSocketDebuggerUrl) {
            throw new Error('目标页面缺少 WebSocket 调试地址');
        }
        if (this.pageCdp && this.currentTargetId === target.id && !this.pageCdp.closed) {
            return this.pageCdp;
        }
        if (this.pageCdp) {
            await this.pageCdp.close();
            this.pageCdp = null;
        }
        const client = new CdpClient(target.webSocketDebuggerUrl);
        try {
            await client.connect();
            this.executionContexts.clear();
            client.on('Runtime.executionContextCreated', ({ context }) => {
                if (context && typeof context.id === 'number') {
                    this.executionContexts.set(context.id, context);
                }
            });
            client.on('Runtime.executionContextDestroyed', ({ executionContextId }) => {
                this.executionContexts.delete(executionContextId);
            });
            client.on('Runtime.executionContextsCleared', () => {
                this.executionContexts.clear();
            });
            await client.send('Page.enable');
            await client.send('Runtime.enable');
            await client.send('Network.enable');
            await client.send('Network.setExtraHTTPHeaders', {
                headers: { 'Accept-Language': 'zh-CN,zh;q=0.9' },
            }).catch(() => {});
            this.pageCdp = client;
            this.currentTargetId = target.id;
            this.inLowCpuBgMode = false;
            return client;
        } catch (err) {
            await client.close().catch(() => {});
            throw err;
        }
    }

    async evaluateAllFrames(expression, options = {}) {
        const results = [];
        const seenUrls = new Set();

        // 1. 当前页面 target 内所有默认执行上下文（主帧 + 同进程子 iframe）
        if (this.pageCdp && !this.pageCdp.closed) {
            const contexts = Array.from(this.executionContexts.values())
                .filter((ctx) => ctx.auxData?.isDefault !== false);

            const frameEvalOpts = { timeoutMs: options.timeoutMs || 5000, ...options };
            if (contexts.length === 0) {
                try {
                    const url = String(await this.pageCdp.evaluate('location.href', { timeoutMs: 3000 }).catch(() => ''));
                    const value = await this.pageCdp.evaluate(expression, frameEvalOpts);
                    results.push({ frameId: 'main', contextId: null, targetId: this.currentTargetId, url, value });
                    if (url) seenUrls.add(url);
                } catch {
                    // ignore frame evaluation error
                }
            } else {
                for (const ctx of contexts) {
                    try {
                        const url = String(
                            await this.pageCdp.evaluate('location.href', { contextId: ctx.id, timeoutMs: 3000 }).catch(() => ctx.origin || ''),
                        );
                        const value = await this.pageCdp.evaluate(expression, { ...frameEvalOpts, contextId: ctx.id });
                        results.push({
                            frameId: ctx.auxData?.frameId || '',
                            contextId: ctx.id,
                            targetId: this.currentTargetId,
                            url,
                            value,
                        });
                        if (url) seenUrls.add(url);
                    } catch {
                        // frame may be navigating or detached
                    }
                }
            }
        }

        // 2. 跨站 OOPIF 子帧目标（如 i.chaoxing.com 嵌套 mooc2-ans.chaoxing.com）
        const targets = await this.listTargets().catch(() => []);
        const iframeTargets = targets.filter((t) =>
            t.type === 'iframe' && t.webSocketDebuggerUrl && (!t.url || !seenUrls.has(t.url)),
        );
        for (const target of iframeTargets) {
            const tempClient = new CdpClient(target.webSocketDebuggerUrl);
            try {
                await tempClient.connect(5000);
                await tempClient.send('Runtime.enable', {}, 5000);
                const url = String(await tempClient.evaluate('location.href', { timeoutMs: 3000 }).catch(() => target.url || ''));
                const value = await tempClient.evaluate(expression, { timeoutMs: options.timeoutMs || 5000, ...options });
                results.push({
                    frameId: target.id,
                    contextId: null,
                    targetId: target.id,
                    wsUrl: target.webSocketDebuggerUrl,
                    url,
                    value,
                });
            } catch {
                // ignore detached or inaccessible iframe target
            } finally {
                await tempClient.close();
            }
        }

        return results;
    }

    async evaluateInFrameTarget(frameRef, expression, options = {}) {
        if (!frameRef) {
            return this.pageCdp.evaluate(expression, options);
        }
        if (frameRef.wsUrl) {
            const tempClient = new CdpClient(frameRef.wsUrl);
            try {
                await tempClient.connect(5000);
                await tempClient.send('Runtime.enable', {}, 5000);
                return await tempClient.evaluate(expression, options);
            } finally {
                await tempClient.close();
            }
        }
        if (typeof frameRef.contextId === 'number' && this.pageCdp && !this.pageCdp.closed) {
            return this.pageCdp.evaluate(expression, { ...options, contextId: frameRef.contextId });
        }
        return this.pageCdp.evaluate(expression, options);
    }

    async navigate(url, waitMs = 15000) {
        if (!this.pageCdp || this.pageCdp.closed) {
            await this.attachPrimaryPage();
        }
        let loadResolve;
        let domGraceTimer = null;
        let waitTimer = null;
        const loadPromise = new Promise((resolve) => { loadResolve = resolve; });
        const offLoad = this.pageCdp.on('Page.loadEventFired', () => loadResolve(true));
        const offDom = this.pageCdp.on('Page.domContentEventFired', () => {
            if (domGraceTimer) clearTimeout(domGraceTimer);
            domGraceTimer = setTimeout(() => loadResolve(true), 1800);
        });
        const offClose = this.pageCdp.on('__close', () => loadResolve(false));

        try {
            const navRes = await this.pageCdp.send('Page.navigate', { url });
            if (navRes?.errorText && navRes.errorText !== 'net::ERR_ABORTED') {
                throw new Error(`页面导航失败（${navRes.errorText}）：${url}`);
            }
            const timeoutPromise = new Promise((resolve) => {
                waitTimer = setTimeout(() => resolve(false), waitMs);
            });
            await Promise.race([loadPromise, timeoutPromise]);
        } finally {
            offLoad();
            offDom();
            offClose();
            if (domGraceTimer) clearTimeout(domGraceTimer);
            if (waitTimer) clearTimeout(waitTimer);
        }
        await sleepMs(600);
    }

    async getCurrentUrl() {
        if (!this.pageCdp || this.pageCdp.closed) return '';
        try {
            return String(await this.pageCdp.evaluate('location.href') || '');
        } catch {
            return '';
        }
    }

    async getAllCookies() {
        if (!this.pageCdp || this.pageCdp.closed) return [];
        const result = await this.pageCdp.send('Network.getAllCookies');
        return Array.isArray(result?.cookies) ? result.cookies : [];
    }

    async enterLowCpuBackgroundMode() {
        if (!this.headless || this.inLowCpuBgMode || !this.browserCdp || this.browserCdp.closed || !this.currentTargetId) {
            return false;
        }
        try {
            if (!this.decoyTargetId) {
                const res = await this.browserCdp.send('Target.createTarget', { url: 'about:blank' }, 5000);
                this.decoyTargetId = res?.targetId || '';
            }
            if (!this.decoyTargetId) return false;
            await this.browserCdp.send('Target.activateTarget', { targetId: this.decoyTargetId }, 5000);
            this.inLowCpuBgMode = true;
            return true;
        } catch {
            this.decoyTargetId = '';
            return false;
        }
    }

    async bringPrimaryTabToFront(options = {}) {
        const force = Boolean(options?.force);
        if (!this.browserCdp || this.browserCdp.closed || !this.currentTargetId) {
            this.inLowCpuBgMode = false;
            return false;
        }
        if (!this.inLowCpuBgMode && !force) return true;
        try {
            await this.browserCdp.send('Target.activateTarget', { targetId: this.currentTargetId }, 5000);
            this.inLowCpuBgMode = false;
            await sleepMs(180);
            return true;
        } catch {
            this.inLowCpuBgMode = false;
            return false;
        }
    }

    async captureScreenshot(filePath) {
        if (!this.pageCdp || this.pageCdp.closed) {
            throw new Error('浏览器未连接，无法截图');
        }
        await this.bringPrimaryTabToFront();
        const { data } = await this.pageCdp.send('Page.captureScreenshot', { format: 'png' });
        writeFileSync(filePath, Buffer.from(data, 'base64'));
        return filePath;
    }

    /**
     * 通过 CDP 向页面（含同源子 iframe）中指定的 <input type="file"> 写入本地文件，或拦截原生文件选择器完成上传
     */
    async uploadFilesToExamQuestion(files, { inputExpr, triggerClickExpr, timeoutMs = 10000 } = {}) {
        if (!this.pageCdp || this.pageCdp.closed) {
            throw new Error('浏览器未连接，无法执行自动上传');
        }
        const fileList = (Array.isArray(files) ? files : [files]).map((f) => String(f || '').trim()).filter(Boolean);
        if (!fileList.length) {
            throw new Error('缺少待上传的本地文件路径');
        }

        await this.pageCdp.send('DOM.enable', {}, 5000).catch(() => {});

        // 1. 优先直接向 DOM 中已存在的 <input type="file"> 注入文件（Chromium 原生会派发 input/change 事件，避免重复派发导致双传）
        if (inputExpr) {
            const evalRes = await this.pageCdp.send('Runtime.evaluate', {
                expression: inputExpr,
                returnByValue: false,
                awaitPromise: false,
            }, 8000).catch(() => null);
            const objectId = evalRes?.result?.objectId || '';
            if (objectId) {
                try {
                    await this.pageCdp.send('DOM.setFileInputFiles', {
                        files: fileList,
                        objectId,
                    }, 10000);
                    return { ok: true, method: 'direct-input' };
                } finally {
                    await this.pageCdp.send('Runtime.releaseObject', { objectId }).catch(() => {});
                }
            }
        }

        // 2. 回退：开启文件选择器拦截，模拟点击「添加附件 / 上传文件」触发原生 fileChooserOpened
        if (!triggerClickExpr) {
            throw new Error('当前题目未定位到可自动写入的文件输入框或上传按钮');
        }
        await this.pageCdp.send('Page.setInterceptFileChooserDialog', { enabled: true }, 5000);
        let chooserOff = null;
        let chooserTimer = null;
        let chooserSettled = false;
        const cleanupChooser = () => {
            chooserSettled = true;
            if (chooserTimer) {
                clearTimeout(chooserTimer);
                chooserTimer = null;
            }
            if (chooserOff) {
                try { chooserOff(); } catch { /* ignore */ }
                chooserOff = null;
            }
        };
        try {
            const chooserPromise = new Promise((resolve, reject) => {
                chooserOff = this.pageCdp.on('Page.fileChooserOpened', async (params) => {
                    if (chooserSettled) return;
                    cleanupChooser();
                    try {
                        if (typeof params?.backendNodeId === 'number') {
                            await this.pageCdp.send('DOM.setFileInputFiles', {
                                files: fileList,
                                backendNodeId: params.backendNodeId,
                            }, 10000);
                            resolve({ ok: true, method: 'file-chooser' });
                        } else {
                            reject(new Error('文件选择器缺少 backendNodeId'));
                        }
                    } catch (err) {
                        reject(err);
                    }
                });
                chooserTimer = setTimeout(() => {
                    if (chooserSettled) return;
                    cleanupChooser();
                    reject(new Error('点击上传按钮后未捕获到文件选择弹窗'));
                }, timeoutMs);
            });
            // 防止在点击失败提前抛出异常时产生孤立的 UnhandledPromiseRejection
            chooserPromise.catch(() => {});

            const clicked = await this.pageCdp.evaluate(triggerClickExpr, {
                userGesture: true,
                timeoutMs: 6000,
            }).catch(() => false);
            if (!clicked) {
                cleanupChooser();
                throw new Error('未能触发考场上传按钮点击');
            }
            return await chooserPromise;
        } finally {
            cleanupChooser();
            await this.pageCdp.send('Page.setInterceptFileChooserDialog', { enabled: false }, 4000).catch(() => {});
        }
    }

    /**
     * 安全离屏将 HTML 渲染为 PNG / JPEG 或 PDF Buffer（禁用脚本防不可信 HTML 执行；有头窗口模式使用独立无头临时实例防止后台页签截屏挂起且不抢考场焦点）
     */
    async renderHtmlOffscreen(html, { mode = 'png', width = 900, height = 640 } = {}) {
        const renderOnCdp = async (cdpClient, frameId) => {
            await cdpClient.send('Emulation.setScriptExecutionDisabled', { value: true }, 5000).catch(() => {});
            await cdpClient.send('Emulation.setDeviceMetricsOverride', {
                width: Math.max(320, Math.min(1800, Number(width) || 900)),
                height: Math.max(240, Math.min(2000, Number(height) || 640)),
                deviceScaleFactor: 1.5,
                mobile: false,
            }, 5000).catch(() => {});
            await cdpClient.send('Page.setDocumentContent', {
                frameId,
                html: String(html || '<html><body></body></html>'),
            }, 10000);
            await sleepMs(260);
            if (mode === 'pdf') {
                const { data } = await cdpClient.send('Page.printToPDF', {
                    printBackground: true,
                    preferCSSPageSize: false,
                    marginTop: 0.45,
                    marginBottom: 0.45,
                    marginLeft: 0.45,
                    marginRight: 0.45,
                }, 20000);
                return Buffer.from(data, 'base64');
            }
            const imgFmt = mode === 'jpeg' || mode === 'jpg' ? 'jpeg' : 'png';
            const shotParams = { format: imgFmt };
            if (imgFmt === 'jpeg') shotParams.quality = 90;
            const { data } = await cdpClient.send('Page.captureScreenshot', shotParams, 15000);
            return Buffer.from(data, 'base64');
        };

        // 有头可见浏览器中对后台不可见标签页截图会被合成器节流挂起，改用独立无 Cookie 无头临时浏览器渲染
        if (!this.headless) {
            const tempBrowser = new ManagedBrowser({
                browserPath: this.browserPath,
                cookies: [],
                headless: true,
                startUrl: 'about:blank',
            });
            try {
                await tempBrowser.launch();
                await tempBrowser.pageCdp.send('Page.enable', {}, 5000);
                const { frameTree } = await tempBrowser.pageCdp.send('Page.getFrameTree', {}, 5000);
                const frameId = frameTree?.frame?.id;
                if (!frameId) throw new Error('无法定位无头渲染帧 ID');
                return await renderOnCdp(tempBrowser.pageCdp, frameId);
            } finally {
                await tempBrowser.close().catch(() => {});
            }
        }

        if (!this.browserCdp || this.browserCdp.closed) {
            throw new Error('浏览器未连接，无法离屏渲染');
        }
        const created = await this.browserCdp.send('Target.createTarget', {
            url: 'about:blank',
            background: true,
        }, 8000);
        const targetId = created?.targetId || '';
        if (!targetId) throw new Error('无法创建离屏渲染目标');

        let tempClient = null;
        try {
            const targets = await this.listTargets();
            const target = targets.find((t) => t.id === targetId);
            if (!target?.webSocketDebuggerUrl) {
                throw new Error('无法获取离屏目标 CDP 地址');
            }
            tempClient = new CdpClient(target.webSocketDebuggerUrl);
            await tempClient.connect(8000);
            await tempClient.send('Page.enable', {}, 5000);
            const { frameTree } = await tempClient.send('Page.getFrameTree', {}, 5000);
            const frameId = frameTree?.frame?.id;
            if (!frameId) throw new Error('无法定位离屏帧 ID');
            return await renderOnCdp(tempClient, frameId);
        } finally {
            if (tempClient) await tempClient.close().catch(() => {});
            await this.browserCdp.send('Target.closeTarget', { targetId }, 5000).catch(() => {});
        }
    }

    async close() {
        if (this._closePromise) {
            return this._closePromise;
        }
        this._closePromise = (async () => {
            const raceExit = (ms) => new Promise((resolve) => {
                let t = setTimeout(resolve, ms);
                Promise.resolve(this._exitPromise).finally(() => {
                    clearTimeout(t);
                    resolve();
                });
            });
            const pageCdp = this.pageCdp;
            this.pageCdp = null;
            if (pageCdp) {
                await pageCdp.close().catch(() => {});
            }
            const browserCdp = this.browserCdp;
            this.browserCdp = null;
            if (browserCdp && !browserCdp.closed) {
                try {
                    await browserCdp.send('Browser.close', {}, 3000);
                } catch {
                    // ignore
                }
                if (!this.child && !this.exited) {
                    await raceExit(2500);
                }
                await browserCdp.close().catch(() => {});
            }
            if (this.child && !this.exited) {
                await raceExit(3500);
            }
            if (this.child && !this.exited) {
                this.forceKillSync();
                await raceExit(1500);
            }
            this.exited = true;
            activeBrowsers.delete(this);
            if (this.ephemeralProfile && this.profileDir) {
                for (let attempt = 0; attempt < 3; attempt++) {
                    try {
                        rmSync(this.profileDir, { recursive: true, force: true });
                        break;
                    } catch {
                        await sleepMs(150);
                    }
                }
            }
        })();
        return this._closePromise;
    }

    forceKillSync() {
        if (!this.child || this.exited || !this.child.pid) return;
        try {
            if (process.platform === 'win32') {
                spawnSync('taskkill', ['/PID', String(this.child.pid), '/T', '/F'], {
                    stdio: 'ignore',
                    windowsHide: true,
                });
            } else {
                try {
                    process.kill(-this.child.pid, 'SIGKILL');
                } catch {
                    this.child.kill('SIGKILL');
                }
            }
        } catch {
            // ignore
        }
    }
}
