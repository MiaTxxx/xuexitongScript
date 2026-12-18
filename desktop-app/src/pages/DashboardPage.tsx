import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BookOpen,
  Camera,
  CheckCircle2,
  ChevronDown,
  ListOrdered,
  TriangleAlert,
  Copy,
  Download,
  ExternalLink,
  Maximize2,
  Minimize2,
  ListPlus,
  Pause,
  PictureInPicture2,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  SkipForward,
  Square,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import type { NavTab, PublicAppState } from '../../shared/types';
import { ConfirmQuizBanner } from '../components/ConfirmQuizBanner';
import { ExamReviewList } from '../components/ExamReviewList';
import { ExamPipelineSteps } from '../components/GlacierVisuals';
import { ScreenshotDrawer } from '../components/ScreenshotDrawer';
import { ApiError, type createApiClient } from '../services/client';
import { formatDuration, formatEtaText, getSessionStateMeta } from '../utils/format';

interface DashboardPageProps {
  mini: boolean;
  onMini: () => void;
  state: PublicAppState | null;
  api: ReturnType<typeof createApiClient>;
  profileKey: string;
  recent: Array<{ name: string; totalUnits?: number; started: number; finished?: number }>;
  onNavigate: (tab: NavTab) => void;
  onNotify: (tone: 'ok' | 'err' | 'info', text: string) => void;
}

function logKey(l: { time: string; level: string; message: string }) {
  return `${l.time}|${l.level}|${l.message}`;
}

export function DashboardPage({ recent, mini, onMini, state, api, profileKey, onNavigate, onNotify }: DashboardPageProps) {
  const [opacity, setOpacity] = useState(100);
  useEffect(() => { if (!mini) setOpacity(100); }, [mini]);
  const [busyAction, setBusyAction] = useState('');
  const [moreOpen, setMoreOpen] = useState(false);
  const [shotOpen, setShotOpen] = useState(false);
  const [clearAnchor, setClearAnchor] = useState<string[] | null>(null);
  const [logOpen, setLogOpen] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const logPanel = useRef<HTMLDivElement>(null);
  const [autoScroll, setAutoScroll] = useState(true);
  const [logLevel, setLogLevel] = useState<'all' | 'success' | 'warn' | 'error'>('all');
  const [logQuery, setLogQuery] = useState('');
  const logBoxRef = useRef<HTMLDivElement>(null);

  const sess = state?.session;
  const tel = sess?.telemetry;
  const active = Boolean(sess?.active);
  const isExam = active && (sess?.mode === 'exam' || tel?.mode === 'exam');
  const cfg = state?.config;
  const logs = useMemo(() => state?.logs || [], [state?.logs]);

  useEffect(() => {
    setClearAnchor(null);
    setMoreOpen(false);
    setExpanded(false);
    setLogOpen(false);
    setShotOpen(false);
    setLogLevel('all');
    setLogQuery('');
  }, [profileKey]);

  const visibleLogs = useMemo(() => {
    if (!clearAnchor || clearAnchor.length === 0) return logs;
    const len = clearAnchor.length;
    for (let i = logs.length - len; i >= 0; i--) {
      let matched = true;
      for (let j = 0; j < len; j++) {
        if (logKey(logs[i + j]) !== clearAnchor[j]) {
          matched = false;
          break;
        }
      }
      if (matched) return logs.slice(i + len);
    }
    // 锚点已被 150 行环形缓冲区完全滚出，展示全部新日志
    return logs;
  }, [logs, clearAnchor]);

  const filteredLogs = useMemo(() => {
    const q = logQuery.trim().toLowerCase();
    return visibleLogs.filter((l) => {
      if (logLevel !== 'all' && l.level !== logLevel) return false;
      if (q && !`${l.time} ${l.message}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [visibleLogs, logLevel, logQuery]);

  const fetchScreenshot = useCallback(() => api.fetchScreenshot(), [api]);
  const lastLogSig = filteredLogs.length ? logKey(filteredLogs[filteredLogs.length - 1]) : '';

  useEffect(() => {
    if (autoScroll && logBoxRef.current) {
      logBoxRef.current.scrollTop = logBoxRef.current.scrollHeight;
    }
  }, [filteredLogs.length, lastLogSig, autoScroll, logOpen, expanded]);

  const errors = visibleLogs.filter(l => l.level === 'error');
  const warnings = visibleLogs.filter(l => l.level === 'warn').length;
  const logText = () => filteredLogs.map(l => '[' + l.time + '] [' + l.level.toUpperCase() + '] ' + l.message).join('\n');
  const showErrors = () => {
    setLogQuery('');
    setLogLevel('error');
    setAutoScroll(true);
    setLogOpen(true);
    requestAnimationFrame(() => logPanel.current?.scrollIntoView({ block: 'nearest' }));
  };

  const runAction = async (key: string, fn: () => Promise<unknown>, okText?: string) => {
    setBusyAction(key);
    try {
      await fn();
      if (okText) onNotify('ok', okText);
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : '操作失败');
    } finally {
      setBusyAction('');
    }
  };

  const derivedState = sess?.crashed
    ? 'crashed'
    : active
      ? (tel?.manualPaused ? 'paused' : tel?.state || 'loading')
      : (sess?.lastCompleted?.courseName ? 'completed' : 'idle');
  const stateMeta = getSessionStateMeta(derivedState);
  const badgeTone =
    stateMeta.tone === 'ok'
      ? 'fl-badge-ok'
      : stateMeta.tone === 'warn'
        ? 'fl-badge-warn'
        : stateMeta.tone === 'err'
          ? 'fl-badge-err'
          : stateMeta.tone === 'info'
            ? 'fl-badge-info'
            : '';

  const coursePercent = Math.min(100, Math.max(0, Number(tel?.coursePercent ?? sess?.courseProgress?.percent) || 0));
  const video = tel?.video;
  const etaStr = formatEtaText(sess?.eta);
  const effRate = (video?.found && video.playbackRate ? video.playbackRate : tel?.playbackRate)
    || (cfg?.mode === 'full' ? cfg?.fullModePlaybackRate : cfg?.playbackRate)
    || 2;
  const isPaused = tel?.state === 'paused' || Boolean(tel?.manualPaused);
  const examCounts = sess?.examReport?.counts;

  const handleResumeLast = () => {
    if (!cfg?.lastCourseUrl) return;
    const isStudy = /\/mycourse\/studentstudy/i.test(cfg.lastCourseUrl);
    const courseName = cfg.lastCourseName || '上次课程';
    runAction('resume', async () => {
      try {
        await api.startSession({
          courseUrl: isStudy ? '' : cfg.lastCourseUrl,
          studyUrl: isStudy ? cfg.lastCourseUrl : '',
          courseName,
        });
        onNotify('ok', `正在续播《${courseName}》`);
      } catch (err) {
        if ((err instanceof ApiError && err.status === 429) || (err instanceof Error && /已达上限/.test(err.message))) {
          if (window.confirm(`${err.message}\n\n是否将《${courseName}》加入自动接力队列？有空位后会自动开始学习。`)) {
            await api.addQueue({ courseUrl: cfg.lastCourseUrl, courseName, autoStartIfFree: false });
            onNotify('ok', `已将《${courseName}》加入自动接力队列`);
            return;
          }
        }
        throw err;
      }
    });
  };

  const handleQueueLast = () => {
    if (!cfg?.lastCourseUrl) return;
    runAction(
      'queueLast',
      async () => {
        const res = await api.addQueue({
          courseUrl: cfg.lastCourseUrl,
          courseName: cfg.lastCourseName || '上次课程',
        });
        if (res.dispatched?.length) {
          onNotify('ok', `槽位空闲，已立即启动《${cfg.lastCourseName || '上次课程'}》`);
        } else {
          onNotify('ok', `已将《${cfg.lastCourseName || '上次课程'}》加入自动接力队列`);
        }
      },
    );
  };

  const completed = derivedState === 'completed' && !active;
  const needsLogin = state && !state.login.loggedIn && (state.login.checked || !state.login.hasLocalCookies);
  const IdleIcon = sess?.crashed ? TriangleAlert : completed ? CheckCircle2 : BookOpen;
  const canResume = cfg?.lastCourseUrl && !needsLogin && !completed;
  const pending = state?.queueBrief?.myPending ?? 0;

  const last = recent.find(item => item.name === sess?.lastCompleted?.courseName);
  const previous = recent.filter(item => item.name !== (completed ? last?.name : cfg?.lastCourseName));
  const togglePause = () => runAction('pause', () => api.controlSession({ action: 'pause' }));
  if (mini) {
    return (
      <section className="mini-view" onDoubleClick={onMini}>
        <header className="app-drag flex justify-between items-center">
          <span className={'fl-badge ' + badgeTone}>{stateMeta.label}</span>
          <button type="button" className="app-no-drag fl-btn fl-btn-sm" onClick={onMini}>
            <Maximize2 size={13} />恢复窗口
          </button>
        </header>
        <div>
          <h2 className="truncate font-semibold" title={sess?.courseName}>{sess?.courseName || sess?.lastCompleted?.courseName || cfg?.lastCourseName || '暂无任务'}</h2>
          <div className="fl-caption truncate">{active ? tel?.title || '正在同步课程…' : stateMeta.label}</div>
        </div>
        <div className="flex items-center gap-3">
          <div className="fl-progress"><div className="fl-progress-bar" style={{ width: (completed ? 100 : coursePercent) + '%' }} /></div>
          <strong>{completed ? 100 : coursePercent}%</strong>
        </div>
        {active && !isPaused && etaStr && <span className="fl-caption truncate" title={etaStr}>{etaStr.split('（')[0]}</span>}
        <div className="flex items-center justify-between gap-2" onDoubleClick={e => e.stopPropagation()}>
          <label className="flex gap-2 fl-caption items-center">透明度
            <input type="range" className="w-20" min="60" max="100" value={opacity} onChange={e => {
              const next = e.target.valueAsNumber;
              setOpacity(next);
              void window.xxtDesktop.window.setMini(true, next / 100);
            }} />
          </label>
          {active && <button className="fl-btn fl-btn-primary" disabled={!!busyAction} onClick={togglePause}>{isPaused ? '继续' : '暂停'}</button>}
        </div>
      </section>
    );
  }

  return (
    <div className="study-home flex flex-col gap-4 pb-4">
      <header className="flex items-center justify-between gap-3 flex-wrap">
        <h1 className="fl-page-title">实时进度</h1>
        <div className="flex items-center gap-2">
          {active && !isExam && <button className="fl-btn fl-btn-sm" onClick={onMini}><PictureInPicture2 size={14} />迷你窗</button>}
          {active && <span className="fl-caption">{isExam ? '考试辅助' : sess?.mode === 'v3' ? '纯视频模式' : '完整模式'}</span>}
          {isExam && (
            <button type="button" className="fl-btn fl-btn-primary" onClick={() => window.xxtDesktop.window.openExamCompanion()}>
              <ExternalLink size={14} /> 打开置顶核对副窗
            </button>
          )}
          <span className={'fl-badge ' + badgeTone} role="status">{stateMeta.label}</span>
        </div>
      </header>

      {/* 待人工确认卡片 */}
      {sess?.pendingConfirm && Array.isArray(sess.pendingConfirm.answers) && sess.pendingConfirm.answers.length > 0 && (
        <ConfirmQuizBanner
          info={sess.pendingConfirm}
          onResolve={async (submit) => {
            await runAction(
              'confirm',
              () => api.controlSession({ action: 'confirmQuiz', submit }),
              submit ? '已确认提交测验' : '已跳过本次提交并继续推进',
            );
          }}
        />
      )}

      {!active ? (
        <section className="fl-hero-card study-welcome">
          <div className="relative z-10 min-w-0">
            <div className="fl-caption mb-2">
              {sess?.crashed ? '任务中断' : completed ? '本次学习已完成' : cfg?.lastCourseUrl ? '上次学习' : '学习工作台'}
            </div>
            <h2 className="study-title">
              {completed ? sess?.lastCompleted?.courseName : cfg?.lastCourseName || (needsLogin ? '登录学习通' : '选择一门课程开始学习')}
            </h2>
            {sess?.crashed ? <p className="fl-caption mt-2">浏览器已退出。请检查运行日志，然后重新启动课程。</p>
              : completed && sess?.lastCompleted?.completedTime ? <p className="fl-caption mt-2">完成于 {sess.lastCompleted.completedTime}</p>
              : needsLogin && <p className="fl-caption mt-2">登录后可同步已选课程和章节进度。</p>}
            {completed && last?.finished && <p className="fl-caption mt-1">
              {last.totalUnits ? '共 ' + last.totalUnits + ' 节 · ' : ''}桌面端记录时长 {formatDuration((last.finished - last.started) / 1000)}
            </p>}
            <div className="flex flex-wrap gap-2 mt-6 items-center">
              {needsLogin && <button className="fl-btn fl-btn-primary" onClick={() => onNavigate('login')}>登录学习通</button>}
              {canResume && (
                <button className="fl-btn fl-btn-primary" disabled={!!busyAction} onClick={handleResumeLast}>
                  <Play size={15} />{sess?.crashed ? '重新启动' : '继续学习'}
                </button>
              )}
              <button className={needsLogin || canResume ? 'fl-btn' : 'fl-btn fl-btn-primary'} onClick={() => onNavigate('courses')}>
                <BookOpen size={15} />选择课程
              </button>
              {canResume && <button className="fl-btn fl-btn-subtle" disabled={!!busyAction} onClick={handleQueueLast}>
                <ListPlus size={15} />加入队列
              </button>}
              {completed && <button className="fl-btn" onClick={() => onNavigate('ledger')}>查看学习统计</button>}
            </div>
          </div>
          <div aria-hidden="true" className="study-emblem"><IdleIcon size={64} strokeWidth={1.4} /></div>
        </section>
      ) : (
      <section className="fl-hero-card study-live flex flex-col gap-4">
        <div className="flex items-center justify-between gap-4">
          <div className="min-w-0">
            <h2 className="study-title">{sess?.courseName || tel?.title || '正在启动…'}</h2>
            {active && isExam && (
              <div className="text-[12.5px] mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5" style={{ color: 'var(--fl-text-secondary)' }}>
                <span>{tel?.title ? `当前窗口：${tel.title}` : '本地可见浏览器窗口已打开，请在窗口内登录并进入考场。'}</span>
                {examCounts?.total ? (
                  <span>
                    已处理 {examCounts.total} 题 · 需重点核对 {examCounts.needAttention ?? ((examCounts.error || 0) + (examCounts.arbitrated || 0) + (examCounts.majority || 0))} 题 · 草稿跳过 {examCounts.skipped_draft || 0} 题
                  </span>
                ) : null}
              </div>
            )}
            {active && !isExam && (
              <div className="text-[12.5px] mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5" style={{ color: 'var(--fl-text-secondary)' }}>
                {tel?.totalChapters ? (
                  <span>
                    第 {tel.chapterIndex}/{tel.totalChapters} 章 · {tel.title || '—'}
                  </span>
                ) : (
                  <span>{tel?.title || '正在同步章节信息...'}</span>
                )}
                {tel?.stepTitle && <span>步骤：{tel.stepTitle}</span>}
              </div>
            )}
          </div>
          {!isExam && <strong className="study-percent">{coursePercent}%</strong>}
        </div>

        {/* 考试模式：实时三阶 AI 流水线预览 */}
        {isExam && (
          <ExamPipelineSteps
            primaryModel={cfg?.deepseek?.model}
            doubtModels={cfg?.deepseek?.examDoubtReviewModels}
            autoSubmit={cfg?.deepseek?.examAutoSubmit !== false}
            autoNext={cfg?.deepseek?.examAutoNext !== false}
            sessionState={derivedState}
            active={active}
            compact
          />
        )}

        {!isExam && (
          <div>
            <div className="fl-progress" role="progressbar" aria-label="课程总进度" aria-valuenow={coursePercent}>
              <div className="fl-progress-bar" style={{ width: coursePercent + '%' }} />
            </div>
            <div className="flex items-center flex-wrap justify-between gap-2 mt-2 fl-caption tabular-nums">
              <span>{tel?.totalUnits ? `已完成 ${tel.completedUnits} / ${tel.totalUnits} 节`
                : sess?.courseProgress?.tasksTotal ? `任务点 ${sess.courseProgress.tasksCompleted ?? 0} / ${sess.courseProgress.tasksTotal}` : '正在同步课程进度…'}</span>
              <span>{isPaused ? '学习已暂停' : etaStr}</span>
            </div>
          </div>
        )}

        {/* 快捷控制栏 */}
        {active && (
          <div className="flex flex-wrap items-center gap-2 pt-2 border-t" style={{ borderColor: 'var(--fl-border)' }}>
            {!isExam && (
              <>
                <button
                  type="button"
                  className="fl-btn fl-btn-primary"
                  disabled={Boolean(busyAction)}
                  onClick={togglePause}
                >
                  {isPaused ? <Play size={13} /> : <Pause size={13} />}
                  {isPaused ? '继续' : '暂停'}
                </button>
                <button
                  type="button"
                  className="fl-btn"
                  disabled={Boolean(busyAction)}
                  onClick={() => runAction('next', () => api.controlSession({ action: 'next' }), '已触发切换到下一节')}
                >
                  <SkipForward size={13} />
                  下一节
                </button>
                <select
                  className="fl-select !w-auto" aria-label="播放倍速"
                  value={String([1, 1.25, 1.5, 2].includes(effRate) ? effRate : 2)}
                  disabled={Boolean(busyAction)}
                  onChange={(e) =>
                    runAction('speed', () => api.controlSession({ action: 'speed', rate: Number(e.target.value) }), `已调整倍速为 ${e.target.value}x`)
                  }
                >
                  <option value="1">1.0x</option>
                  <option value="1.25">1.25x</option>
                  <option value="1.5">1.5x</option>
                  <option value="2">2.0x</option>
                </select>
                <button className="fl-btn fl-btn-subtle" aria-expanded={moreOpen} onClick={() => setMoreOpen(!moreOpen)}>
                  更多操作 <ChevronDown size={14} />
                </button>
                {moreOpen && <div className="order-last flex items-center flex-wrap gap-2 w-full pt-1">
                <button
                  type="button"
                  className="fl-btn fl-btn-sm"
                  disabled={Boolean(busyAction)}
                  onClick={() => runAction('rerun', () => api.controlSession({ action: 'rerun' }), '已触发重新注入接管')}
                >
                  <RotateCcw size={13} />
                  重新接管
                </button>
                <button
                  type="button"
                  className="fl-btn fl-btn-sm"
                  disabled={Boolean(busyAction)}
                  onClick={() => {
                    const nextMode = sess?.mode === 'v3' ? 'full' : 'v3';
                    runAction(
                      'mode',
                      () => api.controlSession({ action: 'mode', mode: nextMode }),
                      `已切换为 ${nextMode === 'full' ? '完整版' : 'V3 纯视频'} 模式`,
                    );
                  }}
                >
                  <RefreshCw size={13} />
                  切换模式
                </button>
                <button
                  type="button"
                  className="fl-btn fl-btn-sm"
                  disabled={Boolean(busyAction)}
                  onClick={() => runAction('autoAdv', () => api.controlSession({ action: 'autoAdvance' }), '已切换无视频跳节开关')}
                >
                  无视频跳节：{tel?.autoAdvanceNoVideo ? '开' : '关'}
                </button>
                <button type="button" className="fl-btn fl-btn-sm" onClick={() => setShotOpen(true)}>
                  <Camera size={13} />
                  诊断画面
                </button>
                </div>}
              </>
            )}
            {isExam && (
              <button
                type="button"
                className="fl-btn fl-btn-sm"
                disabled={Boolean(busyAction)}
                onClick={() => runAction('rerun', () => api.controlSession({ action: 'rerun' }), '已触发重新注入接管')}
              >
                <RotateCcw size={13} />
                重新接管
              </button>
            )}
            <div className="flex-1" />
            <button
              type="button"
              className="fl-btn fl-btn-sm fl-btn-danger"
              disabled={Boolean(busyAction)}
              onClick={() => runAction('stop', () => api.stopSession(), '已停止当前任务')}
            >
              <Square size={12} fill="currentColor" />
              停止任务
            </button>
          </div>
        )}
      </section>)}

      <section className="fl-card overflow-hidden">
        {!active && previous.length > 0 && (
          <div className="study-row border-b" style={{ borderColor: 'var(--fl-border)' }}>
            <span className="shrink-0">最近学习</span>
            <span className="fl-caption truncate" title={previous.map(item => item.name).join(' · ')}>
              {previous.map(item => item.name).join(' · ')}
            </span>
          </div>
        )}
        {active && !isExam && video?.found && (
          <div className="study-row border-b" style={{ borderColor: 'var(--fl-border)' }}>
            <div className="flex items-center gap-3 min-w-0">
              <Play size={16} /><span>当前视频</span>
              <span className="fl-caption">{video.paused ? '已暂停' : video.readyState < 3 ? '缓冲中' : '播放中'} · {effRate}×</span>
            </div>
            <span className="tabular-nums fl-caption">{formatDuration(video.currentTime)} / {formatDuration(video.duration)}</span>
          </div>
        )}
        <div className="study-row">
          <div className="flex items-center gap-3"><ListOrdered size={17} />接力队列
            <span className="fl-caption">{pending ? pending + ' 门课程等待中' : '暂无排队课程'}{state?.queueBrief?.enabled === false && ' · 调度已暂停'}</span>
          </div>
          <button type="button" className="fl-btn fl-btn-subtle" onClick={() => onNavigate('courses')}>查看队列 →</button>
        </div>
      </section>

      {/* 考试核对卡片摘要（当存在报告时展示） */}
      {sess?.examReport && sess.examReport.items?.length > 0 && (
        <div className="fl-card p-4 flex flex-col gap-2 max-h-[280px] overflow-y-auto shrink-0">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-[13.5px]">考试核对卡片（按风险置顶）</span>
            <button
              type="button"
              className="fl-btn fl-btn-sm"
              onClick={() => window.xxtDesktop.window.openExamCompanion()}
            >
              <ExternalLink size={12} />
              弹出置顶副窗
            </button>
          </div>
          <ExamReviewList report={sess.examReport} compact />
        </div>
      )}

      <section ref={logPanel} className={expanded ? 'log-expanded' : ''}>
        <div className="fl-card study-row">
          <button className="flex flex-1 items-center gap-3 min-w-0 cursor-pointer" aria-expanded={logOpen}
            onClick={() => { setExpanded(false); setLogOpen(!logOpen); }}>
            <Terminal size={16} /><strong className="shrink-0">运行日志</strong>
            <span className="fl-caption truncate">{visibleLogs.at(-1)?.message || '暂无日志'}</span>
            <ChevronDown size={16} className={logOpen ? 'shrink-0 rotate-180' : 'shrink-0'} />
          </button>
          {warnings > 0 && <span className="fl-badge fl-badge-warn">{warnings} 条警告</span>}
          {errors.length > 0 && <button className="fl-btn fl-btn-sm fl-btn-danger" onClick={showErrors}>{errors.length} 条错误</button>}
          {logOpen && <button className="fl-btn fl-btn-sm" onClick={() => setExpanded(!expanded)}>
            {expanded ? <Minimize2 size={14} /> : <Maximize2 size={14} />}{expanded ? '还原' : '最大化'}
          </button>}
        </div>
        {logOpen && <div className="fl-terminal log-panel flex flex-col overflow-hidden mt-2">
        <div
          className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2 border-b shrink-0"
          style={{ borderColor: 'var(--fl-log-border)', background: 'var(--fl-log-header)' }}
        >
          <span className="text-[12px] text-slate-300">{filteredLogs.length} / {visibleLogs.length} 条</span>
          <div className="flex flex-wrap items-center gap-1.5">
            {/* 级别筛选药丸 */}
            <div className="flex items-center gap-1 mr-1">
              {(
                [
                  ['all', '全部'],
                  ['success', '成功'],
                  ['warn', '警告'],
                  ['error', '错误'],
                ] as const
              ).map(([lv, label]) => {
                const activeLv = logLevel === lv;
                return (
                  <button
                    key={lv}
                    type="button"
                    onClick={() => setLogLevel(lv)}
                    className="px-2 py-0.5 rounded-full text-[11px] font-medium border cursor-pointer transition-colors"
                    style={{
                      background: activeLv ? 'rgba(56, 189, 248, 0.2)' : 'rgba(255, 255, 255, 0.05)',
                      borderColor: activeLv ? 'rgba(56, 189, 248, 0.55)' : 'rgba(255, 255, 255, 0.1)',
                      color: activeLv ? '#7dd3fc' : '#94a3b8',
                    }}
                  >
                    {label}
                  </button>
                );
              })}
            </div>

            {/* 关键字搜索 */}
            <div className="relative flex items-center">
              <Search size={12} className="absolute left-2 text-slate-400 pointer-events-none" />
              <input
                type="text"
                value={logQuery}
                onChange={(e) => setLogQuery(e.target.value)}
                placeholder="过滤日志..."
                className="h-[25px] w-[132px] pl-6 pr-5 rounded-[6px] text-[11.5px] text-slate-100 placeholder-slate-500 outline-none border"
                style={{
                  background: 'rgba(255, 255, 255, 0.06)',
                  borderColor: 'rgba(148, 163, 184, 0.22)',
                }}
              />
              {logQuery && (
                <button
                  type="button"
                  onClick={() => setLogQuery('')}
                  className="absolute right-1.5 border-0 bg-transparent text-slate-400 hover:text-slate-200 cursor-pointer p-0"
                  aria-label="清除搜索"
                >
                  <X size={11} />
                </button>
              )}
            </div>

            <label className="flex items-center gap-1 text-[11.5px] cursor-pointer text-slate-300 ml-1">
              <input type="checkbox" checked={autoScroll} onChange={(e) => setAutoScroll(e.target.checked)} />
              自动滚动
            </label>

            <button
              type="button"
              className="inline-flex items-center gap-1 h-[25px] px-2 rounded-[6px] text-[11.5px] border-0 bg-white/5 hover:bg-white/10 text-slate-300 cursor-pointer disabled:opacity-40"
              disabled={filteredLogs.length === 0}
              title="复制当前日志"
              onClick={async () => {
                try {
                  const text = logText();
                  await navigator.clipboard.writeText(text);
                  onNotify('ok', `已复制 ${filteredLogs.length} 条日志`);
                } catch {
                  onNotify('err', '复制失败');
                }
              }}
            >
              <Copy size={11.5} />
              复制
            </button>

            <button type="button" disabled={!filteredLogs.length} className="flex items-center gap-1 text-[12px] text-slate-300 cursor-pointer disabled:opacity-40" onClick={() => {
              const link = document.createElement('a');
              link.href = URL.createObjectURL(new Blob([logText()], { type: 'text/plain;charset=utf-8' }));
              link.download = '学习日志-' + Date.now() + '.txt';
              link.click();
              setTimeout(() => URL.revokeObjectURL(link.href), 1000);
            }}><Download size={12} />导出</button>
            <button type="button" className="flex items-center gap-1 text-[12px] text-slate-300 cursor-pointer disabled:opacity-40"
              onClick={() => setClearAnchor(logs.slice(-3).map(logKey))}
              disabled={visibleLogs.length === 0}
            >
              <Trash2 size={11.5} />
              清屏
            </button>
          </div>
        </div>

        <div
          ref={logBoxRef}
          className="fl-terminal-body flex-1 overflow-y-auto px-3.5 py-2.5 text-[12px] leading-[1.7] selectable"
        >
          {filteredLogs.length === 0 ? (
            <div className="py-10 text-center font-sans text-[12.5px] text-slate-400">
              {visibleLogs.length === 0
                ? '暂无日志输出。启动课程或考试任务后，实时播放、PPT 翻阅与 AI 多模型复核日志会推送至此。'
                : '当前筛选条件下没有匹配的日志记录。'}
            </div>
          ) : (
            filteredLogs.map((l, idx) => {
              const badge =
                l.level === 'success'
                  ? { label: 'OK', bg: 'rgba(52, 211, 153, 0.16)', color: '#6ee7b7', text: '#a7f3d0' }
                  : l.level === 'warn'
                    ? { label: 'WARN', bg: 'rgba(251, 191, 36, 0.18)', color: '#fcd34d', text: '#fde68a' }
                    : l.level === 'error'
                      ? { label: 'ERR', bg: 'rgba(251, 113, 133, 0.2)', color: '#fda4af', text: '#fecdd3' }
                      : { label: 'INFO', bg: 'rgba(56, 189, 248, 0.14)', color: '#7dd3fc', text: '#e2e8f0' };
              return (
                <div
                  key={`${l.time}_${idx}`}
                  className="flex items-start gap-2 py-[1.5px] px-1.5 rounded-[5px] hover:bg-white/[0.04] transition-colors"
                >
                  <span className="text-slate-500 shrink-0 tabular-nums text-[11.5px]">[{l.time}]</span>
                  <span
                    className="shrink-0 px-1.5 rounded text-[10px] font-semibold tracking-wider mt-[3px] leading-[1.5]"
                    style={{ background: badge.bg, color: badge.color }}
                  >
                    {badge.label}
                  </span>
                  <span className="break-all" style={{ color: badge.text }}>{l.message}</span>
                </div>
              );
            })
          )}
        </div>
        </div>}
      </section>

      <ScreenshotDrawer
        open={shotOpen}
        onClose={() => setShotOpen(false)}
        fetchScreenshot={fetchScreenshot}
        onNotify={onNotify}
      />
    </div>
  );
}
