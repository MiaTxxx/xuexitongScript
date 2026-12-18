import { useEffect, useRef, useState } from 'react';
import {
  Check,
  ChevronDown,
  Copy,
  Edit2,
  Laptop,
  Minus,
  Monitor,
  Moon,
  Plus,
  Server,
  Square,
  Sun,
  Trash2,
  X,
} from 'lucide-react';
import type {
  ConcurrencyInfo,
  LocalEngineStatus,
  ServerProfile,
  SseConnectionStatus,
  ThemeMode,
} from '../../shared/types';

interface TitleBarProps {
  profiles: ServerProfile[];
  activeProfileId: string;
  engineStatus: LocalEngineStatus;
  sseStatus: SseConnectionStatus;
  concurrency?: ConcurrencyInfo;
  queuePending?: number;
  actAsLabel?: string;
  theme: ThemeMode;
  onSelectProfile: (id: string) => void;
  onAddRemote: () => void;
  onEditRemote: (profile: ServerProfile) => void;
  onDeleteRemote: (profile: ServerProfile) => void;
  onClearActAs: () => void;
  onOpenQueue: () => void;
  onCycleTheme: () => void;
}

export function TitleBar({
  profiles,
  activeProfileId,
  engineStatus,
  sseStatus,
  concurrency,
  queuePending = 0,
  actAsLabel,
  theme,
  onSelectProfile,
  onAddRemote,
  onEditRemote,
  onDeleteRemote,
  onClearActAs,
  onOpenQueue,
  onCycleTheme,
}: TitleBarProps) {
  const [menuOpen, setMenuOpen] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let mounted = true;
    window.xxtDesktop.window.isMaximized().then((v) => {
      if (mounted) setMaximized(Boolean(v));
    });
    const off = window.xxtDesktop.window.onMaximizedChange((v) => setMaximized(Boolean(v)));
    return () => {
      mounted = false;
      off();
    };
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [menuOpen]);

  const activeProfile = profiles.find((p) => p.id === activeProfileId) || profiles[0];
  const isLocal = activeProfile?.kind === 'local';

  const dotColor =
    sseStatus === 'connected'
      ? 'var(--fl-ok)'
      : sseStatus === 'auth_required' || sseStatus === 'reconnecting' || (isLocal && engineStatus.state === 'starting')
        ? 'var(--fl-warn)'
        : sseStatus === 'error' || (isLocal && engineStatus.state === 'error')
          ? 'var(--fl-err)'
          : 'var(--fl-text-tertiary)';

  const ThemeIcon = theme === 'dark' ? Moon : theme === 'light' ? Sun : Monitor;
  const themeTitle = theme === 'dark' ? '深色主题（点击切换）' : theme === 'light' ? '浅色主题（点击切换）' : '跟随系统（点击切换）';

  return (
    <header
      className="app-drag flex items-center justify-between h-[42px] shrink-0 pl-3.5 select-none relative z-30"
      style={{ background: 'transparent' }}
    >
      {/* 左侧品牌 */}
      <div className="flex items-center gap-2.5 min-w-0">
        <div
          className="w-[22px] h-[22px] rounded-[7px] flex items-center justify-center shrink-0"
          style={{
            background: 'var(--fl-accent-grad)',
            color: '#ffffff',
            boxShadow: '0 4px 12px -2px var(--fl-accent-glow), inset 0 1px 0 rgba(255, 255, 255, 0.35)',
          }}
        >
          <Check size={13} strokeWidth={3} />
        </div>
        <span className="text-[13px] font-semibold tracking-tight truncate">学习通桌面端</span>

        {/* 环境切换毛玻璃胶囊 */}
        <div ref={wrapRef} className="app-no-drag relative ml-1.5">
          <button
            type="button"
            onClick={() => setMenuOpen((v) => !v)}
            className="flex items-center gap-2 h-[29px] px-3 rounded-full text-[12px] font-medium border cursor-pointer transition-all"
            style={{
              background: 'var(--fl-card-strong)',
              backdropFilter: 'blur(16px)',
              borderColor: menuOpen ? 'var(--fl-accent)' : 'var(--fl-border-strong)',
              color: 'var(--fl-text)',
              boxShadow: menuOpen
                ? '0 0 0 3px var(--fl-accent-soft)'
                : '0 2px 8px -2px rgba(15, 23, 42, 0.08), inset 0 1px 0 var(--fl-specular)',
            }}
          >
            <span
              className={`fl-pulse-dot ${sseStatus === 'connected' ? 'is-pulsing' : ''}`}
              style={{ background: dotColor }}
            />
            {isLocal ? <Laptop size={13} style={{ color: 'var(--fl-accent-text)' }} /> : <Server size={13} style={{ color: 'var(--fl-accent-text)' }} />}
            <span className="max-w-[160px] truncate">{activeProfile?.name || '本地引擎'}</span>
            {!isLocal && activeProfile?.baseUrl && (
              <span className="text-[11px] max-w-[140px] truncate hidden lg:inline" style={{ color: 'var(--fl-text-tertiary)' }}>
                {activeProfile.baseUrl.replace(/^https?:\/\//i, '')}
              </span>
            )}
            <ChevronDown
              size={13}
              style={{
                color: 'var(--fl-text-tertiary)',
                transform: menuOpen ? 'rotate(180deg)' : undefined,
                transition: 'transform 160ms ease',
              }}
            />
          </button>

          {menuOpen && (
            <div className="fl-flyout absolute left-0 top-[34px] w-[300px] p-1.5 z-50">
              <div className="px-2.5 py-1 text-[11px] font-medium" style={{ color: 'var(--fl-text-tertiary)' }}>
                切换运行环境
              </div>
              <div className="flex flex-col gap-0.5 max-h-[280px] overflow-y-auto">
                {profiles.map((p) => {
                  const selected = p.id === activeProfileId;
                  return (
                    <div
                      key={p.id}
                      className="group flex items-center gap-2 px-2.5 py-2 rounded-[6px] cursor-pointer transition-colors"
                      style={{
                        background: selected ? 'var(--fl-subtle-active)' : 'transparent',
                      }}
                      onClick={() => {
                        setMenuOpen(false);
                        onSelectProfile(p.id);
                      }}
                    >
                      {p.kind === 'local' ? (
                        <Laptop size={15} className="shrink-0" style={{ color: 'var(--fl-accent-text)' }} />
                      ) : (
                        <Server size={15} className="shrink-0" style={{ color: 'var(--fl-text-secondary)' }} />
                      )}
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-1.5 text-[12.5px] font-medium truncate">
                          <span className="truncate">{p.name}</span>
                          {p.kind === 'local' && (
                            <span
                              className="text-[10.5px] px-1.5 py-0 rounded-full"
                              style={{
                                background:
                                  engineStatus.state === 'ready'
                                    ? 'var(--fl-ok-soft)'
                                    : engineStatus.state === 'error'
                                      ? 'var(--fl-err-soft)'
                                      : engineStatus.state === 'starting'
                                        ? 'var(--fl-warn-soft)'
                                        : 'var(--fl-neutral-soft)',
                                color:
                                  engineStatus.state === 'ready'
                                    ? 'var(--fl-ok)'
                                    : engineStatus.state === 'error'
                                      ? 'var(--fl-err)'
                                      : engineStatus.state === 'starting'
                                        ? 'var(--fl-warn)'
                                        : 'var(--fl-text-secondary)',
                              }}
                            >
                              {engineStatus.state === 'ready'
                                ? '就绪'
                                : engineStatus.state === 'starting'
                                  ? '启动中'
                                  : engineStatus.state === 'stopped'
                                    ? '已停止'
                                    : '异常'}
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] truncate" style={{ color: 'var(--fl-text-tertiary)' }}>
                          {p.kind === 'local'
                            ? (engineStatus.port ? `127.0.0.1:${engineStatus.port} · 数据隔离` : '本机无头刷课 & 可见考场')
                            : `${p.baseUrl} (${p.username})`}
                        </div>
                      </div>
                      {p.kind === 'remote' && (
                        <div className="flex items-center gap-0.5 opacity-0 group-hover:opacity-100 focus-within:opacity-100 transition-opacity">
                          <button
                            type="button"
                            className="fl-btn-subtle rounded p-1 border-0 cursor-pointer"
                            title="编辑服务器"
                            onClick={(e) => {
                              e.stopPropagation();
                              setMenuOpen(false);
                              onEditRemote(p);
                            }}
                          >
                            <Edit2 size={12} />
                          </button>
                          <button
                            type="button"
                            className="fl-btn-subtle rounded p-1 border-0 cursor-pointer"
                            style={{ color: 'var(--fl-err)' }}
                            title="删除服务器"
                            onClick={(e) => {
                              e.stopPropagation();
                              setMenuOpen(false);
                              onDeleteRemote(p);
                            }}
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      )}
                      {selected && <Check size={14} className="shrink-0" style={{ color: 'var(--fl-accent-text)' }} />}
                    </div>
                  );
                })}
              </div>
              <div className="my-1 border-t" style={{ borderColor: 'var(--fl-border)' }} />
              <button
                type="button"
                className="fl-nav-item !h-[32px] !text-[12.5px]"
                style={{ color: 'var(--fl-accent-text)' }}
                onClick={() => {
                  setMenuOpen(false);
                  onAddRemote();
                }}
              >
                <Plus size={14} />
                添加远程 --web 服务器
              </button>
            </div>
          )}
        </div>
      </div>

      {/* 右侧状态 + 主题 + Win11 窗控 */}
      <div className="app-no-drag flex items-center h-full gap-1.5">
        {actAsLabel && (
          <button
            type="button"
            onClick={onClearActAs}
            className="fl-badge fl-badge-info border-0 cursor-pointer !py-1"
            title="点击切回管理员自己"
          >
            代管：{actAsLabel}
            <X size={11} />
          </button>
        )}
        {concurrency && (
          <div className="hidden md:flex items-center gap-1.5 mr-1">
            <span className={`fl-badge ${concurrency.active > 0 ? 'fl-badge-ok' : ''}`}>
              并发 {concurrency.active}/{concurrency.max}
            </span>
            {queuePending > 0 && (
              <button
                type="button"
                onClick={onOpenQueue}
                className="fl-badge fl-badge-info border-0 cursor-pointer"
                title="点击查看排队队列"
              >
                排队 {queuePending}
              </button>
            )}
          </div>
        )}
        <button
          type="button"
          onClick={onCycleTheme}
          title={themeTitle}
          className="fl-btn-subtle w-[32px] h-[28px] rounded-[8px] flex items-center justify-center border-0 cursor-pointer mr-1"
        >
          <ThemeIcon size={14} />
        </button>

        <div className="flex items-center h-full">
          <button
            type="button"
            className="fl-win-btn"
            aria-label="最小化"
            onClick={() => window.xxtDesktop.window.control('minimize')}
          >
            <Minus size={14} strokeWidth={1.6} />
          </button>
          <button
            type="button"
            className="fl-win-btn"
            aria-label={maximized ? '向下还原' : '最大化'}
            onClick={() => window.xxtDesktop.window.control('maximize')}
          >
            {maximized ? <Copy size={12} strokeWidth={1.6} /> : <Square size={12} strokeWidth={1.6} />}
          </button>
          <button
            type="button"
            className="fl-win-btn fl-win-btn-close"
            aria-label="关闭"
            onClick={() => window.xxtDesktop.window.control('close')}
          >
            <X size={15} strokeWidth={1.6} />
          </button>
        </div>
      </div>
    </header>
  );
}
