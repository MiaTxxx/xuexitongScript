import { useEffect, useRef, useState } from 'react';
import {
  BookOpen,
  CheckCircle2,
  ExternalLink,
  Laptop,
  Loader2,
  Play,
  RefreshCw,
  Server,
  ShieldCheck,
  Square,
} from 'lucide-react';
import type { CourseItem, PublicAppState, ShellPrefs } from '../../shared/types';
import { ExamReviewList } from '../components/ExamReviewList';
import { ExamPipelineSteps } from '../components/GlacierVisuals';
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
  'DeepSeek 初选（3 路投票）→ 仅存疑题（含主观题）依次接力 glm-5.3-flash → minimax-m4 复核定稿',
  '每批 12 题边算边填，支持单题“下一题”与分屏“下一页”自动翻页推进，异常单题独立跳过标记',
  '附件/CAD 图纸题防漏交：双重判定识别上传题，纯程序生成 .docx/.xlsx/.pdf/.png/.zip/.dxf（配合 ODA 自动转 .dwg），先预览确认一键上传再放行交卷',
  '交卷前准确率守门：全部题目复核完毕且无未填 error 异常、无未确认附件题时自动交卷；否则安全暂停提示人工',
];

export function ExamPage({ isLocal, state, shellPrefs, api, onSwitchToLocal, onNotify }: ExamPageProps) {
  const dsCfg = state?.config?.deepseek;
  const [examUrl, setExamUrl] = useState('');
  const [autoNext, setAutoNext] = useState(dsCfg?.examAutoNext !== false);
  const [autoSubmit, setAutoSubmit] = useState(dsCfg?.examAutoSubmit !== false);
  const [requireNoError, setRequireNoError] = useState(dsCfg?.examSubmitRequireNoError !== false);
  const optsTouchedRef = useRef(false);
  const examsReqSeqRef = useRef(0);
  const [busy, setBusy] = useState(false);
  const [courses, setCourses] = useState<CourseItem[]>([]);
  const [loadingCourses, setLoadingCourses] = useState(false);
  const [selectedCourseUrl, setSelectedCourseUrl] = useState('');
  const [examsList, setExamsList] = useState<Array<{ title: string; status: string; condition?: string; deadline?: string; scoreText?: string; examUrl?: string }>>([]);
  const [loadingExams, setLoadingExams] = useState(false);

  useEffect(() => {
    if (!dsCfg || optsTouchedRef.current) return;
    setAutoNext(dsCfg.examAutoNext !== false);
    setAutoSubmit(dsCfg.examAutoSubmit !== false);
    setRequireNoError(dsCfg.examSubmitRequireNoError !== false);
  }, [dsCfg?.examAutoNext, dsCfg?.examAutoSubmit, dsCfg?.examSubmitRequireNoError]);

  const examActive = Boolean(state?.session?.active && state?.session?.mode === 'exam');
  const otherActive = Boolean(state?.session?.active && state?.session?.mode !== 'exam');
  const report = state?.session?.examReport || null;
  const stMeta = getSessionStateMeta(state?.session?.telemetry?.state || (examActive ? 'exam_waiting' : 'idle'));

  const handleLoadCourses = async () => {
    setLoadingCourses(true);
    try {
      const res = await api.fetchCourses();
      const list = res.courses || [];
      setCourses(list);
      if (list.length > 0 && !selectedCourseUrl) {
        setSelectedCourseUrl(list[0].url);
      }
      onNotify('ok', `已拉取 ${list.length} 门课程，请选择课程后读取考试列表`);
    } catch (err) {
      onNotify('err', err instanceof Error ? err.message : '拉取课程失败');
    } finally {
      setLoadingCourses(false);
    }
  };

  const handleLoadExams = async (cUrl: string) => {
    if (!cUrl) return;
    const seq = ++examsReqSeqRef.current;
    setSelectedCourseUrl(cUrl);
    setLoadingExams(true);
    try {
      const cName = courses.find((c) => c.url === cUrl)?.name || '';
      const res = await api.fetchExams(cUrl, cName);
      if (seq !== examsReqSeqRef.current) return;
      setExamsList(res.exams || []);
      onNotify('info', (res.exams || []).length ? `找到 ${(res.exams || []).length} 场考试` : '该课程当前暂无考试');
    } catch (err) {
      if (seq !== examsReqSeqRef.current) return;
      onNotify('err', err instanceof Error ? err.message : '读取考试列表失败');
    } finally {
      if (seq === examsReqSeqRef.current) {
        setLoadingExams(false);
      }
    }
  };

  const handleStartExam = async (override?: { examUrl?: string; courseUrl?: string; examTitle?: string; courseName?: string; autoEnterExam?: boolean }) => {
    const finalExamUrl = override?.examUrl ?? examUrl.trim();
    const finalCourseUrl = override?.courseUrl ?? '';
    if (!isLocal && !finalExamUrl && !finalCourseUrl) {
      onNotify('err', '远程服务器无头考试需要粘贴考试直达链接，或先从下方课程列表选择具体考试');
      return;
    }
    setBusy(true);
    try {
      await api.startSession({
        mode: 'exam',
        examUrl: finalExamUrl,
        courseUrl: finalCourseUrl,
        examTitle: override?.examTitle || '',
        autoEnterExam: override?.autoEnterExam ?? !isLocal,
        courseName: override?.courseName || override?.examTitle || '考试辅助',
        examAutoNext: autoNext,
        examAutoSubmit: autoSubmit,
        examSubmitRequireNoError: requireNoError,
      });
      onNotify(
        'ok',
        !isLocal
          ? '远程服务器无头考试辅助已启动：可直接在下方核对卡片或「实时进度 → 诊断截图」查看进度'
          : (autoSubmit
            ? '本地可见浏览器窗口已启动：将自动初选 + 存疑双模型复核、自动下一题并在达标后自动交卷'
            : '本地可见浏览器窗口已启动，请在窗口内进入考场并手动核对交卷'),
      );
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
      onNotify('info', isLocal ? '已结束本地考试辅助会话' : '已停止远程服务器考试辅助会话');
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
          <h1 className="text-[20px] font-semibold m-0 tracking-tight">
            {isLocal ? '考试辅助模式（本地可见窗口）' : '考试辅助模式（远程服务器无头开考）'}
          </h1>
          <p className="text-[12.5px] m-0 mt-0.5" style={{ color: 'var(--fl-text-secondary)' }}>
            {isLocal
              ? '在本地打开完整 Edge / Chrome 窗口，推荐配合右侧独立置顶核对副窗使用。'
              : '由远程 Linux 服务器无头自动进考场、初选+双模型复核并按配置交卷（若考试要求人脸识别/摄像头请切回本地引擎）。'}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {!isLocal && (
            <button type="button" className="fl-btn" onClick={onSwitchToLocal}>
              <Laptop size={14} />
              切回本地可见窗口
            </button>
          )}
          <button
            type="button"
            className="fl-btn"
            onClick={() => window.xxtDesktop.window.openExamCompanion()}
          >
            <ExternalLink size={14} />
            打开置顶核对副窗
          </button>
        </div>
      </div>

      {/* 启动控制卡 + 三阶 AI 接力可视化流水线 */}
      <div className="fl-hero-card p-4.5 flex flex-col gap-3.5">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span
              className="w-[26px] h-[26px] rounded-[8px] flex items-center justify-center text-white shrink-0"
              style={{ background: 'var(--fl-accent-grad)', boxShadow: '0 4px 12px -2px var(--fl-accent-glow)' }}
            >
              {isLocal ? <ShieldCheck size={15} /> : <Server size={15} />}
            </span>
            <span className="font-semibold text-[14.5px]">
              {isLocal ? '本地考场会话控制' : '远程无头考场会话控制'}
            </span>
            {examActive && (
              <span className="fl-badge fl-badge-info">
                <span className="fl-pulse-dot is-pulsing !w-[6px] !h-[6px]" style={{ background: 'var(--fl-accent)' }} />
                {stMeta.label}
              </span>
            )}
          </div>
          {!state?.config?.deepseek?.configured && (
            <span className="fl-badge fl-badge-warn">尚未配置 AI API Key（请先在「设置」填入）</span>
          )}
        </div>

        <ExamPipelineSteps
          primaryModel={dsCfg?.model}
          doubtModels={dsCfg?.examDoubtReviewModels}
          autoSubmit={autoSubmit}
          autoNext={autoNext}
          sessionState={state?.session?.telemetry?.state || (examActive ? 'exam_waiting' : 'idle')}
          active={examActive}
        />

        <div className="flex flex-wrap items-center gap-2">
          <input
            className="fl-input flex-1 min-w-[260px]"
            placeholder={
              isLocal
                ? '可选：粘贴考试或课程链接；留空默认打开学习通首页自由进场'
                : '粘贴考试直达链接 / 课程链接（也可直接从下方课程考试列表一键开考）'
            }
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
              onClick={() => handleStartExam()}
              title={otherActive ? '请先停止当前正在运行的刷课任务' : ''}
            >
              {busy ? <Loader2 size={14} className="animate-spin" /> : <Play size={14} />}
              {isLocal ? '启动可见考场窗口' : '启动远程无头开考'}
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
            {isLocal ? '本地引擎' : '远程服务器'}当前正在运行普通刷课任务《{state?.session?.courseName}》，请先在「实时进度」停止后再启动考试辅助。
          </div>
        )}

        <div className="flex flex-wrap items-center gap-2 text-[12px]" style={{ color: 'var(--fl-text-secondary)' }}>
          <label
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-[8px] border cursor-pointer transition-colors"
            style={{
              background: autoNext ? 'var(--fl-accent-soft)' : 'var(--fl-card-subtle)',
              borderColor: autoNext ? 'rgba(14, 165, 233, 0.34)' : 'var(--fl-border)',
              color: autoNext ? 'var(--fl-accent-text)' : 'var(--fl-text-secondary)',
            }}
          >
            <input
              type="checkbox"
              checked={autoNext}
              disabled={examActive}
              onChange={(e) => {
                optsTouchedRef.current = true;
                setAutoNext(e.target.checked);
              }}
            />
            <span className="font-medium">自动下一题 / 下一页</span>
          </label>
          <label
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-[8px] border cursor-pointer transition-colors"
            style={{
              background: autoSubmit ? 'var(--fl-accent-soft)' : 'var(--fl-card-subtle)',
              borderColor: autoSubmit ? 'rgba(14, 165, 233, 0.34)' : 'var(--fl-border)',
              color: autoSubmit ? 'var(--fl-accent-text)' : 'var(--fl-text-secondary)',
            }}
          >
            <input
              type="checkbox"
              checked={autoSubmit}
              disabled={examActive}
              onChange={(e) => {
                optsTouchedRef.current = true;
                setAutoSubmit(e.target.checked);
              }}
            />
            <span className="font-medium">复核达标后自动交卷</span>
          </label>
          <label
            className="flex items-center gap-1.5 px-2.5 py-1.5 rounded-[8px] border cursor-pointer transition-colors"
            style={{
              background: requireNoError && autoSubmit ? 'var(--fl-ok-soft)' : 'var(--fl-card-subtle)',
              borderColor: requireNoError && autoSubmit ? 'rgba(16, 185, 129, 0.32)' : 'var(--fl-border)',
              color: requireNoError && autoSubmit ? 'var(--fl-ok)' : 'var(--fl-text-secondary)',
              opacity: autoSubmit ? 1 : 0.55,
            }}
          >
            <input
              type="checkbox"
              checked={requireNoError}
              disabled={examActive || !autoSubmit}
              onChange={(e) => {
                optsTouchedRef.current = true;
                setRequireNoError(e.target.checked);
              }}
            />
            <span className="font-medium">存在未填异常题时拦截交卷</span>
          </label>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-x-5 gap-y-1.5 pt-2 border-t text-[12px]" style={{ borderColor: 'var(--fl-border)', color: 'var(--fl-text-secondary)' }}>
          {GUARANTEES.map((g, i) => (
            <div key={i} className="flex items-start gap-1.5">
              <CheckCircle2 size={13} className="shrink-0 mt-0.5" style={{ color: 'var(--fl-ok)' }} />
              <span>{g}</span>
            </div>
          ))}
        </div>
      </div>

      {/* 从已选课程读取考试列表（一键进考场，远程无头服务器强烈推荐） */}
      <div className="fl-card p-4 flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <div className="flex items-center gap-2">
            <BookOpen size={15} style={{ color: 'var(--fl-accent)' }} />
            <span className="font-semibold text-[13.5px]">从课程直接选择考试一键开考</span>
          </div>
          <div className="flex items-center gap-2">
            <button type="button" className="fl-btn fl-btn-sm" disabled={loadingCourses} onClick={handleLoadCourses}>
              {loadingCourses ? <Loader2 size={12} className="animate-spin" /> : <RefreshCw size={12} />}
              拉取课程列表
            </button>
            {selectedCourseUrl && (
              <button type="button" className="fl-btn fl-btn-primary fl-btn-sm" disabled={loadingExams} onClick={() => handleLoadExams(selectedCourseUrl)}>
                {loadingExams ? <Loader2 size={12} className="animate-spin" /> : null}
                读取该课考试
              </button>
            )}
          </div>
        </div>
        {courses.length > 0 && (
          <select
            className="fl-select"
            value={selectedCourseUrl}
            onChange={(e) => handleLoadExams(e.target.value)}
          >
            {courses.map((c, idx) => (
              <option key={idx} value={c.url}>{c.name}{c.teacher ? `（${c.teacher}）` : ''}</option>
            ))}
          </select>
        )}
        {examsList.length > 0 && (
          <div className="flex flex-col gap-2">
            {examsList.map((ex, idx) => (
              <div
                key={idx}
                className="flex items-center justify-between gap-3 px-3 py-2 rounded-[10px] border"
                style={{ background: 'var(--fl-card-subtle)', borderColor: 'var(--fl-border)' }}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-medium text-[13px] truncate">{ex.title}</span>
                    <span className={`fl-badge ${ex.status === 'ready' ? 'fl-badge-ok' : ex.status === 'locked' ? 'fl-badge-warn' : 'fl-badge-info'}`}>
                      {ex.status === 'ready' ? '可参加' : ex.status === 'completed' ? `已完成${ex.scoreText ? ` ${ex.scoreText}` : ''}` : ex.status === 'locked' ? '未解锁' : ex.status}
                    </span>
                  </div>
                  {(ex.condition || ex.deadline) && (
                    <div className="text-[11.5px] mt-0.5" style={{ color: 'var(--fl-text-tertiary)' }}>
                      {[ex.condition, ex.deadline].filter(Boolean).join(' · ')}
                    </div>
                  )}
                </div>
                <button
                  type="button"
                  className="fl-btn fl-btn-primary fl-btn-sm shrink-0"
                  disabled={busy || examActive || otherActive}
                  title={otherActive ? '请先停止当前正在运行的刷课任务' : ''}
                  onClick={() =>
                    handleStartExam({
                      examUrl: ex.examUrl || '',
                      courseUrl: selectedCourseUrl,
                      examTitle: ex.title,
                      courseName: ex.title,
                      autoEnterExam: true,
                    })
                  }
                >
                  <Play size={12} />
                  一键开考
                </button>
              </div>
            ))}
          </div>
        )}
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
        <ExamReviewList
          report={report}
          isLocal={isLocal}
          examActive={examActive}
          onNotify={onNotify}
          attachmentActions={{
            onUploadToExam: async (sig) => {
              const res = await api.uploadExamAttachment(sig);
              onNotify('ok', `已自动上传附件到考场：${res.fileName || '成功'}`);
            },
            onRegenerate: async (sig, instruction) => {
              await api.regenerateExamAttachment(sig, instruction);
              onNotify('ok', '已重新生成考试附件与预览');
            },
            onReplaceLocalFile: async (sig, payload) => {
              await api.replaceExamAttachmentFile(sig, payload);
              onNotify('ok', '已切换为所选本地文件，可点击「一键自动上传到考场」');
            },
            onMarkUploaded: async (sig) => {
              await api.markExamAttachmentUploaded(sig);
              onNotify('ok', '已标记本题附件已手动上传');
            },
            onResumeSubmit: async () => {
              await api.resumeExamAutoSubmit();
              onNotify('ok', '已放行并触发考试自动交卷');
            },
          }}
        />
      </div>
    </div>
  );
}
