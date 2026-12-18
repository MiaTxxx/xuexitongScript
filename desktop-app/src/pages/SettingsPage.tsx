import { useCallback, useEffect, useRef, useState } from 'react';
import { Bell, FolderOpen, Loader2, LogOut, RefreshCw, Save, Sparkles } from 'lucide-react';
import type { LocalEngineStatus, PublicAppState, SafeConfigView, ServerProfile, ShellPrefs, SseConnectionStatus } from '../../shared/types';
import type { createApiClient } from '../services/client';
import { NOTIFY_PROVIDER_OPTIONS } from '../utils/format';

interface SettingsPageProps {
  state: PublicAppState | null;
  activeProfile: ServerProfile;
  engineStatus: LocalEngineStatus;
  sseStatus: SseConnectionStatus;
  shellPrefs: ShellPrefs;
  api: ReturnType<typeof createApiClient>;
  onUpdateShellPrefs: (patch: Partial<ShellPrefs>) => Promise<void>;
  onRemoteLogout: () => Promise<void>;
  onNotify: (tone: 'ok' | 'err' | 'info', text: string) => void;
}

function ToggleRow({
  title,
  desc,
  checked,
  onChange,
  disabled = false,
}: {
  title: string;
  desc?: string;
  checked: boolean;
  onChange: (next: boolean) => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex items-center justify-between gap-4 px-4 py-3">
      <div className="min-w-0">
        <div className="text-[13px] font-medium">{title}</div>
        {desc && (
          <div className="text-[11.5px] mt-0.5" style={{ color: 'var(--fl-text-tertiary)' }}>
            {desc}
          </div>
        )}
      </div>
      <button
        type="button"
        role="switch"
        aria-label={title}
        aria-checked={checked}
        data-checked={checked ? 'true' : 'false'}
        disabled={disabled}
        className="fl-switch"
        onClick={() => onChange(!checked)}
      />
    </div>
  );
}

export function SettingsPage({
  state,
  activeProfile,
  engineStatus,
  sseStatus,
  shellPrefs,
  api,
  onUpdateShellPrefs,
  onRemoteLogout,
  onNotify,
}: SettingsPageProps) {
  const isAdmin = state?.user?.role === 'admin';
  const [section, setSection] = useState('外观与主题');
  const [search, setSearch] = useState('');
  const [version, setVersion] = useState('');
  useEffect(() => {
    window.xxtDesktop.shell.getMeta().then(meta => setVersion(meta.version)).catch(() => setVersion(''));
  }, []);
  const sections = [
    ['外观与主题', '浅色 深色 强调色 密度 缩放 动画 毛玻璃'],
    ['常规与通知', '开机 系统 关闭 托盘 自动启动 置顶 Windows'],
    ['学习偏好', '模式 视频 速度 倍速 测验 提交 文档 音频'],
    ...(isAdmin ? [['AI 与引擎', '模型 接口 API 并发 价格 附件 考试'], ['推送通知', '服务端 渠道 Webhook']] : []),
    ['运行环境', '服务器 数据目录 重启 退出登录 版本 关于'],
  ];
  const matches = sections.filter(([label, keywords]) => (label + keywords).toLowerCase().includes(search.trim().toLowerCase()));
  const current = matches.find(([label]) => label === section)?.[0] ?? matches[0]?.[0];
  const showSave = ['学习偏好', 'AI 与引擎', '推送通知'].includes(current);
  const [cfg, setCfg] = useState<SafeConfigView | null>(null);
  const [loadError, setLoadError] = useState('');
  const [loadingCfg, setLoadingCfg] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testingAi, setTestingAi] = useState(false);
  const [testingNotify, setTestingNotify] = useState(false);
  const [restartingEngine, setRestartingEngine] = useState(false);
  const cfgReqSeqRef = useRef(0);
  const prevCanRecoverRef = useRef(false);

  // 个人偏好
  const [mode, setMode] = useState<'full' | 'v3'>('full');
  const [speed, setSpeed] = useState('2');
  const [autoSubmit, setAutoSubmit] = useState(true);
  const [confirmSubjective, setConfirmSubjective] = useState(false);
  const [autoCompleteDocAudio, setAutoCompleteDocAudio] = useState(true);
  const [autoAdvanceNoVideo, setAutoAdvanceNoVideo] = useState(false);

  // 全局 AI 与服务端（仅 admin）
  const [apiKey, setApiKey] = useState('');
  const [baseUrl, setBaseUrl] = useState('');
  const [model, setModel] = useState('');
  const [enableThinking, setEnableThinking] = useState(true);
  const [visionQuiz, setVisionQuiz] = useState<'auto' | 'always' | 'off'>('auto');
  const [quizAccuracyMode, setQuizAccuracyMode] = useState<'high' | 'standard'>('high');
  const [examDoubtModels, setExamDoubtModels] = useState('glm-5.3-flash, minimax-m4');
  const [examDoubtIncludeSubjective, setExamDoubtIncludeSubjective] = useState(true);
  const [examAutoNext, setExamAutoNext] = useState(true);
  const [examAutoSubmit, setExamAutoSubmit] = useState(true);
  const [examSubmitRequireNoError, setExamSubmitRequireNoError] = useState(true);
  const [examAttachmentModel, setExamAttachmentModel] = useState('');
  const [odaConverterPath, setOdaConverterPath] = useState('');
  const [odaProbing, setOdaProbing] = useState(false);
  const [odaProbeInfo, setOdaProbeInfo] = useState<{ found: boolean; detectedPath: string; downloadUrl: string } | null>(null);
  const [maxConc, setMaxConc] = useState('3');
  const [autoResumeOnBoot, setAutoResumeOnBoot] = useState(true);
  const [tokenPrice, setTokenPrice] = useState('0.025');

  // 推送通知
  const [notifyEnabled, setNotifyEnabled] = useState(false);
  const [notifyProvider, setNotifyProvider] = useState<string>('pushplus');
  const [notifyTarget, setNotifyTarget] = useState('');
  const [notifyPanelUrl, setNotifyPanelUrl] = useState('');
  const [notifyEvents, setNotifyEvents] = useState({
    courseCompleted: true,
    queueDispatched: true,
    subjectiveConfirm: true,
    pausedOrError: true,
    loginExpired: true,
  });

  const hydrateFrom = useCallback((c: SafeConfigView) => {
    setCfg(c);
    setMode(c.mode === 'v3' ? 'v3' : 'full');
    const eff = c.mode === 'v3' ? c.playbackRate : c.fullModePlaybackRate;
    setSpeed(String(eff || 2));
    setAutoSubmit(c.autoSubmit !== false);
    setConfirmSubjective(c.confirmSubjective === true);
    setAutoCompleteDocAudio(c.autoCompleteDocAudio !== false);
    setAutoAdvanceNoVideo(Boolean(c.autoAdvanceNoVideo));
    if (c.server) {
      const ds = c.deepseek || ({} as SafeConfigView['deepseek']);
      const notify = c.server.notify;
      const ev = notify?.events;
      setBaseUrl(ds.baseUrl || '');
      setModel(ds.model || '');
      setEnableThinking(ds.enableThinking !== false);
      setVisionQuiz(ds.visionQuiz || 'auto');
      setQuizAccuracyMode(ds.quizAccuracyMode === 'standard' ? 'standard' : 'high');
      setExamDoubtModels(
        Array.isArray(ds.examDoubtReviewModels)
          ? ds.examDoubtReviewModels.join(', ')
          : 'glm-5.3-flash, minimax-m4',
      );
      setExamDoubtIncludeSubjective(ds.examDoubtIncludeSubjective !== false);
      setExamAutoNext(ds.examAutoNext !== false);
      setExamAutoSubmit(ds.examAutoSubmit !== false);
      setExamSubmitRequireNoError(ds.examSubmitRequireNoError !== false);
      setExamAttachmentModel(ds.examAttachmentModel || '');
      setOdaConverterPath(c.odaConverter?.configuredPath || '');
      if (c.odaConverter) {
        setOdaProbeInfo({
          found: Boolean(c.odaConverter.found),
          detectedPath: c.odaConverter.detectedPath || '',
          downloadUrl: c.odaConverter.downloadUrl || 'https://www.opendesign.com/guestfiles/oda_file_converter',
        });
      } else {
        setOdaProbeInfo(null);
      }
      setMaxConc(String(c.server.maxConcurrentSessions || 3));
      setAutoResumeOnBoot(c.server.autoResumeOnBoot !== false);
      setTokenPrice(String(c.server.tokenPricePerMillionUsd ?? 0.025));
      setNotifyEnabled(Boolean(notify?.enabled));
      setNotifyProvider(notify?.provider || 'pushplus');
      setNotifyPanelUrl(notify?.panelUrl || '');
      setNotifyEvents({
        courseCompleted: ev?.courseCompleted !== false,
        queueDispatched: ev?.queueDispatched !== false,
        subjectiveConfirm: ev?.subjectiveConfirm !== false,
        pausedOrError: ev?.pausedOrError !== false,
        loginExpired: ev?.loginExpired !== false,
      });
    }
  }, []);

  const loadConfig = useCallback(async () => {
    const seq = ++cfgReqSeqRef.current;
    setLoadingCfg(true);
    setLoadError('');
    try {
      const fresh = await api.getConfig();
      if (seq === cfgReqSeqRef.current) {
        hydrateFrom(fresh);
      }
    } catch (err) {
      if (seq === cfgReqSeqRef.current) {
        setLoadError(err instanceof Error ? err.message : '读取配置失败，请重试');
      }
    } finally {
      if (seq === cfgReqSeqRef.current) {
        setLoadingCfg(false);
      }
    }
  }, [api, hydrateFrom]);

  // 每次进入设置页或切换环境/代管账号时主动拉取最新服务端配置，并清空未提交的敏感输入
  useEffect(() => {
    setCfg(null);
    setLoadError('');
    setApiKey('');
    setNotifyTarget('');
    setOdaConverterPath('');
    setOdaProbeInfo(null);
    loadConfig();
    return () => {
      cfgReqSeqRef.current++;
    };
  }, [loadConfig]);

  // 当首次拉取因引擎重启或网络抖动失败后，仅在连接/引擎状态从不可用恢复为可用的上升沿自动重试一次，绝不死循环请求
  const canAutoRecover = activeProfile.kind === 'local'
    ? engineStatus.state === 'ready'
    : sseStatus === 'connected';
  useEffect(() => {
    const wasReady = prevCanRecoverRef.current;
    prevCanRecoverRef.current = canAutoRecover;
    if (!wasReady && canAutoRecover && !cfg && !loadingCfg && loadError) {
      loadConfig();
    }
  }, [canAutoRecover, cfg, loadingCfg, loadError, loadConfig]);

  const handleSaveBackend = async () => {
    setSaving(true);
    try {
      const rate = Number(speed) || 2;
      const payload: Record<string, unknown> = {
        mode,
        playbackRate: rate,
        fullModePlaybackRate: rate,
        autoSubmit,
        confirmSubjective,
        autoCompleteDocAudio,
        autoAdvanceNoVideo,
      };
      if (isAdmin) {
        const parsedConc = Math.max(1, Math.min(5, Math.round(Number(maxConc) || 3)));
        const rawPrice = tokenPrice.trim();
        const parsedPrice = rawPrice === '' ? 0.025 : Number(rawPrice);
        payload.maxConcurrentSessions = parsedConc;
        payload.autoResumeOnBoot = autoResumeOnBoot;
        payload.tokenPricePerMillionUsd = Number.isFinite(parsedPrice) && parsedPrice >= 0 ? parsedPrice : 0.025;
        payload.deepseek = {
          ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
          baseUrl: baseUrl.trim(),
          model: model.trim(),
          enableThinking,
          visionQuiz,
          quizAccuracyMode,
          examDoubtReviewModels: examDoubtModels.split(/[,\n，]+/).map((s) => s.trim()).filter(Boolean),
          examDoubtIncludeSubjective,
          examAutoNext,
          examAutoSubmit,
          examSubmitRequireNoError,
          examAttachmentModel: examAttachmentModel.trim(),
        };
        payload.odaConverterPath = odaConverterPath.trim();
        payload.notify = {
          enabled: notifyEnabled,
          provider: notifyProvider,
          ...(notifyTarget.trim() ? { target: notifyTarget.trim() } : {}),
          panelUrl: notifyPanelUrl.trim(),
          events: notifyEvents,
        };
      }
      const updated = await api.saveConfig(payload);
      setApiKey('');
      setNotifyTarget('');
      hydrateFrom(updated);
      onNotify('ok', '设置已保存并同步');
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : '保存设置失败');
    } finally {
      setSaving(false);
    }
  };

  const handleTestAi = async () => {
    if (apiKey.trim()) {
      onNotify('info', '提示：将使用当前已保存的 AI 配置进行测试，如需测试新 Key 请先点击右上角保存。');
    }
    setTestingAi(true);
    try {
      const res = await api.testDeepSeek();
      onNotify('ok', `AI 接口连通正常（${res.model || model}，${res.latencyMs ? `${res.latencyMs}ms` : 'OK'}）`);
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : 'AI 测试失败');
    } finally {
      setTestingAi(false);
    }
  };

  const handleTestNotify = async () => {
    setTestingNotify(true);
    try {
      const res = await api.testNotify({
        provider: notifyProvider,
        ...(notifyTarget.trim() ? { target: notifyTarget.trim() } : {}),
        panelUrl: notifyPanelUrl.trim(),
      });
      onNotify('ok', res.message || `测试推送已发送（${res.provider || notifyProvider}）`);
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : '测试推送失败');
    } finally {
      setTestingNotify(false);
    }
  };

  const engineStateLabel: Record<LocalEngineStatus['state'], string> = {
    ready: '运行就绪',
    starting: '启动中',
    stopped: '已停止',
    error: '异常',
  };

  const providerInfo = NOTIFY_PROVIDER_OPTIONS.find((p) => p.value === notifyProvider) || NOTIFY_PROVIDER_OPTIONS[0];

  return (
    <div className="flex flex-col gap-5 pb-6 settings-page max-w-[1140px]">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-[20px] font-semibold m-0 tracking-tight">设置</h1>
          <p className="text-[12.5px] m-0 mt-0.5" style={{ color: 'var(--fl-text-secondary)' }}>
            当前环境：{activeProfile.name}（{activeProfile.kind === 'local' ? '本地隔离引擎' : activeProfile.baseUrl}）
          </p>
        </div>
        {showSave && <button type="button" className="fl-btn fl-btn-primary" onClick={handleSaveBackend} disabled={saving || !cfg}>
          {saving ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}
          保存账号与引擎设置
        </button>}
      </div>

      {!cfg && loadError && (
        <div
          className="fl-card px-4 py-2.5 flex items-center justify-between gap-3 text-[12.5px]"
          style={{ background: 'var(--fl-err-soft)', color: 'var(--fl-err)' }}
        >
          <span className="truncate">加载服务端配置失败：{loadError}</span>
          <button type="button" className="fl-btn fl-btn-sm shrink-0" onClick={loadConfig} disabled={loadingCfg}>
            <RefreshCw size={12} className={loadingCfg ? 'animate-spin' : ''} />
            重新加载
          </button>
        </div>
      )}

      <div className="settings-layout">
        <nav className="flex flex-col gap-1" aria-label="设置分类">
          <input type="search" className="fl-input mb-2" aria-label="搜索设置分类" placeholder="搜索设置" value={search} onChange={event => setSearch(event.target.value)} />
          {matches.map(([label]) => (
            <button type="button" key={label} aria-current={current === label ? 'page' : undefined}
              className={current === label ? 'fl-nav-item active' : 'fl-nav-item'} onClick={() => setSection(label)}>
              {label}
            </button>
          ))}
        </nav>
        <div className="min-w-0">
          {!current && <p className="fl-caption">没有匹配的设置分类</p>}
      <section className="flex flex-col gap-2" hidden={current !== '外观与主题'}>
        <h2 className="text-[13px] font-semibold m-0 px-0.5" style={{ color: 'var(--fl-text-secondary)' }}>
          外观与主题 · 立即生效
        </h2>
        <div className="fl-card divide-y" style={{ borderColor: 'var(--fl-border)' }}>
          <div className="flex items-center justify-between gap-4 px-4 py-3">
            <div>
              <div className="text-[13px] font-medium">应用主题</div>
              <div className="text-[11.5px]" style={{ color: 'var(--fl-text-tertiary)' }}>
                浅色、深色或跟随系统
              </div>
            </div>
            <select
              className="fl-select !w-[150px]"
              aria-label="应用主题"
              value={shellPrefs.theme}
              onChange={(e) => onUpdateShellPrefs({ theme: e.target.value as ShellPrefs['theme'] })}
            >
              <option value="light">浅色（默认）</option>
              <option value="dark">深色</option>
              <option value="system">跟随系统</option>
            </select>
          </div>
          <label className="study-row">强调色
            <select className="fl-select !w-[150px]" value={shellPrefs.accent}
              onChange={e => onUpdateShellPrefs({ accent: e.target.value as ShellPrefs['accent'] })}>
              <option value="blue">冰川蓝</option>
              <option value="indigo">鸢尾紫</option>
              <option value="teal">湖水青</option>
            </select>
          </label>
          <label className="study-row">界面密度
            <select className="fl-select !w-[150px]" value={shellPrefs.density}
              onChange={e => onUpdateShellPrefs({ density: e.target.value as ShellPrefs['density'] })}>
              <option value="compact">紧凑</option>
              <option value="standard">标准</option>
              <option value="spacious">宽松</option>
            </select>
          </label>
          <label className="study-row">内容缩放
            <select className="fl-select !w-[150px]" value={shellPrefs.scale}
              onChange={e => onUpdateShellPrefs({ scale: Number(e.target.value) as ShellPrefs['scale'] })}>
              {[90, 100, 110, 125].map(size => <option key={size} value={size}>{size}%</option>)}
            </select>
          </label>
          <ToggleRow title="毛玻璃效果" checked={shellPrefs.glass} onChange={glass => onUpdateShellPrefs({ glass })} />
          <ToggleRow title="减少动画" checked={shellPrefs.reduceMotion} onChange={reduceMotion => onUpdateShellPrefs({ reduceMotion })} />
        </div>
      </section>

      <section hidden={current !== '常规与通知'} className="flex flex-col gap-2">
        <h2>常规与通知 · 立即生效</h2>
        <div className="fl-card divide-y">

          <div className="flex items-center justify-between gap-4 px-4 py-3" style={{ borderColor: 'var(--fl-border)' }}>
            <div>
              <div className="text-[13px] font-medium">点击关闭按钮时</div>
              <div className="text-[11.5px]" style={{ color: 'var(--fl-text-tertiary)' }}>
                最小化到系统托盘可保持本地挂课与桌面通知持续运行
              </div>
            </div>
            <select
              className="fl-select !w-[170px]"
              value={shellPrefs.closeBehavior}
              onChange={(e) => onUpdateShellPrefs({ closeBehavior: e.target.value as ShellPrefs['closeBehavior'] })}
            >
              <option value="tray">最小化到系统托盘</option>
              <option value="quit">直接退出并关闭引擎</option>
            </select>
          </div>

          <div style={{ borderColor: 'var(--fl-border)' }}>
            <ToggleRow
              title="开机自动启动桌面端"
              desc="登录 Windows 后自动拉起学习通桌面端（openAtLogin）"
              checked={shellPrefs.openAtLogin}
              onChange={(v) => onUpdateShellPrefs({ openAtLogin: v })}
            />
          </div>

          <div style={{ borderColor: 'var(--fl-border)' }}>
            <ToggleRow
              title="启动考试辅助时自动弹出置顶核对副窗"
              desc="在屏幕右侧自动显示窄边栏核对卡（可随时手动开关）"
              checked={shellPrefs.examCompanionAutoOpen}
              onChange={(v) => onUpdateShellPrefs({ examCompanionAutoOpen: v })}
            />
          </div>

          <div style={{ borderColor: 'var(--fl-border)' }}>
            <ToggleRow
              title="启用 Windows 原生桌面通知"
              desc="窗口失焦或最小化到托盘时提示完成、接力、异常暂停、待确认、登录失效与考试新批次"
              checked={shellPrefs.notifyEnabled}
              onChange={(v) => onUpdateShellPrefs({ notifyEnabled: v })}
            />
            {shellPrefs.notifyEnabled && (
              <div className="px-4 pb-3 flex flex-wrap gap-x-5 gap-y-1.5 text-[12px]" style={{ color: 'var(--fl-text-secondary)' }}>
                {(
                  [
                    ['courseCompleted', '课程完成'],
                    ['queueDispatched', '自动接力启动'],
                    ['subjectiveConfirm', '主观题待确认'],
                    ['pausedOrError', '异常暂停 / 退出'],
                    ['loginExpired', '登录态失效'],
                    ['examBatchReady', '考试核对新批次'],
                  ] as const
                ).map(([k, label]) => (
                  <label key={k} className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={shellPrefs.notifyEvents[k]}
                      onChange={(e) =>
                        onUpdateShellPrefs({
                          notifyEvents: { ...shellPrefs.notifyEvents, [k]: e.target.checked },
                        })
                      }
                    />
                    {label}
                  </label>
                ))}
              </div>
            )}
          </div>
        </div>
      </section>

      {/* 二、当前账号学习偏好 */}
      <section className="flex flex-col gap-2" hidden={current !== '学习偏好'}>
        <h2 className="text-[13px] font-semibold m-0 px-0.5" style={{ color: 'var(--fl-text-secondary)' }}>
          当前账号学习与测验偏好（{state?.targetUser?.displayName || '—'} · 保存后立即热同步）
        </h2>
        <div className="fl-card divide-y" style={{ borderColor: 'var(--fl-border)' }}>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 px-4 py-3">
            <div>
              <label className="block text-[12px] mb-1" style={{ color: 'var(--fl-text-secondary)' }}>默认运行模式</label>
              <select className="fl-select" value={mode} onChange={(e) => setMode(e.target.value === 'v3' ? 'v3' : 'full')}>
                <option value="full">完整版（视频 + 文档/音频 + AI 测验）</option>
                <option value="v3">V3 纯视频模式（跳过测验）</option>
              </select>
            </div>
            <div>
              <label className="block text-[12px] mb-1" style={{ color: 'var(--fl-text-secondary)' }}>默认播放倍速</label>
              <select className="fl-select" value={speed} onChange={(e) => setSpeed(e.target.value)}>
                <option value="1">1.0x</option>
                <option value="1.25">1.25x</option>
                <option value="1.5">1.5x</option>
                <option value="2">2.0x（推荐最高稳定倍速）</option>
              </select>
            </div>
          </div>

          <div style={{ borderColor: 'var(--fl-border)' }}>
            <ToggleRow
              title="章节测验自动提交"
              desc="关闭后所有章节测验填完都会暂停并弹出确认卡片"
              checked={autoSubmit}
              onChange={setAutoSubmit}
            />
          </div>
          <div style={{ borderColor: 'var(--fl-border)' }}>
            <ToggleRow
              title="含填空 / 简答题时提交前弹窗人工确认"
              desc="默认关闭：AI 填完后直接自动交卷；需要人工把关时开启"
              checked={confirmSubjective}
              onChange={setConfirmSubjective}
            />
          </div>
          <div style={{ borderColor: 'var(--fl-border)' }}>
            <ToggleRow
              title="自动完成 PPT / PDF 文档与音频任务点"
              desc="仅处理标为 job:true 的任务点，兼容 screen/file 滚屏完成上报"
              checked={autoCompleteDocAudio}
              onChange={setAutoCompleteDocAudio}
            />
          </div>
          <div style={{ borderColor: 'var(--fl-border)' }}>
            <ToggleRow
              title="无视频非测验任务点自动跳节"
              desc="遇到无法自动完成的直播/特殊非视频任务点时直接跳过（空白页签无需开启也会自动跳过）"
              checked={autoAdvanceNoVideo}
              onChange={setAutoAdvanceNoVideo}
            />
          </div>
        </div>
      </section>

      {/* 三、管理员全局 AI 与引擎设置 */}
      {isAdmin && (
        <>
          <section className="flex flex-col gap-2" hidden={current !== 'AI 与引擎'}>
            <div className="flex items-center justify-between px-0.5">
              <h2 className="text-[13px] font-semibold m-0" style={{ color: 'var(--fl-text-secondary)' }}>
                全局 AI 接口与共识策略（OpenAI 兼容）
              </h2>
              <button type="button" className="fl-btn fl-btn-sm" onClick={handleTestAi} disabled={testingAi}>
                {testingAi ? <Loader2 size={12} className="animate-spin" /> : <Sparkles size={12} />}
                测试连通性
              </button>
            </div>
            <div className="fl-card p-4 flex flex-col gap-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[12px] mb-1" style={{ color: 'var(--fl-text-secondary)' }}>
                    API Key {cfg?.deepseek?.hasApiKey ? `（已配置：${cfg.deepseek.maskedApiKey}）` : '（未配置）'}
                  </label>
                  <input
                    type="password"
                    className="fl-input"
                    placeholder="留空保持当前 Key 不变"
                    value={apiKey}
                    onChange={(e) => setApiKey(e.target.value)}
                  />
                </div>
                <div>
                  <label className="block text-[12px] mb-1" style={{ color: 'var(--fl-text-secondary)' }}>模型名称</label>
                  <input
                    className="fl-input"
                    placeholder="填写支持视觉识题的模型名"
                    value={model}
                    onChange={(e) => setModel(e.target.value)}
                  />
                </div>
              </div>
              <div>
                <label className="block text-[12px] mb-1" style={{ color: 'var(--fl-text-secondary)' }}>API Base URL</label>
                <input
                  className="fl-input"
                  placeholder="https://your-api-base/v1"
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                />
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-[12px] mb-1" style={{ color: 'var(--fl-text-secondary)' }}>视觉识题模式</label>
                  <select className="fl-select" value={visionQuiz} onChange={(e) => setVisionQuiz(e.target.value as 'auto' | 'always' | 'off')}>
                    <option value="auto">自动（加密字体/配图启用）</option>
                    <option value="always">始终启用截图转录</option>
                    <option value="off">关闭（仅纯文本）</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[12px] mb-1" style={{ color: 'var(--fl-text-secondary)' }}>测验准确率策略</label>
                  <select className="fl-select" value={quizAccuracyMode} onChange={(e) => setQuizAccuracyMode(e.target.value === 'standard' ? 'standard' : 'high')}>
                    <option value="high">高精准（3 路投票 + 平票仲裁）</option>
                    <option value="standard">标准（单路，省 Token）</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[12px] mb-1" style={{ color: 'var(--fl-text-secondary)' }}>Token 单价（USD / 百万）</label>
                  <input className="fl-input" type="number" step="0.001" min="0" value={tokenPrice} onChange={(e) => setTokenPrice(e.target.value)} />
                </div>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                <div>
                  <label className="block text-[12px] mb-1" style={{ color: 'var(--fl-text-secondary)' }}>最大并发挂课人数（1–5）</label>
                  <select className="fl-select" value={maxConc} onChange={(e) => setMaxConc(e.target.value)}>
                    <option value="1">1 人</option>
                    <option value="2">2 人</option>
                    <option value="3">3 人（推荐）</option>
                    <option value="4">4 人</option>
                    <option value="5">5 人（上限）</option>
                  </select>
                </div>
                <div className="flex flex-col justify-end gap-2 pb-0.5">
                  <label className="flex items-center gap-2 text-[12.5px] cursor-pointer">
                    <input type="checkbox" checked={enableThinking} onChange={(e) => setEnableThinking(e.target.checked)} />
                    开启模型思考 / 推理模式
                  </label>
                  <label className="flex items-center gap-2 text-[12.5px] cursor-pointer">
                    <input type="checkbox" checked={autoResumeOnBoot} onChange={(e) => setAutoResumeOnBoot(e.target.checked)} />
                    引擎重启后自动续播退出前运行中的课程
                  </label>
                </div>
              </div>
              <div className="pt-2 border-t flex flex-col gap-2.5" style={{ borderColor: 'var(--fl-border)' }}>
                <div>
                  <label className="block text-[12px] mb-1" style={{ color: 'var(--fl-text-secondary)' }}>
                    考试存疑接力复核模型（英文逗号分隔，仅对初选存疑/主观题按顺序逐轮调用）
                  </label>
                  <input
                    className="fl-input"
                    placeholder="glm-5.3-flash, minimax-m4"
                    value={examDoubtModels}
                    onChange={(e) => setExamDoubtModels(e.target.value)}
                  />
                </div>
                <div className="flex flex-wrap gap-x-5 gap-y-2 text-[12.5px]">
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input type="checkbox" checked={examDoubtIncludeSubjective} onChange={(e) => setExamDoubtIncludeSubjective(e.target.checked)} />
                    所有题型含主观题都纳入存疑复核
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input type="checkbox" checked={examAutoNext} onChange={(e) => setExamAutoNext(e.target.checked)} />
                    考试默认自动下一题 / 下一页
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input type="checkbox" checked={examAutoSubmit} onChange={(e) => setExamAutoSubmit(e.target.checked)} />
                    考试复核达标后自动交卷
                  </label>
                  <label className="flex items-center gap-2 cursor-pointer">
                    <input type="checkbox" checked={examSubmitRequireNoError} onChange={(e) => setExamSubmitRequireNoError(e.target.checked)} />
                    交卷前要求无未填异常（error=0）
                  </label>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                  <div>
                    <label className="block text-[12px] mb-1" style={{ color: 'var(--fl-text-secondary)' }}>
                      附件/CAD/代码生成模型（可选，留空自动复用最强已配模型）
                    </label>
                    <input
                      className="fl-input"
                      placeholder="留空自动使用复核首模型（如 glm-5.3-flash）"
                      value={examAttachmentModel}
                      onChange={(e) => setExamAttachmentModel(e.target.value)}
                    />
                  </div>
                  <div>
                    <label className="block text-[12px] mb-1" style={{ color: 'var(--fl-text-secondary)' }}>
                      ODA File Converter 路径（免费 .dxf → .dwg 转换，留空自动探测）
                    </label>
                    <div className="flex items-center gap-1.5">
                      <input
                        className="fl-input"
                        placeholder="留空自动探测 ODAFileConverter.exe"
                        value={odaConverterPath}
                        onChange={(e) => setOdaConverterPath(e.target.value)}
                      />
                      {activeProfile.kind === 'local' && (
                        <button
                          type="button"
                          className="fl-btn fl-btn-sm shrink-0"
                          onClick={async () => {
                            const picked = await window.xxtDesktop.shell.pickLocalFile({
                              title: '选择 ODAFileConverter',
                              filters: [{ name: '可执行程序', extensions: ['exe'] }],
                            });
                            if (!picked.canceled && picked.filePath) {
                              setOdaConverterPath(picked.filePath);
                            }
                          }}
                        >
                          浏览
                        </button>
                      )}
                      <button
                        type="button"
                        className="fl-btn fl-btn-sm shrink-0"
                        disabled={odaProbing}
                        onClick={async () => {
                          setOdaProbing(true);
                          try {
                            const info = await api.getOdaStatus(odaConverterPath.trim());
                            setOdaProbeInfo(info);
                            onNotify(info.found ? 'ok' : 'info', info.found ? `已检测到 ODA：${info.detectedPath}` : '未检测到 ODA File Converter，可点击下方官方免费下载');
                          } catch (err) {
                            onNotify('err', err instanceof Error ? err.message : '探测 ODA 失败');
                          } finally {
                            setOdaProbing(false);
                          }
                        }}
                      >
                        {odaProbing ? <Loader2 size={12} className="animate-spin" /> : '探测'}
                      </button>
                    </div>
                  </div>
                </div>
                <div
                  className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-[8px] text-[11.5px]"
                  style={{
                    background: odaProbeInfo?.found ? 'var(--fl-ok-soft)' : 'var(--fl-card-subtle)',
                    color: odaProbeInfo?.found ? 'var(--fl-ok)' : 'var(--fl-text-secondary)',
                  }}
                >
                  <span className="truncate">
                    {odaProbeInfo?.found
                      ? `ODA 已就绪（CAD 题将自动产出 AutoCAD 2018 .dwg）：${odaProbeInfo.detectedPath}`
                      : '未检测到 ODA File Converter：CAD 题仍可生成标准 .dxf 并预览，安装免费的 ODA 后可自动转为 .dwg'}
                  </span>
                  <button
                    type="button"
                    className="fl-btn fl-btn-sm shrink-0"
                    onClick={() =>
                      window.xxtDesktop.shell.openExternal(
                        odaProbeInfo?.downloadUrl || 'https://www.opendesign.com/guestfiles/oda_file_converter',
                      )
                    }
                  >
                    下载免费 ODA 转换器
                  </button>
                </div>
              </div>
            </div>
          </section>

          <section className="flex flex-col gap-2" hidden={current !== '推送通知'}>
            <div className="flex items-center justify-between px-0.5">
              <h2 className="text-[13px] font-semibold m-0" style={{ color: 'var(--fl-text-secondary)' }}>
                服务端第三方推送通知（7 渠道）
              </h2>
              <button type="button" className="fl-btn fl-btn-sm" onClick={handleTestNotify} disabled={testingNotify}>
                {testingNotify ? <Loader2 size={12} className="animate-spin" /> : <Bell size={12} />}
                发送测试推送
              </button>
            </div>
            <div className="fl-card p-4 flex flex-col gap-3">
              <label className="flex items-center gap-2 text-[13px] font-medium cursor-pointer">
                <input type="checkbox" checked={notifyEnabled} onChange={(e) => setNotifyEnabled(e.target.checked)} />
                启用服务端推送通知
              </label>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[12px] mb-1" style={{ color: 'var(--fl-text-secondary)' }}>推送渠道</label>
                  <select className="fl-select" value={notifyProvider} onChange={(e) => setNotifyProvider(e.target.value)}>
                    {NOTIFY_PROVIDER_OPTIONS.map((o) => (
                      <option key={o.value} value={o.value}>{o.label}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[12px] mb-1" style={{ color: 'var(--fl-text-secondary)' }}>
                    Token / Webhook {cfg?.server?.notify?.hasTarget ? `（已存：${cfg.server.notify.maskedTarget}）` : ''}
                  </label>
                  <input
                    type="password"
                    className="fl-input"
                    placeholder={`留空保持不变；${providerInfo.placeholder}`}
                    value={notifyTarget}
                    onChange={(e) => setNotifyTarget(e.target.value)}
                  />
                </div>
              </div>
              <div>
                <label className="block text-[12px] mb-1" style={{ color: 'var(--fl-text-secondary)' }}>控制台跳转链接（可选）</label>
                <input className="fl-input" placeholder="https://xxt.example.com" value={notifyPanelUrl} onChange={(e) => setNotifyPanelUrl(e.target.value)} />
              </div>
              <div className="flex flex-wrap gap-x-5 gap-y-2 text-[12.5px]">
                {(
                  [
                    ['courseCompleted', '课程全部完成'],
                    ['queueDispatched', '队列接力启动'],
                    ['subjectiveConfirm', '主观题待确认'],
                    ['pausedOrError', '暂停或异常拦截'],
                    ['loginExpired', '登录态失效'],
                  ] as const
                ).map(([k, label]) => (
                  <label key={k} className="flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={notifyEvents[k]}
                      onChange={(e) => setNotifyEvents((prev) => ({ ...prev, [k]: e.target.checked }))}
                    />
                    {label}
                  </label>
                ))}
              </div>
            </div>
          </section>
        </>
      )}

      {/* 四、运行环境管理 */}
      <section className="flex flex-col gap-2" hidden={current !== '运行环境'}>
        <h2 className="text-[13px] font-semibold m-0 px-0.5" style={{ color: 'var(--fl-text-secondary)' }}>
          {activeProfile.kind === 'local' ? '本地隔离引擎' : '当前远程会话'}
        </h2>
        <div className="fl-card p-4 flex flex-wrap items-center justify-between gap-3">
          {activeProfile.kind === 'local' ? (
            <>
              <div className="text-[12.5px] min-w-0">
                <div className="font-medium">
                  状态：{engineStateLabel[engineStatus.state] || engineStatus.state} {engineStatus.port ? `· 127.0.0.1:${engineStatus.port}` : ''} {engineStatus.manifestVersion ? `· rev ${engineStatus.manifestVersion}` : ''}
                </div>
                <div className="text-[11.5px] truncate mt-0.5 selectable" style={{ color: 'var(--fl-text-tertiary)' }}>
                  数据目录：{engineStatus.dataDir}（与 desktop-cli/data 完全隔离）
                </div>
                {cfg && (
                  <div className="text-[11.5px] mt-0.5" style={{ color: 'var(--fl-text-tertiary)' }}>
                    浏览器：{cfg.browserFound ? cfg.browserName : '未检测到 Edge / Chrome'}
                  </div>
                )}
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  className="fl-btn fl-btn-sm"
                  onClick={async () => {
                    const res = await window.xxtDesktop.engine.openDataDir();
                    if (!res.ok && res.error) onNotify('err', res.error);
                  }}
                >
                  <FolderOpen size={13} />
                  打开数据目录
                </button>
                <button
                  type="button"
                  className="fl-btn fl-btn-sm"
                  disabled={restartingEngine}
                  onClick={async () => {
                    setRestartingEngine(true);
                    try {
                      const st = await window.xxtDesktop.engine.restart();
                      onNotify(st.state === 'ready' ? 'ok' : 'err', st.state === 'ready' ? '本地引擎已重启就绪' : (st.error || '重启失败'));
                    } finally {
                      setRestartingEngine(false);
                    }
                  }}
                >
                  <RefreshCw size={13} className={restartingEngine ? 'animate-spin' : ''} />
                  重启本地引擎
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="text-[12.5px]">
                <div className="font-medium">{activeProfile.name}</div>
                <div className="text-[11.5px] mt-0.5" style={{ color: 'var(--fl-text-tertiary)' }}>
                  {activeProfile.baseUrl} · 当前账号 {state?.user?.id || activeProfile.username}
                </div>
              </div>
              <button type="button" className="fl-btn fl-btn-sm fl-btn-danger" onClick={onRemoteLogout}>
                <LogOut size={13} />
                退出此服务器登录
              </button>
            </>
          )}
        </div>
        {version && <p className="fl-caption">学习通桌面端 · v{version}</p>}
      </section>
        </div>
      </div>
    </div>
  );
}
