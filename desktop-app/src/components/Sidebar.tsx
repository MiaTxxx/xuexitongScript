import {
  Activity,
  BookOpen,
  ClipboardCheck,
  QrCode,
  Receipt,
  Settings,
  ShieldCheck,
  Users,
} from 'lucide-react';
import type { AdminUserOption, NavTab, PublicAppState } from '../../shared/types';

interface SidebarProps {
  activeTab: NavTab;
  onSelectTab: (tab: NavTab) => void;
  state: PublicAppState | null;
  actAs: string;
  onChangeActAs: (userId: string) => void;
  isLocal: boolean;
}

const NAV_ITEMS: Array<{ id: NavTab; label: string; icon: typeof Activity; adminOnly?: boolean }> = [
  { id: 'dashboard', label: '实时进度', icon: Activity },
  { id: 'courses', label: '选课与队列', icon: BookOpen },
  { id: 'exam', label: '考试辅助', icon: ShieldCheck },
  { id: 'overview', label: '课程体检', icon: ClipboardCheck },
  { id: 'ledger', label: '战绩账单', icon: Receipt },
  { id: 'login', label: '学习通登录', icon: QrCode },
  { id: 'admin', label: '用户与监控', icon: Users, adminOnly: true },
];

export function Sidebar({ activeTab, onSelectTab, state, actAs, onChangeActAs, isLocal }: SidebarProps) {
  const isAdmin = state?.user?.role === 'admin';
  const adminOptions: AdminUserOption[] = state?.adminUserOptions || [];
  const loggedIn = Boolean(state?.login?.loggedIn);
  const hasCookies = Boolean(state?.login?.hasLocalCookies);
  const examActive = state?.session?.active && state?.session?.mode === 'exam';
  const hasConfirm = Boolean(state?.session?.pendingConfirm);

  return (
    <aside
      className="w-[212px] shrink-0 flex flex-col justify-between px-2.5 pb-3 pt-1.5 select-none"
      style={{ background: 'var(--fl-mica)' }}
    >
      <div className="flex flex-col gap-1 min-h-0">
        {isAdmin && adminOptions.length > 1 && (
          <div className="mb-2 px-1">
            <label className="block text-[11px] mb-1 px-0.5" style={{ color: 'var(--fl-text-tertiary)' }}>
              当前操作账号
            </label>
            <select
              className="fl-select !h-[30px] !text-[12px]"
              value={actAs || state?.user?.id || 'admin'}
              onChange={(e) => {
                const v = e.target.value;
                onChangeActAs(v === state?.user?.id ? '' : v);
              }}
            >
              {adminOptions.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.displayName} ({u.id}){u.active ? ' · 运行中' : ''}
                </option>
              ))}
            </select>
          </div>
        )}

        <nav className="flex flex-col gap-0.5">
          {NAV_ITEMS.filter((it) => !it.adminOnly || isAdmin).map((it) => {
            const Icon = it.icon;
            const active = activeTab === it.id;
            return (
              <button
                key={it.id}
                type="button"
                className={`fl-nav-item ${active ? 'active' : ''}`}
                onClick={() => onSelectTab(it.id)}
              >
                <Icon
                  size={16}
                  strokeWidth={active ? 2.1 : 1.7}
                  style={{ color: active ? 'var(--fl-accent-text)' : 'var(--fl-text-secondary)' }}
                />
                <span className="flex-1 truncate">{it.label}</span>
                {it.id === 'dashboard' && hasConfirm && (
                  <span className="w-2 h-2 rounded-full" style={{ background: 'var(--fl-warn)' }} title="有测验待确认提交" />
                )}
                {it.id === 'dashboard' && !hasConfirm && state?.session?.active && (
                  <span className="w-2 h-2 rounded-full" style={{ background: 'var(--fl-ok)' }} title="会话运行中" />
                )}
                {it.id === 'courses' && (state?.queueBrief?.myPending || 0) > 0 && (
                  <span className="text-[11px] px-1.5 rounded-full" style={{ background: 'var(--fl-neutral-soft)', color: 'var(--fl-text-secondary)' }}>
                    {state?.queueBrief?.myPending}
                  </span>
                )}
                {it.id === 'exam' && examActive && (
                  <span className="text-[10.5px] px-1.5 rounded-full" style={{ background: 'var(--fl-info-soft)', color: 'var(--fl-info)' }}>
                    进行中
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </div>

      {/* 底部学习通状态与设置入口 */}
      <div className="flex flex-col gap-1 pt-2 border-t" style={{ borderColor: 'var(--fl-border)' }}>
        <div
          className="px-2.5 py-2 rounded-[6px] mb-1 text-[12px]"
          style={{ background: 'var(--fl-subtle-hover)' }}
        >
          <div className="flex items-center justify-between gap-1">
            <span className="font-medium truncate">
              {state?.targetUser?.displayName || (isLocal ? '本地空间' : '未连接')}
            </span>
            <span
              className="text-[10.5px] shrink-0 font-medium"
              style={{
                color: loggedIn ? 'var(--fl-ok)' : hasCookies ? 'var(--fl-info)' : 'var(--fl-text-tertiary)',
              }}
            >
              {loggedIn ? '已登录' : hasCookies ? '已存 Cookie' : '未登录'}
            </span>
          </div>
          <div className="text-[11px] truncate mt-0.5" style={{ color: 'var(--fl-text-tertiary)' }}>
            {loggedIn
              ? (state?.login?.userName || '学习通已验证')
              : (hasCookies ? '开课时自动验证登录态' : '请先前往「学习通登录」')}
          </div>
        </div>

        <button
          type="button"
          className={`fl-nav-item ${activeTab === 'settings' ? 'active' : ''}`}
          onClick={() => onSelectTab('settings')}
        >
          <Settings
            size={16}
            strokeWidth={activeTab === 'settings' ? 2.1 : 1.7}
            style={{ color: activeTab === 'settings' ? 'var(--fl-accent-text)' : 'var(--fl-text-secondary)' }}
          />
          <span>设置</span>
        </button>
      </div>
    </aside>
  );
}
