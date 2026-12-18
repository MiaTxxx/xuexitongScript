import { useEffect, useState } from 'react';
import { CheckCircle2, Download, KeyRound, Loader2, LogOut, QrCode, RefreshCw, ShieldCheck, X } from 'lucide-react';
import type { PublicAppState } from '../../shared/types';
import type { createApiClient } from '../services/client';

interface LoginPageProps {
  state: PublicAppState | null;
  api: ReturnType<typeof createApiClient>;
  onNotify: (tone: 'ok' | 'err' | 'info', text: string) => void;
}

export function LoginPage({ state, api, onNotify }: LoginPageProps) {
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [qrLoadErr, setQrLoadErr] = useState(false);
  const [checking, setChecking] = useState(false);
  const [qrBusy, setQrBusy] = useState(false);
  const [cookieText, setCookieText] = useState('');
  const [importing, setImporting] = useState(false);

  const qr = state?.qr;
  const login = state?.login;
  const imageRev = qr?.imageRev || 0;

  useEffect(() => {
    setQrDataUrl('');
    setQrLoadErr(false);
    setCookieText('');
  }, [api]);

  useEffect(() => {
    if (!qr?.active || imageRev <= 0) {
      if (!qr?.active) {
        setQrDataUrl('');
        setQrLoadErr(false);
      }
      return;
    }
    let cancelled = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    const loadImg = (attempt: number) => {
      setQrLoadErr(false);
      api
        .fetchQrPng(imageRev)
        .then((url) => {
          if (!cancelled) {
            setQrDataUrl(url);
            setQrLoadErr(false);
          }
        })
        .catch(() => {
          if (cancelled) return;
          if (attempt < 2) {
            retryTimer = setTimeout(() => loadImg(attempt + 1), 650);
          } else {
            setQrLoadErr(true);
          }
        });
    };
    loadImg(0);
    return () => {
      cancelled = true;
      if (retryTimer) clearTimeout(retryTimer);
    };
  }, [api, qr?.active, imageRev]);

  const handleCheckStatus = async () => {
    setChecking(true);
    try {
      const res = await api.checkLoginStatus();
      if (res.loggedIn) onNotify('ok', `学习通登录有效：${res.userName || '已登录'}`);
      else onNotify('info', res.message || '当前未登录或 Cookie 已过期');
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : '检测登录态失败');
    } finally {
      setChecking(false);
    }
  };

  const handleStartQr = async () => {
    setQrBusy(true);
    try {
      await api.startQr();
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : '获取二维码失败');
    } finally {
      setQrBusy(false);
    }
  };

  const handleRefreshQr = async () => {
    setQrBusy(true);
    try {
      await api.refreshQr();
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : '刷新二维码失败');
    } finally {
      setQrBusy(false);
    }
  };

  const handleCancelQr = async () => {
    setQrBusy(true);
    try {
      await api.cancelQr();
      setQrDataUrl('');
      setQrLoadErr(false);
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : '取消扫码失败');
    } finally {
      setQrBusy(false);
    }
  };

  const handleSaveQr = async () => {
    if (!qrDataUrl) return;
    const res = await window.xxtDesktop.shell.savePng(qrDataUrl, 'chaoxing-login-qr.png');
    if (res.ok && res.filePath) {
      onNotify('ok', `二维码已保存：${res.filePath}`);
    } else if (res.error) {
      onNotify('err', res.error);
    }
  };

  const handleImportCookies = async () => {
    const raw = cookieText.trim();
    if (!raw) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      onNotify('err', 'JSON 格式不正确，请粘贴 Cookie 数组');
      return;
    }
    if (!Array.isArray(parsed)) {
      onNotify('err', 'Cookie 必须是 JSON 数组格式（[...]）');
      return;
    }
    setImporting(true);
    try {
      const res = await api.importCookies(parsed);
      setCookieText('');
      onNotify('ok', `已导入 ${res.count} 条 Cookie，可点击「验证登录态」确认`);
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : '导入失败');
    } finally {
      setImporting(false);
    }
  };

  const handleLogout = async () => {
    if (!window.confirm(`确定清除「${state?.targetUser?.displayName || '当前账号'}」的学习通登录态吗？（不影响其他账号）`)) return;
    try {
      await api.logoutChaoxing();
      setQrDataUrl('');
      onNotify('info', '已清除当前账号的学习通登录态');
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : '注销失败');
    }
  };

  return (
    <div className="flex flex-col gap-4 pb-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-[20px] font-semibold m-0 tracking-tight">学习通登录</h1>
          <p className="text-[12.5px] m-0 mt-0.5" style={{ color: 'var(--fl-text-secondary)' }}>
            当前绑定账号：{state?.targetUser?.displayName || '—'}（Cookie 独立隔离保存）
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" className="fl-btn" onClick={handleCheckStatus} disabled={checking}>
            {checking ? <Loader2 size={14} className="animate-spin" /> : <ShieldCheck size={14} />}
            验证登录态
          </button>
          <button type="button" className="fl-btn fl-btn-danger" onClick={handleLogout} disabled={!login?.hasLocalCookies && !login?.loggedIn}>
            <LogOut size={14} />
            清除登录态
          </button>
        </div>
      </div>

      {/* 状态条 */}
      <div className="fl-card px-4 py-3 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <CheckCircle2
            size={18}
            style={{ color: login?.loggedIn ? 'var(--fl-ok)' : login?.hasLocalCookies ? 'var(--fl-info)' : 'var(--fl-text-tertiary)' }}
          />
          <div>
            <div className="text-[13.5px] font-medium">
              {login?.loggedIn
                ? `已登录学习通：${login.userName || '已验证'}`
                : login?.hasLocalCookies
                  ? '已存在本地持久化 Cookie（尚未在线校验）'
                  : '尚未登录学习通'}
            </div>
            <div className="text-[12px]" style={{ color: 'var(--fl-text-tertiary)' }}>
              {login?.message || '请使用手机学习通 APP 扫描下方二维码，或直接导入浏览器导出的 Cookie JSON 数组。'}
            </div>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        {/* 二维码扫码 */}
        <div className="fl-card p-5 flex flex-col items-center gap-4">
          <div className="w-full flex items-center gap-2">
            <QrCode size={16} style={{ color: 'var(--fl-accent-text)' }} />
            <span className="font-semibold text-[14px]">学习通 APP 扫码登录</span>
          </div>

          <div
            data-theme="light"
            className="w-[228px] h-[228px] rounded-[10px] border flex items-center justify-center overflow-hidden bg-white"
            style={{ borderColor: 'var(--fl-border-strong)' }}
          >
            {qr?.active && qrDataUrl ? (
              <img src={qrDataUrl} alt="学习通登录二维码" className="w-[212px] h-[212px] object-contain" />
            ) : qr?.active && qrLoadErr ? (
              <div className="flex flex-col items-center gap-2 text-[#5c5c5c] text-[12px] px-4 text-center">
                <span>二维码图片拉取失败</span>
                <button type="button" className="fl-btn fl-btn-sm" onClick={handleRefreshQr}>
                  重新拉取
                </button>
              </div>
            ) : qr?.active ? (
              <div className="flex flex-col items-center gap-2 text-[#5c5c5c] text-[12px]">
                <Loader2 size={22} className="animate-spin" />
                正在生成二维码...
              </div>
            ) : (
              <div className="flex flex-col items-center gap-2 text-[#7a7a7a] text-[12px] px-4 text-center">
                <QrCode size={42} strokeWidth={1.3} className="opacity-40" />
                点击下方按钮拉取登录二维码
              </div>
            )}
          </div>

          <div className="text-[12.5px] text-center min-h-[18px]" style={{ color: qr?.expired ? 'var(--fl-warn)' : 'var(--fl-text-secondary)' }}>
            {qr?.status || '扫码后会自动保存登录态并关闭临时浏览器'}
          </div>

          <div className="flex items-center gap-2">
            {!qr?.active ? (
              <button type="button" className="fl-btn fl-btn-primary" onClick={handleStartQr} disabled={qrBusy}>
                {qrBusy ? <Loader2 size={14} className="animate-spin" /> : <QrCode size={14} />}
                获取二维码
              </button>
            ) : (
              <>
                <button type="button" className="fl-btn fl-btn-primary" onClick={handleRefreshQr} disabled={qrBusy}>
                  <RefreshCw size={14} className={qrBusy ? 'animate-spin' : ''} />
                  刷新二维码
                </button>
                {qrDataUrl && (
                  <button type="button" className="fl-btn" onClick={handleSaveQr}>
                    <Download size={14} />
                    保存图片
                  </button>
                )}
                <button type="button" className="fl-btn" onClick={handleCancelQr} disabled={qrBusy}>
                  <X size={14} />
                  取消
                </button>
              </>
            )}
          </div>
        </div>

        {/* Cookie 导入 */}
        <div className="fl-card p-5 flex flex-col gap-3">
          <div className="flex items-center gap-2">
            <KeyRound size={16} style={{ color: 'var(--fl-accent-text)' }} />
            <span className="font-semibold text-[14px]">导入 Cookie JSON</span>
          </div>
          <p className="text-[12px] m-0" style={{ color: 'var(--fl-text-secondary)' }}>
            如果不方便扫码，可粘贴浏览器扩展导出的 <code>chaoxing.com</code> Cookie 数组（JSON 格式），仅保存在当前账号的隔离空间中。
          </p>
          <textarea
            className="fl-textarea flex-1 min-h-[200px] font-mono text-[12px]"
            placeholder='[{"name":"UID","value":"...","domain":".chaoxing.com",...}]'
            value={cookieText}
            onChange={(e) => setCookieText(e.target.value)}
          />
          <div className="flex justify-end">
            <button
              type="button"
              className="fl-btn fl-btn-primary"
              onClick={handleImportCookies}
              disabled={importing || !cookieText.trim()}
            >
              {importing && <Loader2 size={14} className="animate-spin" />}
              导入并保存 Cookie
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
