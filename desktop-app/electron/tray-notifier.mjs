import { app, Menu, nativeImage, Notification, Tray } from 'electron';
import { resolveIconPath } from './window-manager.mjs';

export class TrayAndNotifier {
  constructor({ store, windowManager, onTogglePause, onQuit }) {
    this.store = store;
    this.windowManager = windowManager;
    this.onTogglePause = onTogglePause;
    this.onQuit = onQuit;
    this.tray = null;
    this.lastSnapshotKey = '';
    this.prevTrack = {
      profileId: '',
      targetUserId: '',
      sessionState: '',
      crashed: false,
      isExam: false,
      pendingConfirmId: '',
      examUpdatedAt: '',
      examItemCount: 0,
      loggedIn: null,
      lastCompletedKey: '',
      lastQueueLogKey: '',
      active: false,
      courseName: '',
      profileLabel: '本地引擎',
    };
    this.cooldown = new Map();
  }

  init() {
    const iconFile = resolveIconPath('tray.png') || resolveIconPath('icon.png');
    const img = iconFile ? nativeImage.createFromPath(iconFile) : nativeImage.createEmpty();
    this.tray = new Tray(img);
    this.tray.setToolTip('学习通桌面端');
    this.tray.on('click', () => this.windowManager.showMainWindow());
    this.tray.on('double-click', () => this.windowManager.showMainWindow());
    this.rebuildMenu();
    this.syncOpenAtLogin(this.store.getShellPrefs().openAtLogin);
  }

  destroy() {
    if (this.tray) {
      this.tray.destroy();
      this.tray = null;
    }
  }

  syncOpenAtLogin(enabled) {
    if (process.platform !== 'win32' && process.platform !== 'darwin') return;
    try {
      app.setLoginItemSettings({ openAtLogin: Boolean(enabled) });
    } catch {
      // ignore in unsigned/restricted dev environment
    }
  }

  showTrayHint() {
    this._notifyRaw({
      title: '学习通桌面端仍在后台运行',
      body: '已最小化到系统托盘，后台任务会继续执行；右键托盘图标可随时完全退出。',
      force: true,
      tab: 'dashboard',
    });
  }

  rebuildMenu() {
    if (!this.tray) return;
    const t = this.prevTrack;
    const statusLabel = t.active
      ? `运行中：${(t.courseName || '课程任务').slice(0, 18)}`
      : `${t.profileLabel} · 空闲`;
    const menu = Menu.buildFromTemplate([
      { label: statusLabel, enabled: false },
      { type: 'separator' },
      { label: '打开主窗口', click: () => this.windowManager.showMainWindow() },
      { label: '显示 / 隐藏考试核对副窗', click: () => this.windowManager.toggleExamCompanion() },
      {
        label: t.sessionState === 'paused' ? '恢复后台播放' : '暂停后台播放',
        enabled: Boolean(t.active && !t.isExam && t.sessionState !== 'exam_waiting' && t.sessionState !== 'exam_ready' && t.sessionState !== 'exam_assist'),
        click: () => this.onTogglePause(),
      },
      { type: 'separator' },
      { label: '完全退出', click: () => this.onQuit() },
    ]);
    this.tray.setContextMenu(menu);
    this.tray.setToolTip(`学习通桌面端 — ${statusLabel}`);
  }

  _updateTrayIcon(active) {
    if (!this.tray) return;
    const file = resolveIconPath(active ? 'tray-active.png' : 'tray.png') || resolveIconPath('icon.png');
    if (file) {
      this.tray.setImage(nativeImage.createFromPath(file));
    }
  }

  _notifyRaw({ key = '', title, body, force = false, tab = 'dashboard', openExamCompanion = false }) {
    if (!Notification.isSupported()) return;
    if (!force && key) {
      const now = Date.now();
      if (this.cooldown.size > 100) {
        for (const [k, ts] of this.cooldown.entries()) {
          if (now - ts > 60000) this.cooldown.delete(k);
        }
      }
      const last = this.cooldown.get(key) || 0;
      if (now - last < 8000) return;
      this.cooldown.set(key, now);
    }
    try {
      const n = new Notification({
        title,
        body,
        icon: resolveIconPath('icon.png'),
        silent: false,
      });
      n.on('click', () => {
        if (openExamCompanion) {
          this.windowManager.openExamCompanion();
        } else {
          this.windowManager.showMainWindow(tab);
        }
      });
      n.show();
    } catch {
      // ignore toast errors
    }
  }

  _notifyEvent(eventName, payload) {
    const prefs = this.store.getShellPrefs();
    if (!prefs.notifyEnabled) return;
    if (prefs.notifyEvents && prefs.notifyEvents[eventName] === false) return;
    if (eventName !== 'examBatchReady' && this.windowManager.isMainWindowFocused()) return;
    this._notifyRaw(payload);
  }

  resetContext(profileId = '', profileLabel = '本地引擎') {
    const iconChanged = Boolean(this.prevTrack.active);
    this.prevTrack = {
      profileId: String(profileId || ''),
      targetUserId: '',
      sessionState: 'idle',
      crashed: false,
      isExam: false,
      pendingConfirmId: '',
      examUpdatedAt: '',
      examItemCount: 0,
      loggedIn: null,
      lastCompletedKey: '',
      lastQueueLogKey: '',
      active: false,
      courseName: '',
      profileLabel: String(profileLabel || '本地引擎'),
    };
    if (iconChanged) this._updateTrayIcon(false);
    this.rebuildMenu();
  }

  handleStateUpdate({ profileId, profileLabel, state, replay }) {
    const sess = state?.session || {};
    const tel = sess.telemetry || {};
    const targetUserId = String(state?.targetUser?.id || state?.user?.id || '');
    const active = Boolean(sess.active);
    const isExam = Boolean(active && (sess.mode === 'exam' || tel.mode === 'exam'));
    const crashed = Boolean(sess.crashed);
    const sessionState = String(tel.state || (active ? 'running' : 'idle'));
    const courseName = String(sess.courseName || tel.title || '');
    const pendingConfirmId = Array.isArray(sess.pendingConfirm?.answers) && sess.pendingConfirm.answers.length
      ? String(sess.pendingConfirm.requestId || `${courseName}:${sess.pendingConfirm.answers.length}`)
      : '';
    const examUpdatedAt = String(sess.examReport?.updatedAt || '');
    const examItemCount = Array.isArray(sess.examReport?.items) ? sess.examReport.items.length : 0;
    const loggedIn = state?.login?.checked ? Boolean(state.login.loggedIn) : null;
    const completedStamp = String(sess.lastCompleted?.completedTime || sess.lastCompleted?.at || '');
    const lastCompletedKey = completedStamp
      ? `${sess.lastCompleted?.courseName || ''}@${completedStamp}`
      : '';
    const logs = Array.isArray(state?.logs) ? state.logs : [];
    const lastQueueLog = [...logs].reverse().find((l) => typeof l?.message === 'string' && l.message.includes('[自动接力] 已自动启动'));
    const lastQueueLogKey = lastQueueLog ? `${lastQueueLog.time || ''}|${lastQueueLog.message}` : '';

    const prev = this.prevTrack;
    const sameContext = prev.profileId === profileId && prev.targetUserId === targetUserId && !replay;

    if (sameContext) {
      if (lastCompletedKey && lastCompletedKey !== prev.lastCompletedKey) {
        this._notifyEvent('courseCompleted', {
          key: `done:${profileId}:${targetUserId}:${lastCompletedKey}`,
          title: `课程已完成（${profileLabel}）`,
          body: `《${sess.lastCompleted?.courseName || courseName || '当前课程'}》已全部学习完成。`,
          tab: 'dashboard',
        });
      }
      if (lastQueueLogKey && lastQueueLogKey !== prev.lastQueueLogKey) {
        this._notifyEvent('queueDispatched', {
          key: `queue:${profileId}:${targetUserId}:${lastQueueLogKey}`,
          title: `自动接力已开刷（${profileLabel}）`,
          body: lastQueueLog.message.slice(0, 110),
          tab: 'dashboard',
        });
      }
      if (pendingConfirmId && pendingConfirmId !== prev.pendingConfirmId) {
        const cnt = sess.pendingConfirm?.answers?.length || 0;
        this._notifyEvent('subjectiveConfirm', {
          key: `confirm:${pendingConfirmId}`,
          title: `测验答案待确认提交`,
          body: `《${courseName}》共 ${cnt} 题已填好，请点击确认提交或跳过。`,
          tab: 'dashboard',
        });
      }
      if ((crashed && !prev.crashed) || (sessionState === 'stopped' && prev.sessionState && prev.sessionState !== 'stopped' && prev.sessionState !== 'idle' && active)) {
        const lastLog = logs.length ? logs[logs.length - 1].message : (crashed ? '后台浏览器意外退出，请检查实时日志' : '会话已暂停，请检查实时日志');
        this._notifyEvent('pausedOrError', {
          key: `stop:${profileId}:${targetUserId}:${crashed ? 'crash' : 'stop'}:${courseName}`,
          title: crashed ? `浏览器异常退出（${profileLabel}）` : `任务已暂停或异常（${profileLabel}）`,
          body: String(lastLog).slice(0, 110),
          tab: 'dashboard',
        });
      }
      if (loggedIn === false && prev.loggedIn === true) {
        this._notifyEvent('loginExpired', {
          key: `login:${profileId}:${targetUserId}`,
          title: `学习通登录态已失效`,
          body: `环境「${profileLabel}」账号 ${targetUserId || '当前账号'} 需要重新扫码或导入 Cookie。`,
          tab: 'login',
        });
      }
      if (examItemCount > 0 && (examUpdatedAt !== prev.examUpdatedAt || examItemCount !== prev.examItemCount)) {
        const c = sess.examReport?.counts || {};
        const risk = (c.error || 0) + (c.arbitrated || 0) + (c.majority || 0);
        this._notifyEvent('examBatchReady', {
          key: `exam:${examUpdatedAt}:${examItemCount}`,
          title: `考试辅助已更新核对卡（共 ${examItemCount} 题）`,
          body: risk > 0 ? `含 ${risk} 道存疑/异常题已置顶，请在考场核对后手动交卷。` : '当前题目均已处理完毕，请人工核对后交卷。',
          openExamCompanion: true,
        });
      }
    }

    const menuChanged = prev.active !== active || prev.isExam !== isExam || prev.courseName !== courseName || prev.sessionState !== sessionState || prev.profileLabel !== profileLabel;
    const iconChanged = prev.active !== active;

    this.prevTrack = {
      profileId,
      targetUserId,
      profileLabel,
      sessionState,
      crashed,
      isExam,
      pendingConfirmId,
      examUpdatedAt,
      examItemCount,
      loggedIn: sameContext ? (loggedIn ?? prev.loggedIn) : loggedIn,
      lastCompletedKey,
      lastQueueLogKey,
      active,
      courseName,
    };

    if (iconChanged) this._updateTrayIcon(active);
    if (menuChanged) this.rebuildMenu();
  }
}
