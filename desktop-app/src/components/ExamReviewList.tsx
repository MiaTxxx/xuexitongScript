import { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ExternalLink,
  FileCode2,
  FolderOpen,
  Loader2,
  Paperclip,
  RefreshCw,
  Send,
  ShieldAlert,
  Upload,
} from 'lucide-react';
import type { ExamReviewItem, ExamReviewReport, ExamTier } from '../../shared/types';
import { TIER_META, TIER_ORDER } from '../utils/format';

export interface ExamAttachmentActions {
  onUploadToExam?: (signature: string) => Promise<void>;
  onRegenerate?: (signature: string, instruction: string) => Promise<void>;
  onReplaceLocalFile?: (signature: string, payload: string | { fileName: string; contentBase64: string }) => Promise<void>;
  onMarkUploaded?: (signature: string) => Promise<void>;
  onResumeSubmit?: () => Promise<void>;
}

interface ExamReviewListProps {
  report: ExamReviewReport | null;
  compact?: boolean;
  isLocal?: boolean;
  examActive?: boolean;
  attachmentActions?: ExamAttachmentActions;
  onNotify?: (tone: 'ok' | 'err' | 'info', text: string) => void;
}

function formatFileSize(bytes?: number): string {
  const n = Number(bytes || 0);
  if (!n) return '';
  if (n < 1024) return `${n} B`;
  if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1048576).toFixed(2)} MB`;
}

export function ExamReviewList({
  report,
  compact = false,
  isLocal = true,
  examActive = false,
  attachmentActions,
  onNotify,
}: ExamReviewListProps) {
  const [filter, setFilter] = useState<'all' | 'risk' | ExamTier>('all');
  const [expanded, setExpanded] = useState<Record<string, boolean>>({});
  const [busyMap, setBusyMap] = useState<Record<string, string>>({});
  const [regenOpen, setRegenOpen] = useState<Record<string, boolean>>({});
  const [regenNote, setRegenNote] = useState<Record<string, string>>({});
  const [resumingSubmit, setResumingSubmit] = useState(false);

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
      return sortedItems.filter(
        ({ item: it }) =>
          it.tier === 'upload_manual' ||
          it.tier === 'upload_pending' ||
          it.tier === 'error' ||
          it.tier === 'arbitrated' ||
          it.tier === 'majority' ||
          it.tier === 'subjective',
      );
    }
    return sortedItems.filter(({ item: it }) => it.tier === filter);
  }, [sortedItems, filter]);

  const runItemAction = async (sig: string, tag: string, fn: () => Promise<void>) => {
    setBusyMap((prev) => ({ ...prev, [sig]: tag }));
    try {
      await fn();
    } catch (err) {
      onNotify?.('err', err instanceof Error ? err.message : '操作失败');
    } finally {
      setBusyMap((prev) => {
        const next = { ...prev };
        delete next[sig];
        return next;
      });
    }
  };

  const handleOpenLocal = async (filePath: string, reveal = false) => {
    if (!filePath) return;
    const res = await window.xxtDesktop.shell.openLocalPath(filePath, reveal);
    if (!res.ok) {
      onNotify?.('err', res.error || '打开本地文件失败');
    }
  };

  const handlePickReplace = async (it: ExamReviewItem) => {
    const sig = it.signature || '';
    if (!sig || !attachmentActions?.onReplaceLocalFile) return;
    const picked = await window.xxtDesktop.shell.pickLocalFile({
      title: `为第 ${it.questionNo} 题选择本地上传文件`,
    });
    if (picked.canceled || !picked.filePath) return;
    await runItemAction(sig, 'replace', async () => {
      if (isLocal) {
        await attachmentActions.onReplaceLocalFile!(sig, picked.filePath);
      } else {
        const readRes = await window.xxtDesktop.shell.readLocalFileBase64(picked.filePath);
        if (!readRes.ok || !readRes.contentBase64) {
          throw new Error(readRes.error || '读取本地文件失败');
        }
        await attachmentActions.onReplaceLocalFile!(sig, {
          fileName: readRes.fileName || 'upload.bin',
          contentBase64: readRes.contentBase64,
        });
      }
    });
  };

  const handleResumeSubmit = async () => {
    if (!attachmentActions?.onResumeSubmit) return;
    setResumingSubmit(true);
    try {
      await attachmentActions.onResumeSubmit();
    } catch (err) {
      onNotify?.('err', err instanceof Error ? err.message : '放行自动交卷失败');
    } finally {
      setResumingSubmit(false);
    }
  };

  if (!report || allItems.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center py-12 text-center px-4" style={{ color: 'var(--fl-text-tertiary)' }}>
        <ShieldAlert size={28} strokeWidth={1.4} className="mb-2 opacity-60" />
        <div className="text-[13px] font-medium" style={{ color: 'var(--fl-text-secondary)' }}>
          暂无考试核对报告
        </div>
        <div className="text-[12px] mt-1 max-w-[300px]">
          在本地进入考场后，每批题目（默认 12 题）填答完毕会自动按风险置顶推送到这里；遇到 CAD/文件上传题会自动预览并安全拦截交卷。
        </div>
      </div>
    );
  }

  const uploadUnfinished = (counts.upload_manual || 0) + (counts.upload_pending || 0);
  const uploadDone = counts.upload_done || 0;
  const riskCount =
    uploadUnfinished +
    (counts.error || 0) +
    (counts.arbitrated || 0) +
    (counts.majority || 0) +
    (counts.subjective || 0);

  const filters: Array<{ id: 'all' | 'risk' | ExamTier; label: string; count: number }> = [
    { id: 'all', label: '全部', count: counts.total || allItems.length },
    { id: 'risk', label: '仅存疑/附件', count: riskCount },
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
      {/* 附件拦截 / 放行交卷状态横幅 */}
      {uploadUnfinished > 0 && (
        <div
          className="fl-card px-3 py-2.5 flex items-start gap-2 text-[12px]"
          style={{
            background: 'var(--fl-warn-soft)',
            borderColor: 'rgba(217, 119, 6, 0.35)',
            color: 'var(--fl-warn)',
          }}
        >
          <Paperclip size={15} className="shrink-0 mt-0.5" />
          <div className="leading-relaxed">
            <strong>已拦截自动交卷：</strong>
            还有 <strong>{uploadUnfinished}</strong> 道附件/图纸题待确认上传。请先在下方预览或打开检查，点「一键上传到考场」或手动上传后即可放行交卷。
          </div>
        </div>
      )}

      {uploadUnfinished === 0 && uploadDone > 0 && examActive && attachmentActions?.onResumeSubmit && (
        <div
          className="fl-card px-3 py-2.5 flex items-center justify-between gap-2.5 text-[12px]"
          style={{
            background: 'var(--fl-ok-soft)',
            borderColor: 'rgba(16, 185, 129, 0.35)',
            color: 'var(--fl-ok)',
          }}
        >
          <span className="flex items-center gap-1.5 font-medium">
            <CheckCircle2 size={15} />
            全部 {uploadDone} 道附件题已确认上传，可安全交卷
          </span>
          <button
            type="button"
            className="fl-btn fl-btn-primary fl-btn-sm shrink-0"
            disabled={resumingSubmit}
            onClick={handleResumeSubmit}
          >
            {resumingSubmit ? <Loader2 size={12} className="animate-spin" /> : <Send size={12} />}
            继续自动交卷
          </button>
        </div>
      )}

      {/* 筛选药丸 */}
      <div className="flex flex-wrap items-center gap-1.5">
        {filters.map((f) => {
          const active = filter === f.id;
          return (
            <button
              key={f.id}
              type="button"
              onClick={() => setFilter(f.id)}
              className="px-2.5 py-1 rounded-full text-[11.5px] font-medium border cursor-pointer transition-all"
              style={{
                background: active ? 'var(--fl-accent-grad)' : 'var(--fl-control)',
                borderColor: active ? 'transparent' : 'var(--fl-border-strong)',
                color: active ? '#ffffff' : 'var(--fl-text-secondary)',
                boxShadow: active ? '0 4px 12px -3px var(--fl-accent-glow)' : undefined,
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
            const isUploadTier = it.tier === 'upload_manual' || it.tier === 'upload_pending' || it.tier === 'upload_done' || Boolean(it.attachment);
            const isHighRisk =
              it.tier === 'upload_manual' ||
              it.tier === 'upload_pending' ||
              it.tier === 'error' ||
              it.tier === 'arbitrated' ||
              it.tier === 'majority';
            const isOpen = expanded[key] ?? (!compact || isHighRisk || isUploadTier);
            const hasLongAnswer = Boolean(it.answer && it.answer.length > 18);
            const hasLongStem = compact && Boolean(it.question && it.question.length > 48);
            const hasDetails = Boolean(
              isUploadTier ||
                hasLongAnswer ||
                hasLongStem ||
                it.error ||
                it.analysis ||
                it.reviewChain ||
                (it.candidates && it.candidates.length > 1),
            );
            const sig = it.signature || '';
            const busyTag = busyMap[sig] || '';
            const att = it.attachment;

            const edgeGlow =
              it.tier === 'upload_manual' || it.tier === 'error' || it.tier === 'arbitrated'
                ? 'inset 3.5px 0 0 var(--fl-err), 0 8px 22px -10px var(--fl-err-glow), inset 0 1px 0 var(--fl-specular)'
                : it.tier === 'upload_pending' || it.tier === 'majority'
                  ? 'inset 3.5px 0 0 var(--fl-warn), 0 8px 22px -10px var(--fl-warn-glow), inset 0 1px 0 var(--fl-specular)'
                  : it.tier === 'unanimous' || it.tier === 'upload_done'
                    ? 'inset 3.5px 0 0 var(--fl-ok), var(--fl-shadow-card)'
                    : `inset 3.5px 0 0 ${meta.border}, var(--fl-shadow-card)`;

            return (
              <div key={key} className="fl-card overflow-hidden" style={{ boxShadow: edgeGlow }}>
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
                        {isUploadTier && (
                          <span className="fl-badge fl-badge-glacier !text-[10px] !py-0">
                            <Paperclip size={10} /> 附件题
                          </span>
                        )}
                        {att?.odaConverted && (
                          <span className="fl-badge fl-badge-ok !text-[10px] !py-0">ODA→DWG</span>
                        )}
                        {it.overturned && (
                          <span className="fl-badge fl-badge-glacier !text-[10px] !py-0">复核改判</span>
                        )}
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
                    {it.tier === 'error' || it.tier === 'upload_manual' ? (
                      <span className="fl-badge fl-badge-err max-w-[170px] overflow-hidden" title={it.answer || '需处理'}>
                        <span className="truncate">{it.tier === 'upload_manual' ? (att?.fileName || '需人工上传') : `未填${it.answer ? `（候选：${it.answer}）` : ''}`}</span>
                      </span>
                    ) : it.tier === 'upload_pending' ? (
                      <span className="fl-badge fl-badge-warn max-w-[170px] overflow-hidden" title={att?.fileName || '待确认上传'}>
                        <span className="truncate">待传：{att?.fileName || '已就绪'}</span>
                      </span>
                    ) : it.tier === 'skipped_draft' ? (
                      <span className="fl-badge max-w-[170px] overflow-hidden" title={`保留草稿：${it.answer || '已有内容'}`}>
                        <span className="truncate">保留草稿：{it.answer || '已有内容'}</span>
                      </span>
                    ) : (
                      <span className="fl-badge fl-badge-ok max-w-[170px] overflow-hidden" title={it.answer || '—'}>
                        <span className="truncate">{it.tier === 'upload_done' ? (it.answer || '附件已上传') : `已填：${it.answer || '—'}`}</span>
                      </span>
                    )}
                  </div>
                </div>

                {hasDetails && isOpen && (
                  <div
                    className="px-3 pb-2.5 pt-2 border-t text-[12px] flex flex-col gap-2"
                    style={{ borderColor: 'var(--fl-border)', background: 'var(--fl-card-subtle)' }}
                  >
                    {/* 附件预览与操作区 */}
                    {att && (
                      <div className="flex flex-col gap-2">
                        {att.previewDataUrl && (
                          <div
                            className={`rounded-[8px] overflow-hidden border ${isLocal && att.filePath ? 'cursor-pointer' : ''}`}
                            style={{ borderColor: 'var(--fl-border-strong)', background: '#ffffff' }}
                            title={isLocal && att.filePath ? '点击用本地默认程序打开完整文件' : '附件预览图'}
                            onClick={() => isLocal && att.filePath && handleOpenLocal(att.filePath, false)}
                          >
                            <img
                              src={att.previewDataUrl}
                              alt={att.fileName || '附件预览'}
                              className="w-full max-h-[260px] object-contain block"
                            />
                          </div>
                        )}

                        {att.fileName && (
                          <div
                            className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-[7px] border text-[11.5px]"
                            style={{ background: 'var(--fl-control)', borderColor: 'var(--fl-border)' }}
                          >
                            <div className="flex items-center gap-1.5 min-w-0">
                              <FileCode2 size={14} className="shrink-0" style={{ color: 'var(--fl-accent-text)' }} />
                              <span className="font-mono font-medium truncate">{att.fileName}</span>
                              {att.sizeBytes ? (
                                <span className="shrink-0" style={{ color: 'var(--fl-text-tertiary)' }}>
                                  ({formatFileSize(att.sizeBytes)})
                                </span>
                              ) : null}
                            </div>
                            {att.model && (
                              <span className="text-[10.5px] shrink-0" style={{ color: 'var(--fl-text-tertiary)' }}>
                                {att.model}
                              </span>
                            )}
                          </div>
                        )}

                        {att.selfCheckNote && (
                          <div
                            className="px-2.5 py-1.5 rounded-[7px] text-[11.5px]"
                            style={{ background: 'var(--fl-accent-soft)', color: 'var(--fl-accent-text)' }}
                          >
                            <strong>视觉自检：</strong>
                            {att.selfCheckNote}
                          </div>
                        )}

                        {att.manualReason && (
                          <div className="text-[11.5px]" style={{ color: 'var(--fl-err)' }}>
                            <strong>人工处理说明：</strong>
                            {att.manualReason}
                          </div>
                        )}

                        {Array.isArray(att.notes) && att.notes.length > 0 && (
                          <div className="text-[11.5px]" style={{ color: 'var(--fl-text-secondary)' }}>
                            {att.notes.join('；')}
                          </div>
                        )}

                        {Array.isArray(att.materials) && att.materials.length > 0 && (
                          <div className="flex flex-wrap gap-1.5 text-[11px]">
                            {att.materials.map((m, idx) => (
                              <span
                                key={idx}
                                className={`fl-badge ${m.supported ? 'fl-badge-info' : 'fl-badge-warn'}`}
                                title={m.summary}
                              >
                                题干素材：{m.name}
                              </span>
                            ))}
                          </div>
                        )}

                        {/* 附件操作按钮栏 */}
                        <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                          {examActive && att.filePath && attachmentActions?.onUploadToExam && (
                            <button
                              type="button"
                              className="fl-btn fl-btn-primary fl-btn-sm"
                              disabled={Boolean(busyTag)}
                              onClick={() =>
                                runItemAction(sig, 'upload', () => attachmentActions.onUploadToExam!(sig))
                              }
                            >
                              {busyTag === 'upload' ? <Loader2 size={12} className="animate-spin" /> : <Upload size={12} />}
                              {it.tier === 'upload_done' ? '重新上传到考场' : '一键自动上传到考场'}
                            </button>
                          )}

                          {isLocal && att.filePath && (
                            <>
                              <button
                                type="button"
                                className="fl-btn fl-btn-sm"
                                onClick={() => handleOpenLocal(att.filePath!, false)}
                              >
                                <ExternalLink size={12} />
                                打开文件
                              </button>
                              <button
                                type="button"
                                className="fl-btn fl-btn-sm"
                                onClick={() => handleOpenLocal(att.filePath!, true)}
                              >
                                <FolderOpen size={12} />
                                所在目录
                              </button>
                            </>
                          )}

                          {examActive && attachmentActions?.onReplaceLocalFile && (
                            <button
                              type="button"
                              className="fl-btn fl-btn-sm"
                              disabled={Boolean(busyTag)}
                              onClick={() => handlePickReplace(it)}
                            >
                              {busyTag === 'replace' ? <Loader2 size={12} className="animate-spin" /> : <Paperclip size={12} />}
                              换本地文件
                            </button>
                          )}

                          {examActive && attachmentActions?.onRegenerate && (
                            <button
                              type="button"
                              className="fl-btn fl-btn-sm"
                              disabled={Boolean(busyTag)}
                              onClick={() => setRegenOpen((prev) => ({ ...prev, [sig]: !prev[sig] }))}
                            >
                              {busyTag === 'regen' ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
                              重新生成
                            </button>
                          )}

                          {examActive && it.tier !== 'upload_done' && attachmentActions?.onMarkUploaded && (
                            <button
                              type="button"
                              className="fl-btn fl-btn-sm"
                              disabled={Boolean(busyTag)}
                              onClick={() => runItemAction(sig, 'mark', () => attachmentActions.onMarkUploaded!(sig))}
                            >
                              <CheckCircle2 size={12} />
                              我已手动上传
                            </button>
                          )}
                        </div>

                        {regenOpen[sig] && examActive && attachmentActions?.onRegenerate && (
                          <div className="flex items-center gap-1.5 pt-1">
                            <input
                              className="fl-input !h-[30px] !text-[12px]"
                              placeholder="可选：输入修改意见（例如“圆半径改为 25mm / 补充折线图”）"
                              value={regenNote[sig] || ''}
                              onChange={(e) => setRegenNote((prev) => ({ ...prev, [sig]: e.target.value }))}
                            />
                            <button
                              type="button"
                              className="fl-btn fl-btn-primary fl-btn-sm shrink-0"
                              disabled={Boolean(busyTag)}
                              onClick={() =>
                                runItemAction(sig, 'regen', async () => {
                                  await attachmentActions.onRegenerate!(sig, regenNote[sig] || '');
                                  setRegenOpen((prev) => ({ ...prev, [sig]: false }));
                                })
                              }
                            >
                              {busyTag === 'regen' ? <Loader2 size={12} className="animate-spin" /> : '生成'}
                            </button>
                          </div>
                        )}
                      </div>
                    )}

                    {!att && it.answer && it.answer.length > 18 && (
                      <div className="whitespace-pre-wrap break-words">
                        <strong style={{ color: it.tier === 'error' ? 'var(--fl-err)' : 'var(--fl-ok)' }}>
                          {it.tier === 'error' ? '完整候选：' : it.tier === 'skipped_draft' ? '原有草稿：' : '完整答案：'}
                        </strong>
                        {it.answer}
                      </div>
                    )}
                    {it.error && !att?.manualReason && (
                      <div style={{ color: 'var(--fl-err)' }}>
                        <strong>异常原因：</strong>
                        {it.error}
                      </div>
                    )}
                    {it.reviewChain && (
                      <div
                        className="px-2.5 py-1.5 rounded-[7px] border whitespace-pre-wrap break-words text-[11.5px] font-mono"
                        style={{
                          background: 'var(--fl-accent-soft)',
                          borderColor: 'rgba(14, 165, 233, 0.25)',
                          color: 'var(--fl-accent-text)',
                        }}
                      >
                        <strong className="font-sans">复核链路：</strong>
                        {it.reviewChain}
                      </div>
                    )}
                    {it.analysis && (
                      <div className="whitespace-pre-wrap break-words" style={{ color: 'var(--fl-text-secondary)' }}>
                        <strong style={{ color: 'var(--fl-text)' }}>{att ? '附件摘要：' : '判定依据：'}</strong>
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
