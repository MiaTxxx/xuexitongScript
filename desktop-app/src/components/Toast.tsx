import { AlertCircle, CheckCircle2, Info, X } from 'lucide-react';

export interface ToastMessage {
  id: number;
  tone: 'info' | 'ok' | 'err';
  text: string;
}

export function ToastStack({ items, onDismiss }: { items: ToastMessage[]; onDismiss: (id: number) => void }) {
  if (!items.length) return null;
  return (
    <div className="fixed bottom-4 right-4 z-50 flex flex-col gap-2 max-w-[360px] pointer-events-none">
      {items.map((item) => {
        const color =
          item.tone === 'ok'
            ? 'var(--fl-ok)'
            : item.tone === 'err'
              ? 'var(--fl-err)'
              : 'var(--fl-accent)';
        const Icon = item.tone === 'ok' ? CheckCircle2 : item.tone === 'err' ? AlertCircle : Info;
        return (
          <div
            key={item.id}
            className="fl-flyout fl-toast-enter pointer-events-auto flex items-start gap-2.5 px-3.5 py-2.5 text-[13px] border-l-[3px]"
            style={{ borderLeftColor: color }}
          >
            <Icon size={16} className="shrink-0 mt-0.5" style={{ color }} />
            <div className="flex-1 break-words leading-snug">{item.text}</div>
            <button
              type="button"
              onClick={() => onDismiss(item.id)}
              className="fl-btn-subtle rounded p-0.5 cursor-pointer border-0"
              style={{ color: 'var(--fl-text-tertiary)' }}
              aria-label="关闭提示"
            >
              <X size={14} />
            </button>
          </div>
        );
      })}
    </div>
  );
}
