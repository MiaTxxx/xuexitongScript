import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  ExternalLink,
  ListPlus,
  Pause,
  Play,
  RefreshCw,
  RotateCcw,
  SkipForward,
  Square,
  Trash2,
} from 'lucide-react';
import type { NavTab, PublicAppState } from '../../shared/types';
import { ConfirmQuizBanner } from '../components/ConfirmQuizBanner';
import { ExamReviewList } from '../components/ExamReviewList';
import { ScreenshotDrawer } from '../components/ScreenshotDrawer';
import { ApiError, type createApiClient } from '../services/client';
import { formatDuration, formatEtaText, getSessionStateMeta } from '../utils/format';

interface DashboardPageProps {
  state: PublicAppState | null;
  api: ReturnType<typeof createApiClient>;
  profileKey: string;
  onNavigate: (tab: NavTab) => void;
  onNotify: (tone: 'ok' | 'err' | 'info', text: string) => void;
}

function logKey(l: { time: string; level: string; message: string }) {
  return `${l.time}|${l.level}|${l.message}`;
}

export function DashboardPage({ state, api, profileKey, onNavigate, onNotify }: DashboardPageProps) {
  const [busyAction, setBusyAction] = useState('');
  const [shotOpen, setShotOpen] = useState(false);
  const [clearAnchor, setClearAnchor] = useState<string[] | null>(null);
  const [autoScroll, setAutoScroll] = useState(true);
  const logBoxRef = useRef<HTMLDivElement>(null);

  const sess = state?.session;
  const tel = sess?.telemetry;
  const active = Boolean(sess?.active);
  const isExam = active && (sess?.mode === 'exam' || tel?.mode === 'exam');
  const cfg = state?.config;
  const logs = useMemo(() => state?.logs || [], [state?.logs]);

  useEffect(() => {
    setClearAnchor(null);
    setShotOpen(false);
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

  const fetchScreenshot = useCallback(() => api.fetchScreenshot(), [api]);

  useEffect(() => {
    if (autoScroll && logBoxRef.current) {
      logBoxRef.current.scrollTop = logBoxRef.current.scrollHeight;
    }
  }, [visibleLogs.length, autoScroll]);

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
      ? (tel?.state || (sess?.starting ? 'loading' : 'loading'))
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

  const coursePercent = !active && sess?.lastCompleted?.courseName
    ? 100
    : Math.max(0, Math.min(100, Number(tel?.coursePercent ?? sess?.courseProgress?.percent ?? 0)));
  const video = tel?.video;
  const videoPct = video?.found && video.duration > 0
    ? Math.max(0, Math.min(100, Math.round((video.currentTime / video.duration) * 100)))
    : 0;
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
          if (window.confirm(`${err.message}\n\n是否将《${courseName}》加入自动接力队列？空出槽位后会自动开刷。`)) {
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

  return (
    <div className="flex flex-col gap-4 h-full min-h-0">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-[20px] font-semibold m-0 tracking-tight">实时进度</h1>
          <p className="text-[12.5px] m-0 mt-0.5" style={{ color: 'var(--fl-text-secondary)' }}>
            {active
              ? `当前模式：${sess?.mode === 'exam' ? '考试辅助（本地可见窗口）' : sess?.mode === 'v3' ? 'V3 纯视频' : '完整版（视频 + 文档/音频 + AI 测验）'}`
              : '当前没有运行中的任务，可以从「选课与队列」或下方快速续播上次课程。'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {!active && cfg?.lastCourseUrl && (
            <>
              <button type="button" className="fl-btn fl-btn-primary" disabled={Boolean(busyAction)} onClick={handleResumeLast}>
                <Play size={14} />
                继续《{cfg.lastCourseName?.slice(0, 12) || '上次课程'}》
              </button>
              <button type="button" className="fl-btn" disabled={Boolean(busyAction)} onClick={handleQueueLast}>
                <ListPlus size={14} />
                加入排队
              </button>
            </>
          )}
          {!active && !cfg?.lastCourseUrl && (
            <button type="button" className="fl-btn fl-btn-primary" onClick={() => onNavigate('courses')}>
              前往选课启动
            </button>
          )}
          {isExam && (
            <button
              type="button"
              className="fl-btn fl-btn-primary"
              onClick={() => window.xxtDesktop.window.openExamCompanion()}
            >
              <ExternalLink size={14} />
              打开置顶核对副窗
            </button>
          )}
        </div>
      </div>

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

      {/* 当前任务状态卡 */}
      <div className="fl-card p-4 flex flex-col gap-3.5 shrink-0">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="text-[16px] font-semibold truncate">
                {active ? (sess?.courseName || tel?.title || '正在启动...') : (sess?.lastCompleted?.courseName ? `已完成：《${sess.lastCompleted.courseName}》` : '等待启动课程')}
              </span>
              <span className={`fl-badge ${badgeTone}`}>{stateMeta.label}</span>
            </div>
            {!active && sess?.lastCompleted?.completedTime && (
              <div className="text-[12.5px] mt-1" style={{ color: 'var(--fl-text-secondary)' }}>
                完成时间：{sess.lastCompleted.completedTime}
              </div>
            )}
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
          {active && !isExam && (
            <div className="text-[12px] text-right shrink-0" style={{ color: 'var(--fl-text-tertiary)' }}>
              倍速 {effRate}x · {tel?.autoAdvanceNoVideo ? '无视频跳节：开' : '无视频跳节：关'}
            </div>
          )}
        </div>

        {/* 进度条 */}
        {!isExam && (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <div className="flex items-center justify-between text-[12px] mb-1.5">
                <span style={{ color: 'var(--fl-text-secondary)' }}>课程总进度</span>
                <span className="font-medium tabular-nums">
                  {tel?.totalUnits
                    ? `${tel.completedUnits} / ${tel.totalUnits} 节 (${coursePercent}%)${active && tel.unitIndex ? ` · 第 ${tel.unitIndex} 节` : ''}`
                    : `${coursePercent}%`}
                  {sess?.courseProgress?.tasksTotal
                    ? ` · 任务点 ${sess.courseProgress.tasksCompleted ?? 0}/${sess.courseProgress.tasksTotal}`
                    : ''}
                </span>
              </div>
              <div className="fl-progress">
                <div className="fl-progress-bar" style={{ width: `${coursePercent}%` }} />
              </div>
              {etaStr && (
                <div className="text-[11.5px] mt-1" style={{ color: 'var(--fl-text-tertiary)' }}>
                  {etaStr}
                </div>
              )}
            </div>

            <div>
              <div className="flex items-center justify-between text-[12px] mb-1.5">
                <span style={{ color: 'var(--fl-text-secondary)' }}>当前视频进度</span>
                <span className="font-medium tabular-nums">
                  {video?.found
                    ? `${formatDuration(video.currentTime)} / ${formatDuration(video.duration)} (${videoPct}%)`
                    : '当前步骤无活动视频'}
                </span>
              </div>
              <div className="fl-progress">
                <div
                  className="fl-progress-bar"
                  style={{ width: `${videoPct}%`, background: video?.paused ? 'var(--fl-warn)' : 'var(--fl-ok)' }}
                />
              </div>
              {video?.found && (
                <div className="text-[11.5px] mt-1" style={{ color: 'var(--fl-text-tertiary)' }}>
                  {video.paused ? '已暂停' : '后台静音播放中'} · readyState={video.readyState}
                </div>
              )}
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
                  className="fl-btn fl-btn-sm"
                  disabled={Boolean(busyAction)}
                  onClick={() => runAction('pause', () => api.controlSession({ action: 'pause' }))}
                >
                  {isPaused ? <Play size={13} /> : <Pause size={13} />}
                  {isPaused ? '继续' : '暂停'}
                </button>
                <button
                  type="button"
                  className="fl-btn fl-btn-sm"
                  disabled={Boolean(busyAction)}
                  onClick={() => runAction('next', () => api.controlSession({ action: 'next' }), '已触发切换到下一节')}
                >
                  <SkipForward size={13} />
                  下一节
                </button>
                <button
                  type="button"
                  className="fl-btn fl-btn-sm"
                  disabled={Boolean(busyAction)}
                  onClick={() => runAction('rerun', () => api.controlSession({ action: 'rerun' }), '已触发重新注入接管')}
                >
                  <RotateCcw size={13} />
                  重新接管
                </button>
                <select
                  className="fl-select !w-auto !h-[27px] !text-[12px]"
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
      </div>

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

      {/* 实时日志终端区 */}
      <div className="fl-card flex flex-col flex-1 min-h-[200px] overflow-hidden">
        <div
          className="flex items-center justify-between px-4 py-2.5 border-b shrink-0"
          style={{ borderColor: 'var(--fl-border)' }}
        >
          <span className="font-semibold text-[13px]">
            实时运行日志
            <span className="ml-2 text-[11.5px] font-normal" style={{ color: 'var(--fl-text-tertiary)' }}>
              ({visibleLogs.length})
            </span>
          </span>
          <div className="flex items-center gap-3">
            <label className="flex items-center gap-1.5 text-[12px] cursor-pointer" style={{ color: 'var(--fl-text-secondary)' }}>
              <input type="checkbox" checked={autoScroll} onChange={(e) => setAutoScroll(e.target.checked)} />
              自动滚底
            </label>
            <button
              type="button"
              className="fl-btn fl-btn-sm fl-btn-subtle"
              onClick={() => setClearAnchor(logs.slice(-3).map(logKey))}
              disabled={visibleLogs.length === 0}
            >
              <Trash2 size={12} />
              清屏
            </button>
          </div>
        </div>
        <div
          ref={logBoxRef}
          className="flex-1 overflow-y-auto px-4 py-2.5 font-mono text-[12px] leading-[1.65] selectable"
          style={{ background: 'var(--fl-log-bg)' }}
        >
          {visibleLogs.length === 0 ? (
            <div className="py-8 text-center font-sans text-[12.5px]" style={{ color: 'var(--fl-text-tertiary)' }}>
              暂无日志输出。启动课程任务后，实时播放、PPT 翻阅与 AI 测验日志会推送至此。
            </div>
          ) : (
            visibleLogs.map((l, idx) => {
              const color =
                l.level === 'success'
                  ? 'var(--fl-ok)'
                  : l.level === 'warn'
                    ? 'var(--fl-warn)'
                    : l.level === 'error'
                      ? 'var(--fl-err)'
                      : 'var(--fl-text)';
              return (
                <div key={`${l.time}_${idx}`} className="break-all">
                  <span style={{ color: 'var(--fl-text-tertiary)' }}>[{l.time}] </span>
                  <span style={{ color }}>{l.message}</span>
                </div>
              );
            })
          )}
        </div>
      </div>

      <ScreenshotDrawer
        open={shotOpen}
        onClose={() => setShotOpen(false)}
        fetchScreenshot={fetchScreenshot}
        onNotify={onNotify}
      />
    </div>
  );
}
