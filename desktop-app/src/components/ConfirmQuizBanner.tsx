import { useState } from 'react';
import { AlertTriangle, Check, Loader2, SkipForward } from 'lucide-react';
import type { PendingConfirmInfo } from '../../shared/types';

export function ConfirmQuizBanner({
  info,
  onResolve,
}: {
  info: PendingConfirmInfo;
  onResolve: (submit: boolean) => Promise<void>;
}) {
  const [busy, setBusy] = useState(false);

  const act = async (submit: boolean) => {
    setBusy(true);
    try {
      await onResolve(submit);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fl-card p-4 border-l-4"
      style={{ borderLeftColor: 'var(--fl-warn)' }}
    >
      <div className="flex items-center justify-between gap-2 mb-2.5">
        <div className="flex items-center gap-2">
          <AlertTriangle size={16} style={{ color: 'var(--fl-warn)' }} />
          <span className="font-semibold text-[13.5px]">测验答案待确认提交（共 {info.answers.length} 题）</span>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" className="fl-btn fl-btn-sm fl-btn-primary" disabled={busy} onClick={() => act(true)}>
            {busy ? <Loader2 size={13} className="animate-spin" /> : <Check size={13} />}
            确认提交测验
          </button>
          <button type="button" className="fl-btn fl-btn-sm" disabled={busy} onClick={() => act(false)}>
            <SkipForward size={13} />
            跳过本次提交
          </button>
        </div>
      </div>
      <div
        className="max-h-[220px] overflow-y-auto rounded-[6px] border divide-y selectable"
        style={{ borderColor: 'var(--fl-border)', background: 'var(--fl-card-subtle)' }}
      >
        {info.answers.map((a) => {
          const val = a.letters?.length
            ? a.letters.join('、')
            : a.blanks?.length
              ? a.blanks.join(' | ')
              : (a.text || '—');
          return (
            <div key={a.id} className="px-3 py-2 text-[12.5px]" style={{ borderColor: 'var(--fl-border)' }}>
              <div className="font-medium">
                {a.id}. [{a.type}] {a.question}
              </div>
              <div className="mt-1 whitespace-pre-wrap" style={{ color: 'var(--fl-ok)' }}>
                {val}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
