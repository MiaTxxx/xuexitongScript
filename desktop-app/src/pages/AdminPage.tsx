import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Copy,
  Cpu,
  HardDrive,
  KeyRound,
  MemoryStick,
  Recycle,
  RefreshCw,
  Square,
  Trash2,
  UserCheck,
  UserPlus,
  X,
} from 'lucide-react';
import type { AdminUserRow, NavTab, SystemHealthInfo } from '../../shared/types';
import { RadialGauge, UserAvatar } from '../components/GlacierVisuals';
import type { createApiClient } from '../services/client';
import { formatEtaText, formatUptime, getSessionStateMeta } from '../utils/format';

interface AdminPageProps {
  api: ReturnType<typeof createApiClient>;
  isLocal: boolean;
  currentUserId: string;
  actAs: string;
  onActAsUser: (userId: string, goTab: NavTab) => void;
  onDeletedActAsUser: () => void;
  onSelfPasswordReset?: (newPassword: string) => Promise<void>;
  onNotify: (tone: 'ok' | 'err' | 'info', text: string) => void;
}

export function AdminPage({
  api,
  isLocal,
  currentUserId,
  actAs,
  onActAsUser,
  onDeletedActAsUser,
  onSelfPasswordReset,
  onNotify,
}: AdminPageProps) {
  const [users, setUsers] = useState<AdminUserRow[]>([]);
  const [health, setHealth] = useState<SystemHealthInfo | null>(null);
  const [loading, setLoading] = useState(false);
  const [newId, setNewId] = useState('');
  const [newName, setNewName] = useState('');
  const [newPass, setNewPass] = useState('');
  const [creating, setCreating] = useState(false);
  const [recycling, setRecycling] = useState(false);
  const [resetTargetId, setResetTargetId] = useState<string | null>(null);
  const [resetPasswordInput, setResetPasswordInput] = useState('');
  const [resetting, setResetting] = useState(false);
  const [issuedCred, setIssuedCred] = useState<{ title: string; userId: string; password: string } | null>(null);
  const reqSeqRef = useRef(0);

  const load = useCallback(async () => {
    const seq = ++reqSeqRef.current;
    setLoading(true);
    try {
      const [uRes, hRes] = await Promise.allSettled([api.getAdminUsers(), api.getSystemHealth()]);
      if (seq !== reqSeqRef.current) return;
      if (uRes.status === 'fulfilled') {
        setUsers(uRes.value.users || []);
      } else {
        const err = uRes.reason;
        onNotify('err', err instanceof Error ? err.message : '读取用户列表失败');
      }
      if (hRes.status === 'fulfilled') {
        setHealth(hRes.value);
      } else {
        setHealth(null);
      }
    } finally {
      if (seq === reqSeqRef.current) setLoading(false);
    }
  }, [api, onNotify]);

  useEffect(() => {
    setUsers([]);
    setHealth(null);
    setIssuedCred(null);
    setResetTargetId(null);
    load();
    const id = setInterval(load, 8000);
    return () => clearInterval(id);
  }, [load]);

  useEffect(() => {
    if (!resetTargetId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !resetting) setResetTargetId(null);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [resetTargetId, resetting]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newId.trim()) return;
    setCreating(true);
    try {
      const uid = newId.trim();
      const res = await api.createAdminUser({
        id: uid,
        displayName: newName.trim() || undefined,
        password: newPass.trim() || undefined,
      });
      const shownPw = res.generatedPassword || res.password || '';
      setNewId('');
      setNewName('');
      setNewPass('');
      if (shownPw) {
        setIssuedCred({ title: '子账号已创建（请复制发给对应用户）', userId: res.user?.id || uid, password: shownPw });
      }
      onNotify('ok', `已创建账号：${res.user?.id || uid}`);
      load();
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : '创建用户失败');
    } finally {
      setCreating(false);
    }
  };

  const openResetModal = (id: string) => {
    setResetTargetId(id);
    setResetPasswordInput('');
  };

  const handleConfirmResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetTargetId) return;
    const trimmed = resetPasswordInput.trim();
    if (trimmed && trimmed.length < 4) {
      onNotify('err', '自定义密码至少需要 4 位字符');
      return;
    }
    setResetting(true);
    try {
      const targetId = resetTargetId;
      const res = await api.resetAdminUserPassword(targetId, trimmed || undefined);
      const shownPw = res.generatedPassword || res.password || trimmed;
      setResetTargetId(null);
      setResetPasswordInput('');
      if (!isLocal && targetId === currentUserId && shownPw && onSelfPasswordReset) {
        await onSelfPasswordReset(shownPw);
      } else {
        if (shownPw) {
          setIssuedCred({ title: '密码已重置（原登录会话已自动失效）', userId: targetId, password: shownPw });
        }
        onNotify('ok', `已重置「${targetId}」的登录密码`);
      }
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : '重置失败');
    } finally {
      setResetting(false);
    }
  };

  const handleStopUser = async (id: string) => {
    if (!window.confirm(`确定停止用户「${id}」正在运行的挂课任务吗？`)) return;
    try {
      await api.stopAdminUser(id);
      onNotify('info', `已停止「${id}」的后台任务`);
      load();
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : '停止失败');
    }
  };

  const handleDeleteUser = async (id: string) => {
    if (!window.confirm(`确定删除子账号「${id}」及其隔离的 Cookie 与日志吗？`)) return;
    try {
      await api.deleteAdminUser(id);
      onNotify('info', `已删除账号「${id}」`);
      if (actAs === id) {
        onDeletedActAsUser();
      } else {
        load();
      }
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : '删除失败');
    }
  };

  const handleRecycleAll = async () => {
    if (!window.confirm('确认对所有非答题中的挂课会话执行一次无缝浏览器重启以释放内存吗？')) return;
    setRecycling(true);
    try {
      const res = await api.recycleAllBrowsers();
      const skipText = res.skipped?.length ? `（跳过答题中 ${res.skipped.length} 个）` : '';
      onNotify('ok', res.message || `已触发回收 ${res.recycled?.length || 0} 个会话${skipText}`);
      load();
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : '回收失败');
    } finally {
      setRecycling(false);
    }
  };

  return (
    <div className="flex flex-col gap-4 pb-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-[20px] font-semibold m-0 tracking-tight">用户与宿主机监控</h1>
          <p className="text-[12.5px] m-0 mt-0.5" style={{ color: 'var(--fl-text-secondary)' }}>
            仅管理员可见 · 管理多用户账号、一键代管切换与监控实时系统资源。
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button type="button" className="fl-btn fl-btn-sm" onClick={handleRecycleAll} disabled={recycling}>
            <Recycle size={13} className={recycling ? 'animate-spin' : ''} />
            一键安全回收浏览器
          </button>
          <button type="button" className="fl-btn fl-btn-sm" onClick={load} disabled={loading}>
            <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
            刷新
          </button>
        </div>
      </div>

      {/* 宿主机健康监控 · SVG 发光仪表盘 */}
      {health && (
        <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
          <div className="fl-card fl-card-hover p-4 flex items-center gap-3.5">
            <RadialGauge
              percent={Number(health.cpuPercent || 0)}
              size={70}
              strokeWidth={6.5}
              tone={Number(health.cpuPercent || 0) > 85 ? 'rose' : 'sky'}
              label="CPU"
            />
            <div className="flex-1 min-w-0">
              <div className="flex items-center justify-between text-[12px]" style={{ color: 'var(--fl-text-secondary)' }}>
                <span className="flex items-center gap-1.5 font-medium"><Cpu size={14} style={{ color: 'var(--fl-accent-text)' }} /> CPU ({health.cpuCount ?? 0} 核)</span>
                <span className="font-semibold tabular-nums" style={{ color: 'var(--fl-text)' }}>{health.cpuPercent ?? 0}%</span>
              </div>
              <div className="fl-progress mt-2">
                <div className="fl-progress-bar" style={{ width: `${Math.min(100, Number(health.cpuPercent || 0))}%` }} />
              </div>
              <div className="text-[11px] mt-1.5 tabular-nums truncate" style={{ color: 'var(--fl-text-tertiary)' }}>
                负载 {Number(health.load1 || 0).toFixed(2)} / {Number(health.load5 || 0).toFixed(2)} / {Number(health.load15 || 0).toFixed(2)}
              </div>
              <div className="text-[11px] tabular-nums truncate" style={{ color: 'var(--fl-text-tertiary)' }}>
                进程运行 {formatUptime(health.processUptimeSec || 0)}
              </div>
            </div>
          </div>

          <div className="fl-card fl-card-hover p-4 flex items-center gap-3.5">
            <RadialGauge
              percent={Number(health.mem?.percent || 0)}
              size={70}
              strokeWidth={6.5}
              tone={Number(health.mem?.percent || 0) > 85 ? 'rose' : Number(health.mem?.percent || 0) > 70 ? 'amber' : 'violet'}
              label="内存"
            />
            <div className="flex-1 min-w-0">
              <div className="flex items-center justify-between text-[12px]" style={{ color: 'var(--fl-text-secondary)' }}>
                <span className="flex items-center gap-1.5 font-medium"><MemoryStick size={14} style={{ color: 'var(--fl-accent-2)' }} /> 内存</span>
                <span className="font-semibold tabular-nums" style={{ color: 'var(--fl-text)' }}>{health.mem?.percent ?? 0}%</span>
              </div>
              <div className="fl-progress mt-2">
                <div
                  className="fl-progress-bar"
                  style={{
                    width: `${Math.min(100, Number(health.mem?.percent || 0))}%`,
                    background: Number(health.mem?.percent || 0) > 85
                      ? 'linear-gradient(90deg, #ef4444, #ec4899)'
                      : 'linear-gradient(90deg, #6366f1, #38bdf8)',
                  }}
                />
              </div>
              <div className="text-[11px] mt-1.5 tabular-nums truncate" style={{ color: 'var(--fl-text-tertiary)' }}>
                {health.mem?.usedMb ?? 0} / {health.mem?.totalMb ?? 0} MB
              </div>
              <div className="text-[11px] tabular-nums truncate" style={{ color: 'var(--fl-text-tertiary)' }}>
                Node RSS {health.nodeRssMb ?? 0} MB
                {(health.zram?.totalMb || 0) > 0 ? ` · zram ${health.zram?.usedMb ?? 0}/${health.zram?.totalMb ?? 0} MB` : ''}
              </div>
            </div>
          </div>

          <div className="fl-card fl-card-hover p-4 flex items-center gap-3.5">
            <RadialGauge
              percent={Number(health.disk?.percent || 0)}
              size={70}
              strokeWidth={6.5}
              tone="emerald"
              label="磁盘"
            />
            <div className="flex-1 min-w-0">
              <div className="flex items-center justify-between text-[12px]" style={{ color: 'var(--fl-text-secondary)' }}>
                <span className="flex items-center gap-1.5 font-medium"><HardDrive size={14} style={{ color: 'var(--fl-ok)' }} /> 磁盘 / 会话</span>
                <span className="font-semibold tabular-nums" style={{ color: 'var(--fl-text)' }}>{health.disk?.percent ?? 0}%</span>
              </div>
              <div className="fl-progress mt-2">
                <div
                  className="fl-progress-bar"
                  style={{
                    width: `${Math.min(100, Number(health.disk?.percent || 0))}%`,
                    background: 'linear-gradient(90deg, #10b981, #0ea5e9)',
                  }}
                />
              </div>
              <div className="text-[11px] mt-1.5 tabular-nums truncate" style={{ color: 'var(--fl-text-tertiary)' }}>
                已用 {health.disk?.usedGb ?? 0} / {health.disk?.totalGb ?? 0} GB
              </div>
              <div className="text-[11px] tabular-nums truncate" style={{ color: 'var(--fl-text-tertiary)' }}>
                活跃会话 {health.activeSessions ?? 0} · {health.platform || '—'}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* 新建用户 */}
      <form onSubmit={handleCreate} className="fl-card p-3.5 flex flex-wrap items-center gap-2">
        <UserPlus size={15} className="shrink-0 ml-1" style={{ color: 'var(--fl-text-tertiary)' }} />
        <input className="fl-input !w-[160px]" placeholder="用户名（小写字母数字）" value={newId} onChange={(e) => setNewId(e.target.value)} required />
        <input className="fl-input !w-[150px]" placeholder="显示名称（可选）" value={newName} onChange={(e) => setNewName(e.target.value)} />
        <input className="fl-input !w-[170px]" type="password" placeholder="密码（留空随机生成）" value={newPass} onChange={(e) => setNewPass(e.target.value)} />
        <button type="submit" className="fl-btn fl-btn-primary" disabled={creating}>
          创建子账号
        </button>
      </form>

      {/* 新建 / 重置密码凭据展示条 */}
      {issuedCred && (
        <div
          className="fl-card px-4 py-3 flex flex-wrap items-center justify-between gap-3 border-l-4 selectable"
          style={{ borderLeftColor: 'var(--fl-ok)', background: 'var(--fl-ok-soft)' }}
        >
          <div className="text-[12.5px]">
            <div className="font-semibold" style={{ color: 'var(--fl-ok)' }}>{issuedCred.title}</div>
            <div className="font-mono mt-1">
              用户名：<strong>{issuedCred.userId}</strong> &nbsp;·&nbsp; 密码：<strong>{issuedCred.password}</strong>
            </div>
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              className="fl-btn fl-btn-sm"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(`用户名：${issuedCred.userId}\n密码：${issuedCred.password}`);
                  onNotify('ok', '已复制账号与密码到剪贴板');
                } catch {
                  onNotify('err', '复制失败，请手动选中复制');
                }
              }}
            >
              <Copy size={12} />
              复制凭据
            </button>
            <button
              type="button"
              className="fl-btn-subtle rounded p-1 border-0 cursor-pointer"
              aria-label="关闭凭据提示"
              onClick={() => setIssuedCred(null)}
            >
              <X size={14} />
            </button>
          </div>
        </div>
      )}

      {/* 用户表格 */}
      <div className="fl-card overflow-hidden">
        <div className="px-4 py-2.5 border-b font-semibold text-[13px]" style={{ borderColor: 'var(--fl-border)' }}>
          账号列表 ({users.length})
        </div>
        <div className="overflow-x-auto">
          <table className="fl-table w-full text-left text-[12.5px] border-collapse">
            <thead>
              <tr style={{ background: 'var(--fl-card-subtle)', color: 'var(--fl-text-secondary)' }}>
                <th className="px-4 py-2 font-medium">账号</th>
                <th className="px-3 py-2 font-medium">学习通态</th>
                <th className="px-3 py-2 font-medium">运行状态 / 课程</th>
                <th className="px-3 py-2 font-medium">进度</th>
                <th className="px-4 py-2 font-medium text-right">操作</th>
              </tr>
            </thead>
            <tbody className="divide-y" style={{ borderColor: 'var(--fl-border)' }}>
              {users.map((u) => {
                const sm = getSessionStateMeta(u.sessionState || 'idle');
                const eta = formatEtaText(u.eta);
                return (
                  <tr key={u.id} style={{ borderColor: 'var(--fl-border)' }}>
                    <td className="px-4 py-2.5">
                      <div className="flex items-center gap-2">
                        <UserAvatar name={u.displayName} seed={u.id} size={26} />
                        <span className="font-medium">{u.displayName}</span>
                        <span className="text-[11.5px]" style={{ color: 'var(--fl-text-tertiary)' }}>({u.id})</span>
                        {u.role === 'admin' && <span className="fl-badge fl-badge-info !text-[10.5px]">管理员</span>}
                      </div>
                    </td>
                    <td className="px-3 py-2.5">
                      {u.hasChaoxingCookies ? (
                        <span className="fl-badge fl-badge-ok">已存 Cookie</span>
                      ) : (
                        <span className="fl-badge">未登录</span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 max-w-[280px]">
                      {u.sessionActive ? (
                        <div>
                          <div className="font-medium truncate">{u.courseName || '启动中...'}</div>
                          <div className="text-[11.5px]" style={{ color: 'var(--fl-text-tertiary)' }}>
                            {sm.label}{eta ? ` · ${eta}` : ''}
                          </div>
                        </div>
                      ) : (
                        <span className="text-[12px] truncate block" style={{ color: 'var(--fl-text-tertiary)' }}>
                          空闲{u.lastCourseName ? ` · 上次：${u.lastCourseName}` : ''}
                        </span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 tabular-nums whitespace-nowrap">
                      {u.sessionActive && u.totalUnits > 0
                        ? `${u.completedUnits}/${u.totalUnits} (${u.coursePercent}%)`
                        : '—'}
                    </td>
                    <td className="px-4 py-2.5 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1">
                        <button
                          type="button"
                          className="fl-btn fl-btn-sm"
                          onClick={() => onActAsUser(u.id, 'dashboard')}
                        >
                          <UserCheck size={12} />
                          代管
                        </button>
                        {u.sessionActive && (
                          <button type="button" className="fl-btn fl-btn-sm fl-btn-danger" title="停止会话" onClick={() => handleStopUser(u.id)}>
                            <Square size={11} fill="currentColor" />
                          </button>
                        )}
                        {!(isLocal && u.role === 'admin') && (
                          <button type="button" className="fl-btn fl-btn-sm fl-btn-subtle" title="重置密码" onClick={() => openResetModal(u.id)}>
                            <KeyRound size={12} />
                          </button>
                        )}
                        {u.role !== 'admin' && (
                          <button type="button" className="fl-btn fl-btn-sm fl-btn-subtle" style={{ color: 'var(--fl-err)' }} title="删除" onClick={() => handleDeleteUser(u.id)}>
                            <Trash2 size={12} />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {/* 重置密码 Fluent 弹窗（替代 Electron 不支持的 window.prompt） */}
      {resetTargetId && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4"
          style={{ background: 'var(--fl-overlay)' }}
          onMouseDown={(e) => {
            if (e.target === e.currentTarget && !resetting) setResetTargetId(null);
          }}
        >
          <form onSubmit={handleConfirmResetPassword} className="fl-flyout w-full max-w-[380px] p-5 flex flex-col gap-3">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 font-semibold text-[14.5px]">
                <KeyRound size={16} style={{ color: 'var(--fl-accent-text)' }} />
                重置账号「{resetTargetId}」密码
              </div>
              <button
                type="button"
                className="fl-btn-subtle rounded p-1 border-0 cursor-pointer"
                onClick={() => setResetTargetId(null)}
                disabled={resetting}
              >
                <X size={15} />
              </button>
            </div>
            <div>
              <label className="block text-[12px] mb-1" style={{ color: 'var(--fl-text-secondary)' }}>
                新密码（至少 4 位；留空则自动生成 10 位随机强密码）
              </label>
              <input
                autoFocus
                type="text"
                className="fl-input"
                placeholder="留空自动生成随机密码"
                value={resetPasswordInput}
                onChange={(e) => setResetPasswordInput(e.target.value)}
              />
            </div>
            <div className="flex items-center justify-end gap-2 pt-1">
              <button type="button" className="fl-btn" onClick={() => setResetTargetId(null)} disabled={resetting}>
                取消
              </button>
              <button type="submit" className="fl-btn fl-btn-primary" disabled={resetting}>
                {resetting ? '重置中…' : '确认重置'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
