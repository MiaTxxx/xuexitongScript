import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, Loader2, Lock, RefreshCw, WifiOff } from 'lucide-react';
import type {
  LocalEngineStatus,
  NavTab,
  PublicAppState,
  ServerProfile,
  ShellPrefs,
  SseConnectionStatus,
} from '../shared/types';
import { RemoteLoginModal } from './components/RemoteLoginModal';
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
  const [activeTab, setActiveTab] = useState<NavTab>('dashboard');
  const [shellPrefs, setShellPrefs] = useState<ShellPrefs>(DEFAULT_PREFS);
  const [engineStatus, setEngineStatus] = useState<LocalEngineStatus>(DEFAULT_ENGINE);
  const [sseStatus, setSseStatus] = useState<SseConnectionStatus>('connecting');
  const [sseDetail, setSseDetail] = useState('');
  const [appState, setAppState] = useState<PublicAppState | null>(null);
  const [modalState, setModalState] = useState<{ open: boolean; mode: 'create' | 'edit' | 'login'; profile: ServerProfile | null }>({
    open: false,
    mode: 'create',
    profile: null,
  });
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const toastSeq = useRef(1);
  const toastTimersRef = useRef<Set<ReturnType<typeof setTimeout>>>(new Set());
  const activeProfileRef = useRef('local');
  const actAsRef = useRef('');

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

  const notify = useCallback((tone: 'ok' | 'err' | 'info', text: string) => {
    const id = toastSeq.current++;
    setToasts((prev) => [...prev.slice(-3), { id, tone, text }]);
    const timer = setTimeout(() => {
      toastTimersRef.current.delete(timer);
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 3600);
    toastTimersRef.current.add(timer);
  }, []);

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
      const changed = a.activeProfileId !== activeProfileRef.current || a.actAs !== actAsRef.current;
      syncActiveRefs(a.activeProfileId, a.actAs);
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
  const isLocal = activeProfile?.kind === 'local';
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
    const targetActAs = id === activeProfileRef.current ? actAsRef.current : '';
    syncActiveRefs(id, targetActAs);
    setAppState(null);
    setSseStatus('connecting');
    setSseDetail('');
    const res = await window.xxtDesktop.profile.activate(id);
    syncActiveRefs(res.activeProfileId, res.actAs);
    if (res.actAs !== targetActAs) {
      await window.xxtDesktop.sse.subscribe(res.activeProfileId, res.actAs);
    }
  }, [sseStatus, syncActiveRefs]);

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
    <div className="flex flex-col w-full h-full overflow-hidden" style={{ background: 'var(--fl-mica)' }}>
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

      <div className="flex flex-1 min-h-0 overflow-hidden">
        <Sidebar
          activeTab={activeTab}
          onSelectTab={setActiveTab}
          state={appState}
          actAs={actAs}
          onChangeActAs={(uid) => handleChangeActAs(uid)}
          isLocal={isLocal}
        />

        {/* Win11 Fluent 圆角内容主画布 */}
        <main
          className="flex-1 min-w-0 h-full overflow-y-auto px-6 py-5 rounded-tl-[10px] border-t border-l"
          style={{ background: 'var(--fl-canvas)', borderColor: 'var(--fl-border)' }}
        >
          {/* 断线重连轻提示条 */}
          {sseStatus === 'reconnecting' && appState && (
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
            <>
              {activeTab === 'dashboard' && (
                <DashboardPage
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
                  actAs={actAs}
                  onActAsUser={(uid, tab) => handleChangeActAs(uid, tab)}
                  onDeletedActAsUser={() => handleChangeActAs('')}
                  onNotify={notify}
                />
              )}
            </>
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
