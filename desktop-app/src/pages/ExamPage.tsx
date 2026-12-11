import { useState } from 'react';
import {
  CheckCircle2,
  ExternalLink,
  Laptop,
  Loader2,
  Play,
  ShieldAlert,
  ShieldCheck,
  Square,
} from 'lucide-react';
import type { PublicAppState, ShellPrefs } from '../../shared/types';
import { ExamReviewList } from '../components/ExamReviewList';
import type { createApiClient } from '../services/client';
import { formatDateTime, getSessionStateMeta } from '../utils/format';

interface ExamPageProps {
  isLocal: boolean;
  state: PublicAppState | null;
  shellPrefs: ShellPrefs;
  api: ReturnType<typeof createApiClient>;
  onSwitchToLocal: () => Promise<void>;
  onNotify: (tone: 'ok' | 'err' | 'info', text: string) => void;
}

const GUARANTEES = [
  '完整可见浏览器窗口（保留地址栏与标签栏），无 40 秒等待上限，自动追焦新弹出考场标签页',
  '已有草稿保护：进场已勾选或已填写非空内容的题目直接跳过锁定，不覆写、不耗 Token',
  '默认 3 路独立并发投票 + 1:1:1 平票深度仲裁，含图/加密字体自动裁剪视觉识题，独立计入 exam 账单',
  '每批 12 题边算边填，突破 50 题上限；人工翻页仅补答未做新题，单题失败仅标异常跳过',
  '考场页面零 DOM 污染；已处理题目永久锁定绝不覆写人工改动；硬拦截一切自动交卷与翻页',
];

export function ExamPage({ isLocal, state, shellPrefs, api, onSwitchToLocal, onNotify }: ExamPageProps) {
  const [examUrl, setExamUrl] = useState('');
  const [busy, setBusy] = useState(false);

  const examActive = Boolean(state?.session?.active && state?.session?.mode === 'exam');
  const otherActive = Boolean(state?.session?.active && state?.session?.mode !== 'exam');
  const report = state?.session?.examReport || null;
  const stMeta = getSessionStateMeta(state?.session?.telemetry?.state || (examActive ? 'exam_waiting' : 'idle'));

  if (!isLocal) {
    return (
      <div className="flex flex-col gap-4 max-w-[740px]">
        <div>
          <h1 className="text-[20px] font-semibold m-0 tracking-tight">考试辅助模式</h1>
          <p className="text-[12.5px] m-0 mt-0.5" style={{ color: 'var(--fl-text-secondary)' }}>
            本地完整可见浏览器 · 3 路共识补答空白题 · 绝不自动交卷
          </p>
        </div>

        <div className="fl-card p-6 flex items-start gap-4 border-l-4" style={{ borderLeftColor: 'var(--fl-accent)' }}>
          <ShieldAlert size={24} className="shrink-0 mt-0.5" style={{ color: 'var(--fl-accent-text)' }} />
          <div className="flex flex-col gap-2.5">
            <div className="text-[15px] font-semibold">考试辅助仅在「本地引擎」中运行</div>
            <p className="text-[13px] m-0 leading-relaxed" style={{ color: 'var(--fl-text-secondary)' }}>
              当前你连接的是远程服务器（通常为无图形桌面的 Linux 主机），无法弹出可见考场窗口供你核对并手动交卷。为避免把远程与本地的账号 Cookie、API 账单混淆，请先切换回本地引擎再启动考试辅助。
            </p>
            <div className="pt-1">
              <button type="button" className="fl-btn fl-btn-primary" onClick={onSwitchToLocal}>
                <Laptop size={14} />
                一键切换到本地引擎
              </button>
            </div>
          </div>
        </div>

        <div className="fl-card p-4">
          <div className="text-[13px] font-semibold mb-2.5">本地考试辅助核心安全边界</div>
          <ul className="m-0 pl-0 list-none flex flex-col gap-2 text-[12.5px]" style={{ color: 'var(--fl-text-secondary)' }}>
            {GUARANTEES.map((g, i) => (
              <li key={i} className="flex items-start gap-2">
                <CheckCircle2 size={14} className="shrink-0 mt-0.5" style={{ color: 'var(--fl-ok)' }} />
                <span>{g}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>
    );
  }

  const handleStartExam = async () => {
    setBusy(true);
    try {
      await api.startSession({
        mode: 'exam',
        examUrl: examUrl.trim(),
        courseName: '考试辅助',
      });
      onNotify('ok', '本地可见浏览器窗口已启动，请在窗口内进入考场并手动核对交卷');
      if (shellPrefs.examCompanionAutoOpen) {
        await window.xxtDesktop.window.openExamCompanion();
      }
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : '启动考试辅助失败');
    } finally {
      setBusy(false);
    }
  };

  const handleStopExam = async () => {
    setBusy(true);
    try {
      await api.stopSession();
      onNotify('info', '已结束本地考试辅助会话');
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : '停止失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-4 pb-4">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-[20px] font-semibold m-0 tracking-tight">考试辅助模式</h1>
          <p className="text-[12.5px] m-0 mt-0.5" style={{ color: 'var(--fl-text-secondary)' }}>
            在本地打开完整 Edge / Chrome 窗口，推荐配合右侧独立置顶核对副窗使用，核对无误后手动交卷。
          </p>
        </div>
        <button
          type="button"
          className="fl-btn"
          onClick={() => window.xxtDesktop.window.openExamCompanion()}
        >
          <ExternalLink size={14} />
          打开置顶核对副窗
        </button>
      </div>

      {/* 启动控制卡 */}
      <div className="fl-card p-4 flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck size={17} style={{ color: 'var(--fl-accent-text)' }} />
            <span className="font-semibold text-[14px]">本地考场会话控制</span>
            {examActive && <span className="fl-badge fl-badge-info">{stMeta.label}</span>}
          </div>
          {!state?.config?.deepseek?.configured && (
            <span className="fl-badge fl-badge-warn">尚未配置 AI API Key（请先在「设置」填入）</span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <input
            className="fl-input flex-1 min-w-[260px]"
            placeholder="可选：粘贴考试或课程链接；留空默认打开学习通首页自由进场"
            value={examUrl}
            onChange={(e) => setExamUrl(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !examActive && !busy && !otherActive) {
                handleStartExam();
              }
            }}
            disabled={examActive}
          />
          {!examActive ? (
            <button
              type="button"
              className="fl-btn fl-btn-primary"
              disabled={busy || otherActive}
              onClick={handleStartExam}
              title={otherActive ? '请先停止当前正在运行的刷课任务' : ''}
            >
              {busy ? <Loader2 size={14} className="animate-spin" /> : <Play size={14} />}
              启动可见考场窗口
            </button>
          ) : (
            <button type="button" className="fl-btn fl-btn-danger" disabled={busy} onClick={handleStopExam}>
              <Square size={12} fill="currentColor" />
              结束考试辅助
            </button>
          )}
        </div>

        {otherActive && (
          <div className="text-[12px]" style={{ color: 'var(--fl-warn)' }}>
            本地引擎当前正在运行普通刷课任务《{state?.session?.courseName}》，请先在「实时进度」停止后再启动考试辅助。
          </div>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-x-5 gap-y-1.5 pt-2 border-t text-[12px]" style={{ borderColor: 'var(--fl-border)', color: 'var(--fl-text-secondary)' }}>
          {GUARANTEES.map((g, i) => (
            <div key={i} className="flex items-start gap-1.5">
              <CheckCircle2 size={13} className="shrink-0 mt-0.5" style={{ color: 'var(--fl-ok)' }} />
              <span>{g}</span>
            </div>
          ))}
        </div>
      </div>

      {/* 完整风险分级核对区 */}
      <div className="fl-card p-4 flex flex-col gap-2.5">
        <div className="flex items-center justify-between">
          <span className="font-semibold text-[13.5px]">外部风险分级核对面板</span>
          {report?.updatedAt && (
            <span className="text-[11.5px]" style={{ color: 'var(--fl-text-tertiary)' }}>
              最近更新：{formatDateTime(report.updatedAt)}
            </span>
          )}
        </div>
        <ExamReviewList report={report} />
      </div>
    </div>
  );
}
