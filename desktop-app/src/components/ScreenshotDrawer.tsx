import { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, Download, Loader2, RefreshCw, X } from 'lucide-react';

interface ScreenshotDrawerProps {
  open: boolean;
  onClose: () => void;
  fetchScreenshot: () => Promise<string>;
  onNotify: (tone: 'ok' | 'err' | 'info', text: string) => void;
}

export function ScreenshotDrawer({ open, onClose, fetchScreenshot, onNotify }: ScreenshotDrawerProps) {
  const [dataUrl, setDataUrl] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [updatedAt, setUpdatedAt] = useState('');
  const [intervalSec, setIntervalSec] = useState(0);
  const inFlightRef = useRef(false);
  const reqSeqRef = useRef(0);

  const capture = useCallback(async () => {
    if (inFlightRef.current) return;
    inFlightRef.current = true;
    const seq = ++reqSeqRef.current;
    setLoading(true);
    setError('');
    try {
      const url = await fetchScreenshot();
      if (seq !== reqSeqRef.current) return;
      setDataUrl(url);
      setUpdatedAt(new Date().toLocaleTimeString('zh-CN', { hour12: false }));
    } catch (err) {
      if (seq !== reqSeqRef.current) return;
      setError(err instanceof Error ? err.message : '截取后台画面失败');
    } finally {
      if (seq === reqSeqRef.current) {
        setLoading(false);
        inFlightRef.current = false;
      }
    }
  }, [fetchScreenshot]);

  useEffect(() => {
    if (!open) {
      reqSeqRef.current++;
      inFlightRef.current = false;
      setLoading(false);
      return;
    }
    setDataUrl('');
    setUpdatedAt('');
    capture();
  }, [open, capture]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  useEffect(() => {
    if (!open || intervalSec <= 0) return;
    const id = setInterval(() => {
      capture();
    }, intervalSec * 1000);
    return () => clearInterval(id);
  }, [open, intervalSec, capture]);

  if (!open) return null;

  const handleSave = async () => {
    if (!dataUrl) return;
    const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const res = await window.xxtDesktop.shell.savePng(dataUrl, `xxt-diagnostic-${ts}.png`);
    if (res.ok && res.filePath) {
      onNotify('ok', `诊断截图已保存：${res.filePath}`);
    } else if (res.error) {
      onNotify('err', res.error);
    }
  };

  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center p-6"
      style={{ background: 'var(--fl-overlay)' }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="fl-flyout w-full max-w-[1040px] max-h-[86vh] flex flex-col overflow-hidden">
        <div
          className="flex items-center justify-between px-4 py-3 border-b shrink-0"
          style={{ borderColor: 'var(--fl-border)' }}
        >
          <div className="flex items-center gap-2">
            <Camera size={16} style={{ color: 'var(--fl-accent-text)' }} />
            <span className="font-semibold text-[14px]">后台无头浏览器实时诊断画面</span>
            {updatedAt && (
              <span className="text-[12px]" style={{ color: 'var(--fl-text-tertiary)' }}>
                更新于 {updatedAt}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2">
            <select
              className="fl-select !w-auto !h-[28px] !text-[12px]"
              value={intervalSec}
              onChange={(e) => setIntervalSec(Number(e.target.value))}
            >
              <option value={0}>自动刷新：关</option>
              <option value={3}>每 3 秒刷新</option>
              <option value={5}>每 5 秒刷新</option>
              <option value={10}>每 10 秒刷新</option>
            </select>
            <button type="button" className="fl-btn fl-btn-sm" onClick={capture} disabled={loading}>
              <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
              刷新
            </button>
            <button type="button" className="fl-btn fl-btn-sm" onClick={handleSave} disabled={!dataUrl}>
              <Download size={13} />
              另存 PNG
            </button>
            <button type="button" className="fl-btn-subtle rounded p-1 border-0 cursor-pointer" onClick={onClose}>
              <X size={16} />
            </button>
          </div>
        </div>

        <div
          className="flex-1 overflow-auto flex items-center justify-center p-4 min-h-[360px]"
          style={{ background: 'var(--fl-log-bg)' }}
        >
          {error ? (
            <div className="text-center text-[13px]" style={{ color: 'var(--fl-err)' }}>
              {error}
            </div>
          ) : dataUrl ? (
            <img
              src={dataUrl}
              alt="诊断截图"
              className="max-w-full h-auto rounded-[6px] border"
              style={{ borderColor: 'var(--fl-border)' }}
            />
          ) : (
            <div className="flex items-center gap-2 text-[13px]" style={{ color: 'var(--fl-text-secondary)' }}>
              <Loader2 size={16} className="animate-spin" />
              正在截取后台页面...
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
