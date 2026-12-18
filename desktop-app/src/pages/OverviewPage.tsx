import { useCallback, useEffect, useRef, useState } from 'react';
import { ClipboardCheck, Loader2, RefreshCw, ScanSearch } from 'lucide-react';
import type { OverviewResponse, PublicAppState } from '../../shared/types';
import { UserAvatar } from '../components/GlacierVisuals';
import type { createApiClient } from '../services/client';
import { formatDateTime } from '../utils/format';

interface OverviewPageProps {
  state: PublicAppState | null;
  api: ReturnType<typeof createApiClient>;
  onNotify: (tone: 'ok' | 'err' | 'info', text: string) => void;
}

export function OverviewPage({ state, api, onNotify }: OverviewPageProps) {
  const [data, setData] = useState<OverviewResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [starting, setStarting] = useState(false);
  const [maxCourses, setMaxCourses] = useState(8);
  const reqSeqRef = useRef(0);

  const isAdmin = state?.user?.role === 'admin';

  const load = useCallback(async () => {
    const seq = ++reqSeqRef.current;
    setLoading(true);
    try {
      const res = await api.getOverview();
      if (seq === reqSeqRef.current) setData(res);
    } catch (err) {
      if (seq === reqSeqRef.current) {
        onNotify('err', err instanceof Error ? err.message : '读取体检缓存失败');
      }
    } finally {
      if (seq === reqSeqRef.current) setLoading(false);
    }
  }, [api, onNotify]);

  useEffect(() => {
    setData(null);
    load();
  }, [load]);

  useEffect(() => {
    if (!data?.scanning?.busy) return;
    const id = setInterval(() => {
      load();
    }, 3000);
    return () => clearInterval(id);
  }, [data?.scanning?.busy, load]);

  const triggerScan = async (scope: 'current' | 'all') => {
    setStarting(true);
    try {
      await api.scanOverview(scope, maxCourses);
      onNotify('info', scope === 'all' ? '已开始只读扫描全部账号课程体检' : '已开始只读扫描当前账号课程体检');
      await load();
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : '启动扫描失败');
    } finally {
      setStarting(false);
    }
  };

  const userEntries = Object.values(data?.users || {});
  const scanning = data?.scanning;

  const examBadge = (status?: string) => {
    if (!status || status === 'none') return <span className="fl-badge">暂无考试</span>;
    if (status === 'locked') return <span className="fl-badge fl-badge-warn">考试未解锁</span>;
    if (status === 'unlocked' || status === 'open' || status === 'ready') return <span className="fl-badge fl-badge-ok">可参加考试</span>;
    if (status === 'finished' || status === 'completed') return <span className="fl-badge fl-badge-info">考试已完成</span>;
    if (status === 'upcoming') return <span className="fl-badge fl-badge-info">考试未开放</span>;
    if (status === 'expired') return <span className="fl-badge fl-badge-err">考试已截止</span>;
    return <span className="fl-badge">{status}</span>;
  };

  return (
    <div className="flex flex-col gap-4 pb-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-[20px] font-semibold m-0 tracking-tight">只读课程体检</h1>
          <p className="text-[12.5px] m-0 mt-0.5" style={{ color: 'var(--fl-text-secondary)' }}>
            仅只读查询任务点进度、期末考试解锁条件与截止倒计时，不会修改任何学习记录。
            {data?.updatedAt ? ` 最近更新：${formatDateTime(data.updatedAt)}` : ''}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            className="fl-select !w-auto !h-[28px] !text-[12px]"
            value={maxCourses}
            onChange={(e) => setMaxCourses(Number(e.target.value))}
            disabled={starting || scanning?.busy}
          >
            <option value={5}>每号前 5 门</option>
            <option value={8}>每号前 8 门（推荐）</option>
            <option value={15}>每号前 15 门</option>
            <option value={0}>全部课程</option>
          </select>
          <button type="button" className="fl-btn fl-btn-sm" onClick={load} disabled={loading}>
            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
            刷新
          </button>
          <button
            type="button"
            className="fl-btn fl-btn-primary"
            disabled={starting || scanning?.busy}
            onClick={() => triggerScan('current')}
          >
            {scanning?.busy ? <Loader2 size={14} className="animate-spin" /> : <ScanSearch size={14} />}
            扫描当前账号
          </button>
          {isAdmin && userEntries.length > 1 && (
            <button
              type="button"
              className="fl-btn"
              disabled={starting || scanning?.busy}
              onClick={() => triggerScan('all')}
            >
              扫描全部账号
            </button>
          )}
        </div>
      </div>

      {scanning?.busy && (
        <div className="fl-card px-4 py-3 flex items-center gap-2.5 text-[12.5px]" style={{ borderLeft: '3px solid var(--fl-accent)' }}>
          <Loader2 size={15} className="animate-spin shrink-0" style={{ color: 'var(--fl-accent-text)' }} />
          <span>
            {scanning.progress || (scanning.currentUserId ? `正在只读扫描「${scanning.currentUserId}」…` : '正在只读扫描…')}
            {(scanning.totalUsers || 0) > 0 ? `（已完成 ${scanning.doneUsers || 0}/${scanning.totalUsers} 个账号）` : ''}
          </span>
        </div>
      )}

      {!scanning?.busy && scanning?.lastError && (
        <div className="fl-card px-4 py-2.5 text-[12.5px]" style={{ background: 'var(--fl-err-soft)', color: 'var(--fl-err)' }}>
          上次体检发生错误：{scanning.lastError}
        </div>
      )}

      {userEntries.length === 0 ? (
        <div className="fl-card py-14 text-center" style={{ color: 'var(--fl-text-tertiary)' }}>
          <ClipboardCheck size={28} strokeWidth={1.4} className="mx-auto mb-2 opacity-60" />
          <div className="text-[13px]">暂无体检数据，请点击「扫描当前账号」。</div>
        </div>
      ) : (
        userEntries.map((entry) => {
          const entryCourses = Array.isArray(entry.courses) ? entry.courses : [];
          return (
          <div key={entry.userId} className="fl-card overflow-hidden">
            <div className="px-4 py-2.5 border-b flex items-center justify-between gap-2" style={{ borderColor: 'var(--fl-border)' }}>
              <div className="flex items-center gap-2">
                <UserAvatar name={entry.displayName} seed={entry.userId} size={24} />
                <span className="font-semibold text-[13.5px]">{entry.displayName}</span>
                <span className="text-[12px]" style={{ color: 'var(--fl-text-tertiary)' }}>({entry.userId})</span>
                <span className="fl-badge">{entryCourses.length} 门课</span>
              </div>
              <span className="text-[11.5px]" style={{ color: 'var(--fl-text-tertiary)' }}>
                {entry.scannedAt ? `扫描于 ${formatDateTime(entry.scannedAt)}` : '尚未扫描'}
              </span>
            </div>

            {entry.error && (
              <div className="px-4 py-2 text-[12px]" style={{ background: 'var(--fl-err-soft)', color: 'var(--fl-err)' }}>
                {entry.error}
              </div>
            )}

            {entryCourses.length === 0 ? (
              <div className="px-4 py-6 text-[12.5px] text-center" style={{ color: 'var(--fl-text-tertiary)' }}>
                {entry.hasChaoxingCookies ? '暂无缓存课程，点击上方扫描按钮获取' : '该账号尚未绑定学习通 Cookie'}
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3 p-3.5">
                {entryCourses.map((c, idx) => {
                  const pct = Math.max(0, Math.min(100, Number(c.percent || 0)));
                  return (
                    <div
                      key={`${c.name}_${idx}`}
                      className="fl-card-hover rounded-[10px] border p-3.5 flex flex-col gap-2 transition-all"
                      style={{ borderColor: 'var(--fl-border)', background: 'var(--fl-card-subtle)' }}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="font-medium text-[13px] leading-snug line-clamp-2" title={c.name}>
                          {c.name}
                        </div>
                        {examBadge(c.examStatus)}
                      </div>
                      {c.teacher && (
                        <div className="text-[11.5px]" style={{ color: 'var(--fl-text-tertiary)' }}>
                          教师：{c.teacher}
                        </div>
                      )}
                      <div>
                        <div className="flex items-center justify-between text-[11.5px] mb-1 tabular-nums">
                          <span style={{ color: 'var(--fl-text-secondary)' }}>
                            小节 {c.completedUnits ?? 0}/{c.totalUnits ?? 0}
                            {c.tasksTotal ? ` · 任务点 ${c.tasksCompleted ?? 0}/${c.tasksTotal}` : ''}
                          </span>
                          <span className="font-semibold">{pct}%</span>
                        </div>
                        <div className="fl-progress">
                          <div
                            className="fl-progress-bar"
                            style={{
                              width: `${pct}%`,
                              background: pct >= 100 ? 'linear-gradient(90deg, #10b981, #0ea5e9)' : undefined,
                            }}
                          />
                        </div>
                      </div>
                      {(c.examCondition || c.examDeadline || c.error) && (
                        <div className="text-[11.5px] pt-1 border-t flex flex-col gap-0.5" style={{ borderColor: 'var(--fl-border)', color: 'var(--fl-text-secondary)' }}>
                          {c.examCondition && <span>条件：{c.examCondition}</span>}
                          {c.examDeadline && <span>截止：{c.examDeadline}</span>}
                          {c.error && <span style={{ color: 'var(--fl-err)' }}>{c.error}</span>}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
          );
        })
      )}
    </div>
  );
}
