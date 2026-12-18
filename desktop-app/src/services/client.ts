import type {
  AdminUserRow,
  ChapterItem,
  CourseItem,
  CourseProgressInfo,
  LedgerView,
  OverviewResponse,
  QueueSummary,
  SafeConfigView,
  SystemHealthInfo,
} from '../../shared/types';

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

export function createApiClient(profileId: string, actAs = '') {
  const req = async <T = unknown>(method: 'GET' | 'POST' | 'DELETE', path: string, body?: unknown): Promise<T> => {
    const res = await window.xxtDesktop.api.request<T>({ profileId, method, path, body, actAs });
    if (!res.ok) {
      throw new ApiError(res.error || `请求失败（HTTP ${res.status}）`, res.status);
    }
    return res.data as T;
  };

  const bin = async (path: string): Promise<string> => {
    const res = await window.xxtDesktop.api.binary({ profileId, path, actAs });
    if (!res.ok || !res.dataUrl) {
      throw new Error(res.error || `加载图片失败（HTTP ${res.status}）`);
    }
    return res.dataUrl;
  };

  return {
    checkLoginStatus: () => req<{ loggedIn: boolean; userName?: string; message?: string }>('GET', '/api/login/status'),
    startQr: () => req<{ ok: boolean }>('POST', '/api/login/qr/start'),
    refreshQr: () => req<{ ok: boolean }>('POST', '/api/login/qr/refresh'),
    cancelQr: () => req<{ ok: boolean }>('POST', '/api/login/qr/cancel'),
    fetchQrPng: (rev: number) => bin(`/api/login/qr.png?rev=${rev}&t=${Date.now()}`),
    importCookies: (cookies: unknown[]) => req<{ ok: boolean; count: number }>('POST', '/api/login/cookies', { cookies }),
    logoutChaoxing: () => req<{ ok: boolean }>('POST', '/api/login/logout'),

    fetchCourses: () => req<{ courses: CourseItem[] }>('GET', '/api/courses'),
    fetchChapters: (courseUrl: string, courseName = '') =>
      req<{
        courseUrl: string;
        courseTitle: string;
        directStudyUrl: string;
        chapters: ChapterItem[];
        courseProgress?: CourseProgressInfo | null;
      }>('POST', '/api/chapters', { courseUrl, courseName }),
    fetchExams: (courseUrl: string, courseName = '') =>
      req<{
        courseUrl: string;
        courseTitle: string;
        exams: Array<{
          title: string;
          status: string;
          condition?: string;
          deadline?: string;
          scoreText?: string;
          examUrl?: string;
        }>;
      }>('POST', '/api/exams', { courseUrl, courseName }),

    startSession: (payload: {
      courseUrl?: string;
      studyUrl?: string;
      examUrl?: string;
      examTitle?: string;
      autoEnterExam?: boolean;
      courseName?: string;
      chapterTitle?: string;
      chapterIndex?: number;
      mode?: 'full' | 'v3' | 'exam';
      examAutoNext?: boolean;
      examAutoSubmit?: boolean;
      examSubmitRequireNoError?: boolean;
    }) => req<{ ok: boolean }>('POST', '/api/session/start', payload),
    stopSession: () => req<{ ok: boolean }>('POST', '/api/session/stop'),
    controlSession: (payload: {
      action: 'pause' | 'next' | 'rerun' | 'speed' | 'mode' | 'autoAdvance' | 'confirmQuiz';
      rate?: number;
      mode?: 'full' | 'v3';
      submit?: boolean;
    }) => req<{ ok: boolean }>('POST', '/api/session/control', payload),
    fetchScreenshot: () => bin(`/api/session/screenshot?t=${Date.now()}`),

    getQueue: () => req<QueueSummary>('GET', '/api/queue'),
    addQueue: (payload: {
      userId?: string;
      courseName: string;
      courseUrl: string;
      chapterTitle?: string;
      chapterIndex?: number | null;
      estimatedRemainingUnits?: number;
      autoStartIfFree?: boolean;
    }) => req<{ ok: boolean; queue: QueueSummary; dispatched: Array<{ courseName: string }> }>('POST', '/api/queue/add', payload),
    removeQueue: (id: string) => req<{ ok: boolean; queue: QueueSummary }>('POST', '/api/queue/remove', { id }),
    moveQueue: (id: string, direction: 'up' | 'down' | 'top') =>
      req<{ ok: boolean; queue: QueueSummary }>('POST', '/api/queue/move', { id, direction }),
    toggleQueue: (enabled: boolean) => req<{ ok: boolean; queue: QueueSummary }>('POST', '/api/queue/toggle', { enabled }),
    retryQueue: (id: string) => req<{ ok: boolean; queue: QueueSummary }>('POST', '/api/queue/retry', { id }),
    dispatchQueue: () => req<{ ok: boolean; dispatched: Array<{ id?: string; userId?: string; courseName: string }>; queue: QueueSummary }>('POST', '/api/queue/dispatch'),

    getLedger: (userId = '') =>
      req<LedgerView>('GET', userId ? `/api/ledger?userId=${encodeURIComponent(userId)}` : '/api/ledger'),
    clearLedger: () => req<{ ok: boolean }>('POST', '/api/admin/ledger/clear'),

    getOverview: () => req<OverviewResponse>('GET', '/api/overview'),
    scanOverview: (scope: 'current' | 'all' = 'current', maxCourses = 8) =>
      req<{ ok: boolean }>('POST', '/api/overview/scan', { scope, maxCourses }),

    getConfig: () => req<SafeConfigView>('GET', '/api/config'),
    saveConfig: (payload: Record<string, unknown>) => req<SafeConfigView>('POST', '/api/config', payload),
    testDeepSeek: () => req<{ ok: boolean; model?: string; reply?: string; latencyMs?: number }>('POST', '/api/deepseek/test'),

    getOdaStatus: (path?: string) =>
      req<{ found: boolean; detectedPath: string; configuredPath: string; downloadUrl: string }>(
        'GET',
        path !== undefined ? `/api/exam/oda-status?path=${encodeURIComponent(path)}` : '/api/exam/oda-status',
      ),
    regenerateExamAttachment: (signature: string, instruction = '') =>
      req<{ ok: boolean }>('POST', '/api/exam/attachment/regenerate', { signature, instruction }),
    replaceExamAttachmentFile: (signature: string, payload: string | { filePath?: string; fileName?: string; contentBase64?: string }) =>
      req<{ ok: boolean }>(
        'POST',
        '/api/exam/attachment/replace-file',
        typeof payload === 'string' ? { signature, filePath: payload } : { signature, ...payload },
      ),
    uploadExamAttachment: (signature: string) =>
      req<{ ok: boolean; fileName?: string; method?: string }>('POST', '/api/exam/attachment/upload', { signature }),
    markExamAttachmentUploaded: (signature: string) =>
      req<{ ok: boolean }>('POST', '/api/exam/attachment/mark-uploaded', { signature }),
    resumeExamAutoSubmit: () =>
      req<{ ok: boolean; submitted?: boolean }>('POST', '/api/exam/resume-submit'),

    getAdminUsers: () => req<{ users: AdminUserRow[]; queue: QueueSummary }>('GET', '/api/admin/users'),
    createAdminUser: (payload: { id: string; displayName?: string; password?: string }) =>
      req<{ ok: boolean; user?: { id: string; displayName: string }; generatedPassword?: string; password?: string }>('POST', '/api/admin/users', payload),
    resetAdminUserPassword: (id: string, password?: string) =>
      req<{ ok: boolean; password?: string; generatedPassword?: string }>('POST', '/api/admin/users/reset-password', { id, password }),
    stopAdminUser: (id: string) => req<{ ok: boolean }>('POST', '/api/admin/users/stop', { id }),
    deleteAdminUser: (id: string) => req<{ ok: boolean }>('DELETE', '/api/admin/users', { id }),
    getSystemHealth: () => req<SystemHealthInfo>('GET', '/api/admin/system'),
    recycleAllBrowsers: () => req<{ ok: boolean; recycled?: string[]; skipped?: string[]; message?: string }>('POST', '/api/admin/recycle-all'),
    testNotify: (payload?: { provider?: string; target?: string; panelUrl?: string }) =>
      req<{ ok: boolean; provider?: string; message?: string }>('POST', '/api/admin/notify/test', payload || {}),
  };
}
