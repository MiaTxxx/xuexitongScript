import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { app, safeStorage } from 'electron';

export const LOCAL_PROFILE_ID = 'local';

const DEFAULT_APPEARANCE = {
  density: 'standard',
  accent: 'blue',
  scale: 100,
  reduceMotion: false,
  glass: true,
};

function appearancePrefs(input, fallback = DEFAULT_APPEARANCE) {
  return {
    density: ['compact', 'standard', 'spacious'].includes(input.density) ? input.density : fallback.density,
    accent: ['blue', 'indigo', 'teal'].includes(input.accent) ? input.accent : fallback.accent,
    scale: [90, 100, 110, 125].includes(input.scale) ? input.scale : fallback.scale,
    reduceMotion: typeof input.reduceMotion === 'boolean' ? input.reduceMotion : fallback.reduceMotion,
    glass: typeof input.glass === 'boolean' ? input.glass : fallback.glass,
  };
}

const DEFAULT_SHELL_PREFS = {
  ...DEFAULT_APPEARANCE,
  theme: 'light', // 'light' | 'dark' | 'system'
  closeBehavior: 'tray', // 'tray' | 'quit'
  openAtLogin: false,
  notifyEnabled: true,
  notifyEvents: {
    courseCompleted: true,
    queueDispatched: true,
    subjectiveConfirm: true,
    pausedOrError: true,
    loginExpired: true,
    examBatchReady: true,
  },
  examCompanionAlwaysOnTop: true,
  examCompanionAutoOpen: true,
  trayHintShown: false,
};

function encryptSecret(plain) {
  const str = String(plain || '');
  if (!str) return '';
  if (safeStorage.isEncryptionAvailable()) {
    return `safe:${safeStorage.encryptString(str).toString('base64')}`;
  }
  return `b64:${Buffer.from(str, 'utf8').toString('base64')}`;
}

function decryptSecret(encoded) {
  const raw = String(encoded || '');
  if (!raw) return '';
  try {
    if (raw.startsWith('safe:') && safeStorage.isEncryptionAvailable()) {
      return safeStorage.decryptString(Buffer.from(raw.slice(5), 'base64'));
    }
    if (raw.startsWith('b64:')) {
      return Buffer.from(raw.slice(4), 'base64').toString('utf8');
    }
  } catch {
    return '';
  }
  return '';
}

export function normalizeServerUrl(raw) {
  let str = String(raw || '').trim();
  if (!str) return '';
  if (!/^https?:\/\//i.test(str)) {
    str = `http://${str}`;
  }
  const u = new URL(str);
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw new Error('服务器地址仅支持 http:// 或 https:// 协议');
  }
  return u.origin + u.pathname.replace(/\/+$/, '');
}

export class DesktopStore {
  constructor() {
    this.dir = app.getPath('userData');
    mkdirSync(this.dir, { recursive: true });
    this.filePath = join(this.dir, 'desktop-store.json');
    this.cookies = new Map(); // remoteProfileId -> 'xxt_web_session=...'
    this.data = this._load();
  }

  _load() {
    const fallback = {
      activeProfileId: LOCAL_PROFILE_ID,
      actAsByProfile: {},
      remoteProfiles: [],
      remoteCookiesEnc: {},
      shellPrefs: structuredClone(DEFAULT_SHELL_PREFS),
      windowBounds: {
        main: null,
        examCompanion: null,
      },
    };
    if (!existsSync(this.filePath)) return fallback;
    try {
      const parsed = JSON.parse(readFileSync(this.filePath, 'utf8'));
      const remoteProfiles = Array.isArray(parsed?.remoteProfiles)
        ? parsed.remoteProfiles.filter((p) => p && typeof p.id === 'string' && p.id !== LOCAL_PROFILE_ID && typeof p.baseUrl === 'string')
        : [];
      const activeExists = parsed?.activeProfileId === LOCAL_PROFILE_ID
        || remoteProfiles.some((p) => p.id === parsed?.activeProfileId);
      const sp = parsed?.shellPrefs || {};
      const ev = sp.notifyEvents || {};
      const cookieMap = parsed?.remoteCookiesEnc && typeof parsed.remoteCookiesEnc === 'object' ? parsed.remoteCookiesEnc : {};
      for (const [pid, enc] of Object.entries(cookieMap)) {
        const val = decryptSecret(enc);
        if (val) this.cookies.set(pid, val);
      }
      return {
        activeProfileId: activeExists ? parsed.activeProfileId : LOCAL_PROFILE_ID,
        actAsByProfile: parsed?.actAsByProfile && typeof parsed.actAsByProfile === 'object' ? parsed.actAsByProfile : {},
        remoteProfiles,
        remoteCookiesEnc: cookieMap,
        shellPrefs: {
          ...appearancePrefs(sp),
          theme: ['light', 'dark', 'system'].includes(sp.theme) ? sp.theme : 'light',
          closeBehavior: sp.closeBehavior === 'quit' ? 'quit' : 'tray',
          openAtLogin: Boolean(sp.openAtLogin),
          notifyEnabled: sp.notifyEnabled !== false,
          notifyEvents: {
            courseCompleted: ev.courseCompleted !== false,
            queueDispatched: ev.queueDispatched !== false,
            subjectiveConfirm: ev.subjectiveConfirm !== false,
            pausedOrError: ev.pausedOrError !== false,
            loginExpired: ev.loginExpired !== false,
            examBatchReady: ev.examBatchReady !== false,
          },
          examCompanionAlwaysOnTop: sp.examCompanionAlwaysOnTop !== false,
          examCompanionAutoOpen: sp.examCompanionAutoOpen !== false,
          trayHintShown: Boolean(sp.trayHintShown),
        },
        windowBounds: {
          main: parsed?.windowBounds?.main || null,
          examCompanion: parsed?.windowBounds?.examCompanion || null,
        },
      };
    } catch {
      return fallback;
    }
  }

  _save() {
    mkdirSync(this.dir, { recursive: true });
    const payload = `${JSON.stringify(this.data, null, 2)}\n`;
    const tmpPath = `${this.filePath}.tmp`;
    writeFileSync(tmpPath, payload, { encoding: 'utf8', mode: 0o600 });
    try {
      renameSync(tmpPath, this.filePath);
    } catch {
      writeFileSync(this.filePath, payload, { encoding: 'utf8', mode: 0o600 });
      rmSync(tmpPath, { force: true });
    }
  }

  listProfiles() {
    const local = {
      id: LOCAL_PROFILE_ID,
      name: '本地引擎',
      kind: 'local',
      baseUrl: 'http://127.0.0.1',
      username: 'admin',
      hasSavedPassword: true,
      autoLogin: true,
      createdAt: '',
    };
    const remotes = this.data.remoteProfiles.map((p) => ({
      id: p.id,
      name: p.name,
      kind: 'remote',
      baseUrl: p.baseUrl,
      username: p.username || 'admin',
      hasSavedPassword: Boolean(p.passwordEnc),
      autoLogin: p.autoLogin !== false,
      createdAt: p.createdAt || '',
    }));
    const activeProfileId = this.data.activeProfileId;
    return {
      profiles: [local, ...remotes],
      activeProfileId,
      actAs: String(this.data.actAsByProfile[activeProfileId] || ''),
    };
  }

  getRemoteRaw(id) {
    return this.data.remoteProfiles.find((p) => p.id === id) || null;
  }

  getRemotePassword(id) {
    const raw = this.getRemoteRaw(id);
    if (!raw?.passwordEnc) return '';
    return decryptSecret(raw.passwordEnc);
  }

  setRemotePassword(id, username, plainPassword, options = {}) {
    const raw = this.getRemoteRaw(id);
    if (!raw) return;
    if (username) raw.username = String(username).trim();
    raw.passwordEnc = plainPassword ? encryptSecret(plainPassword) : '';
    if (typeof options?.autoLogin === 'boolean') {
      raw.autoLogin = options.autoLogin;
    }
    this._save();
  }

  getRemoteCookie(id) {
    return this.cookies.get(id) || '';
  }

  setRemoteCookie(id, cookiePair) {
    const clean = String(cookiePair || '').trim();
    if (clean) {
      this.cookies.set(id, clean);
      this.data.remoteCookiesEnc[id] = encryptSecret(clean);
    } else {
      this.cookies.delete(id);
      delete this.data.remoteCookiesEnc[id];
    }
    this._save();
  }

  saveRemoteProfile(input) {
    const baseUrl = normalizeServerUrl(input?.baseUrl);
    if (!baseUrl) {
      throw new Error('请输入有效的服务器地址');
    }
    const name = String(input?.name || '').trim().slice(0, 40) || new URL(baseUrl).host;
    const username = String(input?.username || 'admin').trim().slice(0, 32) || 'admin';
    const autoLogin = input?.autoLogin !== false;

    let existing = input?.id ? this.getRemoteRaw(input.id) : null;
    if (!existing) {
      // 新建档案若与已有档案同地址且同账号，直接复用并更新而非堆出多条重复项
      existing = this.data.remoteProfiles.find(
        (p) => p.baseUrl === baseUrl && (p.username || 'admin') === username,
      ) || null;
    }
    if (existing) {
      const urlChanged = existing.baseUrl !== baseUrl || existing.username !== username;
      existing.name = name;
      existing.baseUrl = baseUrl;
      existing.username = username;
      existing.autoLogin = autoLogin;
      if (input.clearPassword) {
        existing.passwordEnc = '';
      } else if (typeof input.password === 'string' && input.password.length > 0) {
        existing.passwordEnc = encryptSecret(input.password);
      }
      if (urlChanged) {
        this.cookies.delete(existing.id);
        delete this.data.remoteCookiesEnc[existing.id];
        delete this.data.actAsByProfile[existing.id];
        // 目标服务器或用户名变更时必须清除旧密码，防止把原服务器密码自动静默发送到新服务器或新账号
        if (!(typeof input.password === 'string' && input.password.length > 0)) {
          existing.passwordEnc = '';
        }
      }
      this._save();
      return this.listProfiles().profiles.find((p) => p.id === existing.id);
    }

    const id = `srv_${Date.now()}_${randomBytes(3).toString('hex')}`;
    const entry = {
      id,
      name,
      baseUrl,
      username,
      passwordEnc: (typeof input?.password === 'string' && input.password.length > 0)
        ? encryptSecret(input.password)
        : '',
      autoLogin,
      createdAt: new Date().toISOString(),
    };
    this.data.remoteProfiles.push(entry);
    this._save();
    return this.listProfiles().profiles.find((p) => p.id === id);
  }

  deleteRemoteProfile(id) {
    if (id === LOCAL_PROFILE_ID) {
      throw new Error('内置本地引擎档案不可删除');
    }
    this.data.remoteProfiles = this.data.remoteProfiles.filter((p) => p.id !== id);
    this.cookies.delete(id);
    delete this.data.remoteCookiesEnc[id];
    delete this.data.actAsByProfile[id];
    if (this.data.activeProfileId === id) {
      this.data.activeProfileId = LOCAL_PROFILE_ID;
    }
    this._save();
    return { ok: true, activeProfileId: this.data.activeProfileId };
  }

  activateProfile(id, actAs) {
    const valid = id === LOCAL_PROFILE_ID || Boolean(this.getRemoteRaw(id));
    if (!valid) {
      throw new Error('目标环境档案不存在');
    }
    this.data.activeProfileId = id;
    if (typeof actAs === 'string') {
      this.data.actAsByProfile[id] = actAs.trim();
    }
    this._save();
    return {
      ok: true,
      activeProfileId: id,
      actAs: String(this.data.actAsByProfile[id] || ''),
    };
  }

  setActAs(actAs, profileId = this.data.activeProfileId) {
    const id = profileId || this.data.activeProfileId;
    this.data.actAsByProfile[id] = String(actAs || '').trim();
    this._save();
    return { ok: true, actAs: this.data.actAsByProfile[id] };
  }

  getActive() {
    const id = this.data.activeProfileId;
    return { activeProfileId: id, actAs: String(this.data.actAsByProfile[id] || '') };
  }

  getShellPrefs() {
    return structuredClone(this.data.shellPrefs);
  }

  setShellPrefs(patch) {
    const cur = this.data.shellPrefs;
    if (patch && typeof patch === 'object') {
      Object.assign(cur, appearancePrefs(patch, cur));
      if (['light', 'dark', 'system'].includes(patch.theme)) cur.theme = patch.theme;
      if (patch.closeBehavior === 'tray' || patch.closeBehavior === 'quit') cur.closeBehavior = patch.closeBehavior;
      if (typeof patch.openAtLogin === 'boolean') cur.openAtLogin = patch.openAtLogin;
      if (typeof patch.notifyEnabled === 'boolean') cur.notifyEnabled = patch.notifyEnabled;
      if (patch.notifyEvents && typeof patch.notifyEvents === 'object') {
        for (const k of Object.keys(DEFAULT_SHELL_PREFS.notifyEvents)) {
          if (typeof patch.notifyEvents[k] === 'boolean') {
            cur.notifyEvents[k] = patch.notifyEvents[k];
          }
        }
      }
      if (typeof patch.examCompanionAlwaysOnTop === 'boolean') cur.examCompanionAlwaysOnTop = patch.examCompanionAlwaysOnTop;
      if (typeof patch.examCompanionAutoOpen === 'boolean') cur.examCompanionAutoOpen = patch.examCompanionAutoOpen;
      if (typeof patch.trayHintShown === 'boolean') cur.trayHintShown = patch.trayHintShown;
    }
    this._save();
    return this.getShellPrefs();
  }

  getWindowBounds(key) {
    return this.data.windowBounds?.[key] || null;
  }

  setWindowBounds(key, bounds) {
    if (!bounds || typeof bounds !== 'object') return;
    const { x, y, width, height } = bounds;
    if (![width, height].every((n) => Number.isFinite(n) && n >= 200)) return;
    this.data.windowBounds[key] = {
      x: Number.isFinite(x) ? Math.round(x) : undefined,
      y: Number.isFinite(y) ? Math.round(y) : undefined,
      width: Math.round(width),
      height: Math.round(height),
    };
    this._save();
  }
}
