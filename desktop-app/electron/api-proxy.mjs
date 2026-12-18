import { LOCAL_PROFILE_ID, normalizeServerUrl } from './profile-store.mjs';

const SLOW_API_PATHS = new Set([
  '/api/courses',
  '/api/chapters',
  '/api/exams',
  '/api/login/status',
  '/api/login/qr/cancel',
  '/api/deepseek/test',
  '/api/admin/notify/test',
  '/api/session/start',
  '/api/session/stop',
  '/api/queue/add',
  '/api/queue/toggle',
  '/api/queue/dispatch',
  '/api/queue/retry',
  '/api/exam/attachment/regenerate',
  '/api/exam/attachment/upload',
  '/api/exam/attachment/replace-file',
  '/api/exam/resume-submit',
]);

export function formatNetworkError(err, rawUrl = '') {
  const name = String(err?.name || '');
  const msg = String(err?.message || '');
  const code = String(err?.cause?.code || err?.code || '');
  let portHint = '';
  if (rawUrl) {
    try {
      const u = new URL(/^https?:\/\//i.test(rawUrl) ? rawUrl : `http://${rawUrl}`);
      if (!u.port) {
        const defPort = u.protocol === 'https:' ? 443 : 80;
        portHint = `（未填端口默认连 ${defPort} 端口，若服务端直接运行 --web 请补上 :8765）`;
      }
    } catch {
      // ignore invalid URL
    }
  }
  if (name === 'TimeoutError' || name === 'AbortError' || code === 'ETIMEDOUT' || code === 'UND_ERR_CONNECT_TIMEOUT') {
    return `连接服务器超时${portHint}`;
  }
  if (code === 'ECONNREFUSED' || code === 'UND_ERR_SOCKET' || code === 'ECONNRESET') {
    return `无法连接到服务器（${code}）${portHint}`;
  }
  if (code === 'ENOTFOUND' || code === 'EAI_AGAIN') {
    return `无法解析服务器域名或地址（${code}）`;
  }
  if (code === 'EHOSTUNREACH' || code === 'ENETUNREACH') {
    return `目标服务器网络不可达（${code}）`;
  }
  if (/CERT|TLS|SSL/i.test(code) || /certificate/i.test(String(err?.cause?.message || ''))) {
    return `HTTPS 证书校验失败（${code || err?.cause?.message || 'TLS error'}）`;
  }
  if (msg === 'fetch failed') {
    const detail = code || err?.cause?.message || '';
    return `网络请求失败${detail ? `（${detail}）` : ''}${portHint}`;
  }
  return msg || '网络连接失败';
}

function assertSafeApiPath(rawPath) {
  const path = String(rawPath || '').trim();
  if (!path.startsWith('/api/') || /[\r\n]/.test(path)) {
    throw new Error(`不允许的接口路径：${path}`);
  }
  return path;
}

function shouldSendActAs(safePath, actAs) {
  if (!actAs) return false;
  const pathname = safePath.split('?')[0];
  return !pathname.startsWith('/api/auth/') && !pathname.startsWith('/api/admin/');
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

export class ApiProxy {
  constructor({ store, engine }) {
    this.store = store;
    this.engine = engine;
    this.reauthInFlight = new Map();
    this.failedCredentialSig = new Map();
  }

  clearFailedAuth(profileId) {
    this.failedCredentialSig.delete(profileId);
  }

  _credSig(raw) {
    return `${raw.baseUrl}|${raw.username || 'admin'}|${raw.passwordEnc || ''}`;
  }

  async resolveTarget(profileId) {
    if (profileId === LOCAL_PROFILE_ID) {
      const initial = this.engine.getStatus();
      if (initial.state === 'error') {
        throw new Error(initial.error || '本地引擎启动失败，请点击重启引擎');
      }
      if (initial.state === 'stopped') {
        await this.engine.start();
      } else if (initial.state === 'starting') {
        await this.engine.awaitRunningStart();
      }
      const st = this.engine.getStatus();
      if (st.state !== 'ready' || !st.port) {
        throw new Error(st.error || '本地引擎尚未就绪');
      }
      return {
        isLocal: true,
        baseUrl: this.engine.getBaseUrl(),
        cookie: this.engine.getCookie(),
      };
    }
    const raw = this.store.getRemoteRaw(profileId);
    if (!raw) {
      throw new Error('指定的远程服务器档案不存在');
    }
    return {
      isLocal: false,
      baseUrl: raw.baseUrl,
      cookie: this.store.getRemoteCookie(profileId),
      raw,
    };
  }

  async trySilentReauth(profileId) {
    const existing = this.reauthInFlight.get(profileId);
    if (existing) return existing;

    const task = (async () => {
      if (profileId === LOCAL_PROFILE_ID) {
        try {
          return await this.engine.ensureAuthenticated();
        } catch {
          return false;
        }
      }
      const raw = this.store.getRemoteRaw(profileId);
      if (!raw || raw.autoLogin === false || !raw.passwordEnc) return false;
      const sig = this._credSig(raw);
      if (this.failedCredentialSig.get(profileId) === sig) {
        return false;
      }
      const password = this.store.getRemotePassword(profileId);
      if (!password) return false;
      const res = await this.remoteLogin(profileId, raw.username || 'admin', password, false, { silent: true });
      if (!res.ok && (res.status === 401 || res.status === 429)) {
        this.failedCredentialSig.set(profileId, sig);
      }
      return res.ok;
    })().finally(() => {
      this.reauthInFlight.delete(profileId);
    });

    this.reauthInFlight.set(profileId, task);
    return task;
  }

  async testServer(rawBaseUrl) {
    try {
      const baseUrl = normalizeServerUrl(rawBaseUrl);
      const resp = await fetch(`${baseUrl}/api/health`, {
        method: 'GET',
        signal: AbortSignal.timeout(8000),
      });
      const info = await resp.json().catch(() => null);
      if (!resp.ok || !info?.ok) {
        return { ok: false, status: resp.status, error: info?.error || `HTTP ${resp.status}（非学习通控制台接口）` };
      }
      return { ok: true, status: resp.status, info };
    } catch (err) {
      return { ok: false, status: 0, error: formatNetworkError(err, rawBaseUrl) };
    }
  }

  async authStatus(profileId) {
    try {
      const target = await this.resolveTarget(profileId);
      const call = async (cookie) => {
        const headers = {};
        if (cookie) headers.Cookie = cookie;
        return fetch(`${target.baseUrl}/api/auth/status`, {
          method: 'GET',
          headers,
          signal: AbortSignal.timeout(8000),
        });
      };
      let resp = await call(target.cookie);
      let json = await resp.json().catch(() => ({}));
      if (resp.ok && !json.authenticated) {
        const relogged = await this.trySilentReauth(profileId);
        if (relogged) {
          const updated = await this.resolveTarget(profileId);
          resp = await call(updated.cookie);
          json = await resp.json().catch(() => ({}));
        }
      }
      return {
        ok: resp.ok,
        authenticated: Boolean(json.authenticated),
        user: json.user || null,
        error: resp.ok ? undefined : (json.error || `HTTP ${resp.status}`),
      };
    } catch (err) {
      const raw = profileId === LOCAL_PROFILE_ID ? null : this.store.getRemoteRaw(profileId);
      return { ok: false, authenticated: false, user: null, error: formatNetworkError(err, raw?.baseUrl || '') };
    }
  }

  async remoteLogin(profileId, username, password, rememberPassword = true, options = {}) {
    const silent = Boolean(options?.silent);
    const raw = this.store.getRemoteRaw(profileId);
    if (!raw) return { ok: false, error: '服务器档案不存在' };
    const cleanUser = String(username || raw.username || 'admin').trim();
    const cleanPass = String(password || '');
    if (!cleanPass) return { ok: false, error: '请输入访问密码' };
    try {
      const resp = await fetch(`${raw.baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: cleanUser, password: cleanPass }),
        signal: AbortSignal.timeout(10000),
      });
      const json = await resp.json().catch(() => ({}));
      if (!resp.ok || !json?.ok) {
        return { ok: false, status: resp.status, error: json?.error || `登录失败（HTTP ${resp.status}）` };
      }
      const pair = extractSessionCookie(resp.headers);
      if (!pair) {
        return { ok: false, status: resp.status, error: '服务器未返回会话 Cookie' };
      }
      this.failedCredentialSig.delete(profileId);
      this.store.setRemoteCookie(profileId, pair);
      if (rememberPassword) {
        this.store.setRemotePassword(profileId, cleanUser, cleanPass, { autoLogin: true });
      } else if (!silent) {
        this.store.setRemotePassword(profileId, cleanUser, '', { autoLogin: false });
      }
      if (!silent) {
        this.store.setActAs('', profileId);
      }
      return { ok: true, status: resp.status, user: json.user };
    } catch (err) {
      return { ok: false, status: 0, error: formatNetworkError(err, raw.baseUrl) };
    }
  }

  async remoteLogout(profileId) {
    if (profileId === LOCAL_PROFILE_ID) return { ok: true };
    const raw = this.store.getRemoteRaw(profileId);
    const cookie = this.store.getRemoteCookie(profileId);
    this.store.setRemoteCookie(profileId, '');
    if (raw && cookie) {
      await fetch(`${raw.baseUrl}/api/auth/logout`, {
        method: 'POST',
        headers: { Cookie: cookie },
        signal: AbortSignal.timeout(5000),
      }).catch(() => {});
    }
    return { ok: true };
  }

  async request({ profileId, method = 'GET', path, body, actAs = '' }) {
    const safeMethod = ['GET', 'POST', 'DELETE'].includes(method) ? method : 'GET';
    let safePath;
    try {
      safePath = assertSafeApiPath(path);
    } catch (err) {
      return { ok: false, status: 400, error: err.message };
    }

    const pathname = safePath.split('?')[0];
    const timeoutMs = pathname === '/api/exam/attachment/regenerate'
      ? 120000
      : (SLOW_API_PATHS.has(pathname) ? 90000 : 25000);

    const execute = async (target) => {
      const headers = {};
      if (target.cookie) headers.Cookie = target.cookie;
      if (shouldSendActAs(safePath, actAs)) headers['X-Act-As'] = String(actAs);
      const init = {
        method: safeMethod,
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      };
      if (body !== undefined && safeMethod !== 'GET') {
        headers['Content-Type'] = 'application/json';
        init.body = JSON.stringify(body);
      }
      return fetch(`${target.baseUrl}${safePath}`, init);
    };

    try {
      let target = await this.resolveTarget(profileId);
      let resp = await execute(target);
      if (resp.status === 401) {
        const relogged = await this.trySilentReauth(profileId);
        if (relogged) {
          target = await this.resolveTarget(profileId);
          resp = await execute(target);
        }
      }
      const data = await resp.json().catch(() => null);
      if (!resp.ok) {
        return {
          ok: false,
          status: resp.status,
          data,
          error: data?.error || `请求失败（HTTP ${resp.status}）`,
        };
      }
      return { ok: true, status: resp.status, data };
    } catch (err) {
      const raw = profileId === LOCAL_PROFILE_ID ? null : this.store.getRemoteRaw(profileId);
      return { ok: false, status: 0, error: formatNetworkError(err, raw?.baseUrl || '') };
    }
  }

  async binary({ profileId, path, actAs = '' }) {
    let safePath;
    try {
      safePath = assertSafeApiPath(path);
    } catch (err) {
      return { ok: false, status: 400, error: err.message };
    }
    const execute = async (target) => {
      const headers = {};
      if (target.cookie) headers.Cookie = target.cookie;
      if (shouldSendActAs(safePath, actAs)) headers['X-Act-As'] = String(actAs);
      return fetch(`${target.baseUrl}${safePath}`, {
        method: 'GET',
        headers,
        signal: AbortSignal.timeout(25000),
      });
    };
    try {
      let target = await this.resolveTarget(profileId);
      let resp = await execute(target);
      if (resp.status === 401) {
        const relogged = await this.trySilentReauth(profileId);
        if (relogged) {
          target = await this.resolveTarget(profileId);
          resp = await execute(target);
        }
      }
      if (!resp.ok) {
        const json = await resp.json().catch(() => null);
        return { ok: false, status: resp.status, error: json?.error || `HTTP ${resp.status}` };
      }
      const ct = resp.headers.get('content-type') || 'image/png';
      const buf = Buffer.from(await resp.arrayBuffer());
      return { ok: true, status: resp.status, dataUrl: `data:${ct};base64,${buf.toString('base64')}` };
    } catch (err) {
      const raw = profileId === LOCAL_PROFILE_ID ? null : this.store.getRemoteRaw(profileId);
      return { ok: false, status: 0, error: formatNetworkError(err, raw?.baseUrl || '') };
    }
  }
}
