import { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, ShieldAlert } from 'lucide-react';
import type { ExamReviewReport, ExamTier } from '../../shared/types';
import { TIER_META, TIER_ORDER } from '../utils/format';

interface ExamReviewListProps {
  report: ExamReviewReport | null;
  compact?: boolean;
}

export function ExamReviewList({ report, compact = false }: ExamReviewListProps) {
  const [filter, setFilter] = useState<'all' | 'risk' | ExamTier>('all');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});

  const counts = report?.counts || {};
  const allItems = report?.items || [];

  const sortedItems = useMemo(() => {
    const rank = (tier: string) => {
      const idx = TIER_ORDER.indexOf(tier as ExamTier);
      return idx === -1 ? 99 : idx;
    };
    return allItems
      .map((item, origIdx) => ({
        item,
        stableKey: item.signature || `${item.questionNo}_${item.type || ''}_${(item.question || '').slice(0, 24)}_${origIdx}`,
      }))
      .sort((a, b) => rank(a.item.tier) - rank(b.item.tier));
  }, [allItems]);

  useEffect(() => {
    if (filter !== 'all' && filter !== 'risk' && !(counts[filter] || 0)) {
      setFilter('all');
    }
  }, [filter, counts]);

  const visibleItems = useMemo(() => {
    if (filter === 'all') return sortedItems;
    if (filter === 'risk') {
      return sortedItems.filter(({ item: it }) => it.tier === 'error' || it.tier === 'arbitrated' || it.tier === 'majority' || it.tier === 'subjective');
    }
    return sortedItems.filter(({ item: it }) => it.tier === filter);
  }, [sortedItems, filter]);

  if (!report || allItems.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-12 text-center px-4" style={{ color: 'var(--fl-text-tertiary)' }}>
        <ShieldAlert size={28} strokeWidth={1.4} className="mb-2 opacity-60" />
        <div className="text-[13px] font-medium" style={{ color: 'var(--fl-text-secondary)' }}>
          暂无考试核对报告
        </div>
        <div className="text-[12px] mt-1 max-w-[300px]">
          在本地进入考场后，每批题目（默认 12 题）填答完毕会自动按风险置顶推送到这里，考场页面保持零 DOM 污染。
        </div>
      </div>
    );
  }

  const riskCount = (counts.error || 0) + (counts.arbitrated || 0) + (counts.majority || 0) + (counts.subjective || 0);
  const filters: Array<{ id: 'all' | 'risk' | ExamTier; label: string; count: number }> = [
    { id: 'all', label: '全部', count: counts.total || allItems.length },
    { id: 'risk', label: '仅存疑/主观', count: riskCount },
    ...TIER_ORDER.map((t) => ({ id: t, label: TIER_META[t].label, count: counts[t] || 0 })).filter((x) => x.count > 0),
  ];

  const toneClass = (tone: string) =>
    tone === 'ok'
      ? 'fl-badge-ok'
      : tone === 'warn'
        ? 'fl-badge-warn'
        : tone === 'err'
          ? 'fl-badge-err'
          : tone === 'info'
            ? 'fl-badge-info'
            : '';

  return (
    <div className="flex flex-col gap-2.5 min-h-0">
      {/* 筛选药丸 */}
      <div className="flex flex-wrap items-center gap-1.5">
        {filters.map((f) => {
          const active = filter === f.id;
          return (
            <button
              key={f.id}
              type="button"
              onClick={() => setFilter(f.id)}
              className="px-2.5 py-1 rounded-full text-[11.5px] font-medium border cursor-pointer transition-colors"
              style={{
                background: active ? 'var(--fl-accent-soft)' : 'var(--fl-control)',
                borderColor: active ? 'var(--fl-accent)' : 'var(--fl-border-strong)',
                color: active ? 'var(--fl-accent-text)' : 'var(--fl-text-secondary)',
              }}
            >
              {f.label} {f.count}
            </button>
          );
        })}
      </div>

      {/* 题目核对列表 */}
      {visibleItems.length === 0 ? (
        <div className="text-[12.5px] py-6 text-center" style={{ color: 'var(--fl-text-tertiary)' }}>
          当前筛选下没有题目。
        </div>
      ) : (
        <div className="flex flex-col gap-2 selectable">
          {visibleItems.map(({ item: it, stableKey: key }) => {
            const meta = TIER_META[it.tier] || TIER_META.skipped_draft;
            const isHighRisk = it.tier === 'error' || it.tier === 'arbitrated' || it.tier === 'majority';
            const isOpen = expanded[key] ?? (!compact || isHighRisk);
            const hasLongAnswer = Boolean(it.answer && it.answer.length > 18);
            const hasDetails = Boolean(hasLongAnswer || it.error || it.analysis || (it.candidates && it.candidates.length > 1));

            return (
              <div
                key={key}
                className="fl-card overflow-hidden border-l-[3px]"
                style={{ borderLeftColor: meta.border }}
              >
                <div
                  className={`flex items-start justify-between gap-2 px-3 ${compact ? 'py-2' : 'py-2.5'} ${hasDetails ? 'cursor-pointer' : ''}`}
                  onClick={() => {
                    if (hasDetails) setExpanded((prev) => ({ ...prev, [key]: !isOpen }));
                  }}
                >
                  <div className="flex items-start gap-1.5 min-w-0">
                    {hasDetails ? (
                      isOpen ? (
                        <ChevronDown size={14} className="shrink-0 mt-0.5" style={{ color: 'var(--fl-text-tertiary)' }} />
                      ) : (
                        <ChevronRight size={14} className="shrink-0 mt-0.5" style={{ color: 'var(--fl-text-tertiary)' }} />
                      )
                    ) : (
                      <span className="w-[14px] shrink-0" />
                    )}
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-semibold text-[12.5px]">第 {it.questionNo} 题</span>
                        <span className="text-[11px]" style={{ color: 'var(--fl-text-tertiary)' }}>
                          [{it.type || '未知'}]
                        </span>
                      </div>
                      {it.question && (
                        <div
                          className={`text-[12px] mt-0.5 break-words ${!isOpen && compact ? 'line-clamp-2' : ''}`}
                          style={{ color: 'var(--fl-text-secondary)' }}
                        >
                          {it.question}
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="flex flex-col items-end gap-1 shrink-0">
                    <span className={`fl-badge ${toneClass(meta.tone)}`}>
                      {it.voteSummary || it.tierLabel || meta.label}
                    </span>
                    {it.tier === 'error' ? (
                      <span className="fl-badge fl-badge-err">
                        未填{it.answer ? `（候选：${it.answer}）` : ''}
                      </span>
                    ) : it.tier === 'skipped_draft' ? (
                      <span className="fl-badge">保留草稿：{it.answer || '已有内容'}</span>
                    ) : (
                      <span className="fl-badge fl-badge-ok max-w-[170px] truncate" title={it.answer || '-'}>
                        已填：{it.answer || '—'}
                      </span>
                    )}
                  </div>
                </div>

                {hasDetails && isOpen && (
                  <div
                    className="px-3 pb-2.5 pt-2 border-t text-[12px] flex flex-col gap-1.5"
                    style={{ borderColor: 'var(--fl-border)', background: 'var(--fl-card-subtle)' }}
                  >
                    {it.answer && it.answer.length > 18 && (
                      <div className="whitespace-pre-wrap break-words">
                        <strong style={{ color: it.tier === 'error' ? 'var(--fl-err)' : 'var(--fl-ok)' }}>
                          {it.tier === 'error' ? '完整候选：' : it.tier === 'skipped_draft' ? '原有草稿：' : '完整答案：'}
                        </strong>
                        {it.answer}
                      </div>
                    )}
                    {it.error && (
                      <div style={{ color: 'var(--fl-err)' }}>
                        <strong>异常原因：</strong>
                        {it.error}
                      </div>
                    )}
                    {it.analysis && (
                      <div className="whitespace-pre-wrap break-words" style={{ color: 'var(--fl-text-secondary)' }}>
                        <strong style={{ color: 'var(--fl-text)' }}>判定依据：</strong>
                        {it.analysis}
                      </div>
                    )}
                    {Array.isArray(it.candidates) && it.candidates.length > 1 && (
                      <div className="flex flex-col gap-1 pt-0.5">
                        <strong style={{ color: 'var(--fl-text)' }}>分歧候选：</strong>
                        {it.candidates.map((cd, cIdx) => (
                          <div
                            key={cIdx}
                            className="px-2 py-1 rounded-[4px]"
                            style={{ background: 'var(--fl-neutral-soft)' }}
                          >
                            <span className="font-semibold">{cd.answer}</span>
                            <span className="ml-1.5 text-[11px]" style={{ color: 'var(--fl-text-tertiary)' }}>
                              {cd.votes || 0} 票
                            </span>
                            {cd.analysis && (
                              <span className="ml-1.5" style={{ color: 'var(--fl-text-secondary)' }}>
                                — {cd.analysis}
                              </span>
                            )}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
