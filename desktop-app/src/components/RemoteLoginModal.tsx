import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, Loader2, Lock, Server, X } from 'lucide-react';
import type { SaveRemoteProfileInput, ServerProfile } from '../../shared/types';
import { cleanIpcError } from '../utils/format';

interface RemoteLoginModalProps {
  open: boolean;
  mode: 'create' | 'edit' | 'login';
  initialProfile?: ServerProfile | null;
  onClose: () => void;
  onProfilesChanged: () => void;
  onSavedAndConnected: (profileId: string, loggedIn: boolean) => void;
}

export function RemoteLoginModal({
  open,
  mode,
  initialProfile,
  onClose,
  onProfilesChanged,
  onSavedAndConnected,
}: RemoteLoginModalProps) {
  const [name, setName] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(true);
  const [testing, setTesting] = useState(false);
  const [testMsg, setTestMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');
  const savedIdRef = useRef<string | undefined>(undefined);
  const testSeqRef = useRef(0);

  useEffect(() => {
    if (!open) {
      testSeqRef.current++;
      setTesting(false);
      return;
    }
    testSeqRef.current++;
    setTesting(false);
    savedIdRef.current = mode === 'edit' ? initialProfile?.id : undefined;
    setName(initialProfile?.name || '');
    setBaseUrl(initialProfile?.baseUrl || '');
    setUsername(initialProfile?.username || 'admin');
    setPassword('');
    setRemember(initialProfile ? initialProfile.autoLogin !== false : true);
    setTestMsg(null);
    setError('');
  }, [open, initialProfile, mode]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submitting) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, submitting, onClose]);

  if (!open) return null;

  const handleTest = async () => {
    if (!baseUrl.trim()) {
      setTestMsg({ ok: false, text: '请先输入服务器地址' });
      return;
    }
    const seq = ++testSeqRef.current;
    setTesting(true);
    setTestMsg(null);
    const res = await window.xxtDesktop.profile.test(baseUrl.trim());
    if (seq !== testSeqRef.current) return;
    setTesting(false);
    if (res.ok) {
      const ver = String(res.info?.version || '');
      setTestMsg({ ok: true, text: `连接成功${ver ? `（控制台 v${ver}）` : ''}` });
    } else {
      setTestMsg({ ok: false, text: res.error || '无法连接' });
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      if (mode === 'login' && initialProfile) {
        const loginRes = await window.xxtDesktop.auth.remoteLogin(initialProfile.id, username.trim(), password, remember);
        if (!loginRes.ok) {
          setError(loginRes.error || '登录失败');
          return;
        }
        onSavedAndConnected(initialProfile.id, true);
        onClose();
        return;
      }

      if (!baseUrl.trim()) {
        setError('请输入服务器地址，例如 http://example.com:8765');
        return;
      }
      const existingId = savedIdRef.current;
      const shouldClearPwd = Boolean(existingId && !remember && !password);
      const payload: SaveRemoteProfileInput = {
        id: existingId,
        name: name.trim(),
        baseUrl: baseUrl.trim(),
        username: username.trim() || 'admin',
        // 若输入了新密码，先不落盘，待 remoteLogin 校验成功后再由主进程加密保存，避免错误密码被记住
        password: '',
        clearPassword: shouldClearPwd,
        autoLogin: remember,
      };
      const saved = await window.xxtDesktop.profile.save(payload);
      savedIdRef.current = saved.id;
      onProfilesChanged();
      if (password) {
        const loginRes = await window.xxtDesktop.auth.remoteLogin(saved.id, saved.username, password, remember);
        if (!loginRes.ok) {
          setError(`档案已保存，但登录失败：${loginRes.error || '密码错误或网络异常'}`);
          return;
        }
      }
      onSavedAndConnected(saved.id, Boolean(password));
      onClose();
    } catch (err) {
      setError(cleanIpcError(err, '保存或登录失败'));
    } finally {
      setSubmitting(false);
    }
  };

  const title =
    mode === 'create'
      ? '添加远程 --web 服务器'
      : mode === 'edit'
        ? '编辑远程服务器档案'
        : `登录远程服务器：${initialProfile?.name || ''}`;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ background: 'var(--fl-overlay)' }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
    >
      <form onSubmit={handleSubmit} className="fl-flyout w-full max-w-[440px] p-5 flex flex-col gap-3.5">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            {mode === 'login' ? <Lock size={17} style={{ color: 'var(--fl-accent-text)' }} /> : <Server size={17} style={{ color: 'var(--fl-accent-text)' }} />}
            <h2 className="text-[15px] font-semibold m-0">{title}</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="fl-btn-subtle rounded p-1 border-0 cursor-pointer"
          >
            <X size={16} />
          </button>
        </div>

        {mode !== 'login' && (
          <>
            <div>
              <label className="block text-[12px] mb-1" style={{ color: 'var(--fl-text-secondary)' }}>
                备注名称（可选）
              </label>
              <input
                className="fl-input"
                placeholder="例如：阿里云挂课机"
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
            </div>

            <div>
              <label className="block text-[12px] mb-1" style={{ color: 'var(--fl-text-secondary)' }}>
                服务器地址
              </label>
              <div className="flex gap-2">
                <input
                  className="fl-input flex-1"
                  placeholder="https://xxt.example.com 或 http://host:8765"
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  required
                />
                <button type="button" className="fl-btn" onClick={handleTest} disabled={testing}>
                  {testing ? <Loader2 size={14} className="animate-spin" /> : '测速'}
                </button>
              </div>
              {testMsg && (
                <div
                  className="text-[11.5px] mt-1 flex items-center gap-1"
                  style={{ color: testMsg.ok ? 'var(--fl-ok)' : 'var(--fl-err)' }}
                >
                  {testMsg.ok && <CheckCircle2 size={12} />}
                  {testMsg.text}
                </div>
              )}
            </div>
          </>
        )}

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className="block text-[12px] mb-1" style={{ color: 'var(--fl-text-secondary)' }}>
              控制台账号
            </label>
            <input
              className="fl-input"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="admin"
              required
            />
          </div>
          <div>
            <label className="block text-[12px] mb-1" style={{ color: 'var(--fl-text-secondary)' }}>
              {mode === 'edit' && initialProfile?.hasSavedPassword ? '访问密码（留空保持不变）' : '访问密码'}
            </label>
            <input
              type="password"
              className="fl-input"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={mode === 'login' ? '请输入密码' : '可选，填后立即登录'}
              required={mode === 'login'}
            />
          </div>
        </div>

        <label className="flex items-center gap-2 text-[12.5px] cursor-pointer" style={{ color: 'var(--fl-text-secondary)' }}>
          <input
            type="checkbox"
            checked={remember}
            onChange={(e) => setRemember(e.target.checked)}
          />
          使用 Windows 系统凭据加密（safeStorage）记住密码并自动续登
        </label>

        {error && (
          <div className="px-3 py-2 rounded-[6px] text-[12px]" style={{ background: 'var(--fl-err-soft)', color: 'var(--fl-err)' }}>
            {error}
          </div>
        )}

        <div className="flex items-center justify-end gap-2 pt-1">
          <button type="button" className="fl-btn" onClick={onClose} disabled={submitting}>
            取消
          </button>
          <button type="submit" className="fl-btn fl-btn-primary" disabled={submitting}>
            {submitting && <Loader2 size={14} className="animate-spin" />}
            {mode === 'login' ? '登录并连接' : '保存并切换'}
          </button>
        </div>
      </form>
    </div>
  );
}
