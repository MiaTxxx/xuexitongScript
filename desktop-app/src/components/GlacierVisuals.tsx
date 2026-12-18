import { useId } from 'react';
import { ArrowRight, Brain, CheckCircle2, Cpu, Send, Sparkles } from 'lucide-react';

export function GlacierBackdrop({ compact = false }: { compact?: boolean }) {
  return (
    <div className="glacier-backdrop" aria-hidden="true">
      <div className="glacier-orb glacier-orb-1" style={compact ? { width: 320, height: 280, top: -90, left: -70 } : undefined} />
      <div className="glacier-orb glacier-orb-2" style={compact ? { width: 300, height: 280, top: -70, right: -80 } : undefined} />
      <div className="glacier-orb glacier-orb-3" style={compact ? { width: 280, height: 260, bottom: -100, right: -40 } : undefined} />
      {!compact && <div className="glacier-orb glacier-orb-4" />}
    </div>
  );
}

const GAUGE_GRADIENTS = {
  sky: { from: '#38bdf8', via: '#2563eb', to: '#6366f1', glow: 'rgba(37, 99, 235, 0.34)' },
  emerald: { from: '#34d399', via: '#10b981', to: '#0ea5e9', glow: 'rgba(16, 185, 129, 0.34)' },
  amber: { from: '#fbbf24', via: '#f59e0b', to: '#f97316', glow: 'rgba(245, 158, 11, 0.34)' },
  rose: { from: '#fb7185', via: '#ef4444', to: '#ec4899', glow: 'rgba(239, 68, 68, 0.34)' },
  violet: { from: '#a78bfa', via: '#6366f1', to: '#38bdf8', glow: 'rgba(99, 102, 241, 0.34)' },
} as const;

export type GaugeTone = keyof typeof GAUGE_GRADIENTS;

interface RadialGaugeProps {
  percent: number;
  size?: number;
  strokeWidth?: number;
  tone?: GaugeTone;
  valueText?: string;
  label?: string;
  sublabel?: string;
}

export function RadialGauge({
  percent,
  size = 76,
  strokeWidth = 7,
  tone = 'sky',
  valueText,
  label,
  sublabel,
}: RadialGaugeProps) {
  const uid = useId().replace(/:/g, '');
  const clamped = Math.max(0, Math.min(100, Number.isFinite(percent) ? percent : 0));
  const r = (size - strokeWidth) / 2;
  const cx = size / 2;
  const cy = size / 2;
  const circumference = 2 * Math.PI * r;
  const offset = circumference * (1 - clamped / 100);
  const g = GAUGE_GRADIENTS[tone];

  return (
    <div className="relative inline-flex items-center justify-center shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90 overflow-visible">
        <defs>
          <linearGradient id={`gg-${uid}`} x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor={g.from} />
            <stop offset="55%" stopColor={g.via} />
            <stop offset="100%" stopColor={g.to} />
          </linearGradient>
        </defs>
        <circle
          cx={cx}
          cy={cy}
          r={r}
          fill="none"
          stroke="var(--fl-neutral-soft)"
          strokeWidth={strokeWidth}
        />
        <circle
          cx={cx}
          cy={cy}
          r={r}
          fill="none"
          stroke={`url(#gg-${uid})`}
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={offset}
          style={{
            transition: 'stroke-dashoffset 450ms cubic-bezier(0.22, 1, 0.36, 1)',
            filter: clamped > 0 ? `drop-shadow(0 0 6px ${g.glow})` : undefined,
          }}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center text-center leading-tight pointer-events-none">
        <span className="font-semibold tabular-nums" style={{ fontSize: size >= 80 ? 16 : 13.5, color: 'var(--fl-text)' }}>
          {valueText ?? `${Math.round(clamped)}%`}
        </span>
        {label && (
          <span className="text-[10px] mt-0.5 truncate max-w-[82%]" style={{ color: 'var(--fl-text-tertiary)' }}>
            {label}
          </span>
        )}
        {sublabel && (
          <span className="text-[9.5px] truncate max-w-[82%]" style={{ color: 'var(--fl-text-tertiary)' }}>
            {sublabel}
          </span>
        )}
      </div>
    </div>
  );
}

const AVATAR_GRADIENTS = [
  'linear-gradient(135deg, #0ea5e9 0%, #4f46e5 100%)',
  'linear-gradient(135deg, #10b981 0%, #0284c7 100%)',
  'linear-gradient(135deg, #8b5cf6 0%, #ec4899 100%)',
  'linear-gradient(135deg, #f59e0b 0%, #ef4444 100%)',
  'linear-gradient(135deg, #06b6d4 0%, #6366f1 100%)',
  'linear-gradient(135deg, #3b82f6 0%, #14b8a6 100%)',
];

export function UserAvatar({
  name,
  seed,
  size = 28,
}: {
  name: string;
  seed?: string;
  size?: number;
}) {
  const key = (seed || name || 'U').trim();
  let hash = 0;
  for (let i = 0; i < key.length; i++) {
    hash = (hash * 31 + key.charCodeAt(i)) >>> 0;
  }
  const bg = AVATAR_GRADIENTS[hash % AVATAR_GRADIENTS.length];
  const initial = (name || seed || 'U').trim().slice(0, 1).toUpperCase();
  return (
    <span
      className="inline-flex items-center justify-center rounded-full font-semibold text-white shrink-0 select-none"
      style={{
        width: size,
        height: size,
        fontSize: Math.max(10.5, Math.round(size * 0.43)),
        background: bg,
        boxShadow: '0 3px 10px -2px rgba(37, 99, 235, 0.3), inset 0 1px 0 rgba(255, 255, 255, 0.35)',
      }}
    >
      {initial}
    </span>
  );
}

interface ExamPipelineStepsProps {
  primaryModel?: string;
  doubtModels?: string[];
  autoSubmit?: boolean;
  autoNext?: boolean;
  sessionState?: string;
  active?: boolean;
  compact?: boolean;
}

export function ExamPipelineSteps({
  primaryModel = 'deepseek-v4.1-flash',
  doubtModels = ['glm-5.3-flash', 'minimax-m4'],
  autoSubmit = true,
  autoNext = true,
  sessionState = 'idle',
  active = false,
  compact = false,
}: ExamPipelineStepsProps) {
  const m1 = doubtModels[0] || 'glm-5.3-flash';
  const m2 = doubtModels[1] || 'minimax-m4';
  const hasEscalation = doubtModels.length > 0;

  // 计算当前亮起阶段（0=初选, 1=二阶复核, 2=三阶终审, 3=交卷收尾）
  let activeStage = -1;
  if (active) {
    if (sessionState === 'exam_submitted') activeStage = 4;
    else if (sessionState === 'exam_submitting') activeStage = 3;
    else if (sessionState === 'exam_assist') activeStage = 1;
    else if (sessionState === 'exam_ready') activeStage = 3;
    else activeStage = 0;
  }

  const steps = [
    {
      title: '1. 全题初选',
      model: primaryModel || 'deepseek-v4.1-flash',
      hint: '3路投票 · 3:0一致直通',
      icon: Sparkles,
      accent: 'linear-gradient(135deg, #0ea5e9, #2563eb)',
      enabled: true,
    },
    {
      title: '2. 存疑首轮复核',
      model: hasEscalation ? m1 : '未启用',
      hint: '仅分歧/平票/主观题',
      icon: Brain,
      accent: 'linear-gradient(135deg, #6366f1, #8b5cf6)',
      enabled: hasEscalation,
    },
    {
      title: '3. 存疑终轮仲裁',
      model: doubtModels.length > 1 ? m2 : (hasEscalation ? '单模型复核' : '未启用'),
      hint: '跨模型汇总改判纠偏',
      icon: Cpu,
      accent: 'linear-gradient(135deg, #06b6d4, #0d9488)',
      enabled: doubtModels.length > 1,
    },
    {
      title: autoSubmit ? '4. 守门自动交卷' : '4. 人工核对交卷',
      model: autoNext ? (autoSubmit ? '自动翻页 · error=0交卷' : '自动翻页 · 手动交卷') : '手动翻页与交卷',
      hint: autoSubmit ? '交卷后自动结束会话' : '零DOM污染 · 绝不覆写',
      icon: activeStage >= 4 ? CheckCircle2 : Send,
      accent: 'linear-gradient(135deg, #10b981, #059669)',
      enabled: true,
    },
  ];

  return (
    <div className={`grid grid-cols-2 lg:grid-cols-4 ${compact ? 'gap-2' : 'gap-2.5'}`}>
      {steps.map((st, idx) => {
        const Icon = st.icon;
        const isCurrent = active && (activeStage === idx || (activeStage === 1 && idx <= 2));
        const isDone = active && activeStage > idx;
        return (
          <div
            key={idx}
            className={`relative rounded-[11px] border ${compact ? 'px-3 py-2' : 'px-3.5 py-2.5'} transition-all`}
            style={{
              background: isCurrent
                ? 'var(--fl-card-strong)'
                : isDone
                  ? 'var(--fl-ok-soft)'
                  : 'var(--fl-card-subtle)',
              borderColor: isCurrent
                ? 'rgba(14, 165, 233, 0.45)'
                : isDone
                  ? 'rgba(16, 185, 129, 0.35)'
                  : 'var(--fl-border)',
              opacity: st.enabled ? 1 : 0.52,
              boxShadow: isCurrent ? '0 8px 20px -8px var(--fl-accent-glow)' : undefined,
            }}
          >
            <div className="flex items-center justify-between gap-1.5">
              <div className="flex items-center gap-1.5 min-w-0">
                <span
                  className="w-[22px] h-[22px] rounded-[7px] flex items-center justify-center text-white shrink-0"
                  style={{ background: st.accent }}
                >
                  <Icon size={12.5} />
                </span>
                <span className="text-[12px] font-semibold truncate">{st.title}</span>
              </div>
              {isCurrent && (
                <span className="fl-pulse-dot is-pulsing" style={{ background: 'var(--fl-accent)' }} />
              )}
              {!isCurrent && idx < steps.length - 1 && (
                <ArrowRight size={12} className="hidden lg:block shrink-0 opacity-40" />
              )}
            </div>
            <div
              className="text-[11.5px] font-mono font-medium truncate mt-1.5"
              style={{ color: st.enabled ? 'var(--fl-accent-text)' : 'var(--fl-text-tertiary)' }}
              title={st.model}
            >
              {st.model}
            </div>
            {!compact && (
              <div className="text-[11px] truncate mt-0.5" style={{ color: 'var(--fl-text-tertiary)' }}>
                {st.hint}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
