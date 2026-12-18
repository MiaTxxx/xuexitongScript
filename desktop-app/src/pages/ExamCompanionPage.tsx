import { useEffect, useMemo, useRef, useState } from 'react';
import { Minus, Pin, PinOff, ShieldCheck, X } from 'lucide-react';
import type { PublicAppState, ShellPrefs, SseConnectionStatus } from '../../shared/types';
import { ExamReviewList } from '../components/ExamReviewList';
import { GlacierBackdrop } from '../components/GlacierVisuals';
import { createApiClient } from '../services/client';
import { applyAppearance } from '../utils/appearance';
import { getSessionStateMeta } from '../utils/format';

export function ExamCompanionPage() {
  const [state, setState] = useState<PublicAppState | null>(null);
  const [sseStatus, setSseStatus] = useState<SseConnectionStatus>('connecting');
  const [alwaysOnTop, setAlwaysOnTop] = useState(true);
  const [theme, setTheme] = useState<ShellPrefs['theme']>('light');
  const [envLabel, setEnvLabel] = useState('');
  const [activeProfileId, setActiveProfileId] = useState('local');
  const [activeActAs, setActiveActAs] = useState('');
  const [notice, setNotice] = useState<{ tone: 'ok' | 'err' | 'info'; text: string } | null>(null);
  const activeProfileRef = useRef('local');
  const actAsRef = useRef('');

  const api = useMemo(() => createApiClient(activeProfileId, activeActAs), [activeProfileId, activeActAs]);

  const showNotice = (tone: 'ok' | 'err' | 'info', text: string) => {
    setNotice({ tone, text });
    setTimeout(() => {
      setNotice((prev) => (prev?.text === text ? null : prev));
    }, 4500);
  };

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
    const syncSnapshot = async (profileId: string, actAs: string, subscribeSse = false) => {
      activeProfileRef.current = profileId;
      actAsRef.current = actAs;
      setActiveProfileId(profileId);
      setActiveActAs(actAs);
      setState(null);
      setSseStatus('connecting');
      const listed = await window.xxtDesktop.profile.list();
      if (!active || activeProfileRef.current !== profileId || actAsRef.current !== actAs) return;
      const prof = listed.profiles.find((p) => p.id === profileId);
      setEnvLabel(prof && prof.kind === 'remote' ? `${prof.name}（远程）` : '');
      const snap = await window.xxtDesktop.api.request<PublicAppState>({
        profileId,
        method: 'GET',
        path: '/api/state',
        actAs,
      });
      if (!active || activeProfileRef.current !== profileId || actAsRef.current !== actAs) return;
      if (snap.ok && snap.data) {
        setState(snap.data);
        setSseStatus('connected');
      } else if (snap.status === 401) {
        setSseStatus('auth_required');
      }
      if (subscribeSse) {
        await window.xxtDesktop.sse.subscribe(profileId, actAs);
      }
    };

    (async () => {
      const [prefs, listed] = await Promise.all([
        window.xxtDesktop.shell.getPrefs(),
        window.xxtDesktop.profile.list(),
      ]);
      if (!active) return;
      setAlwaysOnTop(prefs.examCompanionAlwaysOnTop !== false);
      applyAppearance(prefs);
      setTheme(prefs.theme);
      await syncSnapshot(listed.activeProfileId, listed.actAs, true);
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
        if (p.status === 'auth_required' || p.status === 'error') {
          setState(null);
        }
      }
    });
    const offActive = window.xxtDesktop.window.onActiveChanged((a) => {
      if (a.reset || a.activeProfileId !== activeProfileRef.current || a.actAs !== actAsRef.current) {
        syncSnapshot(a.activeProfileId, a.actAs).catch(() => {});
      }
    });
    const offPrefs = window.xxtDesktop.shell.onPrefsChanged((p) => {
      setAlwaysOnTop(p.examCompanionAlwaysOnTop !== false);
      applyAppearance(p);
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
      className="glacier-shell flex flex-col h-full w-full overflow-hidden border"
      style={{ borderColor: 'var(--fl-border-strong)' }}
    >
      <GlacierBackdrop compact />
      {/* 精简冰川玻璃拖动标题栏 */}
      <header
        className="app-drag relative z-20 flex items-center justify-between h-[40px] pl-3 shrink-0 border-b"
        style={{
          background: 'var(--fl-card)',
          backdropFilter: 'blur(20px)',
          borderColor: 'var(--fl-border)',
        }}
      >
        <div className="flex items-center gap-2 min-w-0">
          <span
            className="w-[22px] h-[22px] rounded-[7px] flex items-center justify-center text-white shrink-0"
            style={{ background: 'var(--fl-accent-grad)', boxShadow: '0 3px 10px -2px var(--fl-accent-glow)' }}
          >
            <ShieldCheck size={13} />
          </span>
          <span className="text-[12.5px] font-semibold truncate">考试核对副窗</span>
          <span
            className={`fl-pulse-dot ${sseStatus === 'connected' ? 'is-pulsing' : ''}`}
            style={{ background: sseStatus === 'connected' ? 'var(--fl-ok)' : 'var(--fl-warn)' }}
            title={`SSE: ${sseStatus}`}
          />
        </div>
        <div className="app-no-drag flex items-center h-full">
          <button
            type="button"
            onClick={togglePin}
            title={alwaysOnTop ? '已置顶（点击取消置顶）' : '未置顶（点击置顶）'}
            className="fl-win-btn !w-[34px] !h-[40px]"
            style={{ color: alwaysOnTop ? 'var(--fl-accent-text)' : 'var(--fl-text-tertiary)' }}
          >
            {alwaysOnTop ? <Pin size={13} /> : <PinOff size={13} />}
          </button>
          <button
            type="button"
            onClick={() => window.xxtDesktop.window.control('minimize')}
            className="fl-win-btn !w-[34px] !h-[40px]"
            aria-label="最小化"
          >
            <Minus size={13} />
          </button>
          <button
            type="button"
            onClick={() => window.xxtDesktop.window.control('close')}
            className="fl-win-btn fl-win-btn-close !w-[36px] !h-[40px]"
            aria-label="关闭"
          >
            <X size={14} />
          </button>
        </div>
      </header>

      {/* 状态提示带 */}
      <div
        className="relative z-10 flex items-center justify-between gap-2 px-3 py-2 text-[11.5px] shrink-0 border-b"
        style={{
          background: 'var(--fl-card-subtle)',
          backdropFilter: 'blur(16px)',
          borderColor: 'var(--fl-border)',
          color: 'var(--fl-text-secondary)',
        }}
      >
        <span className="truncate font-medium">
          {stMeta.label}{envLabel ? ` · ${envLabel}` : ''}
        </span>
        <span className="fl-badge fl-badge-info !text-[10.5px] !py-0.5 shrink-0">
          {state?.config?.deepseek?.examAutoSubmit !== false ? '存疑复核后自动交卷' : '零 DOM 污染 · 手动交卷'}
        </span>
      </div>

      {/* 副窗轻提示 */}
      {notice && (
        <div
          className="relative z-10 px-3 py-1.5 text-[11.5px] border-b shrink-0"
          style={{
            background: notice.tone === 'err' ? 'var(--fl-err-soft)' : notice.tone === 'ok' ? 'var(--fl-ok-soft)' : 'var(--fl-accent-soft)',
            borderColor: 'var(--fl-border)',
            color: notice.tone === 'err' ? 'var(--fl-err)' : notice.tone === 'ok' ? 'var(--fl-ok)' : 'var(--fl-accent-text)',
          }}
        >
          {notice.text}
        </div>
      )}

      {/* 核对列表 */}
      <main className="relative z-10 flex-1 overflow-y-auto p-3" style={{ background: 'transparent' }}>
        <ExamReviewList
          report={report}
          compact
          isLocal={activeProfileId === 'local'}
          examActive={Boolean(state?.session?.active && state?.session?.mode === 'exam')}
          onNotify={showNotice}
          attachmentActions={{
            onUploadToExam: async (sig) => {
              const res = await api.uploadExamAttachment(sig);
              showNotice('ok', `已自动上传：${res.fileName || '成功'}`);
            },
            onRegenerate: async (sig, instruction) => {
              await api.regenerateExamAttachment(sig, instruction);
              showNotice('ok', '已重新生成附件预览');
            },
            onReplaceLocalFile: async (sig, payload) => {
              await api.replaceExamAttachmentFile(sig, payload);
              showNotice('ok', '已切换本地文件，点击「一键自动上传」即可');
            },
            onMarkUploaded: async (sig) => {
              await api.markExamAttachmentUploaded(sig);
              showNotice('ok', '已标记本题附件已上传');
            },
            onResumeSubmit: async () => {
              await api.resumeExamAutoSubmit();
              showNotice('ok', '已触发自动交卷');
            },
          }}
        />
      </main>
    </div>
  );
}
