import { formatNetworkError } from './api-proxy.mjs';
import { LOCAL_PROFILE_ID } from './profile-store.mjs';

export class SseHub {
  constructor({ apiProxy, onState, onStatus, onInvalidActAs }) {
    this.apiProxy = apiProxy;
    this.onState = onState;
    this.onStatus = onStatus;
    this.onInvalidActAs = onInvalidActAs;
    this.abortCtrl = null;
    this.reconnectTimer = null;
    this.currentProfileId = '';
    this.currentActAs = '';
    this.generation = 0;
    this.attempt = 0;
    this.lastState = null;
  }

  getLastState() {
    return this.lastState;
  }

  _emitStatus(profileId, actAs, status, detail = '') {
    if (typeof this.onStatus === 'function') {
      this.onStatus({ profileId, actAs, status, detail });
    }
  }

  subscribe(profileId, actAs = '', options = {}) {
    const cleanId = String(profileId || '').trim();
    const cleanAct = String(actAs || '').trim();
    const force = Boolean(options?.force);
    if (!cleanId) {
      this.unsubscribe();
      return;
    }
    if (!force && this.currentProfileId === cleanId && this.currentActAs === cleanAct && this.abortCtrl) {
      if (this.lastState && typeof this.onState === 'function') {
        this.onState({ profileId: cleanId, actAs: cleanAct, state: this.lastState, replay: true });
      }
      return;
    }
    this.unsubscribe();
    this.currentProfileId = cleanId;
    this.currentActAs = cleanAct;
    this.attempt = 0;
    this.lastState = null;
    const gen = ++this.generation;
    this._connect(gen, cleanId, cleanAct);
  }

  unsubscribe() {
    this.generation++;
    this.currentProfileId = '';
    this.currentActAs = '';
    this.lastState = null;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.abortCtrl) {
      try { this.abortCtrl.abort(); } catch { /* ignore */ }
      this.abortCtrl = null;
    }
  }

  async _connect(gen, profileId, actAs) {
    if (gen !== this.generation) return;
    this._emitStatus(profileId, actAs, this.attempt === 0 ? 'connecting' : 'reconnecting');

    const ctrl = new AbortController();
    this.abortCtrl = ctrl;

    try {
      let target = await this.apiProxy.resolveTarget(profileId);
      if (gen !== this.generation) return;

      const openStream = async (t) => {
        const headers = { Accept: 'text/event-stream' };
        if (t.cookie) headers.Cookie = t.cookie;
        if (actAs) headers['X-Act-As'] = actAs;
        const qs = actAs ? `?as=${encodeURIComponent(actAs)}` : '';
        return fetch(`${t.baseUrl}/api/events${qs}`, {
          method: 'GET',
          headers,
          signal: ctrl.signal,
        });
      };

      let resp = await openStream(target);
      if (gen !== this.generation) return;

      if (resp.status === 401) {
        const relogged = await this.apiProxy.trySilentReauth(profileId);
        if (gen !== this.generation) return;
        if (relogged) {
          target = await this.apiProxy.resolveTarget(profileId);
          resp = await openStream(target);
        }
      }

      if (gen !== this.generation) return;
      if (resp.status === 401) {
        this.abortCtrl = null;
        this.lastState = null;
        this._emitStatus(profileId, actAs, 'auth_required', '登录已过期或尚未登录');
        return;
      }
      if ((resp.status === 403 || resp.status === 404) && actAs) {
        this.abortCtrl = null;
        this.lastState = null;
        if (typeof this.onInvalidActAs === 'function') {
          this.onInvalidActAs(profileId, actAs);
        }
        return;
      }
      if (!resp.ok || !resp.body) {
        throw new Error(`HTTP ${resp.status}`);
      }

      this.attempt = 0;
      this._emitStatus(profileId, actAs, 'connected');

      const reader = resp.body.getReader();
      const decoder = new TextDecoder('utf-8');
      let buffer = '';

      while (gen === this.generation) {
        const { value, done } = await reader.read();
        if (done || gen !== this.generation) break;
        buffer += decoder.decode(value, { stream: true });
        buffer = buffer.replace(/\r\n/g, '\n');

        let boundary;
        while ((boundary = buffer.indexOf('\n\n')) !== -1) {
          const rawEvent = buffer.slice(0, boundary);
          buffer = buffer.slice(boundary + 2);
          const dataLines = [];
          for (const line of rawEvent.split('\n')) {
            if (line.startsWith(':')) continue; // keep-alive ping
            if (line.startsWith('data:')) {
              dataLines.push(line.slice(5).trimStart());
            }
          }
          if (!dataLines.length) continue;
          const payloadStr = dataLines.join('\n');
          try {
            const parsed = JSON.parse(payloadStr);
            this.lastState = parsed;
            if (typeof this.onState === 'function') {
              this.onState({ profileId, actAs, state: parsed, replay: false });
            }
          } catch {
            // ignore malformed chunk
          }
        }
      }

      if (gen !== this.generation) return;
      this._scheduleReconnect(gen, profileId, actAs, '连接已断开，正在重连');
    } catch (err) {
      if (gen !== this.generation || ctrl.signal.aborted) return;
      const raw = profileId === LOCAL_PROFILE_ID ? null : this.apiProxy.store?.getRemoteRaw?.(profileId);
      const friendly = formatNetworkError(err, raw?.baseUrl || '');
      this._scheduleReconnect(gen, profileId, actAs, friendly);
    }
  }

  _scheduleReconnect(gen, profileId, actAs, detail) {
    if (gen !== this.generation) return;
    this.abortCtrl = null;
    if (profileId === LOCAL_PROFILE_ID && this.apiProxy.engine?.getStatus?.().state === 'error') {
      this.lastState = null;
      const errMsg = this.apiProxy.engine.getStatus().error || detail || '本地引擎启动失败';
      this._emitStatus(profileId, actAs, 'error', errMsg);
      return;
    }
    this.attempt++;
    const delay = Math.min(15000, 1000 * Math.pow(1.6, Math.min(this.attempt - 1, 6)));
    this._emitStatus(profileId, actAs, 'reconnecting', detail);
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this._connect(gen, profileId, actAs);
    }, Math.round(delay));
  }
}
