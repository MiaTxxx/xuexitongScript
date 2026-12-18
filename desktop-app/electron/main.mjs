import { app, Menu } from 'electron';
import { ApiProxy } from './api-proxy.mjs';
import { LocalEngineManager } from './engine-manager.mjs';
import { registerIpcHandlers } from './ipc-handlers.mjs';
import { DesktopStore, LOCAL_PROFILE_ID } from './profile-store.mjs';
import { SseHub } from './sse-hub.mjs';
import { TrayAndNotifier } from './tray-notifier.mjs';
import { WindowManager } from './window-manager.mjs';

if (process.platform === 'win32') {
  app.setAppUserModelId('com.miatxxx.xuexitong.desktop');
}

const gotSingleLock = app.requestSingleInstanceLock();
if (!gotSingleLock) {
  app.quit();
  process.exit(0);
}

let store;
let engine;
let apiProxy;
let sseHub;
let windowManager;
let trayNotifier;
let isShuttingDown = false;

async function gracefulQuit() {
  if (isShuttingDown) return;
  isShuttingDown = true;
  windowManager?.markQuitting();
  sseHub?.unsubscribe();
  trayNotifier?.destroy();
  try {
    await engine?.stop();
  } catch (err) {
    console.error('[main] 停止本地引擎时发生错误:', err);
  }
  app.exit(0);
}

app.on('second-instance', () => {
  windowManager?.showMainWindow();
});

app.on('before-quit', (ev) => {
  if (!isShuttingDown) {
    ev.preventDefault();
    gracefulQuit();
  }
});

app.on('window-all-closed', () => {
  const prefs = store?.getShellPrefs();
  if (prefs?.closeBehavior === 'quit') {
    gracefulQuit();
  }
});

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);

  store = new DesktopStore();
  windowManager = new WindowManager({
    store,
    onCloseToTrayHint: () => trayNotifier?.showTrayHint(),
  });

  engine = new LocalEngineManager({
    onStatusChange: (status) => {
      windowManager.broadcast('engine:status', status);
      const active = store.getActive();
      if (active.activeProfileId === LOCAL_PROFILE_ID) {
        if (status.state === 'ready' && sseHub) {
          sseHub.subscribe(LOCAL_PROFILE_ID, active.actAs);
        } else if (status.state === 'error' && trayNotifier) {
          trayNotifier.resetContext(LOCAL_PROFILE_ID, '本地引擎');
        }
      }
    },
  });

  apiProxy = new ApiProxy({ store, engine });

  sseHub = new SseHub({
    apiProxy,
    onState: ({ profileId, actAs, state, replay }) => {
      windowManager.broadcast('sse:state', { profileId, actAs, state });
      const profile = store.listProfiles().profiles.find((p) => p.id === profileId);
      trayNotifier.handleStateUpdate({
        profileId,
        profileLabel: profile?.name || '本地引擎',
        state,
        replay,
      });
    },
    onStatus: (payload) => {
      windowManager.broadcast('sse:status', payload);
      if (payload && (payload.status === 'auth_required' || payload.status === 'error') && trayNotifier) {
        const profile = store.listProfiles().profiles.find((p) => p.id === payload.profileId);
        trayNotifier.resetContext(payload.profileId, profile?.name || '本地引擎');
      }
    },
    onInvalidActAs: (profileId) => {
      store.setActAs('', profileId);
      const active = store.getActive();
      if (active.activeProfileId === profileId) {
        windowManager.broadcast('window:activeChanged', { activeProfileId: profileId, actAs: '' });
        sseHub.subscribe(profileId, '', { force: true });
      }
    },
  });

  trayNotifier = new TrayAndNotifier({
    store,
    windowManager,
    onTogglePause: async () => {
      const active = store.getActive();
      await apiProxy.request({
        profileId: active.activeProfileId,
        method: 'POST',
        path: '/api/session/control',
        body: { action: 'pause' },
        actAs: active.actAs,
      });
    },
    onQuit: () => gracefulQuit(),
  });

  registerIpcHandlers({ store, engine, apiProxy, sseHub, windowManager, trayNotifier });

  trayNotifier.init();
  windowManager.createMainWindow();

  // 立即异步拉起隔离的本地引擎（若当前即处于本地模式则完成后自动连 SSE）
  const startRes = await engine.start();
  const active = store.getActive();
  if (active.activeProfileId === LOCAL_PROFILE_ID) {
    if (startRes.state === 'ready') {
      sseHub.subscribe(LOCAL_PROFILE_ID, active.actAs);
    }
  } else {
    sseHub.subscribe(active.activeProfileId, active.actAs);
  }
});
