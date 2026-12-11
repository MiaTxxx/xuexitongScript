import { useEffect, useRef, useState } from 'react';
import { Minus, Pin, PinOff, ShieldCheck, X } from 'lucide-react';
import type { PublicAppState, ShellPrefs, SseConnectionStatus } from '../../shared/types';
import { ExamReviewList } from '../components/ExamReviewList';
import { getSessionStateMeta } from '../utils/format';

export function ExamCompanionPage() {
  const [state, setState] = useState<PublicAppState | null>(null);
  const [sseStatus, setSseStatus] = useState<SseConnectionStatus>('connecting');
  const [alwaysOnTop, setAlwaysOnTop] = useState(true);
  const [theme, setTheme] = useState<ShellPrefs['theme']>('light');
  const [envLabel, setEnvLabel] = useState('');
  const activeProfileRef = useRef('local');
  const actAsRef = useRef('');

  useEffect(() => {
    const applyResolved = (mode: ShellPrefs['theme']) => {
      const dark = mode === 'dark' || (mode === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
      document.documentElement.setAttribute('data-theme', dark ? 'dark' : 'light');
    };
    applyResolved(theme);
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const onMq = () => { if (theme === 'system') applyResolved('system'); };
    mq.addEventListener('change', onMq);
    return () => mq.removeEventListener('change', onMq);
  }, [theme]);

  useEffect(() => {
    let active = true;
    const syncSnapshot = async (profileId: string, actAs: string) => {
      activeProfileRef.current = profileId;
      actAsRef.current = actAs;
      setState(null);
      setSseStatus('connecting');
      const listed = await window.xxtDesktop.profile.list();
      if (!active || activeProfileRef.current !== profileId) return;
      const prof = listed.profiles.find((p) => p.id === profileId);
      setEnvLabel(prof && prof.kind === 'remote' ? `${prof.name}（远程）` : '');
      const snap = await window.xxtDesktop.api.request<PublicAppState>({
        profileId,
        method: 'GET',
        path: '/api/state',
        actAs,
      });
      if (active && activeProfileRef.current === profileId && actAsRef.current === actAs) {
        if (snap.ok && snap.data) {
          setState(snap.data);
          setSseStatus('connected');
        } else if (snap.status === 401) {
          setSseStatus('auth_required');
        }
      }
      await window.xxtDesktop.sse.subscribe(profileId, actAs);
    };

    (async () => {
      const [prefs, listed] = await Promise.all([
        window.xxtDesktop.shell.getPrefs(),
        window.xxtDesktop.profile.list(),
      ]);
      if (!active) return;
      setAlwaysOnTop(prefs.examCompanionAlwaysOnTop !== false);
      setTheme(prefs.theme);
      await syncSnapshot(listed.activeProfileId, listed.actAs);
    })();

    const offState = window.xxtDesktop.sse.onState((p) => {
      if (p.profileId === activeProfileRef.current && p.actAs === actAsRef.current) {
        setState(p.state);
        setSseStatus('connected');
      }
    });
    const offStatus = window.xxtDesktop.sse.onStatus((p) => {
      const sameAct = p.actAs === undefined || p.actAs === actAsRef.current;
      if (p.profileId === activeProfileRef.current && sameAct) {
        setSseStatus(p.status);
      }
    });
    const offActive = window.xxtDesktop.window.onActiveChanged((a) => {
      if (a.activeProfileId !== activeProfileRef.current || a.actAs !== actAsRef.current) {
        syncSnapshot(a.activeProfileId, a.actAs).catch(() => {});
      }
    });
    const offPrefs = window.xxtDesktop.shell.onPrefsChanged((p) => {
      setAlwaysOnTop(p.examCompanionAlwaysOnTop !== false);
      setTheme(p.theme);
    });
    return () => {
      active = false;
      offState();
      offStatus();
      offActive();
      offPrefs();
    };
  }, []);

  const togglePin = async () => {
    const res = await window.xxtDesktop.window.setAlwaysOnTop(!alwaysOnTop);
    setAlwaysOnTop(res.alwaysOnTop);
  };

  const report = state?.session?.examReport || null;
  const stMeta = getSessionStateMeta(state?.session?.telemetry?.state || (state?.session?.active ? 'exam_waiting' : 'idle'));

  return (
    <div
      className="flex flex-col h-full w-full overflow-hidden border"
      style={{ background: 'var(--fl-mica)', borderColor: 'var(--fl-border-strong)' }}
    >
      {/* 精简无边框拖动标题栏 */}
      <header className="app-drag flex items-center justify-between h-[38px] pl-3 shrink-0 border-b" style={{ borderColor: 'var(--fl-border)' }}>
        <div className="flex items-center gap-2 min-w-0">
          <ShieldCheck size={15} className="shrink-0" style={{ color: 'var(--fl-accent-text)' }} />
          <span className="text-[12.5px] font-semibold truncate">考试核对副窗</span>
          <span
            className="w-2 h-2 rounded-full shrink-0"
            style={{ background: sseStatus === 'connected' ? 'var(--fl-ok)' : 'var(--fl-warn)' }}
            title={`SSE: ${sseStatus}`}
          />
        </div>
        <div className="app-no-drag flex items-center h-full">
          <button
            type="button"
            onClick={togglePin}
            title={alwaysOnTop ? '已置顶（点击取消置顶）' : '未置顶（点击置顶）'}
            className="fl-win-btn !w-[34px] !h-[38px]"
            style={{ color: alwaysOnTop ? 'var(--fl-accent-text)' : 'var(--fl-text-tertiary)' }}
          >
            {alwaysOnTop ? <Pin size={13} /> : <PinOff size={13} />}
          </button>
          <button
            type="button"
            onClick={() => window.xxtDesktop.window.control('minimize')}
            className="fl-win-btn !w-[34px] !h-[38px]"
            aria-label="最小化"
          >
            <Minus size={13} />
          </button>
          <button
            type="button"
            onClick={() => window.xxtDesktop.window.control('close')}
            className="fl-win-btn fl-win-btn-close !w-[36px] !h-[38px]"
            aria-label="关闭"
          >
            <X size={14} />
          </button>
        </div>
      </header>

      {/* 状态提示带 */}
      <div
        className="flex items-center justify-between px-3 py-2 text-[11.5px] shrink-0 border-b"
        style={{ background: 'var(--fl-card-subtle)', borderColor: 'var(--fl-border)', color: 'var(--fl-text-secondary)' }}
      >
        <span className="truncate font-medium">
          {stMeta.label}{envLabel ? ` · ${envLabel}` : ''}
        </span>
        <span className="shrink-0" style={{ color: 'var(--fl-text-tertiary)' }}>
          零 DOM 污染 · 手动交卷
        </span>
      </div>

      {/* 核对列表 */}
      <main className="flex-1 overflow-y-auto p-3" style={{ background: 'var(--fl-canvas)' }}>
        <ExamReviewList report={report} compact />
      </main>
    </div>
  );
}
