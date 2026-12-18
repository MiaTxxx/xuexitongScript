import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, Copy, Loader2, Lock, RefreshCw, WifiOff, X } from 'lucide-react';
import type {
  LocalEngineStatus,
  NavTab,
  PublicAppState,
  ServerProfile,
  ShellPrefs,
  SseConnectionStatus,
} from '../shared/types';
import { GlacierBackdrop } from './components/GlacierVisuals';
import { RemoteLoginModal } from './components/RemoteLoginModal';
import { applyAppearance } from './utils/appearance';
import { Sidebar } from './components/Sidebar';
import { TitleBar } from './components/TitleBar';
import { ToastStack, type ToastMessage } from './components/Toast';
import { AdminPage } from './pages/AdminPage';
import { CoursesPage } from './pages/CoursesPage';
import { DashboardPage } from './pages/DashboardPage';
import { ExamPage } from './pages/ExamPage';
import { LedgerPage } from './pages/LedgerPage';
import { LoginPage } from './pages/LoginPage';
import { OverviewPage } from './pages/OverviewPage';
import { SettingsPage } from './pages/SettingsPage';
import { createApiClient } from './services/client';

const DEFAULT_PREFS: ShellPrefs = {
  theme: 'light',
  density: 'standard',
  accent: 'blue',
  scale: 100,
  reduceMotion: false,
  glass: true,
  closeBehavior: 'tray',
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

const DEFAULT_ENGINE: LocalEngineStatus = {
  state: 'starting',
  port: null,
  pid: null,
  manifestVersion: '',
  dataDir: '',
  error: '',
  authenticated: false,
};

export function App() {
  const [profiles, setProfiles] = useState<ServerProfile[]>([
    { id: 'local', name: '本地引擎', kind: 'local', baseUrl: 'http://127.0.0.1', username: 'admin', hasSavedPassword: true, autoLogin: true, createdAt: '' },
  ]);
  const [activeProfileId, setActiveProfileId] = useState('local');
  const [actAs, setActAs] = useState('');
  const [mini, setMini] = useState(false);
  const mainRef = useRef<HTMLElement>(null);
  const [activeTab, setActiveTab] = useState<NavTab>('dashboard');
  useEffect(() => { mainRef.current?.scrollTo(0, 0); }, [activeTab]);
  const [shellPrefs, setShellPrefs] = useState<ShellPrefs>(DEFAULT_PREFS);
  const [engineStatus, setEngineStatus] = useState<LocalEngineStatus>(DEFAULT_ENGINE);
  const [sseStatus, setSseStatus] = useState<SseConnectionStatus>('connecting');
  const [sseDetail, setSseDetail] = useState('');
  const [appState, setAppState] = useState<PublicAppState | null>(null);
  const recentRef = useRef<{ key: string; courses: Array<{
    name: string; started: number; finished?: number; totalUnits?: number;
  }> }>({ key: '', courses: [] });
  const [modalState, setModalState] = useState<{ open: boolean; mode: 'create' | 'edit' | 'login'; profile: ServerProfile | null }>({
    open: false,
    mode: 'create',
    profile: null,
  });
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [selfResetCred, setSelfResetCred] = useState<{ profileName: string; userId: string; password: string } | null>(null);
  const toastSeq = useRef(1);
  const toastTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const activeProfileRef = useRef('local');
  const actAsRef = useRef('');
  const switchSeqRef = useRef(0);

  const syncActiveRefs = useCallback((profileId: string, nextActAs: string) => {
    activeProfileRef.current = profileId;
    actAsRef.current = nextActAs;
    setActiveProfileId(profileId);
    setActAs(nextActAs);
  }, []);

  useEffect(() => {
    const timers = toastTimersRef.current;
    return () => {
      for (const t of timers) clearTimeout(t);
      timers.clear();
    };
  }, []);

  useEffect(() => window.xxtDesktop.window.onMiniClosed(() => setMini(false)), []);
  useEffect(() => {
    if (mini && (activeTab !== 'dashboard' || !appState || sseStatus !== 'connected' || appState.session.mode === 'exam')) {
      void window.xxtDesktop.window.setMini(false);
    }
  }, [mini, activeTab, appState, sseStatus]);

  const notify = useCallback((tone: 'ok' | 'err' | 'info', text: string) => {
    const id = toastSeq.current++;
    setToasts((prev) => [...prev.slice(-3), { id, tone, text }]);
    const timer = setTimeout(() => {
      toastTimersRef.current.delete(timer);
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3600);
    toastTimersRef.current.add(timer);
  }, []);

  useEffect(() => applyAppearance(shellPrefs), [shellPrefs]);

  // 应用 Windows 11 Fluent 主题（light / dark / system）
  useEffect(() => {
    const apply = (mode: ShellPrefs['theme']) => {
      const dark = mode === 'dark' || (mode === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
      document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
    };
    apply(shellPrefs.theme);
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = () => { if (shellPrefs.theme === 'system') apply('system'); };
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, [shellPrefs.theme]);

  const refreshProfiles = useCallback(async () => {
    const res = await window.xxtDesktop.profile.list();
    setProfiles(res.profiles);
    syncActiveRefs(res.activeProfileId, res.actAs);
    return res;
  }, [syncActiveRefs]);

  useEffect(() => {
    if (appState && appState.user.role !== 'admin' && activeTab === 'admin') {
      setActiveTab('dashboard');
    }
  }, [appState, activeTab]);

  useEffect(() => {
    let mounted = true;
    (async () => {
      const [pRes, prefs, eng] = await Promise.all([
        window.xxtDesktop.profile.list(),
        window.xxtDesktop.shell.getPrefs(),
        window.xxtDesktop.engine.status(),
      ]);
      if (!mounted) return;
      setProfiles(pRes.profiles);
      syncActiveRefs(pRes.activeProfileId, pRes.actAs);
      setShellPrefs(prefs);
      setEngineStatus(eng);
      await window.xxtDesktop.sse.subscribe(pRes.activeProfileId, pRes.actAs);
    })();

    const offState = window.xxtDesktop.sse.onState((payload) => {
      if (payload.profileId === activeProfileRef.current && payload.actAs === actAsRef.current) {
        // 仅记录当前账号在本次连接期间观察到的课程，不保存课程链接。
        const { session, targetUser } = payload.state;
        const key = JSON.stringify([payload.profileId, targetUser.id, payload.state.login.userName]);
        if (key !== recentRef.current.key) recentRef.current = { key, courses: [] };
        const { courses } = recentRef.current;
        const current = courses[0];
        if (session.active && session.mode !== 'exam' && session.courseName) {
          const name = session.courseName;
          const started = current?.name === name && !current.finished ? current.started : Date.now();
          const totalUnits = session.telemetry?.totalUnits || session.courseProgress?.totalUnits;
          recentRef.current.courses = [{ name, started, totalUnits }, ...courses.filter(item => item.name !== name)].slice(0, 4);
        } else if (current && !current.finished) {
          if (session.lastCompleted?.courseName === current.name) {
            recentRef.current.courses = [{ ...current, finished: Date.now() }, ...courses.slice(1)];
          } else {
            recentRef.current.courses = courses.slice(1);
          }
        }
        setAppState(payload.state);
        setSseStatus('connected');
        setSseDetail('');
      }
    });
    const offStatus = window.xxtDesktop.sse.onStatus((payload) => {
      const sameAct = payload.actAs === undefined || payload.actAs === actAsRef.current;
      if (payload.profileId === activeProfileRef.current && sameAct) {
        setSseStatus(payload.status);
        setSseDetail(payload.detail || '');
      }
    });
    const offEngine = window.xxtDesktop.engine.onStatus((st) => {
      setEngineStatus(st);
    });
    const offPrefs = window.xxtDesktop.shell.onPrefsChanged((p) => setShellPrefs(p));
    const offNav = window.xxtDesktop.window.onNavigate((tab) => setActiveTab(tab));
    const offActive = window.xxtDesktop.window.onActiveChanged((a) => {
      const changed = Boolean(a.reset) || a.activeProfileId !== activeProfileRef.current || a.actAs !== actAsRef.current;
      syncActiveRefs(a.activeProfileId, a.actAs);
      window.xxtDesktop.profile.list().then((r) => {
        if (mounted) setProfiles(r.profiles);
      }).catch(() => {});
      if (changed) {
        setAppState(null);
        setSseStatus('connecting');
        setSseDetail('');
      }
    });

    return () => {
      mounted = false;
      offState();
      offStatus();
      offEngine();
      offPrefs();
      offNav();
      offActive();
    };
  }, [syncActiveRefs]);

  const activeProfile = useMemo(
    () => profiles.find((p) => p.id === activeProfileId) || profiles[0],
    [profiles, activeProfileId],
  );
  const isLocal = activeProfileId === 'local';
  const api = useMemo(() => createApiClient(activeProfileId, actAs), [activeProfileId, actAs]);

  const handleSelectProfile = useCallback(async (id: string, force = false) => {
    if (!force && id === activeProfileRef.current) {
      if (sseStatus !== 'connected') {
        setSseStatus('connecting');
        setSseDetail('');
        await window.xxtDesktop.sse.subscribe(id, actAsRef.current, true);
      }
      return;
    }
    const seq = ++switchSeqRef.current;
    const prevProfileId = activeProfileRef.current;
    const prevActAs = actAsRef.current;
    const targetActAs = id === prevProfileId ? prevActAs : '';
    syncActiveRefs(id, targetActAs);
    setAppState(null);
    setSseStatus('connecting');
    setSseDetail('');
    try {
      const res = await window.xxtDesktop.profile.activate(id);
      if (seq !== switchSeqRef.current) return;
      syncActiveRefs(res.activeProfileId, res.actAs);
      if (res.actAs !== targetActAs) {
        await window.xxtDesktop.sse.subscribe(res.activeProfileId, res.actAs);
      }
    } catch (err) {
      if (seq !== switchSeqRef.current) return;
      syncActiveRefs(prevProfileId, prevActAs);
      notify('err', err instanceof Error ? err.message : '切换环境失败');
    }
  }, [notify, sseStatus, syncActiveRefs]);

  const handleDeleteProfile = useCallback(
    async (p: ServerProfile) => {
      if (!window.confirm(`确定删除远程服务器档案「${p.name}」吗？（不会影响远程服务器本身）`)) return;
      const deletingActive = p.id === activeProfileRef.current;
      if (deletingActive) {
        syncActiveRefs('local', '');
        setAppState(null);
        setSseStatus('connecting');
        setSseDetail('');
      }
      await window.xxtDesktop.profile.delete(p.id);
      const res = await window.xxtDesktop.profile.list();
      setProfiles(res.profiles);
      if (deletingActive) {
        syncActiveRefs(res.activeProfileId, res.actAs);
      }
      notify('info', `已移除档案「${p.name}」`);
    },
    [notify, syncActiveRefs],
  );

  const handleChangeActAs = useCallback(
    async (userId: string, targetTab?: NavTab) => {
      const clean = userId === appState?.user?.id ? '' : userId;
      if (clean === actAsRef.current) {
        if (targetTab) setActiveTab(targetTab);
        return;
      }
      syncActiveRefs(activeProfileRef.current, clean);
      setAppState(null);
      setSseStatus('connecting');
      setSseDetail('');
      const res = await window.xxtDesktop.profile.setActAs(clean);
      syncActiveRefs(activeProfileRef.current, res.actAs);
      if (targetTab) setActiveTab(targetTab);
      notify('info', clean ? `已切换代管账号：${clean}` : '已切回管理员自己');
    },
    [appState?.user?.id, notify, syncActiveRefs],
  );

  const handleUpdateShellPrefs = useCallback(async (patch: Partial<ShellPrefs>) => {
    const next = await window.xxtDesktop.shell.setPrefs(patch);
    setShellPrefs(next);
  }, []);

  const handleCycleTheme = useCallback(() => {
    const order: ShellPrefs['theme'][] = ['light', 'dark', 'system'];
    const next = order[(order.indexOf(shellPrefs.theme) + 1) % order.length];
    handleUpdateShellPrefs({ theme: next });
  }, [shellPrefs.theme, handleUpdateShellPrefs]);

  const actAsLabel = actAs && appState?.targetUser?.id !== appState?.user?.id
    ? `${appState?.targetUser?.displayName || actAs} (${actAs})`
    : '';

  const showLocalError = isLocal && engineStatus.state === 'error' && !appState;
  const showLocalBooting = isLocal && (engineStatus.state === 'starting' || engineStatus.state === 'stopped') && !appState;
  const showRemoteAuth = !isLocal && sseStatus === 'auth_required';

  return (
    <div data-mini={mini} className="glacier-shell flex flex-col w-full h-full overflow-hidden">
      <GlacierBackdrop />
      <TitleBar
        profiles={profiles}
        activeProfileId={activeProfileId}
        engineStatus={engineStatus}
        sseStatus={sseStatus}
        concurrency={appState?.config?.concurrency}
        queuePending={appState?.user?.role === 'admin' ? (appState?.queueBrief?.allPending || 0) : (appState?.queueBrief?.myPending || 0)}
        actAsLabel={actAsLabel}
        theme={shellPrefs.theme}
        onSelectProfile={(id) => handleSelectProfile(id)}
        onAddRemote={() => setModalState({ open: true, mode: 'create', profile: null })}
        onEditRemote={(p) => setModalState({ open: true, mode: 'edit', profile: p })}
        onDeleteRemote={handleDeleteProfile}
        onClearActAs={() => handleChangeActAs('')}
        onOpenQueue={() => setActiveTab('courses')}
        onCycleTheme={handleCycleTheme}
      />

      <div className="relative z-10 flex flex-1 min-h-0 overflow-hidden">
        <Sidebar
          activeTab={activeTab}
          onSelectTab={setActiveTab}
          state={appState}
          actAs={actAs}
          onChangeActAs={(uid) => handleChangeActAs(uid)}
          isLocal={isLocal}
        />

        {/* 冰川磨砂玻璃内容主画布 */}
        <main ref={mainRef}
          className="fl-canvas-surface flex-1 min-w-0 h-full overflow-y-auto px-6 py-5 rounded-tl-[16px] border-t border-l"
          style={{ borderColor: 'var(--fl-border)' }}
        >
          {/* 管理员重置自身密码凭据保留条（即使触发重登也始终可见） */}
          {selfResetCred && (
            <div
              className="mb-3 fl-card px-4 py-3 flex flex-wrap items-center justify-between gap-3 border-l-4 selectable"
              style={{ borderLeftColor: 'var(--fl-ok)', background: 'var(--fl-ok-soft)' }}
            >
              <div className="text-[12.5px]">
                <div className="font-semibold" style={{ color: 'var(--fl-ok)' }}>
                  已重置「{selfResetCred.profileName}」当前管理员密码（请妥善保存）
                </div>
                <div className="font-mono mt-1">
                  用户名：<strong>{selfResetCred.userId}</strong> &nbsp;·&nbsp; 新密码：<strong>{selfResetCred.password}</strong>
                </div>
              </div>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  className="fl-btn fl-btn-sm"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(`用户名：${selfResetCred.userId}\n密码：${selfResetCred.password}`);
                      notify('ok', '已复制管理员新凭据到剪贴板');
                    } catch {
                      notify('err', '复制失败，请手动选中复制');
                    }
                  }}
                >
                  <Copy size={12} />
                  复制凭据
                </button>
                <button
                  type="button"
                  className="fl-btn-subtle rounded p-1 border-0 cursor-pointer"
                  aria-label="关闭凭据条"
                  onClick={() => setSelfResetCred(null)}
                >
                  <X size={14} />
                </button>
              </div>
            </div>
          )}

          {/* 本地引擎异常横幅（即使已有旧缓存状态也能一键重启恢复） */}
          {isLocal && engineStatus.state === 'error' && appState && (
            <div
              className="mb-3 px-3.5 py-2.5 rounded-[6px] flex items-center justify-between gap-2 text-[12.5px]"
              style={{ background: 'var(--fl-err-soft)', color: 'var(--fl-err)' }}
            >
              <span className="flex items-center gap-2 min-w-0">
                <AlertCircle size={14} className="shrink-0" />
                <span className="truncate">本地引擎已停止或异常：{engineStatus.error || '未知错误'}</span>
              </span>
              <button
                type="button"
                className="fl-btn fl-btn-sm fl-btn-primary shrink-0"
                onClick={() => window.xxtDesktop.engine.restart()}
              >
                <RefreshCw size={12} />
                重启本地引擎
              </button>
            </div>
          )}

          {/* 断线重连轻提示条 */}
          {sseStatus === 'reconnecting' && appState && !(isLocal && engineStatus.state === 'error') && (
            <div
              className="mb-3 px-3.5 py-2 rounded-[6px] flex items-center justify-between gap-2 text-[12.5px]"
              style={{ background: 'var(--fl-warn-soft)', color: 'var(--fl-warn)' }}
            >
              <span className="flex items-center gap-2">
                <WifiOff size={14} />
                实时连接已中断，正在自动重连…{sseDetail ? `（${sseDetail}）` : ''}
              </span>
              <button
                type="button"
                className="fl-btn fl-btn-sm"
                onClick={() => window.xxtDesktop.sse.subscribe(activeProfileId, actAs, true)}
              >
                立即重试
              </button>
            </div>
          )}

          {showLocalBooting ? (
            <div className="h-full flex flex-col items-center justify-center gap-3 text-center">
              <Loader2 size={28} className="animate-spin" style={{ color: 'var(--fl-accent-text)' }} />
              <div className="text-[15px] font-semibold">正在启动本地隔离引擎…</div>
              <div className="text-[12.5px]" style={{ color: 'var(--fl-text-secondary)' }}>
                首次运行会自动同步引擎模块至独立数据目录（不影响原有 desktop-cli 与远程服务器）
              </div>
            </div>
          ) : showLocalError ? (
            <div className="h-full flex flex-col items-center justify-center gap-3 text-center max-w-[480px] mx-auto">
              <AlertCircle size={30} style={{ color: 'var(--fl-err)' }} />
              <div className="text-[15px] font-semibold">本地引擎启动失败</div>
              <div className="text-[12.5px] break-all selectable" style={{ color: 'var(--fl-text-secondary)' }}>
                {engineStatus.error || '未知错误'}
              </div>
              <button
                type="button"
                className="fl-btn fl-btn-primary mt-1"
                onClick={() => window.xxtDesktop.engine.restart()}
              >
                <RefreshCw size={14} />
                重新启动本地引擎
              </button>
            </div>
          ) : showRemoteAuth ? (
            <div className="h-full flex flex-col items-center justify-center gap-3 text-center max-w-[420px] mx-auto">
              <Lock size={28} style={{ color: 'var(--fl-accent-text)' }} />
              <div className="text-[15px] font-semibold">需要登录远程服务器</div>
              <div className="text-[12.5px]" style={{ color: 'var(--fl-text-secondary)' }}>
                {activeProfile.name}（{activeProfile.baseUrl}）要求先完成控制台账号验证。
              </div>
              <div className="flex items-center gap-2 mt-1">
                <button
                  type="button"
                  className="fl-btn fl-btn-primary"
                  onClick={() => setModalState({ open: true, mode: 'login', profile: activeProfile })}
                >
                  立即登录
                </button>
                <button type="button" className="fl-btn" onClick={() => handleSelectProfile('local')}>
                  切回本地引擎
                </button>
              </div>
            </div>
          ) : !appState && !isLocal ? (
            <div className="h-full flex flex-col items-center justify-center gap-3 text-center max-w-[440px] mx-auto">
              <Loader2 size={26} className="animate-spin" style={{ color: 'var(--fl-accent-text)' }} />
              <div className="text-[14.5px] font-semibold">正在连接 {activeProfile.name}…</div>
              <div className="text-[12px]" style={{ color: 'var(--fl-text-tertiary)' }}>
                {activeProfile.baseUrl}{sseDetail ? ` · ${sseDetail}` : ''}
              </div>
              <div className="flex items-center gap-2 mt-1">
                <button
                  type="button"
                  className="fl-btn fl-btn-sm"
                  onClick={() => setModalState({ open: true, mode: 'edit', profile: activeProfile })}
                >
                  编辑地址 / 凭据
                </button>
                <button type="button" className="fl-btn fl-btn-sm" onClick={() => handleSelectProfile('local')}>
                  切回本地引擎
                </button>
              </div>
            </div>
          ) : (
            <div key={activeTab} className="fl-page-enter h-full min-h-0">
              {activeTab === 'dashboard' && (
                <DashboardPage
                  recent={appState ? recentRef.current.courses : []}
                  mini={mini}
                  onMini={async () => {
                    try {
                      setMini(await window.xxtDesktop.window.setMini(!mini));
                    } catch {
                      notify('err', '切换迷你窗失败');
                    }
                  }}
                  state={appState}
                  api={api}
                  profileKey={`${activeProfileId}:${actAs}`}
                  onNavigate={setActiveTab}
                  onNotify={notify}
                />
              )}
              {activeTab === 'courses' && (
                <CoursesPage
                  state={appState}
                  api={api}
                  profileKey={`${activeProfileId}:${actAs}`}
                  onNavigate={setActiveTab}
                  onNotify={notify}
                />
              )}
              {activeTab === 'exam' && (
                <ExamPage
                  key={`${activeProfileId}:${actAs}`}
                  isLocal={isLocal}
                  state={appState}
                  shellPrefs={shellPrefs}
                  api={api}
                  onSwitchToLocal={() => handleSelectProfile('local')}
                  onNotify={notify}
                />
              )}
              {activeTab === 'overview' && <OverviewPage state={appState} api={api} onNotify={notify} />}
              {activeTab === 'ledger' && (
                <LedgerPage state={appState} api={api} profileId={activeProfileId} onNotify={notify} />
              )}
              {activeTab === 'login' && <LoginPage state={appState} api={api} onNotify={notify} />}
              {activeTab === 'settings' && (
                <SettingsPage
                  state={appState}
                  activeProfile={activeProfile}
                  engineStatus={engineStatus}
                  sseStatus={sseStatus}
                  shellPrefs={shellPrefs}
                  api={api}
                  onUpdateShellPrefs={handleUpdateShellPrefs}
                  onRemoteLogout={async () => {
                    await window.xxtDesktop.auth.remoteLogout(activeProfileId);
                    setAppState(null);
                    notify('info', `已退出「${activeProfile.name}」`);
                  }}
                  onNotify={notify}
                />
              )}
              {activeTab === 'admin' && appState?.user?.role === 'admin' && (
                <AdminPage
                  api={api}
                  isLocal={isLocal}
                  currentUserId={appState.user.id}
                  actAs={actAs}
                  onActAsUser={(uid, tab) => handleChangeActAs(uid, tab)}
                  onDeletedActAsUser={() => handleChangeActAs('')}
                  onSelfPasswordReset={async (newPw) => {
                    setSelfResetCred({
                      profileName: activeProfile.name,
                      userId: appState.user.id,
                      password: newPw,
                    });
                    const relog = await window.xxtDesktop.auth.remoteLogin(
                      activeProfileId,
                      appState.user.id,
                      newPw,
                      Boolean(activeProfile.hasSavedPassword),
                    );
                    if (relog.ok) {
                      await refreshProfiles().catch(() => {});
                      notify('ok', '已重置管理员密码并自动使用新密码续登');
                    } else {
                      notify('info', '管理员密码已重置，请使用上方展示的新密码重新登录');
                    }
                  }}
                  onNotify={notify}
                />
              )}
            </div>
          )}
        </main>
      </div>

      <RemoteLoginModal
        open={modalState.open}
        mode={modalState.mode}
        initialProfile={modalState.profile}
        onClose={() => setModalState((prev) => ({ ...prev, open: false }))}
        onProfilesChanged={() => {
          window.xxtDesktop.profile.list().then((r) => setProfiles(r.profiles)).catch(() => {});
        }}
        onSavedAndConnected={async (pid, loggedIn) => {
          await refreshProfiles();
          await handleSelectProfile(pid, true);
          notify(loggedIn ? 'ok' : 'info', loggedIn ? '远程服务器已连接' : '服务器档案已保存，正在连接…');
        }}
      />

      <ToastStack items={toasts} onDismiss={(id) => setToasts((prev) => prev.filter((t) => t.id !== id))} />
    </div>
  );
}
