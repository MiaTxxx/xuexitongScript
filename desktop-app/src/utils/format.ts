import type { QueueSummary, SessionEta } from '../../shared/types';

export function cleanIpcError(err: unknown, fallback = '操作失败'): string {
  const raw = err instanceof Error ? err.message : String(err || '');
  const cleaned = raw.replace(/^Error invoking remote method '[^']+':\s*(Error:\s*)?/i, '').trim();
  return cleaned || fallback;
}

export function formatDuration(seconds?: number | null): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) {
    return '--:--';
  }
  const s = Math.floor(seconds);
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(sec)}` : `${pad(m)}:${pad(sec)}`;
}

export function formatHumanSeconds(seconds?: number | null): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds <= 0) {
    return '计算中';
  }
  const totalMin = Math.max(1, Math.round(seconds / 60));
  const d = Math.floor(totalMin / 1440);
  const h = Math.floor((totalMin % 1440) / 60);
  const m = totalMin % 60;
  if (d > 0) return `约 ${d} 天 ${h} 小时 ${m} 分`;
  if (h > 0) return `约 ${h} 小时 ${m} 分`;
  return `约 ${m} 分钟`;
}

export function formatEtaClock(ms?: number | null): string {
  if (!ms || !Number.isFinite(ms)) return '';
  const now = new Date();
  const dt = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diffDays = Math.round((dayStart(dt) - dayStart(now)) / 86400000);
  const prefix = diffDays === 0 ? '' : diffDays === 1 ? '明天 ' : diffDays === 2 ? '后天 ' : `${dt.getMonth() + 1}/${dt.getDate()} `;
  return `${prefix}${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
}

export function formatEtaText(eta?: SessionEta | null): string {
  if (!eta) return '';
  if (eta.basis === 'done' || (typeof eta.remainingSec === 'number' && eta.remainingSec <= 0)) {
    return '预计即将完成';
  }
  if (typeof eta.remainingSec === 'number' && eta.remainingSec > 0) {
    const basisMap: Record<string, string> = {
      measured: '按实测估算',
      video: '按视频估算',
      rough: '粗略估算',
    };
    const clock = formatEtaClock(eta.finishAtMs);
    const basis = eta.basis ? basisMap[eta.basis] || '' : '';
    const extra = [clock ? `预计 ${clock} 完成` : '', basis].filter(Boolean).join(' · ');
    return `还需 ${formatHumanSeconds(eta.remainingSec)}${extra ? `（${extra}）` : ''}`;
  }
  return '';
}

export function formatQueueTotalEta(totalEta?: QueueSummary['totalEta']): string {
  if (!totalEta) return '';
  const parts: string[] = [];
  if ((totalEta.activeCount || 0) > 0) {
    parts.push(`${totalEta.activeCount} 个运行中`);
    if ((totalEta.nextSlotFreeSec || 0) > 0) {
      parts.push(`最快 ${formatHumanSeconds(totalEta.nextSlotFreeSec)} 空出槽位`);
    } else {
      parts.push('当前有空闲槽位');
    }
  }
  if ((totalEta.pendingCount || 0) > 0 && (totalEta.totalAllSec || 0) > 0) {
    const clock = formatEtaClock(totalEta.totalAllFinishAtMs);
    parts.push(`含排队预计共 ${formatHumanSeconds(totalEta.totalAllSec)}${clock ? `（约 ${clock} 结束）` : ''}`);
  }
  return parts.join(' · ');
}

export function formatNumber(n?: number | null): string {
  return Number(n || 0).toLocaleString('zh-CN');
}

export function formatDateTime(iso?: string): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}

export const SESSION_STATE_META: Record<string, { label: string; tone: 'ok' | 'info' | 'warn' | 'err' | 'neutral' }> = {
  idle: { label: '空闲', tone: 'neutral' },
  loading: { label: '加载中', tone: 'info' },
  playing: { label: '后台播放中', tone: 'ok' },
  reading: { label: '文档 / 音频任务中', tone: 'info' },
  paused: { label: '已暂停', tone: 'warn' },
  switching: { label: '切换步骤中', tone: 'info' },
  quiz_loading: { label: '测验读题中', tone: 'info' },
  quiz_thinking: { label: 'AI 思考作答中', tone: 'info' },
  quiz_submitting: { label: '测验提交中', tone: 'info' },
  waiting_confirm: { label: '等待确认提交', tone: 'warn' },
  exam_waiting: { label: '等待进入考场', tone: 'warn' },
  exam_assist: { label: '初选 + 存疑接力复核中', tone: 'info' },
  exam_ready: { label: '当前屏已完成 · 等待收尾', tone: 'ok' },
  exam_submitting: { label: '复核通过 · 自动交卷中', tone: 'info' },
  exam_submitted: { label: '已完成自动交卷', tone: 'ok' },
  stopped: { label: '已暂停 / 停止', tone: 'err' },
  completed: { label: '课程已全部完成', tone: 'ok' },
  crashed: { label: '浏览器已退出', tone: 'err' },
};

export function getSessionStateMeta(state?: string) {
  return SESSION_STATE_META[state || 'idle'] || { label: state || '未知', tone: 'neutral' as const };
}

export const TIER_ORDER = [
  'upload_manual',
  'upload_pending',
  'error',
  'arbitrated',
  'majority',
  'subjective',
  'upload_done',
  'skipped_draft',
  'unanimous',
] as const;

export const TIER_META: Record<string, { label: string; tone: 'ok' | 'info' | 'warn' | 'err' | 'neutral'; border: string }> = {
  upload_manual: { label: '附件需人工', tone: 'err', border: 'var(--fl-err)' },
  upload_pending: { label: '附件待确认', tone: 'warn', border: 'var(--fl-warn)' },
  error: { label: '异常未填', tone: 'err', border: 'var(--fl-err)' },
  arbitrated: { label: '平票仲裁', tone: 'err', border: 'var(--fl-err)' },
  majority: { label: '2:1 多数决', tone: 'warn', border: 'var(--fl-warn)' },
  subjective: { label: '主观题', tone: 'info', border: 'var(--fl-info)' },
  upload_done: { label: '附件已上传', tone: 'ok', border: 'var(--fl-ok)' },
  skipped_draft: { label: '草稿跳过', tone: 'neutral', border: 'var(--fl-border-strong)' },
  unanimous: { label: '3:0 全一致', tone: 'ok', border: 'var(--fl-ok)' },
};

export const NOTIFY_PROVIDER_OPTIONS = [
  { value: 'pushplus', label: 'PushPlus 推送加', placeholder: '输入 PushPlus Token' },
  { value: 'serverchan', label: 'Server 酱（Turbo）', placeholder: '输入 SendKey 或完整 .send 地址' },
  { value: 'bark', label: 'Bark（iOS）', placeholder: '输入 Device Key 或自建 Bark URL' },
  { value: 'feishu', label: '飞书群机器人', placeholder: '输入飞书 Webhook URL' },
  { value: 'dingtalk', label: '钉钉群机器人', placeholder: '输入钉钉 Webhook URL' },
  { value: 'wecom', label: '企业微信群机器人', placeholder: '输入企业微信 Webhook URL' },
  { value: 'webhook', label: '通用 Webhook（JSON POST）', placeholder: '输入接收 POST 的 HTTP(S) URL' },
] as const;

export function formatUptime(sec?: number): string {
  if (!sec || sec < 0) return '—';
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  if (d > 0) return `${d}天 ${h}小时`;
  if (h > 0) return `${h}小时 ${m}分`;
  return `${m}分钟`;
}
