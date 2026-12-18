import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, extname, resolve } from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import { LOCAL_PROFILE_ID } from './profile-store.mjs';
import { isWindows11 } from './window-manager.mjs';

export function registerIpcHandlers({ store, engine, apiProxy, sseHub, windowManager, trayNotifier }) {
  const profileLabelFor = (id) => store.listProfiles().profiles.find((p) => p.id === id)?.name || '本地引擎';

  ipcMain.handle('profile:list', () => store.listProfiles());

  ipcMain.handle('profile:save', (_ev, input) => {
    const prevRaw = input?.id ? store.getRemoteRaw(String(input.id)) : null;
    const prevBaseUrl = prevRaw?.baseUrl || '';
    const prevUsername = prevRaw?.username || '';
    const prevSnapshot = prevRaw ? `${prevBaseUrl}|${prevUsername}|${prevRaw.passwordEnc}` : '';
    const saved = store.saveRemoteProfile(input);
    apiProxy.clearFailedAuth(saved.id);
    const nextRaw = store.getRemoteRaw(saved.id);
    const nextSnapshot = nextRaw ? `${nextRaw.baseUrl}|${nextRaw.username}|${nextRaw.passwordEnc}` : '';
    const targetChanged = Boolean(prevRaw && nextRaw && (prevBaseUrl !== nextRaw.baseUrl || prevUsername !== nextRaw.username));
    const active = store.getActive();
    if (prevRaw && active.activeProfileId === saved.id && (prevSnapshot !== nextSnapshot || targetChanged)) {
      if (targetChanged) {
        trayNotifier.resetContext(saved.id, saved.name);
        windowManager.broadcast('window:activeChanged', { ...active, reset: true });
      }
      sseHub.subscribe(active.activeProfileId, active.actAs, { force: true });
    }
    return saved;
  });

  ipcMain.handle('profile:delete', (_ev, id) => {
    const targetId = String(id || '');
    const wasActive = store.getActive().activeProfileId === targetId;
    apiProxy.clearFailedAuth(targetId);
    const res = store.deleteRemoteProfile(targetId);
    if (wasActive) {
      const active = store.getActive();
      trayNotifier.resetContext(active.activeProfileId, profileLabelFor(active.activeProfileId));
      sseHub.subscribe(active.activeProfileId, active.actAs);
      windowManager.broadcast('window:activeChanged', active);
    }
    return res;
  });

  ipcMain.handle('profile:activate', async (_ev, id, actAs) => {
    const res = store.activateProfile(String(id || LOCAL_PROFILE_ID), actAs);
    trayNotifier.resetContext(res.activeProfileId, profileLabelFor(res.activeProfileId));
    if (res.activeProfileId === LOCAL_PROFILE_ID && engine.getStatus().state === 'stopped') {
      engine.start().catch(() => {});
    }
    sseHub.subscribe(res.activeProfileId, res.actAs);
    windowManager.broadcast('window:activeChanged', { activeProfileId: res.activeProfileId, actAs: res.actAs });
    return res;
  });

  ipcMain.handle('profile:setActAs', (_ev, actAs) => {
    const res = store.setActAs(String(actAs || ''));
    const active = store.getActive();
    sseHub.subscribe(active.activeProfileId, active.actAs);
    windowManager.broadcast('window:activeChanged', active);
    return res;
  });

  ipcMain.handle('profile:test', (_ev, baseUrl) => apiProxy.testServer(baseUrl));

  ipcMain.handle('auth:status', (_ev, profileId) => apiProxy.authStatus(String(profileId || LOCAL_PROFILE_ID)));

  ipcMain.handle('auth:remoteLogin', async (_ev, profileId, username, password, rememberPassword) => {
    const pid = String(profileId || '');
    const res = await apiProxy.remoteLogin(pid, username, password, Boolean(rememberPassword));
    const active = store.getActive();
    if (res.ok && active.activeProfileId === pid) {
      windowManager.broadcast('window:activeChanged', { activeProfileId: pid, actAs: '' });
      sseHub.subscribe(pid, '', { force: true });
    }
    return res;
  });

  ipcMain.handle('auth:remoteLogout', async (_ev, profileId) => {
    const pid = String(profileId || '');
    const res = await apiProxy.remoteLogout(pid);
    if (store.getActive().activeProfileId === pid) {
      sseHub.unsubscribe();
      trayNotifier.resetContext(pid, profileLabelFor(pid));
      windowManager.broadcast('sse:status', { profileId: pid, actAs: store.getActive().actAs, status: 'auth_required', detail: '已退出登录' });
    }
    return res;
  });

  ipcMain.handle('api:request', (_ev, req) => apiProxy.request(req || {}));
  ipcMain.handle('api:binary', (_ev, req) => apiProxy.binary(req || {}));

  ipcMain.handle('sse:subscribe', (_ev, profileId, actAs, force) => {
    sseHub.subscribe(String(profileId || LOCAL_PROFILE_ID), String(actAs || ''), { force: Boolean(force) });
    return { ok: true };
  });

  ipcMain.handle('sse:unsubscribe', () => {
    sseHub.unsubscribe();
    return { ok: true };
  });

  ipcMain.handle('engine:status', () => engine.getStatus());

  ipcMain.handle('engine:restart', async () => {
    if (store.getActive().activeProfileId === LOCAL_PROFILE_ID) {
      sseHub.unsubscribe();
    }
    const st = await engine.restart();
    const active = store.getActive();
    if (st.state === 'ready' && active.activeProfileId === LOCAL_PROFILE_ID) {
      sseHub.subscribe(LOCAL_PROFILE_ID, active.actAs, { force: true });
    }
    return st;
  });

  ipcMain.handle('engine:openDataDir', async () => {
    const dir = engine.getStatus().dataDir;
    if (!dir) return { ok: false, error: '引擎数据目录尚未初始化' };
    try {
      mkdirSync(dir, { recursive: true });
      const errMsg = await shell.openPath(dir);
      if (errMsg) return { ok: false, error: errMsg };
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err?.message || '打开目录失败' };
    }
  });

  ipcMain.handle('window:control', (ev, action) => {
    const win = BrowserWindow.fromWebContents(ev.sender);
    if (!win || win.isDestroyed()) return {};
    if (action === 'minimize') win.minimize();
    else if (action === 'maximize') {
      if (win.isMaximized()) win.unmaximize();
      else win.maximize();
      return { maximized: win.isMaximized() };
    } else if (action === 'close') {
      win.close();
    }
    return { maximized: win.isDestroyed() ? false : win.isMaximized() };
  });

  ipcMain.handle('window:setMini', (ev, enabled, opacity) => {
    if (ev.sender !== windowManager.mainWindow?.webContents) return false;
    return windowManager.setMini(enabled === true, opacity);
  });

  ipcMain.handle('window:isMaximized', (ev) => {
    const win = BrowserWindow.fromWebContents(ev.sender);
    return Boolean(win && !win.isDestroyed() && win.isMaximized());
  });

  ipcMain.handle('window:openExamCompanion', () => {
    const win = windowManager.openExamCompanion();
    const pushFresh = () => {
      const last = sseHub.getLastState();
      const active = store.getActive();
      if (
        last &&
        sseHub.currentProfileId === active.activeProfileId &&
        sseHub.currentActAs === active.actAs &&
        win &&
        !win.isDestroyed()
      ) {
        windowManager.sendTo(win, 'sse:state', {
          profileId: active.activeProfileId,
          actAs: active.actAs,
          state: last,
        });
      }
    };
    if (win && !win.isDestroyed()) {
      if (win.webContents.isLoading()) {
        win.webContents.once('did-finish-load', pushFresh);
      } else {
        pushFresh();
      }
    }
    return { ok: true };
  });

  ipcMain.handle('window:closeExamCompanion', () => {
    windowManager.closeExamCompanion();
    return { ok: true };
  });

  ipcMain.handle('window:setAlwaysOnTop', (_ev, flag) => {
    return { alwaysOnTop: windowManager.setExamAlwaysOnTop(Boolean(flag)) };
  });

  ipcMain.handle('shell:getPrefs', () => store.getShellPrefs());

  ipcMain.handle('shell:setPrefs', (_ev, patch) => {
    const next = store.setShellPrefs(patch || {});
    if (patch && 'theme' in patch) {
      windowManager.applyTheme(next.theme);
    }
    if (patch && 'openAtLogin' in patch) {
      trayNotifier.syncOpenAtLogin(next.openAtLogin);
    }
    if (patch && 'examCompanionAlwaysOnTop' in patch) {
      windowManager.setExamAlwaysOnTop(next.examCompanionAlwaysOnTop, { silent: true });
    }
    windowManager.broadcast('shell:prefsChanged', next);
    return next;
  });

  ipcMain.handle('shell:savePng', async (ev, dataUrl, defaultName = 'screenshot.png') => {
    const win = BrowserWindow.fromWebContents(ev.sender);
    const raw = String(dataUrl || '');
    if (!raw.startsWith('data:image/png;')) {
      return { ok: false, error: '仅支持保存 PNG 格式图片' };
    }
    const idx = raw.indexOf('base64,');
    if (idx < 0) return { ok: false, error: '图片数据格式无效' };
    const safeName = basename(String(defaultName || 'screenshot.png')).replace(/[<>:"/\\|?*\x00-\x1f]/g, '_') || 'screenshot.png';
    const { canceled, filePath } = await dialog.showSaveDialog(win || undefined, {
      defaultPath: safeName.endsWith('.png') ? safeName : `${safeName}.png`,
      filters: [{ name: 'PNG 图片', extensions: ['png'] }],
    });
    if (canceled || !filePath) return { ok: false };
    try {
      writeFileSync(filePath, Buffer.from(raw.slice(idx + 7), 'base64'));
      return { ok: true, filePath };
    } catch (err) {
      return { ok: false, error: err?.message || '写入图片文件失败' };
    }
  });

  ipcMain.handle('shell:getMeta', () => ({
    version: app.getVersion(),
    platform: process.platform,
    electron: process.versions.electron || '',
    node: process.versions.node || '',
    isWin11: isWindows11(),
  }));

  ipcMain.handle('shell:openExternal', async (_ev, rawUrl) => {
    const str = String(rawUrl || '').trim();
    if (/^https?:\/\//i.test(str)) {
      await shell.openExternal(str);
      return { ok: true };
    }
    return { ok: false };
  });

  const BLOCKED_OPEN_EXTS = new Set(['.exe', '.bat', '.cmd', '.ps1', '.vbs', '.vbe', '.msi', '.lnk', '.scr', '.com', '.pif', '.js', '.jse', '.wsf', '.hta', '.reg']);

  ipcMain.handle('shell:openLocalPath', async (_ev, filePath, reveal = false) => {
    const active = store.getActive();
    if (active.activeProfileId !== LOCAL_PROFILE_ID) {
      return { ok: false, error: '当前连接的是远程服务器，无法直接打开远端主机路径' };
    }
    const raw = String(filePath || '').trim();
    if (!raw) return { ok: false, error: '文件路径为空' };
    if (/^(\\\\|\/\/)/.test(raw)) {
      return { ok: false, error: '拒绝打开网络共享（UNC）路径' };
    }
    const p = resolve(raw);
    if (!existsSync(p)) {
      return { ok: false, error: '本机找不到该文件，可能已被移动或来自远程主机' };
    }
    try {
      if (reveal) {
        shell.showItemInFolder(p);
        return { ok: true };
      }
      const ext = extname(p).toLowerCase();
      if (BLOCKED_OPEN_EXTS.has(ext)) {
        return { ok: false, error: `出于安全策略拒绝直接执行 ${ext} 文件，请点「所在目录」自行查看` };
      }
      const errMsg = await shell.openPath(p);
      if (errMsg) return { ok: false, error: errMsg };
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err?.message || '打开文件失败' };
    }
  });

  ipcMain.handle('shell:readLocalFileBase64', async (_ev, filePath) => {
    const raw = String(filePath || '').trim();
    if (!raw) return { ok: false, error: '文件路径为空' };
    if (/^(\\\\|\/\/)/.test(raw)) {
      return { ok: false, error: '拒绝读取网络共享（UNC）路径' };
    }
    const p = resolve(raw);
    if (!existsSync(p) || !statSync(p).isFile()) {
      return { ok: false, error: '选择的本地文件不存在' };
    }
    const size = statSync(p).size;
    if (size > 15 * 1024 * 1024) {
      return { ok: false, error: '所选文件超过 15MB 大小限制' };
    }
    try {
      const contentBase64 = readFileSync(p).toString('base64');
      return { ok: true, fileName: basename(p), sizeBytes: size, contentBase64 };
    } catch (err) {
      return { ok: false, error: err?.message || '读取本地文件失败' };
    }
  });

  ipcMain.handle('shell:pickLocalFile', async (ev, opts = {}) => {
    const win = BrowserWindow.fromWebContents(ev.sender);
    const filters = Array.isArray(opts?.filters) ? opts.filters : undefined;
    const { canceled, filePaths } = await dialog.showOpenDialog(win || undefined, {
      title: String(opts?.title || '选择本地文件'),
      properties: ['openFile'],
      ...(filters ? { filters } : {}),
    });
    if (canceled || !filePaths?.length) return { canceled: true, filePath: '' };
    return { canceled: false, filePath: filePaths[0] };
  });
}
