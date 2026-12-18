import { useCallback, useEffect, useRef, useState } from 'react';
import { Award, BarChart3, Coins, Eye, RefreshCw, Trash2 } from 'lucide-react';
import type { LedgerView, PublicAppState } from '../../shared/types';
import type { createApiClient } from '../services/client';
import { formatDateTime, formatNumber } from '../utils/format';

interface LedgerPageProps {
  state: PublicAppState | null;
  api: ReturnType<typeof createApiClient>;
  profileId: string;
  onNotify: (tone: 'ok' | 'err' | 'info', text: string) => void;
}

export function LedgerPage({ state, api, profileId, onNotify }: LedgerPageProps) {
  const isAdmin = state?.user?.role === 'admin';
  const [filterUser, setFilterUser] = useState('');
  const [kindFilter, setKindFilter] = useState<'all' | 'chapter' | 'video' | 'exam'>('all');
  const [view, setView] = useState<LedgerView | null>(null);
  const [loading, setLoading] = useState(false);
  const reqSeqRef = useRef(0);

  useEffect(() => {
    setFilterUser('');
    setView(null);
  }, [profileId]);

  useEffect(() => {
    if (!filterUser) return;
    const opts = state?.adminUserOptions;
    if (Array.isArray(opts) && !opts.some((u) => u.id === filterUser)) {
      setFilterUser('');
    }
  }, [filterUser, state?.adminUserOptions]);

  const load = useCallback(async () => {
    const seq = ++reqSeqRef.current;
    setLoading(true);
    try {
      const res = await api.getLedger(isAdmin ? filterUser : '');
      if (seq === reqSeqRef.current) setView(res);
    } catch (err) {
      if (seq === reqSeqRef.current) {
        onNotify('err', err instanceof Error ? err.message : '加载账单失败');
      }
    } finally {
      if (seq === reqSeqRef.current) setLoading(false);
    }
  }, [api, filterUser, isAdmin, onNotify]);

  useEffect(() => {
    load();
  }, [load]);

  const handleClear = async () => {
    if (!window.confirm('确定清空全部历史测验战绩与 Token 账单吗？此操作不可恢复。')) return;
    try {
      await api.clearLedger();
      onNotify('info', '账单已清空');
      load();
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : '清空失败');
    }
  };

  const s = view?.summary;
  const records = (view?.records || []).filter((r) => {
    if (kindFilter === 'all') return true;
    const k = r.kind === 'video' ? 'video' : r.kind === 'exam' ? 'exam' : 'chapter';
    return k === kindFilter;
  });

  const kindLabel = (kind?: string) => {
    if (kind === 'video') return <span className="fl-badge">视频弹题</span>;
    if (kind === 'exam') return <span className="fl-badge fl-badge-warn">考试辅助</span>;
    return <span className="fl-badge fl-badge-info">章节测验</span>;
  };

  return (
    <div className="flex flex-col gap-4 pb-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-[20px] font-semibold m-0 tracking-tight">学习统计</h1>
          <p className="text-[12.5px] m-0 mt-0.5" style={{ color: 'var(--fl-text-secondary)' }}>
            按章节测验 / 视频弹题 / 考试辅助分类统计得分与 Token 估算开销（单价 ${view?.pricePerMillionUsd ?? 0.025} / 百万 Token）。
          </p>
        </div>
        <div className="flex items-center gap-2">
          {isAdmin && (state?.adminUserOptions?.length || 0) > 1 && (
            <select
              className="fl-select !w-[160px] !h-[28px] !text-[12px]"
              value={filterUser}
              onChange={(e) => setFilterUser(e.target.value)}
            >
              <option value="">全部用户</option>
              {state?.adminUserOptions?.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.displayName} ({u.id})
                </option>
              ))}
            </select>
          )}
          <button type="button" className="fl-btn fl-btn-sm" onClick={load} disabled={loading}>
            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
            刷新
          </button>
          {isAdmin && (
            <button type="button" className="fl-btn fl-btn-sm fl-btn-danger" onClick={handleClear}>
              <Trash2 size={13} />
              清空
            </button>
          )}
        </div>
      </div>

      {/* 冰川玻璃 KPI 汇总 */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="fl-card fl-card-hover p-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12px] font-medium" style={{ color: 'var(--fl-text-secondary)' }}>累计调用次数</span>
            <span
              className="w-[26px] h-[26px] rounded-[8px] flex items-center justify-center text-white shrink-0"
              style={{ background: 'linear-gradient(135deg, #0ea5e9, #2563eb)', boxShadow: '0 4px 10px -2px rgba(37, 99, 235, 0.3)' }}
            >
              <BarChart3 size={14} />
            </span>
          </div>
          <div className="text-[24px] font-semibold mt-1.5 tabular-nums tracking-tight">{formatNumber(s?.totalQuizzes)}</div>
          <div className="text-[11.5px] mt-1" style={{ color: 'var(--fl-text-tertiary)' }}>
            章节 {s?.chapterQuizzes || 0} · 弹题 {s?.videoQuizzes || 0} · 考试 {s?.examQuizzes || 0}
          </div>
        </div>
        <div className="fl-card fl-card-hover p-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12px] font-medium" style={{ color: 'var(--fl-text-secondary)' }}>章节测验均分</span>
            <span
              className="w-[26px] h-[26px] rounded-[8px] flex items-center justify-center text-white shrink-0"
              style={{ background: 'linear-gradient(135deg, #10b981, #059669)', boxShadow: '0 4px 10px -2px rgba(16, 185, 129, 0.3)' }}
            >
              <Award size={14} />
            </span>
          </div>
          <div className="text-[24px] font-semibold mt-1.5 tabular-nums tracking-tight" style={{ color: 'var(--fl-ok)' }}>
            {s?.avgScore !== null && s?.avgScore !== undefined ? `${s.avgScore} 分` : '—'}
          </div>
          <div className="text-[11.5px] mt-1" style={{ color: 'var(--fl-text-tertiary)' }}>
            满分 {s?.perfectCount || 0} / {s?.scoredCount || 0}{s?.perfectRate !== null && s?.perfectRate !== undefined ? ` (${s.perfectRate}%)` : ''}
          </div>
        </div>
        <div className="fl-card fl-card-hover p-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12px] font-medium" style={{ color: 'var(--fl-text-secondary)' }}>视觉识题占比</span>
            <span
              className="w-[26px] h-[26px] rounded-[8px] flex items-center justify-center text-white shrink-0"
              style={{ background: 'linear-gradient(135deg, #6366f1, #8b5cf6)', boxShadow: '0 4px 10px -2px rgba(99, 102, 241, 0.3)' }}
            >
              <Eye size={14} />
            </span>
          </div>
          <div className="text-[24px] font-semibold mt-1.5 tabular-nums tracking-tight">
            {s?.totalQuizzes ? `${Math.round(((s.visionCount || 0) / s.totalQuizzes) * 100)}%` : '0%'}
          </div>
          <div className="text-[11.5px] mt-1" style={{ color: 'var(--fl-text-tertiary)' }}>
            视觉 {s?.visionCount || 0} 次 · 纯文本 {s?.textOnlyCount || 0} 次
          </div>
        </div>
        <div className="fl-card fl-card-hover p-4">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12px] font-medium" style={{ color: 'var(--fl-text-secondary)' }}>累计 Token / 估算费用</span>
            <span
              className="w-[26px] h-[26px] rounded-[8px] flex items-center justify-center text-white shrink-0"
              style={{ background: 'linear-gradient(135deg, #f59e0b, #ea580c)', boxShadow: '0 4px 10px -2px rgba(245, 158, 11, 0.3)' }}
            >
              <Coins size={14} />
            </span>
          </div>
          <div className="text-[24px] font-semibold mt-1.5 tabular-nums tracking-tight">
            ¥{(s?.estimatedCny || 0).toFixed(3)}
          </div>
          <div className="text-[11.5px] mt-1 tabular-nums" style={{ color: 'var(--fl-text-tertiary)' }}>
            {formatNumber(s?.totalTokens)} tokens (${(s?.estimatedUsd || 0).toFixed(4)})
          </div>
        </div>
      </div>

      {/* 按用户汇总（仅管理员查看全站时） */}
      {isAdmin && !filterUser && (view?.byUser?.length || 0) > 0 && (
        <div className="fl-card overflow-hidden">
          <div className="px-4 py-2.5 border-b font-semibold text-[13px]" style={{ borderColor: 'var(--fl-border)' }}>
            各账号统计
          </div>
          <div className="overflow-x-auto">
            <table className="fl-table w-full text-left text-[12.5px] border-collapse">
              <thead>
                <tr style={{ background: 'var(--fl-card-subtle)', color: 'var(--fl-text-secondary)' }}>
                  <th className="px-4 py-2 font-medium">账号</th>
                  <th className="px-3 py-2 font-medium">章节 / 弹题 / 考试</th>
                  <th className="px-3 py-2 font-medium">均分</th>
                  <th className="px-3 py-2 font-medium">满分率</th>
                  <th className="px-3 py-2 font-medium">视觉次数</th>
                  <th className="px-3 py-2 font-medium">Token</th>
                  <th className="px-4 py-2 font-medium text-right">估算费用</th>
                </tr>
              </thead>
              <tbody className="divide-y" style={{ borderColor: 'var(--fl-border)' }}>
                {(view?.byUser || []).map((u) => (
                  <tr key={u.userId} style={{ borderColor: 'var(--fl-border)' }}>
                    <td className="px-4 py-2 font-medium">{u.displayName} ({u.userId})</td>
                    <td className="px-3 py-2 tabular-nums">{u.chapterQuizzes ?? 0} / {u.videoQuizzes ?? 0} / {u.examQuizzes ?? 0}</td>
                    <td className="px-3 py-2 tabular-nums">{u.avgScore != null ? u.avgScore : '—'}</td>
                    <td className="px-3 py-2 tabular-nums">{u.perfectRate != null ? `${u.perfectRate}%` : '—'}</td>
                    <td className="px-3 py-2 tabular-nums">{u.visionCount ?? 0}</td>
                    <td className="px-3 py-2 tabular-nums">{formatNumber(u.totalTokens)}</td>
                    <td className="px-4 py-2 text-right tabular-nums">¥{Number(u.estimatedCny || 0).toFixed(3)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* 最近记录 */}
      <div className="fl-card overflow-hidden">
        <div className="px-4 py-2.5 border-b flex items-center justify-between gap-2" style={{ borderColor: 'var(--fl-border)' }}>
          <span className="font-semibold text-[13px]">最近记录 ({records.length})</span>
          <div className="flex items-center gap-1">
            {(
              [
                ['all', '全部'],
                ['chapter', '章节'],
                ['video', '弹题'],
                ['exam', '考试'],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                className="fl-btn fl-btn-sm"
                style={{
                  background: kindFilter === id ? 'var(--fl-accent-soft)' : 'transparent',
                  borderColor: kindFilter === id ? 'var(--fl-accent)' : 'transparent',
                  color: kindFilter === id ? 'var(--fl-accent-text)' : 'var(--fl-text-secondary)',
                }}
                onClick={() => setKindFilter(id)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
        <div className="overflow-x-auto max-h-[380px] overflow-y-auto">
          {records.length === 0 ? (
            <div className="py-10 text-center text-[12.5px]" style={{ color: 'var(--fl-text-tertiary)' }}>
              暂无作答记录。
            </div>
          ) : (
            <table className="fl-table w-full text-left text-[12px] border-collapse">
              <thead>
                <tr style={{ background: 'var(--fl-card-subtle)', color: 'var(--fl-text-secondary)' }}>
                  <th className="px-4 py-2 font-medium">时间</th>
                  {isAdmin && <th className="px-3 py-2 font-medium">账号</th>}
                  <th className="px-3 py-2 font-medium">类别</th>
                  <th className="px-3 py-2 font-medium">课程 / 章节</th>
                  <th className="px-3 py-2 font-medium">题数 / 成绩</th>
                  <th className="px-3 py-2 font-medium">模式</th>
                  <th className="px-4 py-2 font-medium text-right">Tokens</th>
                </tr>
              </thead>
              <tbody className="divide-y" style={{ borderColor: 'var(--fl-border)' }}>
                {records.map((r, idx) => (
                  <tr key={idx} style={{ borderColor: 'var(--fl-border)' }}>
                    <td className="px-4 py-2 whitespace-nowrap tabular-nums" style={{ color: 'var(--fl-text-tertiary)' }}>
                      {formatDateTime(r.at || r.timestamp)}
                    </td>
                    {isAdmin && <td className="px-3 py-2">{r.userId || 'local'}</td>}
                    <td className="px-3 py-2">{kindLabel(r.kind)}</td>
                    <td className="px-3 py-2 max-w-[260px] truncate" title={`${r.courseName || ''} ${r.chapterTitle || ''}`}>
                      {r.courseName || '—'}{r.chapterTitle ? ` · ${r.chapterTitle}` : ''}
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap tabular-nums">
                      {(r.count ?? r.questionCount ?? 0)} 题
                      {r.gradeText ? ` · ${r.gradeText}` : (typeof r.score === 'number' ? ` · ${r.score}分` : '')}
                      {r.elapsedMs ? ` · ${(r.elapsedMs / 1000).toFixed(1)}s` : ''}
                    </td>
                    <td className="px-3 py-2 whitespace-nowrap" style={{ color: 'var(--fl-text-secondary)' }}>
                      {r.usedVision ? '视觉识题' : '纯文本'}
                    </td>
                    <td className="px-4 py-2 text-right tabular-nums">{formatNumber(r.totalTokens)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>
  );
}
