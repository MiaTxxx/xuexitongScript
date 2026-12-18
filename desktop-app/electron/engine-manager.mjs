import { createHash, randomBytes } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, utilityProcess } from 'electron';

const electronDir = resolve(fileURLToPath(import.meta.url), '..');

function resolveBundledEngineDir() {
  if (app.isPackaged) {
    return join(process.resourcesPath, 'engine');
  }
  const stageDir = resolve(electronDir, '..', '.engine-stage');
  if (existsSync(join(stageDir, 'src'))) {
    return stageDir;
  }
  return resolve(electronDir, '..', '..', 'desktop-cli');
}

function extractSessionCookie(headers, preferredName = 'xxt_web_sid') {
  const list = typeof headers.getSetCookie === 'function'
    ? headers.getSetCookie()
    : [headers.get('set-cookie') || ''];
  const pairs = [];
  for (const raw of list) {
    if (!raw) continue;
    const first = String(raw).split(';')[0]?.trim();
    if (first && first.includes('=')) pairs.push(first);
  }
  const preferred = pairs.find((p) => p.startsWith(`${preferredName}=`));
  return preferred || pairs[0] || '';
}

function fileSha256(filePath) {
  return createHash('sha256').update(readFileSync(filePath)).digest('hex');
}

export class LocalEngineManager {
  constructor({ onStatusChange }) {
    this.onStatusChange = onStatusChange;
    this.worker = null;
    this.ephemeralPassword = '';
    this.sessionCookie = '';
    this.stopping = false;
    this.restartAttempts = 0;
    this.restartTimer = null;
    this.startPromise = null;
    this.stopPromise = null;
    this.runtimeRoot = join(app.getPath('userData'), 'engine');
    this.runtimeSrcDir = join(this.runtimeRoot, 'src');
    this.runtimeDataDir = join(this.runtimeRoot, 'data');
    this.status = {
      state: 'stopped',
      port: null,
      pid: null,
      manifestVersion: '',
      dataDir: this.runtimeDataDir,
      error: '',
      authenticated: false,
    };
  }

  getStatus() {
    return { ...this.status };
  }

  getBaseUrl() {
    if (!this.status.port) return '';
    return `http://127.0.0.1:${this.status.port}`;
  }

  getCookie() {
    return this.sessionCookie;
  }

  _setStatus(patch) {
    this.status = { ...this.status, ...patch };
    if (typeof this.onStatusChange === 'function') {
      this.onStatusChange(this.getStatus());
    }
  }

  syncEngineFiles() {
    const sourceRoot = resolveBundledEngineDir();
    const sourceSrcDir = join(sourceRoot, 'src');
    if (!existsSync(sourceSrcDir)) {
      throw new Error(`找不到内置引擎源码目录：${sourceSrcDir}`);
    }

    mkdirSync(this.runtimeSrcDir, { recursive: true });
    mkdirSync(this.runtimeDataDir, { recursive: true });

    const sourceManifestPath = join(sourceRoot, 'manifest.json');
    const runtimeManifestPath = join(this.runtimeRoot, 'manifest.json');

    let sourceManifest = null;
    if (existsSync(sourceManifestPath)) {
      try {
        sourceManifest = JSON.parse(readFileSync(sourceManifestPath, 'utf8'));
      } catch {
        sourceManifest = null;
      }
    }

    const mjsFiles = readdirSync(sourceSrcDir).filter((n) => n.endsWith('.mjs')).sort();
    if (mjsFiles.length === 0) {
      throw new Error(`内置引擎目录不含 .mjs 模块：${sourceSrcDir}`);
    }

    if (!sourceManifest) {
      const files = {};
      const overall = createHash('sha256');
      for (const name of mjsFiles) {
        const h = fileSha256(join(sourceSrcDir, name));
        files[name] = h;
        overall.update(`${name}:${h}\n`);
      }
      sourceManifest = {
        version: overall.digest('hex').slice(0, 16),
        fileCount: mjsFiles.length,
        syncedAt: new Date().toISOString(),
        files,
      };
    }

    let currentManifest = null;
    if (existsSync(runtimeManifestPath)) {
      try {
        currentManifest = JSON.parse(readFileSync(runtimeManifestPath, 'utf8'));
      } catch {
        currentManifest = null;
      }
    }

    const existingAllPresent = mjsFiles.every((n) => existsSync(join(this.runtimeSrcDir, n)));
    if (currentManifest?.version === sourceManifest.version && existingAllPresent) {
      return sourceManifest.version;
    }

    for (const oldName of readdirSync(this.runtimeSrcDir)) {
      if (!mjsFiles.includes(oldName)) {
        rmSync(join(this.runtimeSrcDir, oldName), { force: true });
      }
    }

    for (const name of mjsFiles) {
      const srcFile = join(sourceSrcDir, name);
      const dstFile = join(this.runtimeSrcDir, name);
      const expectedHash = sourceManifest.files?.[name];
      const same = existsSync(dstFile) && expectedHash && fileSha256(dstFile) === expectedHash;
      if (!same) {
        copyFileSync(srcFile, dstFile);
      }
    }

    writeFileSync(runtimeManifestPath, `${JSON.stringify(sourceManifest, null, 2)}\n`, 'utf8');
    return sourceManifest.version;
  }

  async ensureAuthenticated() {
    const baseUrl = this.getBaseUrl();
    if (!baseUrl || !this.ephemeralPassword) {
      return false;
    }
    const resp = await fetch(`${baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username: 'admin', password: this.ephemeralPassword }),
      signal: AbortSignal.timeout(8000),
    });
    if (!resp.ok) {
      const txt = await resp.text().catch(() => '');
      throw new Error(`本地引擎自动登录失败（HTTP ${resp.status}）：${txt.slice(0, 120)}`);
    }
    const pair = extractSessionCookie(resp.headers);
    if (!pair) {
      throw new Error('本地引擎登录响应缺少会话 Cookie');
    }
    this.sessionCookie = pair;
    this._setStatus({ authenticated: true });
    return true;
  }

  awaitRunningStart() {
    if (!this.startPromise) return Promise.resolve(this.getStatus());
    return this.startPromise.catch(() => this.getStatus());
  }

  async start() {
    if (this.stopPromise) {
      await this.stopPromise.catch(() => {});
    }
    if (this.status.state === 'ready' && this.worker && this.sessionCookie) {
      return this.getStatus();
    }
    if (this.startPromise) {
      return this.startPromise;
    }
    this.startPromise = this._doStart().finally(() => {
      this.startPromise = null;
    });
    return this.startPromise;
  }

  async _doStart() {
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    this.stopping = false;
    this.sessionCookie = '';

    let manifestVersion = '';
    try {
      manifestVersion = this.syncEngineFiles();
    } catch (err) {
      this._setStatus({ state: 'error', error: err?.message || String(err), authenticated: false });
      return this.getStatus();
    }

    this._setStatus({
      state: 'starting',
      port: null,
      pid: null,
      manifestVersion,
      dataDir: this.runtimeDataDir,
      error: '',
      authenticated: false,
    });

    this.ephemeralPassword = randomBytes(24).toString('hex');
    const rawWorkerPath = join(electronDir, 'engine-worker.mjs');
    const workerPath = app.isPackaged
      ? rawWorkerPath.replace(/app\.asar([\\/])/i, 'app.asar.unpacked$1')
      : rawWorkerPath;

    try {
      const readyMsg = await new Promise((resolveReady, rejectReady) => {
        const timer = setTimeout(() => {
          rejectReady(new Error('本地引擎启动超时（20 秒）'));
        }, 20000);

        const workerEnv = {
          ...process.env,
          NODE_ENV: 'production',
          XXT_ENGINE_SRC_DIR: this.runtimeSrcDir,
          XXT_ENGINE_EPHEMERAL_PASSWORD: this.ephemeralPassword,
        };
        delete workerEnv.ELECTRON_RUN_AS_NODE;

        const child = utilityProcess.fork(workerPath, [], {
          cwd: this.runtimeRoot,
          serviceName: 'xxt-local-engine',
          stdio: 'pipe',
          env: workerEnv,
        });
        this.worker = child;

        let settled = false;
        const finishOk = (val) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolveReady(val);
        };
        const finishErr = (err) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          rejectReady(err);
        };

        child.on('message', (msg) => {
          if (msg?.type === 'ready' && msg.port) {
            finishOk(msg);
          } else if (msg?.type === 'fatal') {
            finishErr(new Error(msg.error || '本地引擎启动失败'));
          } else if (msg?.type === 'log' && msg.level === 'error') {
            console.error('[local-engine]', msg.message);
          }
        });

        child.stderr?.on('data', (chunk) => {
          const text = String(chunk || '').trim();
          if (text) console.error('[local-engine:stderr]', text);
        });

        child.once('exit', (code) => {
          const wasCurrent = this.worker === child;
          if (wasCurrent) {
            this.worker = null;
          }
          if (!settled) {
            finishErr(new Error(`本地引擎提前退出（code=${code}）`));
            return;
          }
          if (!wasCurrent) {
            return;
          }
          this.sessionCookie = '';
          if (this.stopping) {
            this._setStatus({ state: 'stopped', port: null, pid: null, authenticated: false });
            return;
          }
          this._setStatus({
            state: 'error',
            port: null,
            pid: null,
            authenticated: false,
            error: `本地引擎意外退出（code=${code}）`,
          });
          if (this.restartAttempts < 3) {
            this.restartAttempts++;
            const delay = 1500 * this.restartAttempts;
            this.restartTimer = setTimeout(() => {
              this.restartTimer = null;
              if (!this.stopping) {
                this.start().catch(() => {});
              }
            }, delay);
          }
        });
      });

      this._setStatus({
        state: 'starting',
        port: Number(readyMsg.port),
        pid: Number(readyMsg.pid || this.worker?.pid || 0) || null,
        dataDir: readyMsg.dataDir || this.runtimeDataDir,
      });

      if (this.stopping) {
        await this._terminateWorker();
        return this.getStatus();
      }

      await this.ensureAuthenticated();
      if (this.stopping) {
        await this._terminateWorker();
        return this.getStatus();
      }
      this.restartAttempts = 0;
      this._setStatus({ state: 'ready', error: '' });
      return this.getStatus();
    } catch (err) {
      await this._terminateWorker();
      if (this.stopping) {
        return this.getStatus();
      }
      this._setStatus({
        state: 'error',
        port: null,
        pid: null,
        authenticated: false,
        error: err?.message || String(err),
      });
      return this.getStatus();
    }
  }

  async _terminateWorker() {
    const child = this.worker;
    this.worker = null;
    this.sessionCookie = '';
    if (!child) return;
    await new Promise((resolveStop) => {
      let done = false;
      let exitGraceTimer = null;
      const finish = () => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        clearTimeout(exitGraceTimer);
        resolveStop();
      };
      const timer = setTimeout(() => {
        try { child.kill(); } catch { /* ignore */ }
        finish();
      }, 10500);

      child.on('message', (msg) => {
        if (msg?.type === 'shutdown-done' && !exitGraceTimer) {
          exitGraceTimer = setTimeout(() => {
            try { child.kill(); } catch { /* ignore */ }
            setTimeout(finish, 180);
          }, 800);
        }
      });
      child.once('exit', () => finish());
      try {
        child.postMessage({ type: 'shutdown' });
      } catch {
        try { child.kill(); } catch { /* ignore */ }
        finish();
      }
    });
  }

  async stop() {
    if (this.stopPromise) {
      return this.stopPromise;
    }
    this.stopPromise = (async () => {
      this.stopping = true;
      if (this.restartTimer) {
        clearTimeout(this.restartTimer);
        this.restartTimer = null;
      }
      await this._terminateWorker();
      if (this.startPromise) {
        await this.startPromise.catch(() => {});
        await this._terminateWorker();
      }
      this._setStatus({ state: 'stopped', port: null, pid: null, authenticated: false });
    })().finally(() => {
      this.stopPromise = null;
    });
    return this.stopPromise;
  }

  async restart() {
    await this.stop();
    this.restartAttempts = 0;
    return this.start();
  }
}
