export type ProfileKind = 'local' | 'remote';
export type ThemeMode = 'light' | 'dark' | 'system';
export type CloseBehavior = 'tray' | 'quit';
export type NavTab =
  | 'dashboard'
  | 'courses'
  | 'exam'
  | 'overview'
  | 'ledger'
  | 'login'
  | 'settings'
  | 'admin';

export interface ServerProfile {
  id: string;
  name: string;
  kind: ProfileKind;
  baseUrl: string;
  username: string;
  hasSavedPassword: boolean;
  autoLogin: boolean;
  createdAt: string;
}

export interface SaveRemoteProfileInput {
  id?: string;
  name: string;
  baseUrl: string;
  username: string;
  password?: string;
  clearPassword?: boolean;
  autoLogin?: boolean;
}

export interface ShellPrefs {
  theme: ThemeMode;
  density: 'compact' | 'standard' | 'spacious';
  accent: 'blue' | 'indigo' | 'teal';
  scale: 90 | 100 | 110 | 125;
  reduceMotion: boolean;
  glass: boolean;
  closeBehavior: CloseBehavior;
  openAtLogin: boolean;
  notifyEnabled: boolean;
  notifyEvents: {
    courseCompleted: boolean;
    queueDispatched: boolean;
    subjectiveConfirm: boolean;
    pausedOrError: boolean;
    loginExpired: boolean;
    examBatchReady: boolean;
  };
  examCompanionAlwaysOnTop: boolean;
  examCompanionAutoOpen: boolean;
  trayHintShown: boolean;
}

export interface LocalEngineStatus {
  state: 'stopped' | 'starting' | 'ready' | 'error';
  port: number | null;
  pid: number | null;
  manifestVersion: string;
  dataDir: string;
  error: string;
  authenticated: boolean;
}

export type SseConnectionStatus = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'auth_required' | 'error';

export interface UserSummary {
  id: string;
  displayName: string;
  role: 'admin' | 'user';
}

export interface AdminUserOption {
  id: string;
  displayName: string;
  role: 'admin' | 'user';
  active?: boolean;
}

export interface ConcurrencyInfo {
  active: number;
  max: number;
  queued?: number;
  myPending?: number;
}

export interface NotifyConfigView {
  enabled: boolean;
  provider: 'pushplus' | 'serverchan' | 'bark' | 'feishu' | 'dingtalk' | 'wecom' | 'webhook';
  hasTarget: boolean;
  maskedTarget: string;
  panelUrl: string;
  events: {
    courseCompleted: boolean;
    queueDispatched: boolean;
    subjectiveConfirm: boolean;
    pausedOrError: boolean;
    loginExpired: boolean;
  };
}

export interface SafeConfigView {
  appName: string;
  appVersion: string;
  platform: string;
  browserName: string;
  browserFound: boolean;
  odaConverter?: {
    configuredPath: string;
    detectedPath: string;
    found: boolean;
    downloadUrl: string;
  };
  mode: 'full' | 'v3';
  playbackRate: number;
  fullModePlaybackRate: number;
  autoAdvanceNoVideo: boolean;
  autoCompleteDocAudio: boolean;
  autoSubmit: boolean;
  confirmSubjective: boolean;
  lastCourseUrl: string;
  lastCourseName: string;
  concurrency: ConcurrencyInfo;
  deepseek: {
    configured: boolean;
    model: string;
    autoSubmit: boolean;
    confirmSubjective: boolean;
    hasApiKey?: boolean;
    maskedApiKey?: string;
    baseUrl?: string;
    enableThinking?: boolean;
    visionQuiz?: 'auto' | 'always' | 'off';
    quizAccuracyMode?: 'high' | 'standard';
    examDoubtReviewModels?: string[];
    examDoubtIncludeSubjective?: boolean;
    examAutoNext?: boolean;
    examAutoSubmit?: boolean;
    examSubmitRequireNoError?: boolean;
    examAttachmentModel?: string;
  };
  server?: {
    maxConcurrentSessions: number;
    autoResumeOnBoot: boolean;
    tokenPricePerMillionUsd: number;
    notify: NotifyConfigView;
  };
}

export interface VideoTelemetry {
  found: boolean;
  paused: boolean;
  ended: boolean;
  readyState: number;
  currentTime: number;
  duration: number;
  playbackRate: number;
  muted: boolean;
}

export interface SessionTelemetry {
  mode: 'full' | 'v3' | 'exam';
  state: string;
  stepTitle: string;
  chapterIndex: number;
  totalChapters: number;
  unitIndex: number;
  totalUnits: number;
  completedUnits: number;
  coursePercent: number;
  title: string;
  playbackRate: number;
  autoAdvanceNoVideo: boolean;
  autoSubmit: boolean;
  manualPaused: boolean;
  url: string;
  video: VideoTelemetry;
}

export interface SessionEta {
  remainingSec?: number | null;
  finishAtMs?: number | null;
  remainingUnits?: number;
  perUnitSec?: number;
  activeVideoRemSec?: number;
  basis?: 'done' | 'measured' | 'video' | 'rough' | string;
}

export interface CourseProgressInfo {
  tasksCompleted?: number;
  tasksTotal?: number;
  completedUnits?: number;
  unlockedUnits?: number;
  totalUnits?: number;
  percent?: number;
}

export interface PendingConfirmAnswer {
  id: number;
  type: string;
  question: string;
  letters?: string[];
  blanks?: string[];
  text?: string;
}

export interface PendingConfirmInfo {
  requestId: string;
  answers: PendingConfirmAnswer[];
}

export type ExamTier =
  | 'upload_manual'
  | 'upload_pending'
  | 'error'
  | 'arbitrated'
  | 'majority'
  | 'subjective'
  | 'upload_done'
  | 'skipped_draft'
  | 'unanimous';

export interface ExamAttachmentMaterial {
  name: string;
  summary: string;
  supported: boolean;
}

export interface ExamAttachmentInfo {
  status: 'pending' | 'ready' | 'manual' | 'uploaded' | string;
  format?: string;
  fileName?: string;
  filePath?: string;
  auxDxfPath?: string;
  sizeBytes?: number;
  previewDataUrl?: string;
  previewText?: string;
  summary?: string;
  complexity?: string;
  needsManual?: boolean;
  manualReason?: string;
  selfCheckNote?: string;
  odaConverted?: boolean;
  model?: string;
  notes?: string[];
  materials?: ExamAttachmentMaterial[];
  userInstruction?: string;
  uploadedAt?: string;
  companionText?: string;
  canAutoUpload?: boolean;
}

export interface ExamCandidate {
  answer: string;
  votes?: number;
  analysis?: string;
}

export interface ExamReviewItem {
  signature?: string;
  questionNo: number | string;
  type?: string;
  question?: string;
  tier: ExamTier;
  tierLabel?: string;
  voteSummary?: string;
  answer?: string;
  error?: string;
  analysis?: string;
  reviewChain?: string;
  escalated?: boolean;
  overturned?: boolean;
  stillDisputed?: boolean;
  candidates?: ExamCandidate[];
  attachment?: ExamAttachmentInfo;
}

export interface ExamReviewReport {
  examTitle?: string;
  model?: string;
  usedVision?: boolean;
  updatedAt?: string;
  counts?: {
    total?: number;
    needAttention?: number;
    upload_manual?: number;
    upload_pending?: number;
    upload_done?: number;
    uploadUnfinished?: number;
    error?: number;
    arbitrated?: number;
    majority?: number;
    subjective?: number;
    skipped_draft?: number;
    unanimous?: number;
  };
  items: ExamReviewItem[];
}

export interface LogEntry {
  time: string;
  level: 'info' | 'success' | 'warn' | 'error' | string;
  message: string;
}

export interface PublicAppState {
  user: UserSummary;
  targetUser: UserSummary;
  config: SafeConfigView;
  login: {
    checked: boolean;
    loggedIn: boolean;
    userName: string;
    hasLocalCookies: boolean;
    message?: string;
  };
  session: {
    active: boolean;
    starting: boolean;
    mode: 'full' | 'v3' | 'exam';
    courseName: string;
    courseProgress: CourseProgressInfo | null;
    eta: SessionEta | null;
    telemetry: SessionTelemetry | null;
    pendingConfirm: PendingConfirmInfo | null;
    examReport: ExamReviewReport | null;
    crashed: boolean;
    lastCompleted?: { courseName?: string; completedTime?: string } | null;
  };
  queueBrief: {
    enabled: boolean;
    myPending: number;
    allPending: number;
  };
  qr: {
    active: boolean;
    status: string;
    expired: boolean;
    imageRev: number;
  };
  logs: LogEntry[];
  adminUserOptions?: AdminUserOption[];
}

export interface CourseItem {
  name: string;
  teacher?: string;
  url: string;
  courseId?: string;
  clazzId?: string;
}

export interface ChapterItem {
  index: number;
  title: string;
  studyUrl: string;
  unfinishedCount: number;
  locked: boolean;
  completed: boolean;
}

export interface QueueItem {
  id: string;
  userId: string;
  displayName?: string;
  courseName: string;
  courseUrl: string;
  chapterTitle?: string;
  chapterIndex?: number | null;
  estimatedRemainingUnits?: number;
  addedAt: string;
  status: 'pending' | 'failed' | string;
  lastError?: string;
  starting?: boolean;
  estimatedWaitSec?: number | null;
}

export interface QueueHistoryItem {
  type?: string;
  userId?: string;
  courseName?: string;
  message?: string;
  time?: string;
  at?: string;
}

export interface QueueSummary {
  enabled: boolean;
  concurrency?: ConcurrencyInfo;
  items: QueueItem[];
  runningSummary?: Array<{
    userId: string;
    displayName?: string;
    courseName?: string;
    eta?: SessionEta | null;
    coursePercent?: number;
  }>;
  totalEta?: {
    activeCount?: number;
    pendingCount?: number;
    nextSlotFreeSec?: number;
    allActiveDoneSec?: number;
    allActiveFinishAtMs?: number;
    totalAllSec?: number;
    totalAllFinishAtMs?: number;
    hasRoughQueueEstimate?: boolean;
    itemWaitSecs?: Record<string, number | null>;
  };
  history?: QueueHistoryItem[];
}

export interface LedgerRecord {
  at?: string;
  timestamp?: string;
  userId?: string;
  kind?: 'chapter' | 'video' | 'exam' | string;
  courseName?: string;
  chapterTitle?: string;
  model?: string;
  count?: number;
  questionCount?: number;
  score?: number | null;
  gradeText?: string;
  usedVision?: boolean;
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  elapsedMs?: number;
}

export interface LedgerUserSummary {
  userId: string;
  displayName: string;
  chapterQuizzes: number;
  videoQuizzes: number;
  examQuizzes: number;
  scoredCount: number;
  avgScore: number | null;
  perfectCount: number;
  perfectRate: number | null;
  visionCount: number;
  totalTokens: number;
  estimatedCny: number;
}

export interface LedgerView {
  filterUser: string;
  pricePerMillionUsd: number;
  summary: {
    chapterQuizzes: number;
    videoQuizzes: number;
    examQuizzes: number;
    totalQuizzes: number;
    scoredCount: number;
    avgScore: number | null;
    perfectCount: number;
    perfectRate: number | null;
    visionCount: number;
    textOnlyCount: number;
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    estimatedUsd: number;
    estimatedCny: number;
  };
  byUser: LedgerUserSummary[];
  records: LedgerRecord[];
}

export interface OverviewCourse {
  name: string;
  teacher?: string;
  url?: string;
  tasksCompleted?: number;
  tasksTotal?: number;
  completedUnits?: number;
  totalUnits?: number;
  remainingUnits?: number;
  percent?: number;
  examStatus?: string;
  examCondition?: string;
  examDeadline?: string;
  examTitle?: string;
  error?: string;
}

export interface OverviewUserEntry {
  userId: string;
  displayName: string;
  hasChaoxingCookies: boolean;
  scannedAt: string;
  totalCourses: number;
  scannedCount: number;
  courses: OverviewCourse[];
  error: string;
}

export interface OverviewResponse {
  updatedAt: string;
  scanning: {
    busy: boolean;
    scope?: string;
    startedAt?: string;
    progress?: string;
    currentUserId?: string;
    doneUsers?: number;
    totalUsers?: number;
    lastError?: string;
  };
  users: Record<string, OverviewUserEntry>;
}

export interface AdminUserRow {
  id: string;
  displayName: string;
  role: 'admin' | 'user';
  createdAt: string;
  hasChaoxingCookies: boolean;
  sessionActive: boolean;
  courseName: string;
  lastCourseName: string;
  lastCourseUrl: string;
  sessionState: string;
  progressPct: number | null;
  completedUnits: number;
  totalUnits: number;
  coursePercent: number;
  eta: SessionEta | null;
}

export interface SystemHealthInfo {
  platform: string;
  cpuCount: number;
  cpuPercent: number;
  load1: number;
  load5: number;
  load15: number;
  mem: {
    totalMb: number;
    usedMb: number;
    availableMb: number;
    percent: number;
  };
  zram: { totalMb: number; usedMb: number };
  diskSwap: { totalMb: number; usedMb: number };
  disk: { totalGb: number; freeGb: number; usedGb: number; percent: number };
  osUptimeSec: number;
  processUptimeSec: number;
  nodeRssMb: number;
  activeSessions: number;
  timestamp: string;
}

export interface ApiResponse<T = unknown> {
  ok: boolean;
  status: number;
  data?: T;
  error?: string;
}

export interface BinaryResponse {
  ok: boolean;
  status: number;
  dataUrl?: string;
  error?: string;
}

export interface DesktopBridge {
  profile: {
    list: () => Promise<{ profiles: ServerProfile[]; activeProfileId: string; actAs: string }>;
    save: (input: SaveRemoteProfileInput) => Promise<ServerProfile>;
    delete: (id: string) => Promise<{ ok: boolean; activeProfileId: string }>;
    activate: (id: string, actAs?: string) => Promise<{ ok: boolean; activeProfileId: string; actAs: string }>;
    setActAs: (actAs: string) => Promise<{ ok: boolean; actAs: string }>;
    test: (baseUrl: string) => Promise<{ ok: boolean; status: number; info?: Record<string, unknown>; error?: string }>;
  };
  auth: {
    status: (profileId: string) => Promise<{ ok: boolean; authenticated: boolean; user: UserSummary | null; error?: string }>;
    remoteLogin: (profileId: string, username: string, password: string, rememberPassword: boolean) => Promise<{ ok: boolean; user?: UserSummary; error?: string }>;
    remoteLogout: (profileId: string) => Promise<{ ok: boolean }>;
  };
  api: {
    request: <T = unknown>(req: {
      profileId: string;
      method: 'GET' | 'POST' | 'DELETE';
      path: string;
      body?: unknown;
      actAs?: string;
    }) => Promise<ApiResponse<T>>;
    binary: (req: {
      profileId: string;
      path: string;
      actAs?: string;
    }) => Promise<BinaryResponse>;
  };
  sse: {
    subscribe: (profileId: string, actAs?: string, force?: boolean) => Promise<{ ok: boolean }>;
    unsubscribe: () => Promise<{ ok: boolean }>;
    onState: (cb: (payload: { profileId: string; actAs: string; state: PublicAppState }) => void) => () => void;
    onStatus: (cb: (payload: { profileId: string; actAs?: string; status: SseConnectionStatus; detail?: string }) => void) => () => void;
  };
  engine: {
    status: () => Promise<LocalEngineStatus>;
    restart: () => Promise<LocalEngineStatus>;
    openDataDir: () => Promise<{ ok: boolean; error?: string }>;
    onStatus: (cb: (status: LocalEngineStatus) => void) => () => void;
  };
  window: {
    control: (action: 'minimize' | 'maximize' | 'close') => Promise<{ maximized?: boolean }>;
    setMini: (enabled: boolean, opacity?: number) => Promise<boolean>;
    onMiniClosed: (cb: () => void) => () => void;
    isMaximized: () => Promise<boolean>;
    onMaximizedChange: (cb: (maximized: boolean) => void) => () => void;
    openExamCompanion: () => Promise<{ ok: boolean }>;
    closeExamCompanion: () => Promise<{ ok: boolean }>;
    setAlwaysOnTop: (flag: boolean) => Promise<{ alwaysOnTop: boolean }>;
    onNavigate: (cb: (tab: NavTab) => void) => () => void;
    onActiveChanged: (cb: (payload: { activeProfileId: string; actAs: string; reset?: boolean }) => void) => () => void;
  };
  shell: {
    getPrefs: () => Promise<ShellPrefs>;
    setPrefs: (patch: Partial<ShellPrefs>) => Promise<ShellPrefs>;
    onPrefsChanged: (cb: (prefs: ShellPrefs) => void) => () => void;
    savePng: (dataUrl: string, defaultName: string) => Promise<{ ok: boolean; filePath?: string; error?: string }>;
    getMeta: () => Promise<{ version: string; platform: string; electron: string; node: string; isWin11: boolean }>;
    openExternal: (url: string) => Promise<{ ok: boolean }>;
    openLocalPath: (filePath: string, reveal?: boolean) => Promise<{ ok: boolean; error?: string }>;
    readLocalFileBase64: (filePath: string) => Promise<{ ok: boolean; fileName?: string; sizeBytes?: number; contentBase64?: string; error?: string }>;
    pickLocalFile: (opts?: { title?: string; filters?: Array<{ name: string; extensions: string[] }> }) => Promise<{ canceled: boolean; filePath: string }>;
  };
}

declare global {
  interface Window {
    xxtDesktop: DesktopBridge;
  }
}
