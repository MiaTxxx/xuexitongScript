import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  ArrowUpToLine,
  BookOpen,
  ChevronDown,
  Search,
  Link2,
  ListPlus,
  Loader2,
  Lock,
  Play,
  RefreshCw,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import type { ChapterItem, CourseItem, CourseProgressInfo, NavTab, PublicAppState, QueueSummary } from '../../shared/types';
import { ApiError, type createApiClient } from '../services/client';
import { formatHumanSeconds, formatQueueTotalEta } from '../utils/format';

interface CoursesPageProps {
  state: PublicAppState | null;
  api: ReturnType<typeof createApiClient>;
  profileKey: string;
  onNavigate: (tab: NavTab) => void;
  onNotify: (tone: 'ok' | 'err' | 'info', text: string) => void;
}

export function CoursesPage({ state, api, profileKey, onNavigate, onNotify }: CoursesPageProps) {
  const [query, setQuery] = useState('');
  const [showLinks, setShowLinks] = useState(false);
  const [queueOpen, setQueueOpen] = useState(true);
  const [progress, setProgress] = useState<Record<string, number>>({});
  const [selectedUrl, setSelectedUrl] = useState('');
  const [courses, setCourses] = useState<CourseItem[]>([]);
  const [loadingCourses, setLoadingCourses] = useState(false);
  const [selectedCourse, setSelectedCourse] = useState<CourseItem | null>(null);
  const [chapters, setChapters] = useState<ChapterItem[]>([]);
  const [chapterProgress, setChapterProgress] = useState<CourseProgressInfo | null>(null);
  const [loadingChapters, setLoadingChapters] = useState(false);
  const [customUrl, setCustomUrl] = useState('');
  const [customName, setCustomName] = useState('');
  const [queue, setQueue] = useState<QueueSummary | null>(null);
  const [loadingQueue, setLoadingQueue] = useState(false);
  const [busyKey, setBusyKey] = useState('');
  const courseReqSeq = useRef(0);
  const chapterReqSeq = useRef(0);
  const queueReqSeq = useRef(0);

  const isAdmin = state?.user?.role === 'admin';

  useEffect(() => {
    courseReqSeq.current++;
    chapterReqSeq.current++;
    queueReqSeq.current++;
    setQuery('');
    setShowLinks(false);
    setQueueOpen(true);
    setProgress({});
    setSelectedUrl('');
    setCourses([]);
    setSelectedCourse(null);
    setChapters([]);
    setChapterProgress(null);
    setCustomUrl('');
    setCustomName('');
    setQueue(null);
    setLoadingCourses(false);
    setLoadingChapters(false);
    setLoadingQueue(false);
  }, [profileKey]);

  const loadQueue = useCallback(async () => {
    const seq = ++queueReqSeq.current;
    setLoadingQueue(true);
    try {
      const q = await api.getQueue();
      if (seq === queueReqSeq.current) setQueue(q);
    } catch {
      // ignore initial queue error before login
    } finally {
      if (seq === queueReqSeq.current) setLoadingQueue(false);
    }
  }, [api]);

  useEffect(() => {
    loadQueue();
  }, [loadQueue, state?.queueBrief?.allPending, state?.queueBrief?.myPending, state?.queueBrief?.enabled]);

  const handleFetchCourses = async () => {
    const seq = ++courseReqSeq.current;
    setLoadingCourses(true);
    try {
      const res = await api.fetchCourses();
      if (seq !== courseReqSeq.current) return;
      setCourses(res.courses || []);
      onNotify('ok', `已同步 ${res.courses?.length || 0} 门已选课程`);
    } catch (err) {
      if (seq !== courseReqSeq.current) return;
      onNotify('err', err instanceof Error ? err.message : '同步课程失败');
    } finally {
      if (seq === courseReqSeq.current) setLoadingCourses(false);
    }
  };

  const handleLoadChapters = async (course: CourseItem, fromCustomUrl = false) => {
    const seq = ++chapterReqSeq.current;
    setSelectedUrl(course.url);
    setSelectedCourse(course);
    setChapters([]);
    setChapterProgress(null);
    setLoadingChapters(true);
    try {
      const res = await api.fetchChapters(course.url, course.name);
      if (seq !== chapterReqSeq.current) return;
      const resolvedTitle = res.courseTitle || course.name || '学习通课程';
      setSelectedCourse({ ...course, name: resolvedTitle, url: res.courseUrl || course.url });
      if (fromCustomUrl && !customName.trim() && res.courseTitle) {
        setCustomName(res.courseTitle);
      }
      if (res.directStudyUrl) {
        if (window.confirm(`「${resolvedTitle}」是播放页直链，是否立即启动后台学习？`)) {
          handleStart({ studyUrl: res.directStudyUrl, courseName: resolvedTitle }, 'direct-study');
        }
        return;
      }
      setChapters(res.chapters || []);
      setChapterProgress(res.courseProgress || null);
      const percent = res.courseProgress?.percent;
      if (typeof percent === 'number') setProgress(prev => ({ ...prev, [course.url]: percent }));
    } catch (err) {
      if (seq !== chapterReqSeq.current) return;
      onNotify('err', err instanceof Error ? err.message : '读取章节失败');
    } finally {
      if (seq === chapterReqSeq.current) setLoadingChapters(false);
    }
  };

  const recommendedIndex = useMemo(() => {
    if (!chapters.length) return -1;
    const idx = chapters.findIndex((c) => !c.locked && (!c.completed || c.unfinishedCount > 0));
    return idx;
  }, [chapters]);

  const handleStart = async (payload: { courseUrl?: string; studyUrl?: string; courseName: string; chapterTitle?: string; chapterIndex?: number }, key: string) => {
    setBusyKey(key);
    try {
      await api.startSession(payload);
      onNotify('ok', `已启动《${payload.courseName}》`);
      onNavigate('dashboard');
    } catch (err) {
      const urlForQueue = payload.courseUrl || payload.studyUrl || '';
      if (urlForQueue && ((err instanceof ApiError && err.status === 429) || (err instanceof Error && /已达上限/.test(err.message)))) {
        if (window.confirm(`${err.message}\n\n是否将《${payload.courseName}》加入自动接力队列？空出槽位后会自动开始学习。`)) {
          try {
            const qRes = await api.addQueue({
              courseUrl: urlForQueue,
              courseName: payload.courseName,
              chapterTitle: payload.chapterTitle,
              chapterIndex: payload.chapterIndex ?? null,
              autoStartIfFree: false,
            });
            setQueue(qRes.queue);
            onNotify('ok', `已加入接力队列：《${payload.courseName}》`);
          } catch (qErr) {
            onNotify('err', qErr instanceof Error ? qErr.message : '加入队列失败');
          }
          return;
        }
      }
      onNotify('err', err instanceof Error ? err.message : '启动课程失败');
    } finally {
      setBusyKey('');
    }
  };

  const handleAddQueue = async (payload: { courseUrl: string; courseName: string; chapterTitle?: string; chapterIndex?: number | null }, key: string) => {
    setBusyKey(key);
    try {
      const res = await api.addQueue(payload);
      setQueue(res.queue);
      if (res.dispatched?.length) {
        onNotify('ok', `槽位空闲，已直接启动《${payload.courseName}》`);
        onNavigate('dashboard');
      } else {
        onNotify('ok', `已加入接力队列：《${payload.courseName}》`);
      }
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : '加入队列失败');
    } finally {
      setBusyKey('');
    }
  };

  const handleCustomStart = (mode: 'start' | 'queue' | 'chapters') => {
    const url = customUrl.trim();
    if (!url) {
      onNotify('err', '请先粘贴学习通课程或播放页链接');
      return;
    }
    if (mode === 'chapters') {
      handleLoadChapters({ name: customName.trim() || '自定义课程', url }, true);
      return;
    }
    const trimmedName = customName.trim();
    if (mode === 'queue') {
      if (!trimmedName) {
        onNotify('err', '加入队列请先填写课程名称（或先点「解析章节」自动识别）');
        return;
      }
      handleAddQueue({ courseUrl: url, courseName: trimmedName }, 'custom-q');
    } else {
      const isStudy = /\/mycourse\/studentstudy/i.test(url);
      handleStart({ courseUrl: isStudy ? '' : url, studyUrl: isStudy ? url : '', courseName: trimmedName || '自定义课程' }, 'custom-s');
    }
  };

  const queueOp = async (fn: () => Promise<{ queue: QueueSummary }>, tip?: string) => {
    try {
      const res = await fn();
      if (res.queue) setQueue(res.queue);
      if (tip) onNotify('ok', tip);
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : '队列操作失败');
    }
  };

  const keyword = query.trim().toLowerCase();
  const visibleCourses = courses.filter(c => [c.name, c.teacher].some(v => v?.toLowerCase().includes(keyword)));

  return (
    <div className="course-page flex flex-col gap-4 pb-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-[20px] font-semibold m-0 tracking-tight">选课与队列</h1>
          <p className="text-[12.5px] m-0 mt-0.5" style={{ color: 'var(--fl-text-secondary)' }}>
            目标账号：{state?.targetUser?.displayName || '—'}
          </p>
        </div>
        <div className="flex gap-2 items-center">
          <button type="button" className="fl-btn" aria-expanded={showLinks} onClick={() => setShowLinks(!showLinks)}>
            <Link2 size={15} />通过链接添加
          </button>
          <button type="button" className="fl-btn fl-btn-primary" onClick={handleFetchCourses} disabled={loadingCourses}>
          {loadingCourses ? <Loader2 size={14} className="animate-spin" /> : <RefreshCw size={14} />}
            同步课程
          </button>
        </div>
      </div>

      {/* 直达 URL 启动 */}
      {showLinks && <div className="fl-card p-3.5 flex flex-wrap items-center gap-2">
        <Link2 size={15} className="shrink-0 ml-1" style={{ color: 'var(--fl-text-tertiary)' }} />
        <input
          className="fl-input flex-1 min-w-[240px]"
          placeholder="粘贴学习通课程页或 /mycourse/studentstudy 播放页链接"
          value={customUrl}
          onChange={(e) => setCustomUrl(e.target.value)}
        />
        <input
          className="fl-input !w-[180px]"
          placeholder="课程名称（入队必填）"
          value={customName}
          onChange={(e) => setCustomName(e.target.value)}
        />
        <button type="button" className="fl-btn" disabled={loadingChapters} onClick={() => handleCustomStart('chapters')}>
          解析章节
        </button>
        <button type="button" className="fl-btn fl-btn-primary" disabled={Boolean(busyKey)} onClick={() => handleCustomStart('start')}>
          <Play size={13} />
          直接启动
        </button>
        <button type="button" className="fl-btn" disabled={Boolean(busyKey)} onClick={() => handleCustomStart('queue')}>
          <ListPlus size={13} />
          加入队列
        </button>
      </div>}

      {/* 课程列表 + 章节明细双栏 */}
      <div className="course-split">
        <div className="fl-card min-w-0 overflow-hidden flex flex-col">
          <div className="px-4 py-2.5 border-b flex items-center justify-between" style={{ borderColor: 'var(--fl-border)' }}>
            <span className="font-semibold text-[13px]">已选课程 ({visibleCourses.length})</span>
            <label className="flex items-center gap-2 w-1/2">
              <Search size={15} className="shrink-0" />
              <input type="search" className="fl-input min-w-0" aria-label="搜索课程或教师" placeholder="课程或教师" value={query} onChange={(e) => setQuery(e.target.value)} />
            </label>
          </div>
          <div className="max-h-[380px] overflow-y-auto divide-y" style={{ borderColor: 'var(--fl-border)' }}>
            {visibleCourses.length === 0 ? (
              <div className="py-12 text-center px-4" style={{ color: 'var(--fl-text-tertiary)' }}>
                <BookOpen size={26} strokeWidth={1.4} className="mx-auto mb-2 opacity-60" />
                <div className="text-[13px]">{loadingCourses ? '正在同步课程…' : courses.length ? '没有匹配的课程' : '点击「同步课程」读取当前账号的课程'}</div>
              </div>
            ) : (
              visibleCourses.map((c, idx) => {
                const isSel = selectedUrl === c.url;
                return (
                  <div
                    key={`${c.url}_${idx}`}
                    className="flex items-center justify-between gap-3 px-4 py-2.5 transition-colors"
                    style={{
                      background: isSel ? 'var(--fl-accent-soft)' : 'transparent',
                      borderColor: 'var(--fl-border)',
                    }}
                  >
                    <button className="course-select min-w-0 flex-1 text-left" aria-pressed={isSel} onClick={() => handleLoadChapters(c)}>
                      <div className="font-medium text-[13px] truncate" title={c.name}>
                        {c.name}
                      </div>
                      {c.teacher && (
                        <div className="text-[11.5px] truncate" style={{ color: 'var(--fl-text-tertiary)' }}>
                          教师：{c.teacher}
                        </div>
                      )}
                    </button>
                    {progress[c.url] != null && <span className="fl-caption tabular-nums">{progress[c.url]}%</span>}
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        className="fl-btn fl-btn-sm"
                        disabled={Boolean(busyKey)}
                        onClick={() => handleStart({ courseUrl: c.url, courseName: c.name }, `s_${idx}`)}
                      >
                        <Play size={12} />
                        开始
                      </button>
                      <button
                        type="button"
                        className="fl-btn fl-btn-sm"
                        disabled={Boolean(busyKey)}
                        onClick={() => handleAddQueue({ courseUrl: c.url, courseName: c.name }, `q_${idx}`)}
                      >
                        <ListPlus size={12} />
                        排队
                      </button>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        </div>

        <div className="fl-card min-w-0 overflow-hidden flex flex-col">
          <div className="px-4 py-2.5 border-b flex items-center justify-between" style={{ borderColor: 'var(--fl-border)' }}>
            <span className="font-semibold text-[13px] truncate">
              {selectedCourse ? `章节：${selectedCourse.name}` : '章节目录'}
            </span>
            {chapters.length > 0 && (
              <span className="text-[11.5px] shrink-0" style={{ color: 'var(--fl-text-tertiary)' }}>
                {chapterProgress?.tasksTotal
                  ? `任务点 ${chapterProgress.tasksCompleted ?? 0}/${chapterProgress.tasksTotal} · `
                  : ''}
                {chapters.length} 节
              </span>
            )}
          </div>
          <div className="max-h-[380px] overflow-y-auto divide-y" style={{ borderColor: 'var(--fl-border)' }}>
            {loadingChapters ? (
              <div className="py-12 flex items-center justify-center gap-2 text-[13px]" style={{ color: 'var(--fl-text-secondary)' }}>
                <Loader2 size={15} className="animate-spin" />
                正在读取章节目录...
              </div>
            ) : !selectedCourse ? (
              <div className="py-12 text-center text-[12.5px] px-4" style={{ color: 'var(--fl-text-tertiary)' }}>
                点击课程名称查看章节
              </div>
            ) : chapters.length === 0 ? (
              <div className="py-10 text-center text-[12.5px]" style={{ color: 'var(--fl-text-tertiary)' }}>
                未读取到可选章节。
              </div>
            ) : (
              chapters.map((ch, idx) => {
                const isRec = idx === recommendedIndex;
                return (
                <div
                  key={`${ch.index}_${idx}_${ch.title}`}
                  className="flex items-center justify-between gap-2 px-3.5 py-2 text-[12.5px]"
                  style={{
                    borderColor: 'var(--fl-border)',
                    background: isRec ? 'var(--fl-accent-soft)' : 'transparent',
                  }}
                >
                  <div className="min-w-0 flex items-center gap-2">
                    {ch.locked ? (
                      <Lock size={12} className="shrink-0" style={{ color: 'var(--fl-text-tertiary)' }} />
                    ) : ch.completed ? (
                      <span className="fl-badge fl-badge-ok !px-1.5 !py-0 !text-[10.5px]">完成</span>
                    ) : (
                      <span className="fl-badge fl-badge-warn !px-1.5 !py-0 !text-[10.5px]">{ch.unfinishedCount || '待学'}</span>
                    )}
                    <span className="truncate" title={ch.title} style={{ color: ch.locked ? 'var(--fl-text-tertiary)' : 'var(--fl-text)' }}>
                      {ch.title}
                    </span>
                    {isRec && <span className="text-[10.5px] font-semibold shrink-0" style={{ color: 'var(--fl-accent-text)' }}>推荐</span>}
                  </div>
                  {!ch.locked && (
                    <button
                      type="button"
                      className={`fl-btn fl-btn-sm shrink-0 ${isRec ? 'fl-btn-primary' : ''}`}
                      disabled={Boolean(busyKey)}
                      onClick={() =>
                        handleStart(
                          {
                            courseUrl: selectedCourse.url,
                            courseName: selectedCourse.name,
                            chapterTitle: ch.title,
                            chapterIndex: idx,
                          },
                          `ch_${idx}`,
                        )
                      }
                    >
                      从此节开始
                    </button>
                  )}
                </div>
                );
              })
            )}
          </div>
        </div>
      </div>

      {/* 自动接力队列 */}
      <div className="fl-card overflow-hidden">
        <div className="px-4 py-2.5 border-b flex flex-wrap items-center justify-between gap-2" style={{ borderColor: 'var(--fl-border)' }}>
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-semibold text-[13px]"><button className="fl-btn fl-btn-subtle" aria-expanded={queueOpen} onClick={() => setQueueOpen(!queueOpen)}><ChevronDown size={15} className={queueOpen ? undefined : '-rotate-90'} />接力队列 ({queue?.items?.length || 0})</button></span>
            <span className={`fl-badge ${queue?.enabled !== false ? 'fl-badge-ok' : 'fl-badge-warn'}`}>
              {queue?.enabled !== false ? '自动调度已开' : '自动调度已暂停'}
            </span>
            {formatQueueTotalEta(queue?.totalEta) && (
              <span className="text-[11.5px]" style={{ color: 'var(--fl-text-tertiary)' }}>
                {formatQueueTotalEta(queue?.totalEta)}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            {isAdmin && (
              <>
                <button
                  type="button"
                  className="fl-btn fl-btn-sm"
                  onClick={() => queueOp(() => api.toggleQueue(queue?.enabled === false), '已更新接力调度开关')}
                >
                  {queue?.enabled !== false ? '暂停调度' : '开启调度'}
                </button>
                <button
                  type="button"
                  className="fl-btn fl-btn-sm"
                  onClick={() =>
                    queueOp(async () => {
                      const r = await api.dispatchQueue();
                      onNotify('info', r.dispatched?.length ? `已调度启动 ${r.dispatched.length} 门课程` : '暂无可立即调度的空闲槽位或排队项');
                      return r;
                    })
                  }
                >
                  立即调度
                </button>
              </>
            )}
            <button type="button" className="fl-btn fl-btn-sm fl-btn-subtle" aria-label="刷新队列" onClick={loadQueue} disabled={loadingQueue}>
              <RefreshCw size={12} className={loadingQueue ? 'animate-spin' : ''} />
            </button>
          </div>
        </div>
        <div hidden={!queueOpen} className="divide-y" style={{ borderColor: 'var(--fl-border)' }}>
          {!queue?.items?.length ? (
            <div className="py-7 text-center text-[12.5px]" style={{ color: 'var(--fl-text-tertiary)' }}>
              暂无排队课程
            </div>
          ) : (
            queue.items.map((item, idx) => (
              <div key={item.id} className="flex items-center justify-between gap-3 px-4 py-2.5 text-[12.5px]" style={{ borderColor: 'var(--fl-border)' }}>
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-mono text-[11px]" style={{ color: 'var(--fl-text-tertiary)' }}>#{idx + 1}</span>
                    <span className="fl-badge">{item.displayName || item.userId}</span>
                    <span className="font-medium truncate">{item.courseName}</span>
                    {item.chapterTitle && (
                      <span className="text-[11.5px] truncate" style={{ color: 'var(--fl-text-tertiary)' }}>
                        ({item.chapterTitle})
                      </span>
                    )}
                    {item.status === 'failed' ? (
                      <span className="fl-badge fl-badge-err">启动失败</span>
                    ) : item.starting ? (
                      <span className="fl-badge fl-badge-info">启动中</span>
                    ) : (
                      <span className="fl-badge">等待中{item.estimatedWaitSec ? ` · ${formatHumanSeconds(item.estimatedWaitSec)}` : ''}</span>
                    )}
                  </div>
                  {item.lastError && (
                    <div className="text-[11.5px] mt-0.5" style={{ color: 'var(--fl-err)' }}>
                      {item.lastError}
                    </div>
                  )}
                </div>
                <div className="flex items-center gap-1 shrink-0">
                  {item.status === 'failed' && (
                    <button type="button" className="fl-btn fl-btn-sm" title="重试" onClick={() => queueOp(() => api.retryQueue(item.id), '已重置为等待调度')}>
                      <RotateCcw size={12} />
                    </button>
                  )}
                  <button type="button" className="fl-btn fl-btn-sm fl-btn-subtle" disabled={idx === 0} title="置顶" onClick={() => queueOp(() => api.moveQueue(item.id, 'top'))}>
                    <ArrowUpToLine size={12} />
                  </button>
                  <button type="button" className="fl-btn fl-btn-sm fl-btn-subtle" disabled={idx === 0} title="上移" onClick={() => queueOp(() => api.moveQueue(item.id, 'up'))}>
                    <ArrowUp size={12} />
                  </button>
                  <button type="button" className="fl-btn fl-btn-sm fl-btn-subtle" disabled={idx === queue.items.length - 1} title="下移" onClick={() => queueOp(() => api.moveQueue(item.id, 'down'))}>
                    <ArrowDown size={12} />
                  </button>
                  <button type="button" className="fl-btn fl-btn-sm fl-btn-subtle" style={{ color: 'var(--fl-err)' }} title="移除" onClick={() => queueOp(() => api.removeQueue(item.id), '已移除排队项')}>
                    <Trash2 size={12} />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </div>
    </div>
  );
}
