import { existsSync } from 'node:fs';
import { release } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, BrowserWindow, nativeTheme, screen } from 'electron';

const electronDir = resolve(fileURLToPath(import.meta.url), '..');

export function isWindows11() {
  if (process.platform !== 'win32') return false;
  const parts = String(release() || '').split('.');
  const build = Number(parts[2] || 0);
  return build >= 22000;
}

export function resolveIconPath(fileName = 'icon.ico') {
  if (app.isPackaged) {
    const p = join(process.resourcesPath, 'icons', fileName);
    if (existsSync(p)) return p;
  }
  const devPath = resolve(electronDir, '..', 'resources', fileName);
  return existsSync(devPath) ? devPath : undefined;
}

function clampBoundsToDisplays(saved, fallbackWidth, fallbackHeight) {
  if (!saved || !saved.width || !saved.height) {
    return { width: fallbackWidth, height: fallbackHeight };
  }
  const displays = screen.getAllDisplays();
  const visible = displays.some((d) => {
    const wa = d.workArea;
    const cx = (saved.x ?? wa.x) + saved.width / 2;
    const cy = (saved.y ?? wa.y) + saved.height / 2;
    return cx >= wa.x && cx <= wa.x + wa.width && cy >= wa.y && cy <= wa.y + wa.height;
  });
  if (!visible) {
    return { width: Math.max(320, saved.width), height: Math.max(400, saved.height) };
  }
  return {
    x: saved.x,
    y: saved.y,
    width: Math.max(320, saved.width),
    height: Math.max(400, saved.height),
  };
}

function loadRoute(win, hashRoute = '') {
  const devUrl = process.env.XXT_DEV_URL;
  const suffix = hashRoute ? `#${hashRoute}` : '';
  if (devUrl) {
    return win.loadURL(`${devUrl}/${suffix}`);
  }
  const htmlPath = resolve(electronDir, '..', 'dist', 'index.html');
  return win.loadFile(htmlPath, hashRoute ? { hash: hashRoute } : undefined);
}

export class WindowManager {
  constructor({ store, onCloseToTrayHint }) {
    this.store = store;
    this.onCloseToTrayHint = onCloseToTrayHint;
    this.mainWindow = null;
    this.miniRestore = null;
    this.examWindow = null;
    this.quitting = false;
    this._onNativeThemeUpdated = () => {
      if (this.store.getShellPrefs().theme === 'system') {
        const bg = nativeTheme.shouldUseDarkColors ? '#0B1120' : '#EAF2FB';
        for (const win of [this.mainWindow, this.examWindow]) {
          if (win && !win.isDestroyed()) {
            try { win.setBackgroundColor(bg); } catch { /* ignore */ }
          }
        }
      }
    };
    nativeTheme.on('updated', this._onNativeThemeUpdated);
  }

  _lockNavigation(win) {
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (ev, url) => {
      const devUrl = process.env.XXT_DEV_URL;
      if (devUrl && url.startsWith(devUrl)) return;
      if (url.startsWith('file://') && url.toLowerCase().includes('index.html')) return;
      ev.preventDefault();
    });
  }

  markQuitting() {
    this.quitting = true;
  }

  applyTheme(themeMode) {
    nativeTheme.themeSource = ['light', 'dark', 'system'].includes(themeMode) ? themeMode : 'light';
    const isDark = nativeTheme.shouldUseDarkColors;
    const bg = isDark ? '#0B1120' : '#EAF2FB';
    for (const win of [this.mainWindow, this.examWindow]) {
      if (win && !win.isDestroyed()) {
        try { win.setBackgroundColor(bg); } catch { /* ignore */ }
      }
    }
  }

  createMainWindow() {
    if (this.mainWindow && !this.mainWindow.isDestroyed()) {
      this.showMainWindow();
      return this.mainWindow;
    }
    const prefs = this.store.getShellPrefs();
    nativeTheme.themeSource = prefs.theme;
    const isDark = nativeTheme.shouldUseDarkColors;
    const bounds = clampBoundsToDisplays(this.store.getWindowBounds('main'), 1240, 800);

    const win = new BrowserWindow({
      ...bounds,
      minWidth: 960,
      minHeight: 640,
      frame: false,
      titleBarStyle: 'hidden',
      show: false,
      backgroundColor: isDark ? '#0B1120' : '#EAF2FB',
      icon: resolveIconPath('icon.ico'),
      title: '学习通桌面端',
      webPreferences: {
        preload: join(electronDir, 'preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
      },
    });

    this.mainWindow = win;
    this._lockNavigation(win);

    let saveTimer = null;
    const scheduleSave = () => {
      if (this.miniRestore || win.isDestroyed() || win.isMaximized() || win.isMinimized()) return;
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        if (!this.miniRestore && !win.isDestroyed() && !win.isMaximized() && !win.isMinimized()) {
          this.store.setWindowBounds('main', win.getBounds());
        }
      }, 300);
    };
    win.on('resize', scheduleSave);
    win.on('move', scheduleSave);
    win.on('moved', () => {
      if (!this.miniRestore || win.isDestroyed()) return;
      const b = win.getBounds();
      const area = screen.getDisplayMatching(b).workArea;
      const snap = (value, min, max) => Math.abs(value - min) < 14 ? min : Math.abs(value - max) < 14 ? max : value;
      const x = snap(b.x, area.x, area.x + area.width - b.width);
      const y = snap(b.y, area.y, area.y + area.height - b.height);
      if (x !== b.x || y !== b.y) win.setPosition(x, y);
    });
    win.webContents.on('did-start-loading', () => this.setMini(false));
    win.on('maximize', () => this.sendTo(win, 'window:maximized', true));
    win.on('unmaximize', () => this.sendTo(win, 'window:maximized', false));

    win.once('ready-to-show', () => {
      if (!win.isDestroyed()) win.show();
    });

    win.on('close', (ev) => {
      if (this.quitting) return;
      const curPrefs = this.store.getShellPrefs();
      if (curPrefs.closeBehavior === 'tray') {
        ev.preventDefault();
        win.hide();
        if (!curPrefs.trayHintShown) {
          this.store.setShellPrefs({ trayHintShown: true });
          if (typeof this.onCloseToTrayHint === 'function') {
            this.onCloseToTrayHint();
          }
        }
      } else {
        this.closeExamCompanion();
      }
    });

    win.on('closed', () => {
      clearTimeout(saveTimer);
      this.miniRestore = null;
      if (this.mainWindow === win) this.mainWindow = null;
    });

    loadRoute(win, '');
    return win;
  }

  setMini(enabled, opacity) {
    const win = this.mainWindow;
    if (!win || win.isDestroyed()) return false;
    if (enabled && !this.miniRestore) {
      const bounds = win.getNormalBounds();
      const area = screen.getDisplayMatching(win.getBounds()).workArea;
      this.miniRestore = { bounds, maximized: win.isMaximized() };
      if (win.isMaximized()) win.unmaximize();
      win.setMinimumSize(340, 210);
      win.setBounds({ x: area.x + area.width - 376, y: area.y + 24, width: 352, height: 224 });
      win.setResizable(false);
      win.setMaximizable(false);
      win.setAlwaysOnTop(true, 'floating');
    } else if (!enabled && this.miniRestore) {
      const { bounds, maximized } = this.miniRestore;
      this.miniRestore = null;
      win.setOpacity(1);
      win.setAlwaysOnTop(false);
      win.setResizable(true);
      win.setMaximizable(true);
      win.setMinimumSize(960, 640);
      win.setBounds(bounds);
      if (maximized) win.maximize();
      this.sendTo(win, 'window:miniClosed');
    }
    if (enabled && Number.isFinite(opacity)) win.setOpacity(Math.max(0.6, Math.min(1, opacity)));
    return Boolean(this.miniRestore);
  }

  showMainWindow(navigateTab = '') {
    const win = this.mainWindow && !this.mainWindow.isDestroyed()
      ? this.mainWindow
      : this.createMainWindow();
    if (win.isMinimized()) win.restore();
    this.setMini(false);
    win.show();
    win.focus();
    if (navigateTab) {
      if (win.webContents.isLoading()) {
        win.webContents.once('did-finish-load', () => {
          this.sendTo(win, 'window:navigate', navigateTab);
        });
      } else {
        this.sendTo(win, 'window:navigate', navigateTab);
      }
    }
    return win;
  }

  isMainWindowFocused() {
    return Boolean(this.mainWindow && !this.mainWindow.isDestroyed() && this.mainWindow.isVisible() && this.mainWindow.isFocused());
  }

  openExamCompanion() {
    if (this.examWindow && !this.examWindow.isDestroyed()) {
      if (this.examWindow.isMinimized()) this.examWindow.restore();
      this.examWindow.show();
      this.examWindow.focus();
      return this.examWindow;
    }

    const prefs = this.store.getShellPrefs();
    const isDark = nativeTheme.shouldUseDarkColors;
    const primary = screen.getPrimaryDisplay().workArea;
    const defaultW = 400;
    const defaultH = Math.min(820, Math.max(600, primary.height - 48));
    const saved = this.store.getWindowBounds('examCompanion');
    const bounds = saved
      ? clampBoundsToDisplays(saved, defaultW, defaultH)
      : {
          x: Math.max(primary.x, primary.x + primary.width - defaultW - 18),
          y: primary.y + Math.round((primary.height - defaultH) / 2),
          width: defaultW,
          height: defaultH,
        };

    const win = new BrowserWindow({
      ...bounds,
      minWidth: 330,
      minHeight: 460,
      frame: false,
      titleBarStyle: 'hidden',
      alwaysOnTop: prefs.examCompanionAlwaysOnTop !== false,
      skipTaskbar: false,
      show: false,
      backgroundColor: isDark ? '#0B1120' : '#EAF2FB',
      icon: resolveIconPath('icon.ico'),
      title: '考试辅助核对卡 · 学习通桌面端',
      webPreferences: {
        preload: join(electronDir, 'preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
        spellcheck: false,
      },
    });

    if (prefs.examCompanionAlwaysOnTop !== false) {
      win.setAlwaysOnTop(true, 'floating');
    }

    this.examWindow = win;
    this._lockNavigation(win);
    let saveTimer = null;
    const scheduleSave = () => {
      if (win.isDestroyed() || win.isMinimized()) return;
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => {
        if (!win.isDestroyed() && !win.isMinimized()) {
          this.store.setWindowBounds('examCompanion', win.getBounds());
        }
      }, 300);
    };
    win.on('resize', scheduleSave);
    win.on('move', scheduleSave);
    win.once('ready-to-show', () => {
      if (!win.isDestroyed()) win.show();
    });
    win.on('closed', () => {
      if (this.examWindow === win) this.examWindow = null;
    });

    loadRoute(win, '/exam-companion');
    return win;
  }

  closeExamCompanion() {
    if (this.examWindow && !this.examWindow.isDestroyed()) {
      this.examWindow.close();
    }
  }

  toggleExamCompanion() {
    if (this.examWindow && !this.examWindow.isDestroyed() && this.examWindow.isVisible()) {
      this.examWindow.hide();
      return false;
    }
    this.openExamCompanion();
    return true;
  }

  setExamAlwaysOnTop(flag, options = {}) {
    const val = Boolean(flag);
    this.store.setShellPrefs({ examCompanionAlwaysOnTop: val });
    if (this.examWindow && !this.examWindow.isDestroyed()) {
      this.examWindow.setAlwaysOnTop(val, val ? 'floating' : 'normal');
    }
    if (!options.silent) {
      this.broadcast('shell:prefsChanged', this.store.getShellPrefs());
    }
    return val;
  }

  sendTo(win, channel, payload) {
    if (win && !win.isDestroyed() && !win.webContents.isDestroyed()) {
      try { win.webContents.send(channel, payload); } catch { /* ignore */ }
    }
  }

  broadcast(channel, payload) {
    this.sendTo(this.mainWindow, channel, payload);
    this.sendTo(this.examWindow, channel, payload);
  }
}
