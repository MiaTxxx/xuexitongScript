import { Fragment, useState } from 'react';
import {
  Activity,
  BookOpen,
  ClipboardCheck,
  PanelLeftClose,
  PanelLeftOpen,
  Receipt,
  Settings,
  ShieldCheck,
  Users,
} from 'lucide-react';
import type { AdminUserOption, NavTab, PublicAppState } from '../../shared/types';
import { UserAvatar } from './GlacierVisuals';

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
  { id: 'ledger', label: '学习统计', icon: Receipt },
  { id: 'admin', label: '用户与监控', icon: Users, adminOnly: true },
];

export function Sidebar({ activeTab, onSelectTab, state, actAs, onChangeActAs, isLocal }: SidebarProps) {
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('sidebar-collapsed') === 'true');
  const groups: Partial<Record<NavTab, string>> = { dashboard: '学习', overview: '数据', admin: '管理' };
  const isAdmin = state?.user?.role === 'admin';
  const adminOptions: AdminUserOption[] = state?.adminUserOptions || [];
  const loggedIn = Boolean(state?.login?.loggedIn);
  const hasCookies = Boolean(state?.login?.hasLocalCookies);
  const examActive = state?.session?.active && state?.session?.mode === 'exam';
  const hasConfirm = Boolean(state?.session?.pendingConfirm);

  return (
    <aside
      className="study-sidebar shrink-0 flex flex-col justify-between pb-3.5 pt-2 select-none"
      data-collapsed={collapsed}
      style={{ background: 'transparent' }}
    >
      <div className="flex flex-col gap-1.5 min-h-0 overflow-y-auto pb-2">
        <button className="fl-nav-item shrink-0" title={collapsed ? '展开侧栏' : '收起侧栏'} aria-expanded={!collapsed}
          onClick={() => {
            localStorage.setItem('sidebar-collapsed', String(!collapsed));
            setCollapsed(!collapsed);
          }}>
          {collapsed ? <PanelLeftOpen size={17} /> : <><PanelLeftClose size={17} />收起侧栏</>}
        </button>
        {!collapsed && isAdmin && adminOptions.length > 1 && (
          <div className="mb-1.5 px-0.5">
            <label className="block text-[11px] font-medium mb-1 px-1" style={{ color: 'var(--fl-text-tertiary)' }}>
              当前操作账号
            </label>
            <select
              className="fl-select !h-[31px] !text-[12px]"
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

        <nav className="flex flex-col gap-1">
          {NAV_ITEMS.filter((it) => !it.adminOnly || isAdmin).map((it) => {
            const Icon = it.icon;
            const active = activeTab === it.id;
            return (
              <Fragment key={it.id}>
              {groups[it.id] && <div className="sidebar-group">{!collapsed && groups[it.id]}</div>}
              <button
                title={it.label}
                aria-current={active ? 'page' : undefined}
                type="button"
                className={`fl-nav-item ${active ? 'active' : ''}`}
                onClick={() => onSelectTab(it.id)}
              >
                <Icon
                  size={16}
                  strokeWidth={active ? 2.15 : 1.75}
                  style={{ color: active ? 'var(--fl-accent-text)' : 'var(--fl-text-secondary)' }}
                />
                <span className="flex-1 truncate">{it.label}</span>
                {it.id === 'dashboard' && hasConfirm && (
                  <span className="fl-pulse-dot is-pulsing" style={{ background: 'var(--fl-warn)' }} title="有测验待确认提交" />
                )}
                {it.id === 'dashboard' && !hasConfirm && state?.session?.active && (
                  <span className="fl-pulse-dot is-pulsing" style={{ background: 'var(--fl-ok)' }} title="会话运行中" />
                )}
                {it.id === 'courses' && (state?.queueBrief?.myPending || 0) > 0 && (
                  <span className="text-[11px] px-1.5 rounded-full font-medium" style={{ background: 'var(--fl-accent-soft)', color: 'var(--fl-accent-text)' }}>
                    {state?.queueBrief?.myPending}
                  </span>
                )}
                {it.id === 'exam' && examActive && (
                  <span className="text-[10.5px] px-1.5 rounded-full font-medium" style={{ background: 'var(--fl-info-soft)', color: 'var(--fl-info)' }}>
                    进行中
                  </span>
                )}
              </button>
              </Fragment>
            );
          })}
        </nav>
      </div>

      {/* 底部学习通磨砂账号卡片与设置入口 */}
      <div className="flex flex-col gap-1.5 pt-2.5 border-t" style={{ borderColor: 'var(--fl-border)' }}>
        <button type="button" title="学习通登录与账号管理" onClick={() => onSelectTab('login')}
          aria-current={activeTab === 'login' ? 'page' : undefined}
          className="sidebar-account fl-card py-2.5 mb-0.5 text-[12px] flex items-center justify-center gap-2.5 cursor-pointer text-left">
          <UserAvatar
            name={state?.targetUser?.displayName || (isLocal ? '本' : '未')}
            seed={state?.targetUser?.id || 'local'}
            size={30}
          />
          <div className="flex-1 min-w-0">
            <div className="flex items-center justify-between gap-1">
              <span className="font-semibold truncate text-[12.5px]">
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
                : (hasCookies ? '开课时自动验证登录态' : '点击登录学习通')}
            </div>
          </div>
        </button>

        <button
          title="设置"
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
