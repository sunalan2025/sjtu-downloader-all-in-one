import { randomUUID } from 'node:crypto'
import { existsSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import path from 'node:path'
import type {
  ActiveTab,
  AiCopilotAppSnapshot,
  AiPendingApproval,
  AiSummaryStyle,
  AiToolPermissionTier,
  AiUserQuestionPrompt,
  CampusActivityChannel,
  CampusActivityDiscoveryResult,
  CanvasAnnouncementItem,
  CanvasCourseGradeSummary,
  CanvasDiscussionItem,
  CanvasInboxConversation,
  CanvasLectureTextSummary,
  CanvasPageItem,
  CanvasQuizItem,
  CopilotPreferencesPatch,
  CopilotRefreshTarget,
  DailyJournalEntry,
  DownloadMode,
  FeedbackModalPrefill,
  FeedbackType,
  JournalMood,
  McpAccessMode,
  PendingJumpTarget,
  ScheduleEvent,
  ScheduleViewMode,
  TodoItem,
  TranscriptSegment
} from '../../shared/types'
import { formatBytes, formatMindmapOutlineMarkdown, formatTimelineMs, sanitizeFsName } from '../../shared/utils'
import { buildJournalExcerpt, isValidDateKey, JOURNAL_MOOD_META, VALID_JOURNAL_MOODS } from '../../shared/planner-utils'

export interface AppToolSchema {
  type: 'function'
  function: {
    name: string
    description: string
    parameters: Record<string, unknown>
  }
}

export interface AppToolDefinition {
  name: string
  description: string
  parameters: Record<string, unknown>
  tier: AiToolPermissionTier
  mcpExposed: boolean
  label: (args: Record<string, unknown>) => string
}

export interface AppToolCourseItem {
  id: string
  title: string
  kind: 'file' | 'video' | 'ppt' | 'assignment'
  url?: string
  size?: number
  updatedAt?: string
  dueAt?: string
  submissionStatus?: string
  videoCourseId?: string | number
  ivsVideoId?: string | number
  canvasCourseId?: string | number
  auditedRefId?: number
  auditedVideoId?: number
  teacher?: string
  classroom?: string
  lectureNum?: number
  moduleItemId?: number
  canvasFileId?: string
  vshareUuid?: string
  iframeUrl?: string
  chapter?: string
  itemType?: string
  isLegacy?: boolean
}

export type AppToolDownloadItemKind = 'file' | 'video' | 'ppt' | 'assignment' | 'summary_docx'

export interface AppToolDownloadItemInput {
  id: string
  title: string
  kind: AppToolDownloadItemKind
  url?: string
  videoCourseId?: string | number
  ivsVideoId?: string | number
  refId?: number
  videoId?: number
  moduleItemId?: number
  canvasFileId?: string
  vshareUuid?: string
  iframeUrl?: string
  chapter?: string
  itemType?: string
  beginTime?: string
  teacher?: string
  classroom?: string
  lectureNum?: number
}

export interface AppToolRuntimeDeps {
  getSnapshot: () => AiCopilotAppSnapshot
  fetchCourseItems?: (opts: {
    platform: 'canvas' | 'audited' | 'cnmooc'
    courseId: string | number
    kind?: 'all' | 'video' | 'file' | 'assignment'
    query?: string
    forceRefresh?: boolean
  }) => Promise<AppToolCourseItem[]>
  fetchLectureContent?: (opts: {
    platform: 'canvas' | 'audited'
    videoCourseId?: string | number
    ivsVideoId?: string | number
    canvasCourseId?: string | number
    auditedRefId?: number
    auditedVideoId?: number
    query?: string
    sections?: Array<'transcript' | 'summary' | 'ppt'>
  }) => Promise<{
    transcriptItems: TranscriptSegment[]
    pptSlides: Array<{ page: number; text: string }>
    officialSummary?: CanvasLectureTextSummary | null
  }>
  fetchScheduleFallback?: () => Promise<ScheduleEvent[]>
  fetchCoursesFallback?: (
    platform: 'canvas' | 'audited' | 'cnmooc'
  ) => Promise<Array<{ id: string | number; name: string; teacher?: string; term?: string }>>
  readCourseDocument?: (opts: {
    source: 'local' | 'canvas'
    relPath?: string
    fileUrl?: string
    fileId?: string
    courseId?: string
    fileName?: string
  }) => Promise<{
    ok: boolean
    text?: string
    fileName?: string
    pageCount?: number
    scannedPdf?: boolean
    error?: string
  }>
  queryHistorySchedule?: (opts: {
    startDate: string
    endDate: string
  }) => Promise<{
    ok: boolean
    events: ScheduleEvent[]
    partial?: boolean
    error?: string
  }>
  getCanvasAnnouncements?: (opts: {
    courseIds: number[]
    startDate?: string
    courseNameById?: Record<number, string>
  }) => Promise<CanvasAnnouncementItem[]>
  getCanvasGrades?: (opts: { courseId?: number }) => Promise<CanvasCourseGradeSummary[]>
  getCanvasInbox?: (opts: {
    scope?: 'inbox' | 'unread' | 'starred' | 'sent' | 'archived'
    limit?: number
  }) => Promise<{ conversations: CanvasInboxConversation[]; unreadCount: number }>
  getCanvasCourseExtras?: (opts: {
    courseId: number
    kind?: 'all' | 'discussions' | 'quizzes' | 'pages' | 'syllabus'
    pageUrl?: string
  }) => Promise<{
    discussions: CanvasDiscussionItem[]
    quizzes: CanvasQuizItem[]
    pages: CanvasPageItem[]
    pageDetail?: CanvasPageItem | null
    syllabusText?: string
  }>
  discoverCampusActivities?: (opts: {
    channel?: CampusActivityChannel
    categoryId?: number
    keyword?: string
    onlyAvailable?: boolean
    page?: number
  }) => Promise<CampusActivityDiscoveryResult>
  queryTodos?: (opts: {
    includeCompleted?: boolean
    source?: 'all' | 'manual' | 'canvas' | 'exam'
    query?: string
  }) => Promise<TodoItem[]>
  queryJournals?: (opts: {
    query?: string
    startDate?: string
    endDate?: string
    mood?: JournalMood
    tag?: string
    limit?: number
  }) => Promise<DailyJournalEntry[]>
  queryResourceLibrary?: (opts: { query?: string }) => Promise<{
    subscriptions: Array<{
      id: string
      courseName: string
      platform: string
      resourceCount: number
      enabled: boolean
      lastCheckedAt?: number
    }>
    matchedResources: Array<{ courseName: string; fileName: string; status: string }>
  }>
  createOrUpdateTodo?: (opts: {
    id?: string
    title: string
    dueAt?: string
    courseName?: string
    completed?: boolean
  }) => Promise<{ ok: boolean; todo?: TodoItem; error?: string }>
  appendDailyJournal?: (opts: {
    dateKey: string
    snippet: string
    mood?: JournalMood
    tags?: string[]
  }) => Promise<{ ok: boolean; entry?: DailyJournalEntry; error?: string }>
  listCloudDriveDir?: (
    dirPath: string,
    opts?: { includeSpace?: boolean }
  ) => Promise<{
    path: string
    entries: Array<{ name: string; type: 'dir' | 'file'; size?: number; updatedAt?: string }>
    space?: { usedBytes: number; capacityBytes: number }
  }>
  getTransferStatus?: () => Promise<{
    active: Array<{ taskId: string; fileName: string; status: string; percent?: number; speedBps?: number }>
    recent: Array<{ taskId: string; fileName: string; courseName?: string; status: string }>
  }>
  getSanitizedLogs?: (limit?: number) => string
  enqueueDownload?: (opts: {
    platform: 'canvas' | 'audited' | 'cnmooc'
    courseId?: string | number
    courseName: string
    term?: string
    saveMode?: 'local' | 'cloud' | 'both'
    localDestDir?: string
    perspective?: 'teacher' | 'ppt' | 'all'
    qualityOption?: 'origin' | 'audio_only'
    includePpt?: boolean
    includeTranscript?: boolean
    conflictStrategy?: 'skip' | 'overwrite'
    items: AppToolDownloadItemInput[]
  }) => Promise<{ ok: boolean; count?: number; taskIds?: string[]; message?: string; error?: string }>
  uploadLocalToCloud?: (opts: {
    relPaths: string[]
    cloudDestDir: string
    conflictStrategy?: 'skip' | 'overwrite'
  }) => Promise<{ ok: boolean; count?: number; message?: string; error?: string }>
  manageJournal?: (opts: {
    action: 'upsert' | 'delete' | 'draft_review'
    dateKey: string
    content?: string
    mood?: JournalMood | null
    tags?: string[]
  }) => Promise<{ ok: boolean; entry?: DailyJournalEntry; draftMarkdown?: string; message?: string; error?: string }>
  removeTodo?: (opts: { id: string }) => Promise<{ ok: boolean; message?: string; error?: string }>
  maintainTransfers?: (opts: {
    action: 'clear_finished' | 'retry_failed'
    taskIds?: string[]
  }) => Promise<{ ok: boolean; count?: number; message?: string; error?: string }>
  controlTransfer?: (opts: {
    action: 'pause' | 'resume' | 'cancel'
    taskId?: string
  }) => Promise<{ ok: boolean; message?: string; error?: string }>
  exportMarkdownNote?: (opts: {
    fileName: string
    content: string
    headless?: boolean
    localDestDir?: string
  }) => Promise<{ ok: boolean; filePath?: string; error?: string }>
  exportLectureTranscript?: (opts: {
    platform: 'canvas' | 'audited'
    courseId: string | number
    courseName: string
    term?: string
    date?: string
    lectures?: Array<{
      title?: string
      videoCourseId?: string | number
      refId?: number
      videoId?: number
      beginTime?: string
      teacher?: string
      classroom?: string
    }>
    localDestDir?: string
    exportSrt: boolean
    exportMarkdown: boolean
    includeOfficialSummary: boolean
  }) => Promise<{
    ok: boolean
    exportedCount?: number
    skippedCount?: number
    failedCount?: number
    files?: string[]
    outDir?: string
    error?: string
  }>
  searchCloudDrive?: (opts: {
    keyword: string
    limit?: number
  }) => Promise<Array<{ name: string; path: string; type: 'dir' | 'file'; size?: number; modificationTime?: string }>>
  listCloudTrash?: (opts: {
    page?: number
  }) => Promise<Array<{ id: string; name: string; path: string; type: 'dir' | 'file'; size?: number; deletedTime?: string }>>
  downloadCloudEntries?: (opts: {
    entries: Array<{ path: string; type: 'dir' | 'file'; name?: string; size?: number }>
    localDestDir?: string
    useSubfolder?: boolean
  }) => Promise<{ ok: boolean; count?: number; message?: string; error?: string }>
  manageCloudDrive?: (opts: {
    action: 'mkdir' | 'rename' | 'move' | 'delete' | 'restore_trash'
    targetPath?: string
    newName?: string
    destDir?: string
    isDir?: boolean
    trashId?: string
  }) => Promise<{ ok: boolean; message?: string; error?: string }>
  listLocalDownloads?: (opts: {
    subDir?: string
    query?: string
    limit?: number
  }) => Promise<{
    ok: boolean
    rootDir: string
    currentDir: string
    exists?: boolean
    entries: Array<{ name: string; relPath: string; type: 'dir' | 'file'; size?: number; mtimeMs?: number }>
    error?: string
  }>
  manageLocalFiles?: (opts: {
    action: 'rename' | 'move' | 'trash'
    relPath: string
    newName?: string
    destRelDir?: string
  }) => Promise<{ ok: boolean; message?: string; error?: string }>
  openLocalPath?: (opts: {
    relPath?: string
    revealInFolder?: boolean
  }) => Promise<{ ok: boolean; resolvedPath?: string; error?: string }>
  openCloudWeb?: (opts: { path?: string }) => Promise<{ ok: boolean; error?: string }>
  fetchJiaowuSchedule?: (opts: {
    xnm?: string
    xqm?: string
  }) => Promise<{
    ok: boolean
    termTitle?: string
    courses?: Array<{
      kcmc: string
      teacher?: string
      location?: string
      weeks?: string
      dayOfWeek?: number
      periodRange?: string
      kch?: string
    }>
    error?: string
  }>
  getCanvasAssignmentDetail?: (opts: {
    courseId: number | string
    assignmentId?: number | string
    query?: string
  }) => Promise<{
    ok: boolean
    assignments: Array<{
      id: number
      name: string
      dueAt?: string
      pointsPossible?: number
      submissionTypes?: string[]
      submitted?: boolean
      score?: number | null
      descriptionText?: string
      htmlUrl?: string
    }>
    error?: string
  }>
  manageResourceSubscription?: (opts: {
    action: 'save' | 'remove' | 'check' | 'fill'
    id?: string
    source?: 'canvas' | 'cnmooc' | 'audited'
    courseId?: string
    courseName?: string
    term?: string
    files?: boolean
    videos?: boolean
    perspective?: 'teacher' | 'ppt' | 'all'
    enabled?: boolean
    autoDownload?: boolean
    intervalMinutes?: number
  }) => Promise<{ ok: boolean; message?: string; count?: number; error?: string }>
  summarizeLectureNote?: (opts: {
    platform: 'canvas' | 'audited'
    courseId: number | string
    courseName: string
    term?: string
    lectureTitle: string
    videoCourseId?: string | number
    ivsVideoId?: string | number
    auditedRefId?: number
    auditedVideoId?: number
    saveToFile?: boolean
    saveMode?: DownloadMode
    style?: AiSummaryStyle
  }) => Promise<{ ok: boolean; filePath?: string; cloudPath?: string; markdown?: string; error?: string }>
  exportScheduleOrJournal?: (opts: {
    target: 'ics' | 'journal'
    format?: 'md' | 'zip'
    startDate?: string
    endDate?: string
    includeCourses?: boolean
    includeActivities?: boolean
    includeAssignments?: boolean
    includePersonalTodos?: boolean
    includeJournalSummary?: boolean
    headless?: boolean
    localDestDir?: string
  }) => Promise<{ ok: boolean; filePath?: string; count?: number; error?: string }>
  syncPlannerToCloud?: () => Promise<{ ok: boolean; message?: string; uploadedFiles?: number; error?: string }>
  checkAppUpdate?: (opts?: { force?: boolean }) => Promise<{
    ok: boolean
    hasUpdate?: boolean
    latestVersion?: string
    currentVersion?: string
    notes?: string
    error?: string
  }>
  updateAppPreferences?: (
    patch: CopilotPreferencesPatch
  ) => Promise<{ ok: boolean; applied: CopilotPreferencesPatch; message?: string; error?: string }>
}

const ALLOWED_NAV_TABS: ReadonlySet<ActiveTab> = new Set([
  'canvas',
  'audited',
  'cnmooc',
  'schedule',
  'cloudpan',
  'transfer',
  'library',
  'settings'
])

const MAX_TOOL_OUTPUT_CHARS = 10_000
const APPROVAL_TIMEOUT_MS = 5 * 60_000

/** 全局安全只读快照（严格脱敏，绝不存 Cookie/密码/Token） */
let latestAppSnapshot: AiCopilotAppSnapshot = {
  activeTab: 'canvas',
  loggedIn: false,
  cloudConnected: false,
  canvasCourses: [],
  auditedCourses: [],
  cnmoocCourses: [],
  scheduleEvents: [],
  recentDownloads: [],
  updatedAt: 0
}

export function updateCopilotAppSnapshot(raw: Partial<AiCopilotAppSnapshot>): AiCopilotAppSnapshot {
  latestAppSnapshot = {
    activeTab: ALLOWED_NAV_TABS.has(raw.activeTab as ActiveTab) ? (raw.activeTab as ActiveTab) : latestAppSnapshot.activeTab,
    loggedIn: Boolean(raw.loggedIn),
    ...(typeof raw.accountName === 'string' && raw.accountName.trim()
      ? { accountName: raw.accountName.trim().slice(0, 40) }
      : {}),
    ...(typeof raw.studentId === 'string' && raw.studentId.trim()
      ? { studentId: raw.studentId.trim().slice(0, 24) }
      : {}),
    cloudConnected: Boolean(raw.cloudConnected),
    ...(typeof raw.cloudSpaceUsedBytes === 'number' && Number.isFinite(raw.cloudSpaceUsedBytes)
      ? { cloudSpaceUsedBytes: Math.max(0, raw.cloudSpaceUsedBytes) }
      : {}),
    ...(typeof raw.cloudSpaceCapacityBytes === 'number' && Number.isFinite(raw.cloudSpaceCapacityBytes)
      ? { cloudSpaceCapacityBytes: Math.max(0, raw.cloudSpaceCapacityBytes) }
      : {}),
    ...(typeof raw.cloudDestRoot === 'string' ? { cloudDestRoot: raw.cloudDestRoot.slice(0, 120) } : {}),
    ...(typeof raw.localDestRoot === 'string' ? { localDestRoot: raw.localDestRoot.slice(0, 260) } : {}),
    ...(raw.downloadMode === 'local' || raw.downloadMode === 'cloud' || raw.downloadMode === 'both'
      ? { downloadMode: raw.downloadMode }
      : latestAppSnapshot.downloadMode
        ? { downloadMode: latestAppSnapshot.downloadMode }
        : {}),
    ...(raw.theme === 'dark' || raw.theme === 'light' || raw.theme === 'system'
      ? { theme: raw.theme }
      : latestAppSnapshot.theme
        ? { theme: latestAppSnapshot.theme }
        : {}),
    ...(typeof raw.concurrency === 'number' && Number.isFinite(raw.concurrency)
      ? { concurrency: Math.max(1, Math.min(8, Math.round(raw.concurrency))) }
      : latestAppSnapshot.concurrency !== undefined
        ? { concurrency: latestAppSnapshot.concurrency }
        : {}),
    ...(typeof raw.maxDownloadSpeedKBps === 'number' && Number.isFinite(raw.maxDownloadSpeedKBps)
      ? { maxDownloadSpeedKBps: Math.max(0, Math.round(raw.maxDownloadSpeedKBps)) }
      : latestAppSnapshot.maxDownloadSpeedKBps !== undefined
        ? { maxDownloadSpeedKBps: latestAppSnapshot.maxDownloadSpeedKBps }
        : {}),
    ...(typeof raw.ddlReminderEnabled === 'boolean'
      ? { ddlReminderEnabled: raw.ddlReminderEnabled }
      : latestAppSnapshot.ddlReminderEnabled !== undefined
        ? { ddlReminderEnabled: latestAppSnapshot.ddlReminderEnabled }
        : {}),
    ...(typeof raw.ddlReminderHoursBefore === 'number' && Number.isFinite(raw.ddlReminderHoursBefore)
      ? { ddlReminderHoursBefore: Math.max(1, Math.min(168, Math.round(raw.ddlReminderHoursBefore))) }
      : latestAppSnapshot.ddlReminderHoursBefore !== undefined
        ? { ddlReminderHoursBefore: latestAppSnapshot.ddlReminderHoursBefore }
        : {}),
    ...(raw.aiProviderPreset === 'qoder' || raw.aiProviderPreset === 'custom'
      ? { aiProviderPreset: raw.aiProviderPreset }
      : latestAppSnapshot.aiProviderPreset
        ? { aiProviderPreset: latestAppSnapshot.aiProviderPreset }
        : {}),
    ...(typeof raw.aiModel === 'string' && raw.aiModel.trim()
      ? { aiModel: raw.aiModel.trim().slice(0, 120) }
      : latestAppSnapshot.aiModel
        ? { aiModel: latestAppSnapshot.aiModel }
        : {}),
    ...(typeof raw.pptSaveImages === 'boolean'
      ? { pptSaveImages: raw.pptSaveImages }
      : latestAppSnapshot.pptSaveImages !== undefined
        ? { pptSaveImages: latestAppSnapshot.pptSaveImages }
        : {}),
    ...(typeof raw.autoDownloadUpdate === 'boolean'
      ? { autoDownloadUpdate: raw.autoDownloadUpdate }
      : latestAppSnapshot.autoDownloadUpdate !== undefined
        ? { autoDownloadUpdate: latestAppSnapshot.autoDownloadUpdate }
        : {}),
    ...(raw.fileConflictStrategy === 'skip' || raw.fileConflictStrategy === 'overwrite'
      ? { fileConflictStrategy: raw.fileConflictStrategy }
      : latestAppSnapshot.fileConflictStrategy
        ? { fileConflictStrategy: latestAppSnapshot.fileConflictStrategy }
        : {}),
    canvasCourses: Array.isArray(raw.canvasCourses) ? raw.canvasCourses.slice(0, 200) : [],
    auditedCourses: Array.isArray(raw.auditedCourses) ? raw.auditedCourses.slice(0, 200) : [],
    cnmoocCourses: Array.isArray(raw.cnmoocCourses) ? raw.cnmoocCourses.slice(0, 200) : [],
    scheduleEvents: Array.isArray(raw.scheduleEvents) ? raw.scheduleEvents.slice(0, 400) : [],
    recentDownloads: Array.isArray(raw.recentDownloads) ? raw.recentDownloads.slice(0, 80) : [],
    ...(Array.isArray(raw.manualTodos) ? { manualTodos: raw.manualTodos.slice(0, 120) } : {}),
    ...(Array.isArray(raw.journalEntries) ? { journalEntries: raw.journalEntries.slice(0, 60) } : {}),
    updatedAt: Date.now()
  }
  return latestAppSnapshot
}

export function getCopilotAppSnapshot(): AiCopilotAppSnapshot {
  return latestAppSnapshot
}

/** 校验用户或 AI 指定的本地保存目录是否安全（必须为绝对路径，硬拦截磁盘根目录、系统高危目录与用户个人文件夹根目录） */
export function validateSafeLocalDownloadDir(rawDir: string): {
  ok: boolean
  resolvedPath?: string
  error?: string
} {
  const trimmed = (rawDir || '').trim()
  if (!trimmed) return { ok: false, error: '保存目录不能为空' }
  if (trimmed.includes('\0')) return { ok: false, error: '保存目录包含非法字符' }
  if (!path.isAbsolute(trimmed)) {
    return { ok: false, error: '自定义保存目录必须是完整绝对路径（例如 D:\\SJTU\\课程名）' }
  }
  if (/^[\\/]{2}[?.][\\/]/.test(trimmed)) {
    return { ok: false, error: '安全拦截：不允许使用系统设备路径前缀（如 \\\\?\\ 或 \\\\.\\）' }
  }
  if (/^[\\/]{2}[^\\/]+[\\/][a-z]\$(?:[\\/]|$)/i.test(trimmed)) {
    return { ok: false, error: '安全拦截：不允许使用磁盘管理共享路径（如 \\\\host\\c$）' }
  }
  const normalized = path.resolve(trimmed)
  const parsed = path.parse(normalized)
  const trimCompare = (p: string): string => p.replace(/[\\/]+$/, '').replace(/\\/g, '/').toLowerCase()
  const lowerSlash = trimCompare(normalized)
  // 禁止直接写入磁盘根目录（如 C:\ 或 /）
  if (lowerSlash === trimCompare(parsed.root)) {
    return { ok: false, error: '为保护磁盘安全，不允许直接保存到磁盘根目录，请指定具体子文件夹' }
  }
  const blockedPatterns = [
    /^\/?(?:[a-z]:)?\/windows(?:\/|$)/i,
    /^\/?(?:[a-z]:)?\/program files(?: \(x86\))?(?:\/|$)/i,
    /^\/?(?:[a-z]:)?\/programdata(?:\/|$)/i,
    /(?:^|\/)(?:progra~\d+|window~\d+|appdat~\d+|system~\d+)(?:\/|$)/i,
    /^\/?(?:[a-z]:)?\/system volume information(?:\/|$)/i,
    /^\/?(?:[a-z]:)?\/\$recycle\.bin(?:\/|$)/i,
    /^\/?(?:[a-z]:)?\/recovery(?:\/|$)/i,
    /^\/?(?:[a-z]:)?\/boot(?:\/|$)/i,
    /^\/?(?:[a-z]:)?\/users\/?$/i,
    /^\/?(?:[a-z]:)?\/users\/[^/]+$/i,
    /^\/?(?:[a-z]:)?\/users\/[^/]+\/(?:desktop|documents|downloads|pictures|videos|music|onedrive|favorites|contacts|links)$/i,
    /^\/home\/?$/i,
    /^\/home\/[^/]+$/i,
    /^\/home\/[^/]+\/(?:desktop|documents|downloads|pictures|videos|music)$/i,
    /\/appdata(?:\/|$)/i,
    /\/\.ssh(?:\/|$)/i,
    /\/\.gnupg(?:\/|$)/i,
    /\/\.aws(?:\/|$)/i,
    /\/\.gemini(?:\/|$)/i,
    /\/\.kube(?:\/|$)/i,
    /\/\.config(?:\/|$)/i,
    /^\/(?:system|library|usr|bin|sbin|etc|var|private|dev|proc|sys|root)(?:\/|$)/i
  ]
  if (blockedPatterns.some(re => re.test(lowerSlash))) {
    return {
      ok: false,
      error: '安全拦截：课程下载目录不可与系统高危目录、凭据目录或桌面/下载根目录重合，请使用专门子文件夹（如 Downloads\\SJTU课程）'
    }
  }
  try {
    const home = homedir()
    if (home) {
      const homeNorm = trimCompare(path.resolve(home))
      if (lowerSlash === homeNorm) {
        return { ok: false, error: '安全拦截：不允许直接将用户主目录作为下载目录' }
      }
      for (const sub of ['desktop', 'documents', 'downloads']) {
        if (lowerSlash === `${homeNorm}/${sub}`) {
          return { ok: false, error: `安全拦截：请在该目录下新建专门子文件夹（例如 ${path.join(home, sub, 'SJTU课程')}）` }
        }
      }
    }
  } catch {
    /* ignore homedir resolution failures in restricted envs */
  }
  return { ok: true, resolvedPath: normalized }
}

/** 校验并解析严格位于课程下载根目录（localRoot）内部的相对路径，防穿越与符号链接逃逸 */
export function resolveInsideLocalRoot(
  localRoot: string,
  relPath: string,
  options?: { allowRoot?: boolean; mustExist?: boolean }
): { ok: boolean; rootDir?: string; targetPath?: string; relPath?: string; error?: string } {
  const rootCheck = validateSafeLocalDownloadDir(localRoot)
  if (!rootCheck.ok || !rootCheck.resolvedPath) {
    return { ok: false, error: rootCheck.error || '当前课程下载目录未通过安全校验' }
  }
  const rootDir = rootCheck.resolvedPath
  const cleanedRel = (relPath || '').trim()
  if (cleanedRel.includes('\0')) {
    return { ok: false, error: '路径包含非法空字符' }
  }
  if (!cleanedRel || cleanedRel === '.' || cleanedRel === '/' || cleanedRel === '\\') {
    if (options?.allowRoot) {
      return { ok: true, rootDir, targetPath: rootDir, relPath: '' }
    }
    return { ok: false, error: '拒绝操作整个课程下载根目录，请指定根目录内的具体文件或子文件夹' }
  }
  if (path.isAbsolute(cleanedRel)) {
    return { ok: false, error: '出于安全边界要求，请传入相对于当前课程下载目录的路径' }
  }
  const candidate = path.resolve(rootDir, cleanedRel)
  const rel = path.relative(rootDir, candidate)
  if (!rel || rel === '.' || rel.startsWith('..') || path.isAbsolute(rel)) {
    if (rel === '' && options?.allowRoot) {
      return { ok: true, rootDir, targetPath: rootDir, relPath: '' }
    }
    return { ok: false, error: '安全拦截：目标路径越界，仅允许操作当前课程下载目录内部的文件' }
  }
  if (existsSync(rootDir)) {
    let realRoot: string
    try {
      realRoot = realpathSync(rootDir)
    } catch {
      return { ok: false, error: '无法解析当前课程下载目录真实路径，请检查目录权限或链接状态' }
    }
    if (existsSync(candidate)) {
      let realCandidate: string
      try {
        realCandidate = realpathSync(candidate)
      } catch {
        return { ok: false, error: '无法解析目标路径（可能为损坏的符号链接或无访问权限），已拒绝操作' }
      }
      const realRel = path.relative(realRoot, realCandidate)
      if (!realRel || realRel === '.' || realRel.startsWith('..') || path.isAbsolute(realRel)) {
        return { ok: false, error: '安全拦截：检测到符号链接指向课程下载目录之外，已拒绝操作' }
      }
    } else if (options?.mustExist) {
      return { ok: false, error: `未找到目标文件或目录：${cleanedRel}` }
    } else {
      // 目标尚不存在时（如 move/rename 新路径），向上查找最近存在的祖先目录并校验其 realpath 未逃逸 rootDir
      let ancestor = path.dirname(candidate)
      while (ancestor && ancestor !== rootDir) {
        if (existsSync(ancestor)) {
          let realAncestor: string
          try {
            realAncestor = realpathSync(ancestor)
          } catch {
            return { ok: false, error: '无法解析目标祖先目录真实路径，已拒绝操作' }
          }
          const ancRel = path.relative(realRoot, realAncestor)
          if (ancRel.startsWith('..') || path.isAbsolute(ancRel)) {
            return { ok: false, error: '安全拦截：检测到目标父目录为指向下载目录之外的符号链接，已拒绝操作' }
          }
          break
        }
        const parent = path.dirname(ancestor)
        if (parent === ancestor) break
        ancestor = parent
      }
    }
  } else if (options?.mustExist) {
    return { ok: false, error: `当前课程下载目录尚不存在：${rootDir}` }
  }
  return {
    ok: true,
    rootDir,
    targetPath: candidate,
    relPath: rel.replace(/\\/g, '/')
  }
}

/** 校验导出路径严格落在基准目录内部，杜绝路径穿越 */
export function resolveSafeNoteOutputPath(baseDir: string, rawFileName: string): { ok: boolean; filePath?: string; error?: string } {
  const trimmedName = (rawFileName || '').trim()
  if (!trimmedName || trimmedName.includes('..') || /[\\/]/.test(trimmedName)) {
    return { ok: false, error: '文件名不能包含路径分隔符或上级目录引用' }
  }
  const safeBase = sanitizeFsName(trimmedName.replace(/\.md$/i, '')) || 'AI笔记'
  const resolvedBase = path.resolve(baseDir)
  const target = path.resolve(resolvedBase, `${safeBase}.md`)
  const rel = path.relative(resolvedBase, target)
  if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) {
    return { ok: false, error: '目标文件路径超出允许的保存目录范围' }
  }
  return { ok: true, filePath: target }
}

/**
 * 统一声明式工具注册表（Single Source of Truth）。
 * L2 禁区（删除文件、清空回收站、读取/导出密码/Cookie/Token/Key、SSH/中转、修改设置、系统命令）永不注册。
 */
export const APP_TOOL_DEFINITIONS: readonly AppToolDefinition[] = [
  // ─── L0 只读查询（应用内自动执行；开启本机 MCP 后暴露给外部客户端） ───
  {
    name: 'get_app_context',
    tier: 'L0_READ',
    mcpExposed: true,
    description: '获取交大课程下载器当前运行概览：登录状态（脱敏）、当前所在页面、已扫描的各平台课程数量、云盘连接状态与存储模式。',
    parameters: { type: 'object', properties: {} },
    label: () => '读取应用当前状态'
  },
  {
    name: 'list_courses',
    tier: 'L0_READ',
    mcpExposed: true,
    description: '列出用户的 Canvas、旁听或好大学在线 (CNMOOC) 课程列表，支持按平台与关键词（课程名/教师/学期）筛选。',
    parameters: {
      type: 'object',
      properties: {
        platform: {
          type: 'string',
          enum: ['all', 'canvas', 'audited', 'cnmooc'],
          description: '筛选平台，默认 all'
        },
        query: { type: 'string', description: '可选：按课程名、教师或学期筛选关键词' }
      }
    },
    label: args => (args.query ? `查询课程「${String(args.query).slice(0, 16)}」` : '查询课程列表')
  },
  {
    name: 'get_course_items',
    tier: 'L0_READ',
    mcpExposed: true,
    description: '查询指定课程下的课件文件、课堂录播/PPT 讲次或作业清单（只读元数据，默认缓存 5 分钟；录播按时间倒序排列）。',
    parameters: {
      type: 'object',
      properties: {
        platform: {
          type: 'string',
          enum: ['canvas', 'audited', 'cnmooc'],
          description: '所属平台'
        },
        course_id: { type: 'string', description: '课程 ID（从 list_courses 获取）' },
        kind: {
          type: 'string',
          enum: ['all', 'video', 'file', 'assignment'],
          description: '可选：按资源类型筛选，默认 all'
        },
        date: {
          type: 'string',
          description: '可选：按日期筛选 YYYY-MM-DD（匹配录播上线时间或作业截止时间）'
        },
        query: { type: 'string', description: '可选：按文件名或讲次标题筛选' },
        force_refresh: {
          type: 'boolean',
          description: '可选：是否绕过 5 分钟缓存强制重新联网拉取，默认 false'
        }
      },
      required: ['platform', 'course_id']
    },
    label: args => {
      if (args.date) return `查询 ${String(args.date).slice(0, 10)} 课程资源`
      if (args.query) return `检索课程资源「${String(args.query).slice(0, 14)}」`
      return '查询课程文件与讲次'
    }
  },
  {
    name: 'check_daily_course_resources',
    tier: 'L0_READ',
    mcpExposed: true,
    description:
      '一站式核查某天（默认今天）全部课程的线上与归档状态：当天课表、对应 Canvas/旁听课程当日录播时段与数量、逐字稿/官方概要/思维导图/PPT 切片可用数量、当日截止作业及提交状态、本地下载目录、交大云盘当前学期目录、传输中心与资源库订阅。优先用本工具一次性回答「今天/某天的课视频和字幕有了吗、下载了没」。',
    parameters: {
      type: 'object',
      properties: {
        date: {
          type: 'string',
          description: '可选：目标日期 YYYY-MM-DD，默认今天'
        },
        force_refresh: {
          type: 'boolean',
          description: '可选：是否绕过 5 分钟课程缓存强制重查最新上线状态，默认 false'
        }
      }
    },
    label: args =>
      args.date ? `一站式核查 ${String(args.date).slice(0, 10)} 课程资源` : '一站式核查今日课程资源'
  },
  {
    name: 'query_schedule',
    tier: 'L0_READ',
    mcpExposed: true,
    description: '查询用户的课表、作业截止时间 (DDL)、考试安排与日历活动，支持按类型、日期区间与关键词筛选。',
    parameters: {
      type: 'object',
      properties: {
        type: {
          type: 'string',
          enum: ['all', 'course', 'assignment_ddl', 'exam', 'activity'],
          description: '日程类型，默认 all'
        },
        start_date: { type: 'string', description: '可选：起始日期 YYYY-MM-DD' },
        end_date: { type: 'string', description: '可选：结束日期 YYYY-MM-DD' },
        query: { type: 'string', description: '可选：课程名、地点、标题关键词' }
      }
    },
    label: args => {
      if (args.type === 'exam') return '查询考试安排'
      if (args.type === 'assignment_ddl') return '查询作业截止时间'
      return args.query ? `查询日程「${String(args.query).slice(0, 14)}」` : '查询课表与日程'
    }
  },
  {
    name: 'search_lecture_content',
    tier: 'L0_READ',
    mcpExposed: true,
    description:
      '按需查询某讲次的语音逐字稿片段、官方概要导图或 PPT 文字要点（只读）。默认仅拉取逐字稿与概要（不拉取耗时较长的 PPT OCR，除非在 sections 中加入 "ppt"）；支持 start_index 与 count 翻页读取完整逐字稿。',
    parameters: {
      type: 'object',
      properties: {
        platform: { type: 'string', enum: ['canvas', 'audited'], description: '讲次所属平台' },
        video_course_id: { type: 'string', description: 'Canvas 讲次 videoCourseId（canvas 平台传入）' },
        ivs_video_id: { type: 'string', description: '可选：Canvas 讲次 ivsVideoId，仅当 sections 包含 ppt 时用于读取幻灯片 OCR 文字' },
        canvas_course_id: { type: 'string', description: '可选：Canvas 课程 ID' },
        audited_ref_id: { type: 'integer', description: '旁听讲次 refId（audited 平台传入）' },
        audited_video_id: { type: 'integer', description: '旁听讲次 videoId（可选）' },
        query: { type: 'string', description: '可选：在逐字稿与 PPT 文字中检索的关键词' },
        sections: {
          type: 'array',
          items: { type: 'string', enum: ['transcript', 'summary', 'ppt'] },
          description: '可选：需要拉取的内容板块，默认 ["transcript", "summary"]；需要 PPT 文字时加 "ppt"'
        },
        start_index: { type: 'integer', description: '可选：逐字稿翻页起始段落序号（从 0 开始，默认 0）' },
        count: { type: 'integer', description: '可选：单次返回的逐字稿段落数（默认 35，上限 120）' }
      },
      required: ['platform']
    },
    label: args => (args.query ? `检索课堂内容「${String(args.query).slice(0, 14)}」` : '查阅课堂讲次内容')
  },
  {
    name: 'read_course_document',
    tier: 'L0_READ',
    mcpExposed: true,
    description:
      '读取本地已下载或 Canvas 线上课件文档（PDF / Word .docx / TXT / Markdown，上限 25MB）的纯文本正文，支持 start_char 与 max_chars 分段翻页阅读，自带 5 分钟缓存。',
    parameters: {
      type: 'object',
      properties: {
        source: { type: 'string', enum: ['local', 'canvas'], description: '文档来源：local 本地课程下载目录，canvas 线上课件' },
        rel_path: { type: 'string', description: 'source=local 时必填：相对于课程下载根目录的文件路径' },
        file_url: { type: 'string', description: 'source=canvas 时可选：Canvas 文件下载直链' },
        file_id: { type: 'string', description: 'source=canvas 时可选：来自 get_course_items 的文件 ID（如 file_12345）' },
        course_id: { type: 'string', description: 'source=canvas 时可选：Canvas 课程 ID' },
        file_name: { type: 'string', description: '可选：含扩展名的文件名（如 第3章.pdf），用于判定文档格式' },
        start_char: { type: 'integer', description: '可选：正文起始字符偏移（默认 0）' },
        max_chars: { type: 'integer', description: '可选：单次返回最大字符数（默认 6000，上限 12000）' }
      },
      required: ['source']
    },
    label: args => `阅读课件文档「${String(args.file_name || args.rel_path || args.file_id || '文档').slice(0, 18)}」`
  },
  {
    name: 'query_history_schedule',
    tier: 'L0_READ',
    mcpExposed: true,
    description:
      '按任意历史或跨学期日期区间实时拉取交大课表、多学期考试安排、已结课 Canvas 作业 DDL 与已报名讲座活动（突破当前学期内存快照限制，复用年日历全量回溯引擎）。',
    parameters: {
      type: 'object',
      properties: {
        start_date: { type: 'string', description: '起始日期 YYYY-MM-DD（必填）' },
        end_date: { type: 'string', description: '结束日期 YYYY-MM-DD（必填）' },
        type: {
          type: 'string',
          enum: ['all', 'course', 'assignment_ddl', 'exam', 'activity'],
          description: '可选：日程类型筛选，默认 all'
        },
        query: { type: 'string', description: '可选：课程名、标题或地点关键词' }
      },
      required: ['start_date', 'end_date']
    },
    label: args => `查询历史日程 ${String(args.start_date || '').slice(0, 10)}~${String(args.end_date || '').slice(0, 10)}`
  },
  {
    name: 'query_todos',
    tier: 'L0_READ',
    mcpExposed: true,
    description: '查询全部待办事项（包含个人待办、Canvas 作业 DDL 与考试安排），支持按来源、完成状态与关键词筛选。',
    parameters: {
      type: 'object',
      properties: {
        source: { type: 'string', enum: ['all', 'manual', 'canvas', 'exam'], description: '待办来源，默认 all' },
        include_completed: { type: 'boolean', description: '是否包含已完成项，默认 true' },
        query: { type: 'string', description: '可选：关键词筛选' }
      }
    },
    label: args => (args.query ? `检索待办「${String(args.query).slice(0, 14)}」` : '查询待办清单')
  },
  {
    name: 'query_journal',
    tier: 'L0_READ',
    mcpExposed: true,
    description: '检索用户的「每日日记与学习感想」，支持按日期区间、心情、标签或关键词回溯，适合写周报、月报与复盘。',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '可选：正文或日期关键词' },
        start_date: { type: 'string', description: '可选：起始日期 YYYY-MM-DD' },
        end_date: { type: 'string', description: '可选：结束日期 YYYY-MM-DD' },
        mood: { type: 'string', enum: ['fulfilled', 'happy', 'calm', 'tired', 'anxious'], description: '可选：按心情筛选' },
        tag: { type: 'string', description: '可选：按标签筛选（不含 #）' },
        limit: { type: 'integer', description: '最多返回篇数，默认 15' }
      }
    },
    label: args => (args.query ? `检索每日日记「${String(args.query).slice(0, 14)}」` : '查阅每日日记')
  },
  {
    name: 'query_resource_library',
    tier: 'L0_READ',
    mcpExposed: true,
    description: '只读查询「资源库」中的已订阅课程、自动追更开关状态以及已归档的离线课件/视频清单。',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '可选：按课程名或文件名筛选' }
      }
    },
    label: args => (args.query ? `检索资源库「${String(args.query).slice(0, 14)}」` : '查阅资源库订阅与存档')
  },
  {
    name: 'list_cloud_drive',
    tier: 'L0_READ',
    mcpExposed: true,
    description: '只读查看交大云盘指定目录的文件列表（60 秒缓存；如需同步查看空间占用请传 include_space=true）。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '云盘目录路径，默认根目录 "/"' },
        include_space: { type: 'boolean', description: '可选：是否附带查询云盘容量与已用空间，默认 false' }
      }
    },
    label: args => `查看云盘目录 ${String(args.path || '/').slice(0, 20)}`
  },
  {
    name: 'get_transfer_status',
    tier: 'L0_READ',
    mcpExposed: true,
    description: '只读查看当前进行中的下载/云盘转存任务进度与最近完成的传输记录。',
    parameters: { type: 'object', properties: {} },
    label: () => '查看传输进度与历史'
  },
  {
    name: 'get_sanitized_logs',
    tier: 'L0_READ',
    mcpExposed: false,
    description: '只读读取应用最近脱敏运行日志与错误摘要（仅应用内用于协助用户排查异常并整理反馈，已自动隐藏密码、Cookie 与令牌）。',
    parameters: {
      type: 'object',
      properties: {
        limit: { type: 'number', description: '可选：最近日志条数（默认 80，最多 200）' }
      }
    },
    label: () => '读取近期脱敏运行日志'
  },

  // ─── L0 页面导航（仅应用内免确认，不暴露给外部 MCP） ───
  {
    name: 'navigate_app',
    tier: 'L0_NAV',
    mcpExposed: false,
    description: '在应用内切换到指定功能页（如 Canvas、旁听、CNMOOC、日程、云盘、传输中心、资源库或设置），可选定位到某门课程或搜索关键词。',
    parameters: {
      type: 'object',
      properties: {
        tab: {
          type: 'string',
          enum: ['canvas', 'audited', 'cnmooc', 'schedule', 'cloudpan', 'transfer', 'library', 'settings'],
          description: '目标页面'
        },
        course_id: { type: 'string', description: '可选：定位到的课程 ID' },
        cloud_path: { type: 'string', description: '可选：云盘目录路径' },
        query: { type: 'string', description: '可选：定位搜索词' },
        settings_nav: { type: 'string', description: '可选：设置子页（general/storage/media/ai/network/account/about）' },
        schedule_view_mode: {
          type: 'string',
          enum: ['week', 'semester', 'todo', 'journal'],
          description: '可选：切换到日程页时指定子视图（如 todo 直达日历与待办，journal 直达每日日记）'
        },
        selected_date: { type: 'string', description: '可选：定位日历或日记的选定日期（YYYY-MM-DD）' }
      },
      required: ['tab']
    },
    label: args => `前往「${String(args.tab || '')}」页面`
  },
  {
    name: 'ask_user_question',
    tier: 'L0_NAV',
    mcpExposed: false,
    description:
      '当用户需求存在多个候选对象（如多门同名课程、多种文件范围、多个保存位置或总结侧重点）需要明确选择时，弹出交互式选项卡片向用户提问，等待用户点选或输入补充答案后再继续执行。',
    parameters: {
      type: 'object',
      properties: {
        question: { type: 'string', description: '清晰简短的中文问题' },
        options: {
          type: 'array',
          description: '2~5 个简明选项（推荐项放第一个，不要带编号，也不要自己加“其他”）',
          items: { type: 'string' }
        },
        allow_custom: {
          type: 'boolean',
          description: '是否允许用户输入自定义答案，默认 true'
        }
      },
      required: ['question', 'options']
    },
    label: () => '等待你选择偏好'
  },
  {
    name: 'open_feedback_form',
    tier: 'L0_NAV',
    mcpExposed: false,
    description: '当用户描述应用问题、报错异常或提出改进建议时，自动归类并预填「提交反馈与建议」窗口（反馈类型、问题描述与复现步骤），方便用户核对日志后手动提交。',
    parameters: {
      type: 'object',
      properties: {
        type: {
          type: 'string',
          enum: ['bug', 'feature', 'auth', 'ai', 'other'],
          description: '反馈类型：bug=问题反馈，feature=功能建议，auth=登录与账号异常，ai=AI助手与模型问题，other=其他意见'
        },
        description: {
          type: 'string',
          description: '清晰、结构化的问题描述或功能建议正文（可附带从脱敏日志中提取的关键报错线索）'
        },
        steps: {
          type: 'string',
          description: '可选：按步骤整理的操作路径与复现步骤（如 1. 打开… → 2. 点击…）'
        }
      },
      required: ['type', 'description']
    },
    label: () => '整理并打开反馈表单'
  },

  // ─── L1 状态变更（仅应用内可见，必须通过审批闸门经用户手动点「确认执行」才可执行；MCP 硬禁止） ───
  {
    name: 'queue_download',
    tier: 'L1_CONFIRM',
    mcpExposed: false,
    description:
      '将指定课程的全部支持资源加入下载或云盘转存队列：Canvas 课件、课堂视频、单元视频、PPT 课件 PDF、作业归档、官方概要 Word (.docx)、旁听视频/PPT 及好大学在线课程。支持指定保存模式（local/cloud/both）、安全本地目录、视角偏好（teacher/ppt/all）、清晰度/纯音频（origin/audio_only）、附带 PPT 与字幕及重名策略。',
    parameters: {
      type: 'object',
      properties: {
        platform: { type: 'string', enum: ['canvas', 'audited', 'cnmooc'], description: '课程所属平台' },
        course_id: { type: 'string', description: '课程 ID（Canvas 课程 ID / 旁听 resourceId / CNMOOC courseId）' },
        course_name: { type: 'string', description: '课程名称' },
        term: { type: 'string', description: '可选：学期名称（如 2026-2027 Fall）' },
        save_mode: {
          type: 'string',
          enum: ['local', 'cloud', 'both'],
          description: '可选：本次下载目标（local 仅本地 / cloud 仅云盘 / both 双备份），不传则沿用应用当前设置'
        },
        local_dest_dir: {
          type: 'string',
          description: '可选：当保存到本地时的绝对目录路径（如 D:\\SJTU\\程序设计），不能是系统受保护目录'
        },
        perspective: {
          type: 'string',
          enum: ['teacher', 'ppt', 'all'],
          description: '可选：录播视频视角（teacher 仅教师 / ppt 仅投影 / all 全部，默认 all）'
        },
        quality_option: {
          type: 'string',
          enum: ['origin', 'audio_only'],
          description: '可选：视频模式（origin 原画视频 / audio_only 仅提取原声音频 .m4a，默认 origin）'
        },
        include_ppt: { type: 'boolean', description: '可选：下载视频时是否同步合成并保存对应讲次 PPT 课件 PDF，默认 false' },
        include_transcript: { type: 'boolean', description: '可选：下载视频时是否同步导出对应讲次完整字幕 (.srt) 与逐字稿笔记 (.md)，默认 false' },
        conflict_strategy: { type: 'string', enum: ['skip', 'overwrite'], description: '可选：重名文件策略（skip 跳过 / overwrite 覆盖，默认 skip）' },
        items: {
          type: 'array',
          description: '待下载条目列表（上限 20 项，id 取自 get_course_items）',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              title: { type: 'string' },
              kind: { type: 'string', enum: ['file', 'video', 'ppt', 'assignment', 'summary_docx'] },
              url: { type: 'string' },
              video_course_id: { type: 'string', description: '可选：Canvas 讲次 videoCourseId' },
              ivs_video_id: { type: 'string', description: '可选：Canvas 讲次 ivsVideoId' },
              ref_id: { type: 'integer', description: '可选：旁听课程 refId' },
              video_id: { type: 'integer', description: '可选：旁听课程 videoId' },
              module_item_id: { type: 'integer', description: '可选：Canvas 单元视频 moduleItemId' },
              file_id: { type: 'string', description: '可选：Canvas ExternalTool fileId' },
              vshare_uuid: { type: 'string', description: '可选：Canvas ExternalUrl vshare UUID' },
              iframe_url: { type: 'string', description: '可选：Canvas 单元嵌入视频 iframeUrl（HLS 流下载）' },
              chapter: { type: 'string', description: '可选：好大学在线章节名' },
              item_type: { type: 'string', description: '可选：好大学在线资源类型' },
              begin_time: { type: 'string', description: '可选：开课时间' },
              teacher: { type: 'string', description: '可选：教师名' },
              classroom: { type: 'string', description: '可选：教室名' },
              lecture_num: { type: 'integer', description: '可选：讲次序号' }
            },
            required: ['id', 'title', 'kind']
          }
        }
      },
      required: ['platform', 'course_name', 'items']
    },
    label: args => `申请加入下载队列（${Array.isArray(args.items) ? args.items.length : 0} 项）`
  },
  {
    name: 'control_transfer',
    tier: 'L1_CONFIRM',
    mcpExposed: false,
    description: '暂停、恢复或取消正在进行的下载/转存任务。必须经用户点击「确认执行」才生效；cancel 操作会弹出红色高危确认卡。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['pause', 'resume', 'cancel'], description: '操作类型：pause 暂停 / resume 恢复 / cancel 取消' },
        task_id: { type: 'string', description: '可选：具体任务 ID；留空表示全部活动任务' }
      },
      required: ['action']
    },
    label: args =>
      args.action === 'cancel'
        ? '申请取消下载任务'
        : args.action === 'resume'
          ? '申请恢复下载任务'
          : '申请暂停下载任务'
  },
  {
    name: 'export_markdown_note',
    tier: 'L1_CONFIRM',
    mcpExposed: false,
    description: '将整理好的学习笔记、日程清单或复习提纲保存为本地 Markdown (.md) 文件（严格保存在允许的下载目录或系统保存框内）。必须经用户点击「确认执行」才写入（MCP 全功能模式下自动写入课程下载目录/AI笔记）。',
    parameters: {
      type: 'object',
      properties: {
        file_name: { type: 'string', description: '不含路径的建议文件名（例如 大学物理本周复习提纲.md）' },
        content: { type: 'string', description: '完整的 Markdown 文本内容' },
        local_dest_dir: { type: 'string', description: '可选：无头导出时指定的安全绝对保存目录（默认 <课程下载目录>/AI笔记）' }
      },
      required: ['file_name', 'content']
    },
    label: args => `申请导出笔记「${String(args.file_name || '笔记.md').slice(0, 20)}」`
  },
  {
    name: 'export_lecture_transcript',
    tier: 'L1_CONFIRM',
    mcpExposed: false,
    description:
      '导出指定课程一讲或多讲课堂录播的完整外挂字幕 (.srt) 与完整语音逐字稿笔记 (.md，默认附带官方概要与思维导图)。严禁使用 search_lecture_content 的节选代替本工具导出。默认保存到课程下载目录（与视频同名同目录，目录不存在自动创建），确认卡片上可手动改选目录。',
    parameters: {
      type: 'object',
      properties: {
        platform: { type: 'string', enum: ['canvas', 'audited'], description: '课程平台' },
        course_id: { type: 'string', description: 'Canvas 课程 ID 或旁听资源 ID' },
        course_name: { type: 'string', description: '课程名称（用于归档目录）' },
        term: { type: 'string', description: '可选：学期名称（如 2026-2027 Fall）' },
        date: {
          type: 'string',
          description: '可选：按日期 YYYY-MM-DD 自动筛选该日全部录播讲次（当未传 lectures 时生效）'
        },
        lectures: {
          type: 'array',
          description: '可选：指定要导出的讲次清单；留空时按 date 筛选（未传 date 则导出该课程全部录播）',
          items: {
            type: 'object',
            properties: {
              title: { type: 'string', description: '讲次标题' },
              video_course_id: { type: 'string', description: 'Canvas videoCourseId' },
              ref_id: { type: 'integer', description: '旁听 refId' },
              video_id: { type: 'integer', description: '旁听 videoId' },
              begin_time: { type: 'string', description: '可选：开课时间' }
            }
          }
        },
        export_srt: { type: 'boolean', description: '是否导出完整 .srt 外挂字幕，默认 true' },
        export_markdown: { type: 'boolean', description: '是否导出完整 .md 逐字稿笔记，默认 true' },
        include_official_summary: {
          type: 'boolean',
          description: '是否在 .md 中附带官方概要与思维导图，默认 true'
        },
        local_dest_dir: {
          type: 'string',
          description: '可选：保存根目录的绝对路径（留空使用应用当前配置的课程下载目录，且用户在确认卡片中可修改）'
        }
      },
      required: ['platform', 'course_id', 'course_name']
    },
    label: args =>
      `申请导出字幕/逐字稿「${String(args.course_name || '课堂').slice(0, 14)}${args.date ? ` ${String(args.date).slice(0, 10)}` : ''}」`
  },
  {
    name: 'create_or_update_todo',
    tier: 'L1_CONFIRM',
    mcpExposed: false,
    description: '新增一条个人待办事项，或根据 ID 修改标题、截止时间与完成状态。必须经用户点「确认执行」才写入。',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '可选：已有待办 ID（传 ID 时更新该条，留空则新增）' },
        title: { type: 'string', description: '待办事项内容' },
        due_at: { type: 'string', description: '可选：截止时间（如 "2026-12-20 20:00" 或 "2026-12-20"）' },
        course_name: { type: 'string', description: '可选：关联课程名' },
        completed: { type: 'boolean', description: '可选：是否标记为已完成' }
      },
      required: ['title']
    },
    label: args => `申请记录待办「${String(args.title || '待办').slice(0, 16)}」`
  },
  {
    name: 'append_daily_journal',
    tier: 'L1_CONFIRM',
    mcpExposed: false,
    description: '向指定日期的「每日日记」末尾安全追加学习复盘、课堂摘要或心情标签（绝不覆盖已有手写正文）。必须经用户点击「确认执行」才写入。',
    parameters: {
      type: 'object',
      properties: {
        date_key: { type: 'string', description: '日期 YYYY-MM-DD（例如今天日期）' },
        snippet: { type: 'string', description: '拟追加的 Markdown 随记内容' },
        mood: { type: 'string', enum: ['fulfilled', 'happy', 'calm', 'tired', 'anxious'], description: '可选：设置今日心情' },
        tags: { type: 'array', items: { type: 'string' }, description: '可选：附加标签列表' }
      },
      required: ['date_key', 'snippet']
    },
    label: args => `申请记入 ${String(args.date_key || '今日')} 日记`
  },
  // ─── 新增全应用只读工具（L0_READ） ───
  {
    name: 'search_cloud_drive',
    tier: 'L0_READ',
    mcpExposed: true,
    description: '按关键词全局检索交大云盘中的文件或文件夹路径。',
    parameters: {
      type: 'object',
      properties: {
        keyword: { type: 'string', description: '文件名或文件夹关键词' },
        limit: { type: 'number', description: '最多返回条数，默认 20，上限 50' }
      },
      required: ['keyword']
    },
    label: args => `正在全局搜索云盘「${String(args.keyword || '').slice(0, 20)}」`
  },
  {
    name: 'list_cloud_trash',
    tier: 'L0_READ',
    mcpExposed: true,
    description: '查看交大云盘回收站中可恢复的已删除文件与文件夹。',
    parameters: {
      type: 'object',
      properties: {
        page: { type: 'number', description: '页码，默认 1' }
      }
    },
    label: () => '正在查看云盘回收站'
  },
  {
    name: 'list_local_downloads',
    tier: 'L0_READ',
    mcpExposed: true,
    description: '浏览当前课程下载目录（localDestRoot）内的子文件夹和已下载文件清单，支持关键词过滤。',
    parameters: {
      type: 'object',
      properties: {
        sub_dir: { type: 'string', description: '可选：相对下载根目录的子路径，留空表示根目录' },
        query: { type: 'string', description: '可选：按文件或目录名模糊过滤' },
        limit: { type: 'number', description: '可选：最多展示条数，默认 50' }
      }
    },
    label: args => `正在查看本地课程目录${args.sub_dir ? `「${String(args.sub_dir)}」` : ''}`
  },
  {
    name: 'fetch_jiaowu_schedule',
    tier: 'L0_READ',
    mcpExposed: true,
    description: '从交大教学管理信息服务平台查询指定学年学期的实时课表、上课时间地点、教师与选课信息。',
    parameters: {
      type: 'object',
      properties: {
        xnm: { type: 'string', description: '可选：学年起始年份（如 "2026"），留空查当前学期' },
        xqm: { type: 'string', description: '可选：学期代码（"3"=秋、"12"=春、"16"=夏），留空查当前学期' }
      }
    },
    label: args => `正在查询教务课表${args.xnm ? ` (${String(args.xnm)})` : ''}`
  },
  {
    name: 'get_canvas_assignment_detail',
    tier: 'L0_READ',
    mcpExposed: true,
    description: '读取指定 Canvas 课程的作业详细要求、分值、提交状态及教师说明文本。',
    parameters: {
      type: 'object',
      properties: {
        course_id: { type: 'string', description: 'Canvas 课程 ID' },
        assignment_id: { type: 'string', description: '可选：指定作业 ID' },
        query: { type: 'string', description: '可选：按作业标题关键词筛选' }
      },
      required: ['course_id']
    },
    label: args => `正在读取课程 #${String(args.course_id || '')} 作业详情`
  },
  {
    name: 'get_canvas_announcements',
    tier: 'L0_READ',
    mcpExposed: true,
    description: '查询指定 Canvas 课程或全部活跃课程的近期课程公告（含发布时间、正文纯文本与附件）。',
    parameters: {
      type: 'object',
      properties: {
        course_id: { type: 'string', description: '可选：单门 Canvas 课程 ID；留空则查全部已加载活跃课程' },
        course_ids: {
          type: 'array',
          items: { type: 'string' },
          description: '可选：多门 Canvas 课程 ID 数组'
        },
        start_date: { type: 'string', description: '可选：起始日期 YYYY-MM-DD（默认近 180 天）' },
        query: { type: 'string', description: '可选：按标题或正文关键词筛选' }
      }
    },
    label: args => (args.course_id ? `查询课程 #${String(args.course_id)} 公告` : '查询 Canvas 课程公告')
  },
  {
    name: 'get_canvas_grades',
    tier: 'L0_READ',
    mcpExposed: true,
    description: '查询 Canvas 全局课程总评成绩，或传入 course_id 查看单门课各项作业/测验得分、满分、迟交/缺交标记与教师评语。',
    parameters: {
      type: 'object',
      properties: {
        course_id: { type: 'string', description: '可选：Canvas 课程 ID；留空返回全部课程的总评成绩概览' }
      }
    },
    label: args => (args.course_id ? `查询课程 #${String(args.course_id)} 成绩明细` : '查询 Canvas 课程总评')
  },
  {
    name: 'get_canvas_inbox',
    tier: 'L0_READ',
    mcpExposed: true,
    description: '查询 Canvas 课程站内信与作业评语通知（支持按未读/星标/全部筛选）。',
    parameters: {
      type: 'object',
      properties: {
        scope: {
          type: 'string',
          enum: ['inbox', 'unread', 'starred', 'sent', 'archived'],
          description: '可选：消息范围，默认 inbox'
        },
        query: { type: 'string', description: '可选：按主题、内容或课程名筛选' },
        limit: { type: 'integer', description: '可选：最多返回条数（默认 20，上限 50）' }
      }
    },
    label: args => (args.scope === 'unread' ? '查询未读课程消息' : '查询 Canvas 课程消息')
  },
  {
    name: 'get_canvas_course_extras',
    tier: 'L0_READ',
    mcpExposed: true,
    description: '查询单门 Canvas 课程的讨论区主题、在线测验、课程页面（实验说明等）与课程教学大纲；传入 page_url 可读取单篇页面正文。',
    parameters: {
      type: 'object',
      properties: {
        course_id: { type: 'string', description: 'Canvas 课程 ID（必填）' },
        kind: {
          type: 'string',
          enum: ['all', 'discussions', 'quizzes', 'pages', 'syllabus'],
          description: '可选：查询类别，默认 all'
        },
        page_url: { type: 'string', description: '可选：当需要读取某篇课程页面完整正文时传入其 slug url' }
      },
      required: ['course_id']
    },
    label: args => `查询课程 #${String(args.course_id || '')} 讨论、测验与页面`
  },
  {
    name: 'discover_campus_activities',
    tier: 'L0_READ',
    mcpExposed: true,
    description:
      '检索上海交大校园活动平台 (activity.sjtu.edu.cn) 近期公开学术讲座与活动（交大之声 academic / 第二课堂 dekt / 学思进阶 xsjj），支持按分类、关键词与仅看有剩余名额筛选，并返回可直接用于 create_or_update_todo 的时间与详情链接。',
    parameters: {
      type: 'object',
      properties: {
        channel: {
          type: 'string',
          enum: ['academic', 'dekt', 'xsjj'],
          description: '可选：活动频道（academic=交大之声讲座，dekt=第二课堂，xsjj=学思进阶），默认 academic'
        },
        category_id: { type: 'integer', description: '可选：具体子分类 ID' },
        keyword: { type: 'string', description: '可选：讲座主题、主讲人、主办方或地点关键词' },
        only_available: { type: 'boolean', description: '可选：是否仅筛选当前可报名且有余票的活动，默认 false' },
        page: { type: 'integer', description: '可选：页码，默认 1' }
      }
    },
    label: args =>
      args.keyword ? `检索校园讲座「${String(args.keyword).slice(0, 14)}」` : '发现近期校园讲座与活动'
  },
  {
    name: 'get_app_settings',
    tier: 'L0_READ',
    mcpExposed: true,
    description: '查看应用当前生效的非敏感配置（深浅主题、课程下载目录、默认保存方式、并发与限速、DDL 提醒、AI 模型等；绝不含任何密码、Cookie 或密钥）。',
    parameters: {
      type: 'object',
      properties: {}
    },
    label: () => '正在读取当前应用设置'
  },
  // ─── 新增安全导航与刷新工具（L0_NAV，仅应用内 Copilot 可用） ───
  {
    name: 'open_local_path',
    tier: 'L0_NAV',
    mcpExposed: false,
    description: '在系统文件管理器中定位或打开当前课程下载目录（或其中的特定课程子文件夹/文件，已阻止打开可执行程序）。',
    parameters: {
      type: 'object',
      properties: {
        rel_path: { type: 'string', description: '可选：相对于课程下载根目录的子路径，留空直接打开下载根目录' },
        reveal_in_folder: { type: 'boolean', description: '是否仅定位所在文件夹并选中文件（默认 true）' }
      }
    },
    label: args => `在文件夹中打开${args.rel_path ? `「${String(args.rel_path)}」` : '课程下载目录'}`
  },
  {
    name: 'open_cloud_web',
    tier: 'L0_NAV',
    mcpExposed: false,
    description: '在浏览器中打开交大云盘网页端指定目录，便于用户直接在线预览或分享。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '可选：云盘路径，例如 /SJTU课程' }
      }
    },
    label: () => '正在打开交大云盘网页端'
  },
  {
    name: 'check_app_update',
    tier: 'L0_NAV',
    mcpExposed: false,
    description: '立即检查当前应用是否有可用的新版安装包与更新日志。',
    parameters: {
      type: 'object',
      properties: {
        force: { type: 'boolean', description: '是否忽略缓存强制重新向 GitHub Release 查询（默认 true）' }
      }
    },
    label: () => '正在检查应用更新'
  },
  {
    name: 'refresh_courses_or_schedule',
    tier: 'L0_NAV',
    mcpExposed: false,
    description: '通知界面立即刷新指定模块（Canvas 课程 / 旁听课程 / CNMOOC / 日程课表 / 云盘 / 资料库）的实时数据。',
    parameters: {
      type: 'object',
      properties: {
        target: {
          type: 'string',
          enum: ['canvas', 'audited', 'cnmooc', 'schedule', 'cloudpan', 'library'],
          description: '需要刷新的模块名称'
        }
      },
      required: ['target']
    },
    label: args => `正在刷新「${String(args.target || '数据')}」列表`
  },
  // ─── 新增全模块可确认执行工具（L1_CONFIRM，外部 MCP 彻底屏蔽） ───
  {
    name: 'download_cloud_entries',
    tier: 'L1_CONFIRM',
    mcpExposed: false,
    description: '将交大云盘中的文件或文件夹加入本地下载队列。必须经用户点击「确认执行」才开始下载。',
    parameters: {
      type: 'object',
      properties: {
        entries: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              path: { type: 'string', description: '云盘完整路径，如 /SJTU课程/大学物理/第1讲.pdf' },
              type: { type: 'string', enum: ['file', 'dir'], description: '类型：file 或 dir' },
              name: { type: 'string', description: '可选：显示名称' },
              size: { type: 'number', description: '可选：文件字节数' }
            },
            required: ['path', 'type']
          },
          description: '拟下载的云盘条目数组'
        },
        local_dest_dir: { type: 'string', description: '可选：本地目标目录（必须为安全的绝对路径）' },
        use_subfolder: { type: 'boolean', description: '是否按来源路径建立子文件夹（默认 false）' }
      },
      required: ['entries']
    },
    label: args => `申请从云盘下载 ${Array.isArray(args.entries) ? args.entries.length : 1} 项`
  },
  {
    name: 'manage_cloud_drive',
    tier: 'L1_CONFIRM',
    mcpExposed: false,
    description: '管理交大云盘内容：mkdir 新建目录、rename 重命名、move 移动、delete 移入云盘回收站（高危红卡）、restore_trash 从云盘回收站还原。禁止彻底粉碎。必须经用户批准才执行。',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          enum: ['mkdir', 'rename', 'move', 'delete', 'restore_trash'],
          description: '操作类型'
        },
        target_path: { type: 'string', description: '目标云盘路径（mkdir/rename/move/delete 必填，如 /SJTU课程/旧名称）' },
        new_name: { type: 'string', description: 'rename 时必填的新文件名/目录名（不可含路径斜杠）' },
        dest_dir: { type: 'string', description: 'move 时必填的目标文件夹路径，如 /SJTU课程/物理资料' },
        is_dir: { type: 'boolean', description: '目标是否为文件夹（rename/delete 时建议传 true/false）' },
        trash_id: { type: 'string', description: 'restore_trash 时必填的回收站条目 ID（来自 list_cloud_trash）' }
      },
      required: ['action']
    },
    label: args => {
      const act = String(args.action || '')
      if (act === 'delete') return '申请将云盘内容移入回收站'
      if (act === 'move') return '申请移动云盘文件'
      if (act === 'restore_trash') return '申请还原云盘回收站条目'
      if (act === 'rename') return '申请重命名云盘条目'
      return '申请在云盘新建目录'
    }
  },
  {
    name: 'manage_local_files',
    tier: 'L1_CONFIRM',
    mcpExposed: false,
    description: '整理或清理当前课程下载目录（localDestRoot）内部的文件与子文件夹：rename 重命名、move 归类移动、trash 移入系统回收站（高危红卡，可从系统回收站还原）。绝不允许操作下载目录之外的系统路径或永久粉碎文件。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['rename', 'move', 'trash'], description: '操作类型：rename / move / trash' },
        rel_path: { type: 'string', description: '相对于课程下载根目录的目标文件或子文件夹路径' },
        new_name: { type: 'string', description: 'rename 时必填的新名称（不可含路径分隔符）' },
        dest_rel_dir: { type: 'string', description: 'move 时必填的目标相对子目录（空字符串表示下载根目录）' }
      },
      required: ['action', 'rel_path']
    },
    label: args =>
      args.action === 'trash'
        ? '申请将本地课程文件移入回收站'
        : args.action === 'move'
          ? '申请整理移动本地课程文件'
          : '申请重命名本地课程文件'
  },
  {
    name: 'manage_resource_subscription',
    tier: 'L1_CONFIRM',
    mcpExposed: false,
    description: '管理「资料库」自动订阅：save 新建/启停/修改订阅、check 立即检查资料库更新、fill 补全历史遗漏文件、remove 移除订阅（高危红卡）。必须经用户确认才执行。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['save', 'remove', 'check', 'fill'], description: '操作类型' },
        id: { type: 'string', description: '订阅 ID（remove / check / fill 必填；save 更新时可选）' },
        source: { type: 'string', enum: ['canvas', 'cnmooc', 'audited'], description: 'save 时必填的课程来源' },
        course_id: { type: 'string', description: 'save 时必填的课程 ID' },
        course_name: { type: 'string', description: 'save 时必填的课程名称' },
        term: { type: 'string', description: '可选：学期' },
        files: { type: 'boolean', description: '是否订阅课件文件（默认 true，旁听课程为 false）' },
        videos: { type: 'boolean', description: '是否订阅课程视频（默认 false，旁听课程必为 true）' },
        perspective: { type: 'string', enum: ['teacher', 'ppt', 'all'], description: '视频视角偏好（默认 all）' },
        enabled: { type: 'boolean', description: '是否开启定时自动检查更新（默认 true）' },
        auto_download: { type: 'boolean', description: '发现新资源时是否自动加入下载（默认 false）' },
        interval_minutes: { type: 'number', description: '检查间隔（分钟，5~10080，默认 30）' }
      },
      required: ['action']
    },
    label: args => {
      const act = String(args.action || '')
      if (act === 'remove') return '申请移除资料库订阅'
      if (act === 'fill') return '申请补全历史遗漏文件'
      if (act === 'check') return '申请检查资料库更新'
      return '申请保存资料库订阅'
    }
  },
  {
    name: 'summarize_lecture_note',
    tier: 'L1_CONFIRM',
    mcpExposed: false,
    description: '调用课程 AI 总结管线为指定讲次（Canvas 或旁听）生成完整课程总结笔记并保存为 Markdown 文件。必须经用户确认才执行。',
    parameters: {
      type: 'object',
      properties: {
        platform: { type: 'string', enum: ['canvas', 'audited'], description: '课程平台：canvas 或 audited' },
        course_id: { type: 'string', description: '课程 ID' },
        course_name: { type: 'string', description: '课程名称' },
        term: { type: 'string', description: '可选：学期名称' },
        lecture_title: { type: 'string', description: '讲次标题（如 第3讲）' },
        video_course_id: { type: 'string', description: 'Canvas 视频课程 ID（来自 get_course_items）' },
        ivs_video_id: { type: 'string', description: 'Canvas IVS 视频 ID（来自 get_course_items）' },
        audited_ref_id: { type: 'number', description: '旁听课程 refId' },
        audited_video_id: { type: 'number', description: '旁听课程 videoId' },
        save_to_file: { type: 'boolean', description: '是否自动写入本地/云盘课程总结目录（默认 true）' },
        save_mode: { type: 'string', enum: ['local', 'cloud', 'both'], description: '保存位置模式，默认跟随设置' },
        style: { type: 'string', enum: ['study_guide', 'detailed', 'exam_cram'], description: '总结风格（默认 study_guide）' }
      },
      required: ['platform', 'course_id', 'course_name', 'lecture_title']
    },
    label: args => `申请生成「${String(args.lecture_title || '课堂')}」总结笔记`
  },
  {
    name: 'export_schedule_or_journal',
    tier: 'L1_CONFIRM',
    mcpExposed: false,
    description: '导出 .ics 标准日历文件（供导入系统日历/手机日历）或导出 Markdown/ZIP 学习手账归档包。必须经用户确认才弹出保存窗口导出。',
    parameters: {
      type: 'object',
      properties: {
        target: { type: 'string', enum: ['ics', 'journal'], description: '导出目标：ics 日历或 journal 日记手账' },
        format: { type: 'string', enum: ['md', 'zip'], description: '导出手账格式（仅 journal 有效，默认 md）' },
        start_date: { type: 'string', description: '可选：起始日期 YYYY-MM-DD' },
        end_date: { type: 'string', description: '可选：结束日期 YYYY-MM-DD' },
        include_courses: { type: 'boolean', description: '导出日历时是否包含课程（默认 true）' },
        include_activities: { type: 'boolean', description: '导出日历时是否包含讲座活动（默认 true）' },
        include_assignments: { type: 'boolean', description: '导出日历时是否包含作业 DDL（默认 true）' },
        include_personal_todos: { type: 'boolean', description: '导出日历时是否包含个人待办（默认 true）' },
        include_journal_summary: { type: 'boolean', description: '导出日历时是否附带每日日记摘要（默认 false）' },
        local_dest_dir: { type: 'string', description: '可选：无头导出时指定的安全绝对保存目录（默认 <课程下载目录>/日程与手账导出）' }
      },
      required: ['target']
    },
    label: args => (args.target === 'journal' ? '申请导出每日日记手账' : '申请导出 .ics 课程日历')
  },
  {
    name: 'sync_planner_to_cloud',
    tier: 'L1_CONFIRM',
    mcpExposed: false,
    description: '将本地个人待办与每日日记立即备份并同步至交大云盘。必须经用户确认才执行。',
    parameters: {
      type: 'object',
      properties: {}
    },
    label: () => '申请备份并同步日程与日记到云盘'
  },
  {
    name: 'upload_local_to_cloud',
    tier: 'L1_CONFIRM',
    mcpExposed: false,
    description:
      '将课程下载目录（localDestRoot）内的指定本地文件或子文件夹上传备份至交大云盘指定目录。严格限制源路径必须在课程下载目录内部，拒绝符号链接。',
    parameters: {
      type: 'object',
      properties: {
        rel_paths: {
          type: 'array',
          items: { type: 'string' },
          description: '相对于课程下载根目录的本地文件或子文件夹路径数组（1~20 项）'
        },
        cloud_dest_dir: { type: 'string', description: '交大云盘目标文件夹路径（如 /SJTU课程备份/大学物理）' },
        conflict_strategy: { type: 'string', enum: ['skip', 'overwrite'], description: '重名文件策略（默认 skip）' }
      },
      required: ['rel_paths', 'cloud_dest_dir']
    },
    label: args => `申请上传 ${Array.isArray(args.rel_paths) ? args.rel_paths.length : 1} 项至交大云盘`
  },
  {
    name: 'manage_journal',
    tier: 'L1_CONFIRM',
    mcpExposed: false,
    description:
      '管理指定日期的每日日记：upsert 覆盖编辑日记正文/心情/标签、delete 删除该日日记（高危确认）、draft_review 结合当日课表与完成待办生成 AI 复盘草稿。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['upsert', 'delete', 'draft_review'], description: '操作类型' },
        date_key: { type: 'string', description: '日期 YYYY-MM-DD' },
        content: { type: 'string', description: 'upsert 时必填的完整 Markdown 正文' },
        mood: { type: 'string', enum: ['fulfilled', 'happy', 'calm', 'tired', 'anxious'], description: '可选：心情' },
        tags: { type: 'array', items: { type: 'string' }, description: '可选：标签数组' }
      },
      required: ['action', 'date_key']
    },
    label: args =>
      args.action === 'delete'
        ? `申请删除 ${String(args.date_key || '')} 日记`
        : args.action === 'draft_review'
          ? `申请起草 ${String(args.date_key || '')} 复盘草稿`
          : `申请更新 ${String(args.date_key || '')} 日记`
  },
  {
    name: 'remove_todo',
    tier: 'L1_CONFIRM',
    mcpExposed: false,
    description: '删除指定 ID 的个人手动待办事项（可先调用 query_todos 获取 ID）。',
    parameters: {
      type: 'object',
      properties: {
        id: { type: 'string', description: '要删除的个人待办 ID' }
      },
      required: ['id']
    },
    label: () => '申请删除个人待办事项'
  },
  {
    name: 'maintain_transfers',
    tier: 'L1_CONFIRM',
    mcpExposed: false,
    description: '维护传输中心队列：clear_finished 清理已完成/已跳过/已取消的历史记录，retry_failed 批量重试失败的下载或上传任务。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['clear_finished', 'retry_failed'], description: '维护操作类型' },
        task_ids: {
          type: 'array',
          items: { type: 'string' },
          description: '可选：retry_failed 时指定要重试的任务 ID 列表，留空则重试全部失败任务'
        }
      },
      required: ['action']
    },
    label: args => (args.action === 'retry_failed' ? '申请重试失败的传输任务' : '申请清理已完成传输记录')
  },
  {
    name: 'update_app_preferences',
    tier: 'L1_CONFIRM',
    mcpExposed: false,
    description: '修改应用非敏感偏好设置（深浅外观 theme、课程下载目录 local_dest_dir、云盘备份目录 cloud_dest_dir、下载方式 download_mode、并发数 concurrency、限速 max_download_speed_kbps、DDL 提醒开关与提前小时数、默认 AI 模型 ai_model、PPT 附图保存 ppt_save_images、自动检查下载更新 auto_download_update、重名文件处理策略 file_conflict_strategy）。不可触及任何密码、Cookie 或密钥；课程下载目录严格禁止与系统高危文件夹或桌面/下载根目录重合。',
    parameters: {
      type: 'object',
      properties: {
        theme: { type: 'string', enum: ['dark', 'light', 'system'], description: '外观主题：dark 深色 / light 浅色 / system 跟随系统' },
        local_dest_dir: { type: 'string', description: '新的本地课程下载目录（必须为安全的专门子文件夹绝对路径）' },
        cloud_dest_dir: { type: 'string', description: '云盘保存根目录（以 / 开头）' },
        download_mode: { type: 'string', enum: ['local', 'cloud', 'both'], description: '默认下载去向' },
        concurrency: { type: 'number', description: '同时下载数（1~8）' },
        max_download_speed_kbps: { type: 'number', description: '全局下载限速 KB/s（0 表示不限速）' },
        ddl_reminder_enabled: { type: 'boolean', description: '是否开启 DDL 截止前系统通知提醒' },
        ddl_reminder_hours_before: { type: 'number', description: '提前多少小时提醒（1~168）' },
        ai_model: { type: 'string', description: '默认 AI 模型 ID' },
        ppt_save_images: { type: 'boolean', description: '下载 PPT 时是否同步保留原图文件' },
        auto_download_update: { type: 'boolean', description: '发现新版时是否后台自动下载更新' },
        file_conflict_strategy: { type: 'string', enum: ['skip', 'overwrite'], description: '遇到重名文件时的处理方式' }
      }
    },
    label: () => '申请修改应用设置'
  }
]

const TOOL_BY_NAME = new Map<string, AppToolDefinition>(APP_TOOL_DEFINITIONS.map(t => [t.name, t]))

export function getAppToolDefinition(name: string): AppToolDefinition | undefined {
  return TOOL_BY_NAME.get(name)
}

/** 供应用内 Copilot 使用的完整 OpenAI tools 列表（L0_READ + L0_NAV + L1_CONFIRM，绝不含 L2） */
export function getCopilotOpenAiTools(): AppToolSchema[] {
  return APP_TOOL_DEFINITIONS.map(t => ({
    type: 'function',
    function: {
      name: t.name,
      description: t.description,
      parameters: t.parameters
    }
  }))
}

/** 强依赖桌面聊天侧边栏/表单弹窗交互，不向无头 MCP 暴露 */
const MCP_INTERACTIVE_ONLY_TOOLS = new Set<string>(['ask_user_question', 'open_feedback_form'])

/**
 * 供外部本机 MCP Server 使用的工具清单：
 * - readonly（默认）：严格仅开放 L0_READ 且 mcpExposed=true 的只读工具；
 * - full（用户确认开启后）：开放全部 L0_READ、非交互式 L0_NAV 与 L1_CONFIRM，严守 L2 禁区。
 */
export function getMcpToolDefinitions(mode: McpAccessMode = 'readonly'): Array<{
  name: string
  description: string
  inputSchema: Record<string, unknown>
}> {
  const list =
    mode === 'full'
      ? APP_TOOL_DEFINITIONS.filter(t => !MCP_INTERACTIVE_ONLY_TOOLS.has(t.name))
      : APP_TOOL_DEFINITIONS.filter(t => t.tier === 'L0_READ' && t.mcpExposed)
  return list.map(t => ({
    name: t.name,
    description: t.description,
    inputSchema: t.parameters
  }))
}

export interface ApprovalResolutionOverrides {
  localDestDir?: string
}

/** 主进程一次性审批闸门：确保 L1 操作在无显式用户批准时绝不可能被执行 */
export class ApprovalGate {
  private readonly pending = new Map<
    string,
    {
      approval: AiPendingApproval
      resolve: (approved: boolean, overrides?: ApprovalResolutionOverrides) => void
      timer: ReturnType<typeof setTimeout>
    }
  >()

  requestApproval(opts: {
    toolName: string
    title: string
    summary: string
    details: string[]
    danger?: boolean
    editableDir?: string
    signal?: AbortSignal
    onRequired: (approval: AiPendingApproval) => void
    onResolved: (approval: AiPendingApproval) => void
  }): Promise<{ approved: boolean; approval: AiPendingApproval; overrides?: ApprovalResolutionOverrides }> {
    const approval: AiPendingApproval = {
      approvalId: `apr_${randomUUID()}`,
      toolName: opts.toolName,
      title: opts.title,
      summary: opts.summary,
      details: opts.details.slice(0, 12),
      ...(opts.danger ? { danger: true } : {}),
      ...(opts.editableDir ? { editableDir: opts.editableDir } : {}),
      createdAt: Date.now(),
      status: 'pending'
    }

    if (opts.signal?.aborted) {
      approval.status = 'rejected'
      return Promise.resolve({ approved: false, approval })
    }

    return new Promise(resolve => {
      const finish = (
        approved: boolean,
        status: AiPendingApproval['status'],
        overrides?: ApprovalResolutionOverrides
      ): void => {
        const entry = this.pending.get(approval.approvalId)
        if (!entry) return
        this.pending.delete(approval.approvalId)
        clearTimeout(entry.timer)
        opts.signal?.removeEventListener('abort', onAbort)
        approval.status = status
        if (overrides?.localDestDir) {
          approval.editableDir = overrides.localDestDir
        }
        opts.onResolved({ ...approval })
        resolve({ approved, approval: { ...approval }, overrides })
      }

      const onAbort = (): void => finish(false, 'rejected')
      opts.signal?.addEventListener('abort', onAbort, { once: true })

      const timer = setTimeout(() => finish(false, 'expired'), APPROVAL_TIMEOUT_MS)

      this.pending.set(approval.approvalId, {
        approval,
        resolve: (approved, overrides) => finish(approved, approved ? 'approved' : 'rejected', overrides),
        timer
      })

      opts.onRequired({ ...approval })
    })
  }

  resolveApproval(approvalId: string, approved: boolean, overrides?: ApprovalResolutionOverrides): boolean {
    const entry = this.pending.get(approvalId)
    if (!entry) return false
    entry.resolve(approved, overrides)
    return true
  }

  cancelAll(): void {
    for (const id of Array.from(this.pending.keys())) {
      this.resolveApproval(id, false)
    }
  }
}

export const globalApprovalGate = new ApprovalGate()

/** 主进程一次性向用户提问闸门：供 ask_user_question 暂停等待用户选择或输入 */
export class QuestionGate {
  private readonly pending = new Map<
    string,
    {
      prompt: AiUserQuestionPrompt
      resolve: (answer: string | null) => void
      timer: ReturnType<typeof setTimeout>
    }
  >()

  requestAnswer(opts: {
    question: string
    options: string[]
    allowCustom?: boolean
    signal?: AbortSignal
    onRequired: (prompt: AiUserQuestionPrompt) => void
    onResolved: (prompt: AiUserQuestionPrompt) => void
  }): Promise<{ answered: boolean; answer?: string; prompt: AiUserQuestionPrompt }> {
    const prompt: AiUserQuestionPrompt = {
      questionId: `q_${randomUUID()}`,
      question: opts.question.trim(),
      options: opts.options.slice(0, 6),
      allowCustom: opts.allowCustom !== false,
      createdAt: Date.now(),
      status: 'pending'
    }

    if (opts.signal?.aborted) {
      prompt.status = 'canceled'
      return Promise.resolve({ answered: false, prompt })
    }

    return new Promise(resolve => {
      const finish = (answer: string | null): void => {
        const entry = this.pending.get(prompt.questionId)
        if (!entry) return
        this.pending.delete(prompt.questionId)
        clearTimeout(entry.timer)
        opts.signal?.removeEventListener('abort', onAbort)
        const trimmed = typeof answer === 'string' ? answer.trim() : ''
        prompt.status = trimmed ? 'answered' : 'canceled'
        if (trimmed) prompt.answer = trimmed
        opts.onResolved({ ...prompt })
        resolve({ answered: Boolean(trimmed), answer: trimmed || undefined, prompt: { ...prompt } })
      }

      const onAbort = (): void => finish(null)
      opts.signal?.addEventListener('abort', onAbort, { once: true })

      const timer = setTimeout(() => finish(null), APPROVAL_TIMEOUT_MS)
      this.pending.set(prompt.questionId, { prompt, resolve: finish, timer })
      opts.onRequired({ ...prompt })
    })
  }

  resolveQuestion(questionId: string, answer: string | null): boolean {
    const entry = this.pending.get(questionId)
    if (!entry) return false
    entry.resolve(answer)
    return true
  }

  cancelAll(): void {
    for (const id of Array.from(this.pending.keys())) {
      this.resolveQuestion(id, null)
    }
  }
}

export const globalQuestionGate = new QuestionGate()

async function runL0ReadTool(
  name: string,
  args: Record<string, unknown>,
  deps: AppToolRuntimeDeps
): Promise<string> {
  const snap = deps.getSnapshot()

  if (name === 'get_app_context') {
    const lines = [
      `登录状态：${snap.loggedIn ? `已登录（${snap.accountName || '交大用户'}）` : '未登录'}`,
      `当前所在页面：${snap.activeTab}`,
      `已加载课程数：Canvas ${snap.canvasCourses.length} 门｜旁听 ${snap.auditedCourses.length} 门｜CNMOOC ${snap.cnmoocCourses.length} 门`,
      `已同步日程条数：${snap.scheduleEvents.length} 条｜个人待办 ${(snap.manualTodos || []).length} 条｜每日日记 ${(snap.journalEntries || []).length} 篇`,
      `下载保存模式：${snap.downloadMode || 'local'}`,
      snap.cloudConnected
        ? `交大云盘：已连接${
            snap.cloudSpaceCapacityBytes
              ? `（已用 ${formatBytes(snap.cloudSpaceUsedBytes || 0)} / ${formatBytes(snap.cloudSpaceCapacityBytes)}）`
              : ''
          }`
        : '交大云盘：未连接'
    ]
    return lines.join('\n')
  }

  if (name === 'list_courses') {
    const platform = String(args.platform || 'all').toLowerCase()
    const q = String(args.query || '').trim().toLowerCase()
    const rows: string[] = []
    const matchQ = (...fields: Array<string | undefined>): boolean =>
      !q || fields.some(f => (f || '').toLowerCase().includes(q))

    let canvasList = snap.canvasCourses
    let auditedList = snap.auditedCourses
    let cnmoocList = snap.cnmoocCourses

    // 空快照实时兜底：已登录但对应平台尚未打开过标签页时，自动向主进程拉取课程清单
    if (snap.loggedIn && deps.fetchCoursesFallback) {
      const needCanvas = (platform === 'all' || platform === 'canvas') && canvasList.length === 0
      const needAudited = (platform === 'all' || platform === 'audited') && auditedList.length === 0
      const needCnmooc = platform === 'cnmooc' && cnmoocList.length === 0
      const [liveCanvas, liveAudited, liveCnmooc] = await Promise.all([
        needCanvas ? deps.fetchCoursesFallback('canvas').catch(() => []) : Promise.resolve([]),
        needAudited ? deps.fetchCoursesFallback('audited').catch(() => []) : Promise.resolve([]),
        needCnmooc ? deps.fetchCoursesFallback('cnmooc').catch(() => []) : Promise.resolve([])
      ])
      if (liveCanvas.length > 0) {
        canvasList = liveCanvas.map(c => ({ id: Number(c.id), name: c.name, teacher: c.teacher, term: c.term }))
      }
      if (liveAudited.length > 0) {
        auditedList = liveAudited.map(c => ({ resourceId: Number(c.id), name: c.name, teacher: c.teacher, term: c.term }))
      }
      if (liveCnmooc.length > 0) {
        cnmoocList = liveCnmooc.map(c => ({ courseId: String(c.id), name: c.name, teacher: c.teacher, term: c.term }))
      }
    }

    if (platform === 'all' || platform === 'canvas') {
      for (const c of canvasList) {
        if (matchQ(c.name, c.teacher, c.term)) {
          rows.push(`[canvas] id=${c.id} | ${c.name}${c.teacher ? ` | 教师:${c.teacher}` : ''}${c.term ? ` | ${c.term}` : ''}`)
        }
      }
    }
    if (platform === 'all' || platform === 'audited') {
      for (const c of auditedList) {
        if (matchQ(c.name, c.teacher, c.term)) {
          rows.push(`[audited] id=${c.resourceId} | ${c.name}${c.teacher ? ` | 教师:${c.teacher}` : ''}${c.term ? ` | ${c.term}` : ''}`)
        }
      }
    }
    if (platform === 'all' || platform === 'cnmooc') {
      for (const c of cnmoocList) {
        if (matchQ(c.name, c.teacher, c.term)) {
          rows.push(`[cnmooc] id=${c.courseId} | ${c.name}${c.teacher ? ` | 教师:${c.teacher}` : ''}${c.term ? ` | ${c.term}` : ''}`)
        }
      }
    }

    if (rows.length === 0) {
      return q
        ? `未在已加载课程中找到包含「${q}」的课程（当前已缓存 Canvas ${canvasList.length} 门、旁听 ${auditedList.length} 门、CNMOOC ${cnmoocList.length} 门）。`
        : '当前尚未加载到任何课程列表，用户可能还未打开对应课程页或尚未登录。'
    }
    return `共找到 ${rows.length} 门课程：\n${rows.slice(0, 60).join('\n')}`.slice(0, MAX_TOOL_OUTPUT_CHARS)
  }

  if (name === 'get_course_items') {
    const platform = String(args.platform || '') as 'canvas' | 'audited' | 'cnmooc'
    const courseId = String(args.course_id || '').trim()
    const query = String(args.query || '').trim()
    const rawKind = String(args.kind || 'all').trim().toLowerCase()
    const kindFilter = (
      rawKind === 'video' || rawKind === 'file' || rawKind === 'assignment' ? rawKind : 'all'
    ) as 'all' | 'video' | 'file' | 'assignment'
    const dateFilter = String(args.date || '').trim().slice(0, 10)
    const forceRefresh = args.force_refresh === true
    if (!['canvas', 'audited', 'cnmooc'].includes(platform) || !courseId) {
      return '参数不足：请提供合法的 platform（canvas/audited/cnmooc）与 course_id。'
    }
    if (!deps.fetchCourseItems) {
      return '当前环境暂未连接课程明细读取接口。'
    }
    const allItems = await deps.fetchCourseItems({
      platform,
      courseId,
      kind: kindFilter,
      query: query || undefined,
      forceRefresh: forceRefresh || undefined
    })
    const videoCount = allItems.filter(it => it.kind === 'video').length
    const fileCount = allItems.filter(it => it.kind === 'file' || it.kind === 'ppt').length
    const asgCount = allItems.filter(it => it.kind === 'assignment').length

    let filtered = allItems
    if (kindFilter && kindFilter !== 'all') {
      filtered = filtered.filter(it => it.kind === kindFilter || (kindFilter === 'file' && it.kind === 'ppt'))
    }
    if (dateFilter && /^\d{4}-\d{2}-\d{2}$/.test(dateFilter)) {
      filtered = filtered.filter(
        it => (it.updatedAt || '').slice(0, 10) === dateFilter || (it.dueAt || '').slice(0, 10) === dateFilter
      )
    }

    // 录播优先并按更新时间倒序，避免最新讲次被大量旧课件截断
    const kindRank = (k: AppToolCourseItem['kind']): number =>
      k === 'video' ? 0 : k === 'assignment' ? 1 : 2
    const sorted = [...filtered].sort((a, b) => {
      if (kindFilter === 'all' || !kindFilter) {
        const kr = kindRank(a.kind) - kindRank(b.kind)
        if (kr !== 0) return kr
      }
      const ta = a.updatedAt || a.dueAt || ''
      const tb = b.updatedAt || b.dueAt || ''
      if (ta !== tb) return tb.localeCompare(ta)
      return a.title.localeCompare(b.title, 'zh-CN')
    })

    if (sorted.length === 0) {
      return `课程 ${courseId} 在当前筛选条件下未找到匹配资源（该课程共返回 录播 ${videoCount} / 课件 ${fileCount} / 作业 ${asgCount} 条）。`
    }
    const lines = sorted.slice(0, 40).map(item => {
      const meta: string[] = [`kind=${item.kind}`, `id=${item.id}`]
      if (item.updatedAt) meta.push(`时间:${item.updatedAt}`)
      if (item.size && item.size > 0) meta.push(formatBytes(item.size))
      if (item.dueAt) meta.push(`截止:${item.dueAt}`)
      if (item.submissionStatus) meta.push(`状态:${item.submissionStatus}`)
      if (item.videoCourseId) meta.push(`videoCourseId=${item.videoCourseId}`)
      if (item.ivsVideoId) meta.push(`ivsVideoId=${item.ivsVideoId}`)
      if (item.canvasCourseId) meta.push(`canvasCourseId=${item.canvasCourseId}`)
      if (item.auditedRefId) meta.push(`refId=${item.auditedRefId}`)
      if (item.url) meta.push(`url=${item.url}`)
      return `- ${item.title} (${meta.join(', ')})`
    })
    return `共查询到 ${sorted.length} 条匹配资源（总量：录播 ${videoCount} / 课件 ${fileCount} / 作业 ${asgCount}；展示前 ${Math.min(sorted.length, 40)} 条）：\n${lines.join('\n')}`.slice(
      0,
      MAX_TOOL_OUTPUT_CHARS
    )
  }

  if (name === 'check_daily_course_resources') {
    const rawDate = typeof args.date === 'string' ? args.date.trim() : ''
    const now = new Date()
    const pad2 = (n: number): string => String(n).padStart(2, '0')
    const defaultDate = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`
    const targetDate = isValidDateKey(rawDate) ? rawDate : defaultDate
    const forceRefresh = args.force_refresh === true

    const normalizeTitle = (s: string): string =>
      s
        .replace(/第\s*\d+\s*周/g, '')
        .replace(/week\s*\d+/gi, '')
        .replace(/[（）()【】[\]\s·,，:：\-_]/g, '')
        .toLowerCase()

    const formatClock = (s?: string): string => {
      if (!s) return ''
      const m = s.match(/(\d{2}:\d{2})/)
      return m ? m[1] : ''
    }

    const formatSubStatus = (status?: string, submitted?: boolean): string => {
      if (status === 'graded') return '已评分'
      if (status === 'submitted' || submitted) return '已提交'
      if (status === 'missing') return '逾期未提交'
      return '未提交'
    }

    const isNotFoundErr = (err: unknown): boolean => {
      const msg = err instanceof Error ? err.message : String(err)
      return /404|not\s*found|enoent|不存在/i.test(msg)
    }

    let effectiveSchedule = snap.scheduleEvents
    if (effectiveSchedule.length === 0 && snap.loggedIn && deps.fetchScheduleFallback) {
      const liveEvents = await deps.fetchScheduleFallback().catch(() => [])
      if (liveEvents.length > 0) effectiveSchedule = liveEvents
    }

    const dayCourses = effectiveSchedule
      .filter(ev => ev.type === 'course' && (ev.startTime || '').slice(0, 10) === targetDate)
      .sort((a, b) => (a.startTime || '').localeCompare(b.startTime || ''))

    const dayEvents = effectiveSchedule
      .filter(
        ev =>
          (ev.type === 'assignment_ddl' || ev.type === 'exam') &&
          (ev.startTime || ev.endTime || '').slice(0, 10) === targetDate
      )
      .sort((a, b) => (a.startTime || '').localeCompare(b.startTime || ''))

    const matchCourse = (
      rawName: string
    ): { platform: 'canvas' | 'audited'; courseId: string | number; name: string; term?: string } | null => {
      const norm = normalizeTitle(rawName)
      if (!norm) return null
      const canvasSorted = [...snap.canvasCourses].sort((a, b) =>
        (b.term || '').localeCompare(a.term || '')
      )
      const exactCanvas = canvasSorted.find(c => normalizeTitle(c.name) === norm)
      if (exactCanvas) {
        return { platform: 'canvas', courseId: exactCanvas.id, name: exactCanvas.name, term: exactCanvas.term }
      }
      const fuzzyCanvas = canvasSorted.find(c => {
        const cn = normalizeTitle(c.name)
        return cn && (cn.includes(norm) || norm.includes(cn))
      })
      if (fuzzyCanvas) {
        return { platform: 'canvas', courseId: fuzzyCanvas.id, name: fuzzyCanvas.name, term: fuzzyCanvas.term }
      }
      const auditedMatch = snap.auditedCourses.find(c => {
        const an = normalizeTitle(c.name)
        return an && (an === norm || an.includes(norm) || norm.includes(an))
      })
      if (auditedMatch) {
        return {
          platform: 'audited',
          courseId: auditedMatch.resourceId,
          name: auditedMatch.name,
          term: auditedMatch.term
        }
      }
      return null
    }

    const uniqueTargets = new Map<
      string,
      { platform: 'canvas' | 'audited'; courseId: string | number; name: string; term?: string }
    >()
    const courseEntries = dayCourses.map(ev => {
      const matched = matchCourse(ev.courseName || ev.title)
      if (matched) {
        const key = `${matched.platform}:${matched.courseId}`
        if (!uniqueTargets.has(key) && uniqueTargets.size < 8) {
          uniqueTargets.set(key, matched)
        }
      }
      return { ev, matched }
    })

    const currentTerm =
      Array.from(uniqueTargets.values()).find(t => t.term)?.term ||
      [...snap.canvasCourses].sort((a, b) => (b.term || '').localeCompare(a.term || ''))[0]?.term

    // 并发执行：课程资源扫描 + 本地目录探测 + 云盘当前目录探测 + 传输中心 + 资源库 + 待办状态
    const courseItemsMap = new Map<string, AppToolCourseItem[]>()
    const courseErrorsMap = new Map<string, string>()

    const fetchCoursesPromise = deps.fetchCourseItems
      ? Promise.all(
          Array.from(uniqueTargets.entries()).map(async ([key, target]) => {
            try {
              const items = await deps.fetchCourseItems!({
                platform: target.platform,
                courseId: target.courseId,
                forceRefresh: forceRefresh || undefined
              })
              courseItemsMap.set(key, items)
            } catch (err) {
              courseErrorsMap.set(key, err instanceof Error ? err.message : String(err))
            }
          })
        )
      : Promise.resolve()

    const localPromise = deps.listLocalDownloads
      ? deps
          .listLocalDownloads({ limit: 80 })
          .catch(err => ({
            ok: false,
            rootDir: snap.localDestRoot || '系统默认下载目录/SJTU课程',
            currentDir: snap.localDestRoot || '系统默认下载目录/SJTU课程',
            exists: !isNotFoundErr(err),
            entries: [] as Array<{ name: string; relPath: string; type: 'dir' | 'file'; size?: number }>,
            error: err instanceof Error ? err.message : String(err)
          }))
      : Promise.resolve(null)

    const listCloudDriveDir = deps.listCloudDriveDir
    const cloudPromise =
      snap.cloudConnected && listCloudDriveDir
        ? (async () => {
            const configuredRoot = (snap.cloudDestRoot || '/SJTU课程').trim() || '/SJTU课程'
            const [canvasDirRes, backupDirRes] = await Promise.all([
              listCloudDriveDir('/SJTU Canvas课程')
                .then(r => ({ ok: true as const, data: r, missing: false }))
                .catch(err => ({ ok: false as const, missing: isNotFoundErr(err), error: err instanceof Error ? err.message : String(err) })),
              configuredRoot === '/SJTU Canvas课程'
                ? Promise.resolve(null)
                : listCloudDriveDir(configuredRoot)
                    .then(r => ({ ok: true as const, data: r, missing: false }))
                    .catch(err => ({ ok: false as const, missing: isNotFoundErr(err), error: err instanceof Error ? err.message : String(err) }))
            ])
            let termDirEntries: Array<{ name: string; type: 'dir' | 'file' }> | null = null
            if (canvasDirRes.ok && currentTerm) {
              const hasTerm = canvasDirRes.data.entries.some(e => e.type === 'dir' && e.name === currentTerm)
              if (hasTerm) {
                termDirEntries = await listCloudDriveDir(`/SJTU Canvas课程/${currentTerm}`)
                  .then(r => r.entries)
                  .catch(() => null)
              }
            }
            return { configuredRoot, canvasDirRes, backupDirRes, termDirEntries }
          })()
        : Promise.resolve(null)

    const transferPromise = deps.getTransferStatus
      ? deps.getTransferStatus().catch(() => null)
      : Promise.resolve(null)

    const libraryPromise = deps.queryResourceLibrary
      ? deps.queryResourceLibrary({}).catch(() => null)
      : Promise.resolve(null)

    const todosPromise = deps.queryTodos
      ? deps.queryTodos({ includeCompleted: true, source: 'all' }).catch(() => [])
      : Promise.resolve([])

    const [, localRes, cloudRes, transferRes, libraryRes, todosRes] = await Promise.all([
      fetchCoursesPromise,
      localPromise,
      cloudPromise,
      transferPromise,
      libraryPromise,
      todosPromise
    ])

    // 为当天录播（最多 6 讲）并发读取轻量内容可用性（逐字稿条数 / 官方概要 / 思维导图节点数 / PPT 切片页数）
    const lectureChecks: Array<{
      key: string
      platform: 'canvas' | 'audited'
      item: AppToolCourseItem
    }> = []
    for (const [key, target] of uniqueTargets.entries()) {
      const items = courseItemsMap.get(key) || []
      const dayVideos = items
        .filter(it => it.kind === 'video' && (it.updatedAt || '').slice(0, 10) === targetDate)
        .sort((a, b) => (a.updatedAt || '').localeCompare(b.updatedAt || ''))
      for (const v of dayVideos) {
        if (lectureChecks.length >= 6) break
        lectureChecks.push({ key, platform: target.platform, item: v })
      }
    }

    const contentSummaryByItemId = new Map<string, string>()
    if (deps.fetchLectureContent && lectureChecks.length > 0) {
      await Promise.all(
        lectureChecks.map(async ({ platform, item }) => {
          try {
            const c = await deps.fetchLectureContent!({
              platform,
              videoCourseId: item.videoCourseId,
              ivsVideoId: item.ivsVideoId,
              canvasCourseId: item.canvasCourseId,
              auditedRefId: item.auditedRefId,
              auditedVideoId: item.auditedVideoId,
              sections: ['transcript', 'summary', 'ppt']
            })
            const parts: string[] = []
            if (c.transcriptItems.length > 0) parts.push(`逐字稿 ${c.transcriptItems.length} 条`)
            if (c.officialSummary?.summary?.fullOverview) parts.push('官方概要已生成')
            const nodeCount = c.officialSummary?.mindmap?.nodes?.length || 0
            if (nodeCount > 0) parts.push(`思维导图 ${nodeCount} 个一级节点`)
            if (c.pptSlides.length > 0) parts.push(`PPT 切片 ${c.pptSlides.length} 页`)
            contentSummaryByItemId.set(
              item.id,
              parts.length > 0 ? parts.join('、') : '暂无逐字稿/概要/PPT 切片'
            )
          } catch {
            contentSummaryByItemId.set(item.id, '读取逐字稿与导图状态超时或暂不可用')
          }
        })
      )
    }

    // 汇总输出（不含任何内部 vod_*/file_*/ENOENT/404 原始编码）
    const sections: string[] = [`## ${targetDate} 课程资源核查汇总`]
    if (courseEntries.length === 0) {
      sections.push(`当天课表无排课记录（当前共缓存 ${snap.scheduleEvents.length} 条日程）。`)
    } else {
      const courseLines: string[] = [`### 当天排课（共 ${courseEntries.length} 门）`]
      for (const { ev, matched } of courseEntries) {
        const sTime = formatClock(ev.startTime)
        const eTime = formatClock(ev.endTime)
        const range = sTime && eTime ? `${sTime}–${eTime}` : ev.startTime
        if (!matched) {
          courseLines.push(`- ${ev.title}（${range}）：未在已缓存课程列表中匹配到对应线上课程`)
          continue
        }
        const key = `${matched.platform}:${matched.courseId}`
        const errMsg = courseErrorsMap.get(key)
        if (errMsg) {
          courseLines.push(`- ${ev.title}（${range}）：线上资源读取失败（${errMsg}）`)
          continue
        }
        const items = courseItemsMap.get(key) || []
        const dayVideos = items
          .filter(it => it.kind === 'video' && (it.updatedAt || '').slice(0, 10) === targetDate)
          .sort((a, b) => (a.updatedAt || '').localeCompare(b.updatedAt || ''))
        const totalVideos = items.filter(it => it.kind === 'video').length
        const totalFiles = items.filter(it => it.kind === 'file' || it.kind === 'ppt').length
        const totalAsgs = items.filter(it => it.kind === 'assignment').length

        if (dayVideos.length > 0) {
          const vidDesc = dayVideos
            .map(v => {
              const clock = formatClock(v.updatedAt) || '时段未知'
              const avail = contentSummaryByItemId.get(v.id) || '未检测逐字稿'
              return `${clock} 讲次（${avail}）`
            })
            .join('；')
          courseLines.push(
            `- ${ev.title}（${range}）：当日已上线 ${dayVideos.length} 讲录播 → ${vidDesc}；课程共有课件 ${totalFiles} 份、作业 ${totalAsgs} 项`
          )
        } else if (totalVideos > 0) {
          const latestVideoDate = items
            .filter(it => it.kind === 'video' && it.updatedAt)
            .map(it => (it.updatedAt || '').slice(0, 10))
            .sort()
            .pop()
          courseLines.push(
            `- ${ev.title}（${range}）：当日暂未发现新上线录播（该课历史共 ${totalVideos} 讲${latestVideoDate ? `，最近一讲为 ${latestVideoDate}` : ''}；课件 ${totalFiles} 份、作业 ${totalAsgs} 项）`
          )
        } else {
          courseLines.push(
            `- ${ev.title}（${range}）：无课堂录播（课件 ${totalFiles} 份、作业 ${totalAsgs} 项）`
          )
        }
      }
      sections.push(courseLines.join('\n'))
    }

    // 本地与云盘状态
    const archiveLines: string[] = ['### 本地与云盘归档状态']
    if (!localRes) {
      archiveLines.push(`- 本地目录：${snap.localDestRoot || '系统默认下载目录/SJTU课程'}（暂未挂载目录检查）`)
    } else if (localRes.exists === false || (!localRes.ok && isNotFoundErr(localRes.error))) {
      archiveLines.push(`- 本地目录：${localRes.rootDir} 尚未创建，暂无已下载文件`)
    } else if (!localRes.ok) {
      archiveLines.push(`- 本地目录：读取受阻（${localRes.error || '请检查目录权限'}）`)
    } else if (localRes.entries.length === 0) {
      archiveLines.push(`- 本地目录：${localRes.rootDir} 当前为空`)
    } else {
      let localCandidates = localRes.entries
      if (deps.listLocalDownloads && currentTerm && localRes.entries.some(e => e.type === 'dir' && e.name === 'Canvas课程')) {
        const termLocal = await deps
          .listLocalDownloads({ subDir: `Canvas课程/${currentTerm}`, limit: 80 })
          .catch(() => null)
        if (termLocal?.ok && termLocal.exists !== false && termLocal.entries.length > 0) {
          localCandidates = [...localCandidates, ...termLocal.entries]
        }
      }
      const matchedLocal = localCandidates
        .filter(e =>
          courseEntries.some(ce => {
            const needle = normalizeTitle(ce.matched?.name || ce.ev.title)
            return Boolean(needle) && normalizeTitle(e.name).includes(needle)
          })
        )
        .map(e => e.relPath)
      archiveLines.push(
        matchedLocal.length > 0
          ? `- 本地目录：${localRes.rootDir} 共 ${localRes.entries.length} 项，命中当日课程目录/文件：${matchedLocal.slice(0, 6).join('、')}`
          : `- 本地目录：${localRes.rootDir} 共 ${localRes.entries.length} 项，未发现当日课程对应目录或文件`
      )
    }

    if (!snap.cloudConnected || !cloudRes) {
      archiveLines.push('- 交大云盘：当前未连接')
    } else {
      if (cloudRes.canvasDirRes.ok) {
        const terms = cloudRes.canvasDirRes.data.entries.filter(e => e.type === 'dir').map(e => e.name)
        const hasCurrentTerm = currentTerm ? terms.includes(currentTerm) : false
        if (currentTerm && hasCurrentTerm) {
          const hitNames = (cloudRes.termDirEntries || [])
            .filter(e =>
              courseEntries.some(ce => normalizeTitle(e.name).includes(normalizeTitle(ce.matched?.name || ce.ev.title)))
            )
            .map(e => e.name)
          archiveLines.push(
            hitNames.length > 0
              ? `- 交大云盘：/SJTU Canvas课程/${currentTerm} 已存在，命中课程目录：${hitNames.slice(0, 6).join('、')}`
              : `- 交大云盘：/SJTU Canvas课程/${currentTerm} 已存在，暂未匹配到当日课程目录`
          )
        } else {
          archiveLines.push(
            `- 交大云盘：/SJTU Canvas课程 下现有目录为 ${terms.length > 0 ? terms.join('、') : '空'}${currentTerm ? `，尚未建立「${currentTerm}」归档目录` : ''}`
          )
        }
      } else if (cloudRes.canvasDirRes.missing) {
        archiveLines.push('- 交大云盘：/SJTU Canvas课程 目录尚未创建')
      } else {
        archiveLines.push('- 交大云盘：/SJTU Canvas课程 暂时无法访问')
      }
      if (cloudRes.backupDirRes) {
        if (cloudRes.backupDirRes.ok) {
          archiveLines.push(
            `- 云盘默认保存目录（${cloudRes.configuredRoot}）：已存在（${cloudRes.backupDirRes.data.entries.length} 项）`
          )
        } else if (cloudRes.backupDirRes.missing) {
          archiveLines.push(`- 云盘默认保存目录（${cloudRes.configuredRoot}）：尚未创建`)
        }
      }
    }

    if (transferRes) {
      archiveLines.push(
        transferRes.active.length > 0 || transferRes.recent.length > 0
          ? `- 传输中心：进行中 ${transferRes.active.length} 项、近期记录 ${transferRes.recent.length} 项`
          : '- 传输中心：无进行中任务或近期传输记录'
      )
    }

    if (libraryRes) {
      const subMatched = libraryRes.subscriptions.filter(s =>
        courseEntries.some(ce => normalizeTitle(s.courseName).includes(normalizeTitle(ce.matched?.name || ce.ev.title)))
      )
      archiveLines.push(
        libraryRes.subscriptions.length === 0
          ? '- 资源库：当前无课程自动订阅'
          : subMatched.length > 0
            ? `- 资源库：共 ${libraryRes.subscriptions.length} 个订阅，当日课程已订阅：${subMatched.map(s => s.courseName).join('、')}`
            : `- 资源库：共 ${libraryRes.subscriptions.length} 个订阅，当日课程暂未开启自动订阅`
      )
    }
    sections.push(archiveLines.join('\n'))

    // 当日截止作业与考试提醒（明确提交状态）
    const ddlLines: string[] = []
    const todoMap = new Map<string, TodoItem>()
    for (const t of todosRes || []) todoMap.set(t.id, t)
    for (const ev of dayEvents) {
      const clock = formatClock(ev.endTime || ev.startTime)
      const todo = todoMap.get(`${ev.type}_${ev.id}`)
      const statusText =
        ev.type === 'exam'
          ? '考试日程'
          : formatSubStatus(ev.submissionStatus, todo?.submitted || todo?.completed)
      ddlLines.push(
        `- [${ev.type === 'exam' ? '考试' : '作业'}] ${ev.courseName ? `${ev.courseName} · ` : ''}${ev.title}${clock ? `（${clock} 截止）` : ''} — ${statusText}`
      )
    }
    if (ddlLines.length > 0) {
      sections.push(`### 当日截止作业与考试\n${ddlLines.join('\n')}`)
    }

    sections.push(
      '提示：如用户需要下载当日录播/课件，可先告知已核查到可下载内容并询问保存去向，用户同意后再通过 `get_course_items`（将直接命中 5 分钟缓存）配合 `queue_download` 发起确认卡。回复时请不要暴露内部编号或系统错误码。'
    )
    return sections.join('\n\n').slice(0, MAX_TOOL_OUTPUT_CHARS)
  }

  if (name === 'query_schedule') {
    const type = String(args.type || 'all')
    const startDate = String(args.start_date || '').trim()
    const endDate = String(args.end_date || '').trim()
    const q = String(args.query || '').trim().toLowerCase()

    let scheduleSource = snap.scheduleEvents
    if (scheduleSource.length === 0 && snap.loggedIn && deps.fetchScheduleFallback) {
      const liveEvents = await deps.fetchScheduleFallback().catch(() => [])
      if (liveEvents.length > 0) {
        scheduleSource = liveEvents
      }
    }

    const filtered = scheduleSource.filter(ev => {
      if (type !== 'all' && ev.type !== type) return false
      const day = (ev.startTime || '').slice(0, 10)
      if (startDate && day && day < startDate) return false
      if (endDate && day && day > endDate) return false
      if (q) {
        const hay = `${ev.title} ${ev.courseName || ''} ${ev.location || ''} ${ev.teacher || ''}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })

    if (filtered.length === 0) {
      return `未找到符合条件的日程记录（当前共缓存 ${scheduleSource.length} 条日程；如需查往期学期课表/考试/作业，可改用 query_history_schedule）。`
    }

    const sorted = [...filtered].sort((a, b) => (a.startTime || '').localeCompare(b.startTime || ''))
    const lines = sorted.slice(0, 50).map(ev => {
      const status = ev.submissionStatus ? ` [${ev.submissionStatus}]` : ''
      const loc = ev.location ? ` @${ev.location}` : ''
      const course = ev.courseName && ev.courseName !== ev.title ? ` (${ev.courseName})` : ''
      return `- [${ev.type}] ${ev.startTime}${ev.endTime ? ` ~ ${ev.endTime}` : ''} | ${ev.title}${course}${loc}${status}`
    })
    return `共命中 ${sorted.length} 条日程（展示前 ${Math.min(sorted.length, 50)} 条）：\n${lines.join('\n')}`.slice(
      0,
      MAX_TOOL_OUTPUT_CHARS
    )
  }

  if (name === 'query_history_schedule') {
    const startDate = String(args.start_date || '').trim()
    const endDate = String(args.end_date || '').trim()
    if (!isValidDateKey(startDate) || !isValidDateKey(endDate) || startDate > endDate) {
      return '参数错误：请提供合法的起始与结束日期（YYYY-MM-DD，且 start_date ≤ end_date）。'
    }
    if (!deps.queryHistorySchedule) {
      return '当前环境暂未挂载历史日程回溯接口。'
    }
    const type = String(args.type || 'all')
    const q = String(args.query || '').trim().toLowerCase()
    const res = await deps.queryHistorySchedule({ startDate, endDate })
    if (!res.ok) {
      return res.error || '查询历史日程失败'
    }
    const filtered = res.events.filter(ev => {
      if (type !== 'all' && ev.type !== type) return false
      if (q) {
        const hay = `${ev.title} ${ev.courseName || ''} ${ev.location || ''} ${ev.teacher || ''}`.toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
    if (filtered.length === 0) {
      return `${startDate} 至 ${endDate} 区间内未找到符合条件的日程记录${res.partial ? '（部分数据源超时）' : ''}。`
    }
    const sorted = [...filtered].sort((a, b) => (a.startTime || '').localeCompare(b.startTime || ''))
    const lines = sorted.slice(0, 80).map(ev => {
      const status = ev.submissionStatus ? ` [${ev.submissionStatus}]` : ''
      const loc = ev.location ? ` @${ev.location}` : ''
      const course = ev.courseName && ev.courseName !== ev.title ? ` (${ev.courseName})` : ''
      return `- [${ev.type}] ${ev.startTime}${ev.endTime ? ` ~ ${ev.endTime}` : ''} | ${ev.title}${course}${loc}${status}`
    })
    const partialNote = res.partial ? '\n（提示：部分远程平台接口响应较慢，已返回已成功拉取的记录。）' : ''
    return `区间 ${startDate} ~ ${endDate} 共命中 ${sorted.length} 条日程（展示前 ${Math.min(sorted.length, 80)} 条）：\n${lines.join('\n')}${partialNote}`.slice(
      0,
      MAX_TOOL_OUTPUT_CHARS
    )
  }

  if (name === 'read_course_document') {
    const source = args.source === 'local' ? 'local' : args.source === 'canvas' ? 'canvas' : null
    if (!source) return '参数错误：source 必须为 local 或 canvas。'
    if (!deps.readCourseDocument) return '当前环境暂未挂载课件文档正文提取服务。'
    const relPath = typeof args.rel_path === 'string' ? args.rel_path.trim() : undefined
    const fileUrl = typeof args.file_url === 'string' ? args.file_url.trim() : undefined
    const fileId = typeof args.file_id === 'string' ? args.file_id.trim() : undefined
    const courseId = typeof args.course_id === 'string' ? args.course_id.trim() : undefined
    const fileName = typeof args.file_name === 'string' ? args.file_name.trim() : undefined
    if (source === 'local' && !relPath) {
      return '参数不足：读取本地课件时必须提供相对于课程下载根目录的 rel_path。'
    }
    if (source === 'canvas' && !fileUrl && !fileId) {
      return '参数不足：读取 Canvas 线上课件时请提供 file_id 或 file_url。'
    }
    const startChar = Math.max(0, Math.floor(Number(args.start_char) || 0))
    const maxChars = Math.max(500, Math.min(12_000, Math.floor(Number(args.max_chars) || 6000)))
    const res = await deps.readCourseDocument({ source, relPath, fileUrl, fileId, courseId, fileName })
    if (!res.ok || !res.text) {
      return res.error || '未能提取该课件文档的正文内容。'
    }
    const totalChars = res.text.length
    const slice = res.text.slice(startChar, startChar + maxChars)
    const endChar = startChar + slice.length
    const header = `文档：${res.fileName || fileName || relPath || fileId || '课件'}${res.pageCount ? `（共 ${res.pageCount} 页）` : ''}｜当前字符范围：${startChar + 1}~${endChar} / 共 ${totalChars} 字`
    const moreHint =
      endChar < totalChars
        ? `\n\n（后续还有 ${totalChars - endChar} 字，可传 start_char=${endChar} 继续翻页读取。）`
        : ''
    return `${header}\n\n${slice}${moreHint}`.slice(0, MAX_TOOL_OUTPUT_CHARS + 2500)
  }

  if (name === 'search_lecture_content') {
    const platform = String(args.platform || '') as 'canvas' | 'audited'
    if (platform !== 'canvas' && platform !== 'audited') {
      return 'platform 必须为 canvas 或 audited。'
    }
    if (!deps.fetchLectureContent) {
      return '当前环境暂不支持在线拉取讲次内容。'
    }
    const q = String(args.query || '').trim()
    const validSections = new Set(['transcript', 'summary', 'ppt'])
    const rawSections = Array.isArray(args.sections)
      ? args.sections.map(s => String(s || '').trim().toLowerCase()).filter(s => validSections.has(s))
      : []
    const requestedSections = (
      rawSections.length > 0 ? rawSections : ['transcript', 'summary']
    ) as Array<'transcript' | 'summary' | 'ppt'>
    const startIndex = Math.max(0, Math.floor(Number(args.start_index) || 0))
    const rawCount = Number(args.count)
    const count = Number.isFinite(rawCount) && rawCount > 0 ? Math.min(120, Math.max(5, Math.floor(rawCount))) : 35

    const data = await deps.fetchLectureContent({
      platform,
      videoCourseId: args.video_course_id ? String(args.video_course_id) : undefined,
      ivsVideoId: args.ivs_video_id ? String(args.ivs_video_id) : undefined,
      canvasCourseId: args.canvas_course_id ? String(args.canvas_course_id) : undefined,
      auditedRefId: args.audited_ref_id ? Number(args.audited_ref_id) : undefined,
      auditedVideoId: args.audited_video_id ? Number(args.audited_video_id) : undefined,
      query: q || undefined,
      sections: requestedSections
    })

    const parts: string[] = []
    if (requestedSections.includes('summary')) {
      if (data.officialSummary?.summary?.fullOverview) {
        parts.push(`【官方概要】\n${data.officialSummary.summary.fullOverview}`)
      }
      if (data.officialSummary?.mindmap?.nodes?.length) {
        parts.push(`【思维导图】\n${formatMindmapOutlineMarkdown(data.officialSummary.mindmap.nodes).slice(0, 2500)}`)
      }
    }
    if (requestedSections.includes('ppt') && data.pptSlides.length > 0) {
      const pptLines = data.pptSlides
        .filter(s => s.text.trim())
        .filter(s => !q || s.text.toLowerCase().includes(q.toLowerCase()))
        .slice(0, 25)
        .map(s => `[PPT 第 ${s.page} 页] ${s.text.trim()}`)
      if (pptLines.length > 0) parts.push(`【PPT 要点】\n${pptLines.join('\n')}`)
    }
    if (requestedSections.includes('transcript') && data.transcriptItems.length > 0) {
      const pool = q
        ? data.transcriptItems.filter(s => s.text.toLowerCase().includes(q.toLowerCase()))
        : data.transcriptItems
      const totalSegs = pool.length
      const matched = pool.slice(startIndex, startIndex + count)
      if (matched.length > 0) {
        const endIdx = startIndex + matched.length
        const hasMore = endIdx < totalSegs
        const pageNote = hasMore
          ? `\n（提示：当前返回第 ${startIndex + 1}–${endIdx}/${totalSegs} 段；可传 start_index=${endIdx} 继续翻页，如需导出完整 .srt 字幕或完整 .md 逐字稿请调用 export_lecture_transcript，严禁将此节选写入 export_markdown_note。）`
          : ''
        parts.push(
          `【语音逐字稿${q ? `（关键词「${q}」命中 ${startIndex + 1}–${endIdx}/${totalSegs} 段）` : `（第 ${startIndex + 1}–${endIdx}/${totalSegs} 段）`}】\n` +
            matched.map(s => `[${formatTimelineMs(s.startTime)}] ${s.text.trim()}`).join('\n') +
            pageNote
        )
      }
    }
    return (parts.join('\n\n') || '未查询到该讲次的逐字稿、PPT 文字或官方概要。').slice(0, MAX_TOOL_OUTPUT_CHARS)
  }

  if (name === 'list_cloud_drive') {
    const rawPath = String(args.path || '/').trim() || '/'
    const normalizedPath = `/${rawPath.replace(/^\/+/, '').replace(/\/+$/, '')}`
    if (normalizedPath.includes('..')) {
      return '非法云盘路径：不允许包含上级目录引用。'
    }
    if (!deps.listCloudDriveDir) {
      return snap.cloudConnected
        ? `交大云盘已连接（默认根目录 ${snap.cloudDestRoot || '/SJTU课程'}），但当前环境未挂载实时列目录桥接。`
        : '交大云盘当前未连接，可先前往「账号与云盘」一键免密连接。'
    }
    const includeSpace = args.include_space === true
    const res = await deps.listCloudDriveDir(normalizedPath, { includeSpace })
    const lines: string[] = [`云盘目录：${res.path}`]
    if (res.space && res.space.capacityBytes > 0) {
      lines.push(
        `空间占用：${formatBytes(res.space.usedBytes)} / ${formatBytes(res.space.capacityBytes)}`
      )
    }
    if (res.entries.length === 0) {
      lines.push('（当前目录为空）')
    } else {
      for (const entry of res.entries.slice(0, 50)) {
        const sizeLabel = entry.type === 'file' && entry.size ? ` (${formatBytes(entry.size)})` : ''
        lines.push(`- [${entry.type === 'dir' ? '目录' : '文件'}] ${entry.name}${sizeLabel}`)
      }
    }
    return lines.join('\n').slice(0, MAX_TOOL_OUTPUT_CHARS)
  }

  if (name === 'get_transfer_status') {
    if (deps.getTransferStatus) {
      const st = await deps.getTransferStatus()
      const parts: string[] = []
      if (st.active.length > 0) {
        parts.push(
          `【进行中任务 (${st.active.length})】\n` +
            st.active
              .slice(0, 20)
              .map(
                t =>
                  `- ${t.fileName} | id=${t.taskId} | 状态=${t.status}${
                    typeof t.percent === 'number' ? ` (${Math.round(t.percent)}%)` : ''
                  }`
              )
              .join('\n')
        )
      } else {
        parts.push('【进行中任务】当前无活动下载任务。')
      }
      if (st.recent.length > 0) {
        parts.push(
          `【近期传输记录 (${st.recent.length})】\n` +
            st.recent
              .slice(0, 15)
              .map(r => `- ${r.fileName}${r.courseName ? ` (${r.courseName})` : ''} | ${r.status}`)
              .join('\n')
        )
      }
      return parts.join('\n\n').slice(0, MAX_TOOL_OUTPUT_CHARS)
    }
    if (snap.recentDownloads.length === 0) {
      return '当前暂无进行中或近期的传输记录。'
    }
    return snap.recentDownloads
      .slice(0, 20)
      .map(d => `- ${d.fileName}${d.courseName ? ` (${d.courseName})` : ''} | ${d.status}`)
      .join('\n')
  }

  if (name === 'query_todos') {
    const includeCompleted = args.include_completed !== false
    const source = (String(args.source || 'all') as 'all' | 'manual' | 'canvas' | 'exam')
    const q = String(args.query || '').trim().toLowerCase()
    const items = deps.queryTodos
      ? await deps.queryTodos({ includeCompleted, source, query: q || undefined })
      : (snap.manualTodos || []).filter(t => {
          if (!includeCompleted && t.completed) return false
          if (source !== 'all' && t.source !== source) return false
          if (q) {
            const hay = `${t.title} ${t.courseName || ''} ${t.dueAt || ''}`.toLowerCase()
            if (!hay.includes(q)) return false
          }
          return true
        })
    if (items.length === 0) {
      return '未查询到符合条件的待办事项。'
    }
    return `共找到 ${items.length} 条待办（展示前 ${Math.min(items.length, 40)} 条）：\n${items
      .slice(0, 40)
      .map(
        t =>
          `- [${t.completed ? '已完成' : '待完成'}] (${t.source}) id=${t.id} | ${t.title}${t.courseName ? ` | 课程:${t.courseName}` : ''}${t.dueAt ? ` | 截止:${t.dueAt}` : ''}`
      )
      .join('\n')}`.slice(0, MAX_TOOL_OUTPUT_CHARS)
  }

  if (name === 'query_journal') {
    const q = String(args.query || '').trim()
    const startDate = String(args.start_date || '').trim() || undefined
    const endDate = String(args.end_date || '').trim() || undefined
    const mood = typeof args.mood === 'string' && VALID_JOURNAL_MOODS.has(args.mood) ? (args.mood as JournalMood) : undefined
    const tag = String(args.tag || '').trim() || undefined
    const limit = Math.max(1, Math.min(Number(args.limit) || 15, 40))

    if (deps.queryJournals) {
      const entries = await deps.queryJournals({ query: q || undefined, startDate, endDate, mood, tag, limit })
      if (entries.length === 0) {
        return '所选条件下暂无每日日记记录。'
      }
      return `共检索到 ${entries.length} 篇每日日记：\n${entries
        .map(e => {
          const moodLabel = e.mood ? `${JOURNAL_MOOD_META[e.mood].emoji}${JOURNAL_MOOD_META[e.mood].label}` : '未标心情'
          const tagsLabel = e.tags.length > 0 ? ` | 标签:${e.tags.map(t => `#${t}`).join(' ')}` : ''
          return `### ${e.dateKey} (${moodLabel}${tagsLabel})\n${e.content.trim().slice(0, 1200) || '（无正文）'}`
        })
        .join('\n\n')}`.slice(0, MAX_TOOL_OUTPUT_CHARS)
    }

    const fallback = (snap.journalEntries || []).filter(j => {
      if (startDate && j.dateKey < startDate) return false
      if (endDate && j.dateKey > endDate) return false
      if (mood && j.mood !== mood) return false
      if (tag && !j.tags.includes(tag)) return false
      if (q && !`${j.dateKey} ${j.excerpt} ${j.tags.join(' ')}`.toLowerCase().includes(q.toLowerCase())) return false
      return true
    })
    if (fallback.length === 0) return '当前暂无匹配的每日日记摘要。'
    return fallback
      .slice(0, limit)
      .map(j => `- ${j.dateKey} [${j.mood ? JOURNAL_MOOD_META[j.mood].label : '日记'}]: ${buildJournalExcerpt(j.excerpt, 160)}`)
      .join('\n')
  }

  if (name === 'query_resource_library') {
    const q = String(args.query || '').trim()
    if (!deps.queryResourceLibrary) {
      return '当前环境暂未连接资源库目录索引。'
    }
    const res = await deps.queryResourceLibrary({ query: q || undefined })
    const parts: string[] = []
    if (res.subscriptions.length > 0) {
      parts.push(
        `【已订阅课程 (${res.subscriptions.length})】\n` +
          res.subscriptions
            .slice(0, 30)
            .map(s => `- [${s.platform}] ${s.courseName} | 已归档 ${s.resourceCount} 项 | 自动同步=${s.enabled ? '开启' : '暂停'}`)
            .join('\n')
      )
    }
    if (res.matchedResources.length > 0) {
      parts.push(
        `【已归档资源 (${res.matchedResources.length})】\n` +
          res.matchedResources
            .slice(0, 30)
            .map(r => `- ${r.courseName} / ${r.fileName} (${r.status})`)
            .join('\n')
      )
    }
    return parts.join('\n\n') || '资源库当前为空，暂无已订阅课程或归档文件。'
  }

  if (name === 'get_sanitized_logs') {
    const rawLimit = Number(args.limit)
    const limit = Number.isFinite(rawLimit) ? Math.min(200, Math.max(10, Math.round(rawLimit))) : 80
    const text = deps.getSanitizedLogs?.(limit)?.trim()
    return text || '当前暂无可用的脱敏运行日志。'
  }

  if (name === 'search_cloud_drive') {
    const keyword = String(args.keyword || '').trim()
    if (!keyword) return '请输入有效的搜索关键词。'
    if (!deps.searchCloudDrive) {
      return snap.cloudConnected ? '当前环境暂未挂载云盘全局搜索服务。' : '交大云盘尚未连接，请先在设置或云盘页免密连接。'
    }
    const rawLimit = Number(args.limit)
    const limit = Number.isFinite(rawLimit) ? Math.min(50, Math.max(1, Math.round(rawLimit))) : 20
    const hits = await deps.searchCloudDrive({ keyword, limit })
    if (hits.length === 0) return `交大云盘中未搜到包含「${keyword}」的文件或文件夹。`
    return `云盘全局搜索「${keyword}」命中 ${hits.length} 项：\n${hits
      .map(it => `- [${it.type === 'dir' ? '目录' : '文件'}] ${it.path}${it.type === 'file' && it.size ? ` (${formatBytes(it.size)})` : ''}`)
      .join('\n')}`.slice(0, MAX_TOOL_OUTPUT_CHARS)
  }

  if (name === 'list_cloud_trash') {
    if (!deps.listCloudTrash) {
      return snap.cloudConnected ? '当前环境暂未挂载云盘回收站查询服务。' : '交大云盘尚未连接。'
    }
    const page = Math.max(1, Math.round(Number(args.page) || 1))
    const items = await deps.listCloudTrash({ page })
    if (items.length === 0) return '交大云盘回收站当前为空。'
    return `交大云盘回收站第 ${page} 页（${items.length} 项）：\n${items
      .slice(0, 40)
      .map(it => `- [${it.type === 'dir' ? '目录' : '文件'}] id=${it.id} | ${it.name} | 原路径:${it.path}`)
      .join('\n')}`.slice(0, MAX_TOOL_OUTPUT_CHARS)
  }

  if (name === 'list_local_downloads') {
    if (!deps.listLocalDownloads) {
      return `当前课程下载目录为：${snap.localDestRoot || '系统下载目录/SJTU课程'}（暂未挂载本地列目录桥接）。`
    }
    const subDir = typeof args.sub_dir === 'string' ? args.sub_dir.trim() : ''
    const query = typeof args.query === 'string' ? args.query.trim() : ''
    const rawLimit = Number(args.limit)
    const limit = Number.isFinite(rawLimit) ? Math.min(120, Math.max(1, Math.round(rawLimit))) : 50
    const res = await deps.listLocalDownloads({ subDir: subDir || undefined, query: query || undefined, limit })
    if (res.exists === false) return `课程下载目录（${res.rootDir}）尚未创建，目前还没有已下载文件。`
    if (!res.ok) return res.error || '读取本地课程目录失败'
    if (res.entries.length === 0) return `目录「${res.currentDir}」暂无匹配的文件或子文件夹。`
    return `课程下载目录（${res.currentDir}，共展示 ${res.entries.length} 项）：\n${res.entries
      .map(e => `- [${e.type === 'dir' ? '目录' : '文件'}] ${e.relPath}${e.type === 'file' && typeof e.size === 'number' ? ` (${formatBytes(e.size)})` : ''}`)
      .join('\n')}`.slice(0, MAX_TOOL_OUTPUT_CHARS)
  }

  if (name === 'fetch_jiaowu_schedule') {
    if (!deps.fetchJiaowuSchedule) {
      return '当前环境暂未挂载实时教务课表接口。'
    }
    const xnm = typeof args.xnm === 'string' && args.xnm.trim() ? args.xnm.trim() : undefined
    const xqm = typeof args.xqm === 'string' && args.xqm.trim() ? args.xqm.trim() : undefined
    const res = await deps.fetchJiaowuSchedule({ xnm, xqm })
    if (!res.ok) return res.error || '获取教务课表失败'
    const courses = res.courses || []
    if (courses.length === 0) return `教务平台（${res.termTitle || '所选学期'}）暂无排课记录。`
    const weekNames = ['', '周一', '周二', '周三', '周四', '周五', '周六', '周日']
    return `教务实时课表（${res.termTitle || '当前学期'} · ${courses.length} 条排课）：\n${courses
      .slice(0, 60)
      .map(c => `- ${c.kcmc} | ${weekNames[c.dayOfWeek || 0] || ''} 第${c.periodRange || '?'}节 | ${c.weeks || ''} | ${c.location || '未排教室'} | ${c.teacher || ''}`)
      .join('\n')}`.slice(0, MAX_TOOL_OUTPUT_CHARS)
  }

  if (name === 'get_canvas_assignment_detail') {
    const courseId = String(args.course_id || '').trim()
    if (!courseId) return '请提供 Canvas 课程 ID。'
    if (!deps.getCanvasAssignmentDetail) return '当前环境暂未挂载 Canvas 作业详情接口。'
    const res = await deps.getCanvasAssignmentDetail({
      courseId,
      assignmentId: args.assignment_id ? String(args.assignment_id).trim() : undefined,
      query: typeof args.query === 'string' ? args.query.trim() || undefined : undefined
    })
    if (!res.ok) return res.error || '获取 Canvas 作业详情失败'
    if (res.assignments.length === 0) return `课程 #${courseId} 暂无匹配的作业信息。`
    return `Canvas 课程 #${courseId} 作业详情（${res.assignments.length} 项）：\n${res.assignments
      .slice(0, 20)
      .map(a => {
        const status = a.submitted ? (a.score != null ? `已评分(${a.score}/${a.pointsPossible ?? '-'})` : '已提交') : '未提交'
        return `### ${a.name} (ID: ${a.id})\n- 截止：${a.dueAt || '无'} | 满分：${a.pointsPossible ?? '-'} | 状态：${status}\n- 要求：${a.descriptionText?.trim() || '（教师未填写正文说明）'}`
      })
      .join('\n\n')}`.slice(0, MAX_TOOL_OUTPUT_CHARS)
  }

  if (name === 'get_canvas_announcements') {
    if (!deps.getCanvasAnnouncements) return '当前环境暂未挂载 Canvas 课程公告服务。'
    const ids = new Set<number>()
    if (args.course_id) {
      const n = Number(args.course_id)
      if (Number.isFinite(n) && n > 0) ids.add(n)
    }
    if (Array.isArray(args.course_ids)) {
      for (const raw of args.course_ids) {
        const n = Number(raw)
        if (Number.isFinite(n) && n > 0) ids.add(n)
      }
    }
    const courseNameById: Record<number, string> = {}
    let canvasList = snap.canvasCourses
    if (ids.size === 0 && canvasList.length === 0 && snap.loggedIn && deps.fetchCoursesFallback) {
      const live = await deps.fetchCoursesFallback('canvas').catch(() => [])
      canvasList = live.map(c => ({ id: Number(c.id), name: c.name, teacher: c.teacher, term: c.term }))
    }
    for (const c of canvasList) {
      const cidNum = Number(c.id)
      if (!Number.isFinite(cidNum) || cidNum <= 0) continue
      courseNameById[cidNum] = c.name
      if (ids.size === 0) ids.add(cidNum)
    }
    if (ids.size === 0) return '暂无可查询的 Canvas 课程，请先加载课程列表或传入 course_id。'
    const startDate = typeof args.start_date === 'string' && args.start_date.trim() ? args.start_date.trim() : undefined
    const q = typeof args.query === 'string' ? args.query.trim().toLowerCase() : ''
    const items = await deps.getCanvasAnnouncements({
      courseIds: Array.from(ids).slice(0, 40),
      startDate,
      courseNameById
    })
    const filtered = q
      ? items.filter(a => `${a.title} ${a.messageText} ${a.courseName || ''}`.toLowerCase().includes(q))
      : items
    if (filtered.length === 0) return '所选课程近期暂无匹配的公告。'
    return `共查询到 ${filtered.length} 条课程公告（展示前 ${Math.min(filtered.length, 25)} 条）：\n${filtered
      .slice(0, 25)
      .map(a => {
        const cLabel = a.courseName || courseNameById[a.courseId] || `课程 #${a.courseId}`
        const excerpt = a.messageText ? `\n  ${a.messageText.slice(0, 240)}` : ''
        return `- [${cLabel}] ${a.title} (${(a.postedAt || '').slice(0, 16)})${a.authorName ? ` · ${a.authorName}` : ''}${excerpt}`
      })
      .join('\n')}`.slice(0, MAX_TOOL_OUTPUT_CHARS)
  }

  if (name === 'get_canvas_grades') {
    if (!deps.getCanvasGrades) return '当前环境暂未挂载 Canvas 成绩查询服务。'
    const courseId = args.course_id ? Number(args.course_id) : undefined
    const grades = await deps.getCanvasGrades({
      courseId: courseId && Number.isFinite(courseId) && courseId > 0 ? courseId : undefined
    })
    if (grades.length === 0) return '暂未查询到 Canvas 课程成绩记录。'
    if (courseId && grades[0]?.items) {
      const g = grades[0]
      const gradeItems = g.items || []
      const head = `课程「${g.courseName}」总评：当前得分=${g.currentScore ?? '暂无'}${g.currentGrade ? ` (${g.currentGrade})` : ''}｜最终得分=${g.finalScore ?? '暂无'}`
      const rows = gradeItems.slice(0, 40).map(it => {
        const scoreText = it.score !== null && it.score !== undefined ? `${it.score}/${it.pointsPossible ?? '-'}` : (it.workflowState === 'submitted' ? '已提交待批改' : '未评分')
        const flags = [it.late ? '迟交' : '', it.missing ? '缺交' : ''].filter(Boolean).join('·')
        const commentText =
          it.comments && it.comments.length > 0
            ? ` | 评语:${it.comments[it.comments.length - 1].comment.slice(0, 80)}`
            : ''
        return `- ${it.name} | 得分:${scoreText}${flags ? ` [${flags}]` : ''}${it.dueAt ? ` | 截止:${it.dueAt.slice(0, 16)}` : ''}${commentText}`
      })
      return `${head}\n各项成绩（共 ${gradeItems.length} 项）：\n${rows.join('\n')}`.slice(0, MAX_TOOL_OUTPUT_CHARS)
    }
    return `Canvas 课程总评概览（共 ${grades.length} 门）：\n${grades
      .slice(0, 40)
      .map(
        g =>
          `- [${g.courseId}] ${g.courseName}${g.term ? ` (${g.term})` : ''} | 当前总评=${g.currentScore ?? '暂无'}${g.currentGrade ? ` (${g.currentGrade})` : ''}`
      )
      .join('\n')}`.slice(0, MAX_TOOL_OUTPUT_CHARS)
  }

  if (name === 'get_canvas_inbox') {
    if (!deps.getCanvasInbox) return '当前环境暂未挂载 Canvas 课程消息服务。'
    const validScopes = new Set(['inbox', 'unread', 'starred', 'sent', 'archived'])
    const rawScope = typeof args.scope === 'string' ? args.scope.trim() : 'inbox'
    const scope = (validScopes.has(rawScope) ? rawScope : 'inbox') as
      | 'inbox'
      | 'unread'
      | 'starred'
      | 'sent'
      | 'archived'
    const limit = Math.max(1, Math.min(50, Math.floor(Number(args.limit) || 20)))
    const q = typeof args.query === 'string' ? args.query.trim().toLowerCase() : ''
    const res = await deps.getCanvasInbox({ scope, limit })
    const filtered = q
      ? res.conversations.filter(c =>
          `${c.subject} ${c.lastMessage} ${c.contextName || ''} ${c.participants.join(' ')}`
            .toLowerCase()
            .includes(q)
        )
      : res.conversations
    if (filtered.length === 0) return `Canvas 课程消息（${scope}）暂无匹配记录。`
    return `Canvas 课程消息（共 ${filtered.length} 条，未读 ${res.unreadCount} 条）：\n${filtered
      .slice(0, 30)
      .map(
        c =>
          `- [${c.workflowState === 'unread' ? '未读' : '已读'}] ${c.subject}${c.contextName ? ` (${c.contextName})` : ''}${c.lastMessageAt ? ` · ${c.lastMessageAt.slice(0, 16)}` : ''}\n  ${c.lastMessage.slice(0, 180)}`
      )
      .join('\n')}`.slice(0, MAX_TOOL_OUTPUT_CHARS)
  }

  if (name === 'get_canvas_course_extras') {
    const courseId = Number(args.course_id)
    if (!Number.isFinite(courseId) || courseId <= 0) return '请提供合法的 Canvas 课程 ID。'
    if (!deps.getCanvasCourseExtras) return '当前环境暂未挂载 Canvas 讨论/测验/页面查询服务。'
    const rawKind = typeof args.kind === 'string' ? args.kind.trim() : 'all'
    const kind = (['all', 'discussions', 'quizzes', 'pages', 'syllabus'].includes(rawKind) ? rawKind : 'all') as
      | 'all'
      | 'discussions'
      | 'quizzes'
      | 'pages'
      | 'syllabus'
    const pageUrl = typeof args.page_url === 'string' && args.page_url.trim() ? args.page_url.trim() : undefined
    const res = await deps.getCanvasCourseExtras({ courseId, kind, pageUrl })
    if (res.pageDetail) {
      return `【课程页面：${res.pageDetail.title}】\n更新时间：${res.pageDetail.updatedAt || '未知'}\n\n${res.pageDetail.bodyText || '（页面正文为空）'}`.slice(
        0,
        MAX_TOOL_OUTPUT_CHARS
      )
    }
    const parts: string[] = []
    if (res.syllabusText && res.syllabusText.trim()) {
      parts.push(`【课程教学大纲】\n${res.syllabusText.trim().slice(0, 2500)}`)
    }
    if (res.discussions.length > 0) {
      parts.push(
        `【讨论区 (${res.discussions.length})】\n` +
          res.discussions
            .slice(0, 20)
            .map(
              d =>
                `- ${d.pinned ? '[置顶] ' : ''}${d.title}（${d.replyCount} 条回复${d.lastReplyAt ? ` · 最新 ${d.lastReplyAt.slice(0, 16)}` : ''}）${d.messageText ? `\n  ${d.messageText.slice(0, 160)}` : ''}`
            )
            .join('\n')
      )
    }
    if (res.quizzes.length > 0) {
      parts.push(
        `【在线测验 (${res.quizzes.length})】\n` +
          res.quizzes
            .slice(0, 20)
            .map(
              q =>
                `- ${q.title}${q.questionCount ? ` | ${q.questionCount} 题` : ''}${q.pointsPossible != null ? ` | 满分 ${q.pointsPossible}` : ''}${q.dueAt ? ` | 截止 ${q.dueAt.slice(0, 16)}` : ''}`
            )
            .join('\n')
      )
    }
    if (res.pages.length > 0) {
      parts.push(
        `【课程页面 (${res.pages.length})】\n` +
          res.pages
            .slice(0, 25)
            .map(p => `- ${p.title} (page_url=${p.url}${p.updatedAt ? `, 更新:${p.updatedAt.slice(0, 10)}` : ''})`)
            .join('\n')
      )
    }
    return (parts.join('\n\n') || `课程 #${courseId} 暂无讨论区、在线测验、课程页面或教学大纲。`).slice(
      0,
      MAX_TOOL_OUTPUT_CHARS
    )
  }

  if (name === 'discover_campus_activities') {
    if (!deps.discoverCampusActivities) return '当前环境暂未挂载校园讲座与活动发现服务。'
    const rawCh = typeof args.channel === 'string' ? args.channel.trim() : 'academic'
    const channel: CampusActivityChannel =
      rawCh === 'dekt' || rawCh === 'xsjj' ? rawCh : 'academic'
    const categoryId =
      typeof args.category_id === 'number' && Number.isFinite(args.category_id) && args.category_id > 0
        ? Math.floor(args.category_id)
        : undefined
    const keyword = typeof args.keyword === 'string' && args.keyword.trim() ? args.keyword.trim() : undefined
    const onlyAvailable = args.only_available === true
    const page = Math.max(1, Math.min(20, Math.floor(Number(args.page) || 1)))
    const res = await deps.discoverCampusActivities({ channel, categoryId, keyword, onlyAvailable, page })
    if (!res.ok) return res.error || '查询校园讲座与活动失败'
    if (res.items.length === 0) {
      return `在「${channel === 'dekt' ? '第二课堂' : channel === 'xsjj' ? '学思进阶' : '交大之声'}」中暂未找到匹配的近期活动。`
    }
    const channelLabel = channel === 'dekt' ? '第二课堂' : channel === 'xsjj' ? '学思进阶' : '交大之声'
    return `${channelLabel} 第 ${res.page} 页共命中 ${res.items.length} 项活动${res.total ? `（总计 ${res.total} 项）` : ''}：\n${res.items
      .slice(0, 25)
      .map(it => {
        const meta = [
          it.startTime ? `时间:${it.startTime}${it.endTime ? `~${it.endTime.slice(11) || it.endTime}` : ''}` : '',
          it.location ? `地点:${it.location}` : '',
          it.sponsor ? `主办:${it.sponsor}` : '',
          it.presenter ? `主讲:${it.presenter}` : '',
          it.remainingQuota != null ? `剩余名额:${it.remainingQuota}${it.quota ? `/${it.quota}` : ''}` : '',
          it.admissionMode ? `录取:${it.admissionMode}` : '',
          it.htmlUrl ? `链接:${it.htmlUrl}` : ''
        ].filter(Boolean)
        return `- ${it.title} | ${meta.join(' | ')}`
      })
      .join('\n')}`.slice(0, MAX_TOOL_OUTPUT_CHARS)
  }

  if (name === 'get_app_settings') {
    return [
      `外观主题：${snap.theme === 'light' ? '浅色 (light)' : snap.theme === 'system' ? '跟随系统 (system)' : '深色 (dark)'}`,
      `课程下载目录：${snap.localDestRoot || '系统下载目录/SJTU课程'}`,
      `云盘保存目录：${snap.cloudDestRoot || '/SJTU课程'}`,
      `默认保存方式：${snap.downloadMode || 'local'}`,
      `并发下载数：${snap.concurrency ?? 3}`,
      `限速设置：${snap.maxDownloadSpeedKBps ? `${snap.maxDownloadSpeedKBps} KB/s` : '不限速 (0)'}`,
      `DDL 截止提醒：${snap.ddlReminderEnabled === false ? '关闭' : `开启（提前 ${snap.ddlReminderHoursBefore ?? 24} 小时）`}`,
      `默认 AI 服务：${snap.aiProviderPreset || 'qoder'} / 模型=${snap.aiModel || '自动选择'}`,
      `PPT 保留原图：${snap.pptSaveImages ? '开启' : '关闭'}｜自动更新下载：${snap.autoDownloadUpdate === false ? '关闭' : '开启'}｜重名策略：${snap.fileConflictStrategy || 'skip'}`
    ].join('\n')
  }

  return `未知只读工具：${name}`
}

/**
 * 供本机 MCP Server 调用的统一执行入口：
 * - readonly（默认）：硬性校验必须是 L0_READ 且 mcpExposed=true，彻底拦截写操作与导航；
 * - full（用户确认切换后）：放行 L0_READ + 非交互式 L0_NAV + L1_CONFIRM（复用全套安全校验，无头安全落盘，并记录脱敏写操作审计日志）。
 */
export async function executeMcpToolCall(
  name: string,
  args: Record<string, unknown>,
  deps: AppToolRuntimeDeps,
  opts?: {
    mode?: McpAccessMode
    onNavigate?: (target: PendingJumpTarget) => boolean | void
    onPreferencesUpdated?: (patch: CopilotPreferencesPatch) => void
    onRefreshTriggered?: (target: CopilotRefreshTarget) => boolean | void
  }
): Promise<{ ok: boolean; code?: 'PERMISSION_DENIED' | 'NOT_FOUND' | 'EXECUTION_ERROR'; output?: string; error?: string }> {
  const mode: McpAccessMode = opts?.mode === 'full' ? 'full' : 'readonly'
  const def = getAppToolDefinition(name)
  if (!def) {
    return { ok: false, code: 'NOT_FOUND', error: `工具不存在或未开放：${name}` }
  }
  if (MCP_INTERACTIVE_ONLY_TOOLS.has(name)) {
    return {
      ok: false,
      code: 'PERMISSION_DENIED',
      error: `越权拦截：工具 ${name} 仅支持在应用内 AI 助手对话界面使用`
    }
  }
  if (mode !== 'full' && (def.tier !== 'L0_READ' || !def.mcpExposed)) {
    return {
      ok: false,
      code: 'PERMISSION_DENIED',
      error: `越权拦截：本机 MCP 当前为「仅查询」模式，仅允许调用只读工具，禁止外部调用 ${name}。如需执行写入操作，请在「设置 → AI 服务」切换为「全功能」模式。`
    }
  }
  if (def.tier === 'L0_READ') {
    try {
      const output = await runL0ReadTool(name, args, deps)
      return { ok: true, output }
    } catch (err) {
      return {
        ok: false,
        code: 'EXECUTION_ERROR',
        error: err instanceof Error ? err.message : String(err)
      }
    }
  }

  // full 模式下执行非交互式 L0_NAV 与 L1_CONFIRM：复用 executeCopilotToolCall 全部参数/路径/SSRF 安全校验
  const t0 = Date.now()
  const autoGate = new ApprovalGate()
  try {
    const res = await executeCopilotToolCall({
      name,
      args,
      deps,
      approvalGate: autoGate,
      headless: true,
      onApprovalRequired: ap => {
        autoGate.resolveApproval(ap.approvalId, true)
      },
      onNavigate: opts?.onNavigate,
      onPreferencesUpdated: opts?.onPreferencesUpdated,
      onRefreshTriggered: opts?.onRefreshTriggered
    })
    console.log(`[mcp:write] tool=${name} tier=${def.tier} ok=${res.ok} dur=${Date.now() - t0}ms`)
    if (!res.ok) {
      return { ok: false, code: 'EXECUTION_ERROR', error: res.output || '工具执行失败' }
    }
    return { ok: true, output: res.output }
  } catch (err) {
    console.warn(`[mcp:write] tool=${name} tier=${def.tier} ok=false dur=${Date.now() - t0}ms`)
    return {
      ok: false,
      code: 'EXECUTION_ERROR',
      error: err instanceof Error ? err.message : String(err)
    }
  } finally {
    autoGate.cancelAll()
  }
}

/**
 * 供应用内 Copilot 调用的统一工具执行器：
 * - L0_READ：自动执行
 * - L0_NAV：白名单校验后触发应用内导航跳转
 * - L1_CONFIRM：通过 ApprovalGate 暂停等待用户手动点「确认执行」，拒绝/取消则绝不执行
 */
async function requestAndRunL1Action<T extends { ok: boolean; error?: string }>(opts: {
  toolName: string
  label: string
  title: string
  summary: string
  details: string[]
  danger?: boolean
  editableDir?: string
  signal?: AbortSignal
  approvalGate: ApprovalGate
  onApprovalRequired?: (approval: AiPendingApproval) => void
  onApprovalResolved?: (approval: AiPendingApproval) => void
  unavailableMessage: string
  cancelMessage: string
  run?: (overrides?: ApprovalResolutionOverrides) => Promise<T>
  formatSuccess: (res: T) => string
}): Promise<{ ok: boolean; output: string; label: string; approval?: AiPendingApproval }> {
  const decision = await opts.approvalGate.requestApproval({
    toolName: opts.toolName,
    title: opts.title,
    summary: opts.summary,
    details: opts.details,
    danger: opts.danger,
    editableDir: opts.editableDir,
    signal: opts.signal,
    onRequired: a => opts.onApprovalRequired?.(a),
    onResolved: a => opts.onApprovalResolved?.(a)
  })
  if (!decision.approved) {
    return { ok: false, output: opts.cancelMessage, label: opts.label, approval: decision.approval }
  }
  if (!opts.run) {
    return { ok: false, output: opts.unavailableMessage, label: opts.label, approval: decision.approval }
  }
  const execRes = await opts.run(decision.overrides)
  return {
    ok: execRes.ok,
    output: execRes.ok ? opts.formatSuccess(execRes) : execRes.error || '操作执行失败',
    label: opts.label,
    approval: decision.approval
  }
}

export async function executeCopilotToolCall(opts: {
  name: string
  args: Record<string, unknown>
  deps: AppToolRuntimeDeps
  approvalGate: ApprovalGate
  questionGate?: QuestionGate
  headless?: boolean
  signal?: AbortSignal
  onNavigate?: (target: PendingJumpTarget) => boolean | void
  onFeedbackPrefill?: (prefill: FeedbackModalPrefill) => void
  onPreferencesUpdated?: (patch: CopilotPreferencesPatch) => void
  onRefreshTriggered?: (target: CopilotRefreshTarget) => boolean | void
  onApprovalRequired?: (approval: AiPendingApproval) => void
  onApprovalResolved?: (approval: AiPendingApproval) => void
  onQuestionRequired?: (prompt: AiUserQuestionPrompt) => void
  onQuestionResolved?: (prompt: AiUserQuestionPrompt) => void
}): Promise<{
  ok: boolean
  output: string
  label: string
  approval?: AiPendingApproval
  question?: AiUserQuestionPrompt
}> {
  const def = getAppToolDefinition(opts.name)
  if (!def) {
    return {
      ok: false,
      output: `权限拦截：工具「${opts.name}」未在安全白名单中注册，禁止调用。`,
      label: `已拦截未注册工具 ${opts.name}`
    }
  }

  const label = def.label(opts.args)

  if (def.tier === 'L0_READ') {
    try {
      const output = await runL0ReadTool(opts.name, opts.args, opts.deps)
      return { ok: true, output, label }
    } catch (err) {
      return {
        ok: false,
        output: `工具执行失败：${err instanceof Error ? err.message : String(err)}`,
        label
      }
    }
  }

  if (def.tier === 'L0_NAV') {
    if (opts.name === 'ask_user_question') {
      const question = String(opts.args.question || '').trim()
      const options = Array.isArray(opts.args.options)
        ? opts.args.options
            .map(o => String(o ?? '').trim())
            .filter(Boolean)
            .slice(0, 6)
        : []
      if (!question || options.length < 2) {
        return { ok: false, output: '参数不足：ask_user_question 需要 1 个清晰问题和至少 2 个选项。', label }
      }
      const gate = opts.questionGate || globalQuestionGate
      const res = await gate.requestAnswer({
        question,
        options,
        allowCustom: opts.args.allow_custom !== false,
        signal: opts.signal,
        onRequired: p => opts.onQuestionRequired?.(p),
        onResolved: p => opts.onQuestionResolved?.(p)
      })
      return {
        ok: res.answered,
        output: res.answered
          ? `用户已选择/回复：「${res.answer}」，请据此继续执行。`
          : '用户跳过了该问题，请不要重复追问，按合理默认继续或简洁说明。',
        label: res.answered ? '已确认用户选择' : '用户已跳过提问',
        question: res.prompt
      }
    }

    if (opts.name === 'open_feedback_form') {
      const rawType = String(opts.args.type || 'other').trim() as FeedbackType
      const allowedTypes = new Set<FeedbackType>(['bug', 'feature', 'auth', 'ai', 'other'])
      const feedbackType: FeedbackType = allowedTypes.has(rawType) ? rawType : 'other'
      const description = String(opts.args.description || '').trim()
      const steps = typeof opts.args.steps === 'string' ? opts.args.steps.trim() : ''
      if (!description) {
        return { ok: false, output: '参数不足：open_feedback_form 需要整理后的问题描述（description）。', label }
      }
      const prefill: FeedbackModalPrefill = {
        type: feedbackType,
        description,
        ...(steps ? { steps } : {})
      }
      opts.onFeedbackPrefill?.(prefill)
      return {
        ok: true,
        output: '已整理反馈内容并弹出预填好的「提交反馈与建议」窗口，用户可在核对脱敏日志和联系方式后自行点击提交。',
        label
      }
    }

    if (opts.name === 'open_local_path') {
      if (!opts.deps.openLocalPath) {
        return { ok: false, output: '当前环境暂不支持打开本地文件管理器。', label }
      }
      const relPath = typeof opts.args.rel_path === 'string' ? opts.args.rel_path.trim() : undefined
      const revealInFolder = opts.args.reveal_in_folder !== false
      const res = await opts.deps.openLocalPath({ relPath: relPath || undefined, revealInFolder })
      return {
        ok: res.ok,
        output: res.ok ? `已定位并打开：${res.resolvedPath || '课程下载目录'}` : res.error || '打开目录失败',
        label
      }
    }

    if (opts.name === 'open_cloud_web') {
      if (!opts.deps.openCloudWeb) {
        return { ok: false, output: '当前环境暂未挂载交大云盘网页打开桥接。', label }
      }
      const cloudPath = typeof opts.args.path === 'string' ? opts.args.path.trim() : undefined
      const res = await opts.deps.openCloudWeb({ path: cloudPath })
      return {
        ok: res.ok,
        output: res.ok ? '已为您打开交大云盘网页端。' : res.error || '打开云盘网页端失败',
        label
      }
    }

    if (opts.name === 'check_app_update') {
      if (!opts.deps.checkAppUpdate) {
        return { ok: false, output: '当前环境暂未接入应用更新检查服务。', label }
      }
      const res = await opts.deps.checkAppUpdate({ force: opts.args.force !== false })
      if (!res.ok) return { ok: false, output: res.error || '检查更新失败', label }
      return {
        ok: true,
        output: res.hasUpdate
          ? `发现新版本 ${res.latestVersion}（当前 ${res.currentVersion}）\n${res.notes || ''}`.trim()
          : `当前已是最新版本 ${res.currentVersion || ''}。`,
        label
      }
    }

    if (opts.name === 'refresh_courses_or_schedule') {
      const target = String(opts.args.target || '') as CopilotRefreshTarget
      const allowed = new Set<CopilotRefreshTarget>(['canvas', 'audited', 'cnmooc', 'schedule', 'cloudpan', 'library'])
      if (!allowed.has(target)) {
        return { ok: false, output: `不支持的刷新目标：${target}`, label }
      }
      const sent = opts.onRefreshTriggered?.(target)
      if (opts.headless && sent === false) {
        return { ok: false, output: '桌面端主窗口当前未打开或已关闭，无法向界面发送刷新指令。', label }
      }
      return { ok: true, output: `已触发刷新「${target}」最新数据。`, label }
    }

    const tab = String(opts.args.tab || '') as ActiveTab
    if (!ALLOWED_NAV_TABS.has(tab)) {
      return { ok: false, output: `导航拦截：不支持的目标页面「${tab}」`, label }
    }
    const target: PendingJumpTarget = {
      tab,
      ...(opts.args.course_id ? { courseId: String(opts.args.course_id) } : {}),
      ...(opts.args.cloud_path ? { cloudPath: String(opts.args.cloud_path) } : {}),
      ...(opts.args.query ? { query: String(opts.args.query) } : {}),
      ...(opts.args.settings_nav ? { settingsNav: String(opts.args.settings_nav) } : {}),
      ...(opts.args.schedule_view_mode
        ? { scheduleViewMode: String(opts.args.schedule_view_mode) as ScheduleViewMode }
        : {}),
      ...(opts.args.selected_date ? { selectedDate: String(opts.args.selected_date) } : {}),
      ts: Date.now()
    }
    const navigated = opts.onNavigate?.(target)
    if (opts.headless && navigated === false) {
      return { ok: false, output: '桌面端主窗口当前未打开或已关闭，无法切换页面视图。', label }
    }
    return {
      ok: true,
      output: `已将应用视图切换至「${tab}」${target.courseId ? `（课程 ${target.courseId}）` : ''}${target.query ? `（关键词 ${target.query}）` : ''}。`,
      label
    }
  }

  // ─── L1_CONFIRM：所有写操作/下载/传输控制必须经用户逐次审批 ───
  if (opts.name === 'queue_download') {
    const platform = String(opts.args.platform || '') as 'canvas' | 'audited' | 'cnmooc'
    const courseName = String(opts.args.course_name || '').trim()
    const isBlockedPrivateDownloadHost = (rawUrl: string): { safe: boolean; host?: string } => {
      try {
        const u = new URL(rawUrl)
        if (u.protocol !== 'https:' && u.protocol !== 'http:') return { safe: false }
        const h = u.hostname.toLowerCase().replace(/^\[|\]$/g, '')
        if (
          h === 'localhost' ||
          h === '::' ||
          h === '::1' ||
          h === '0.0.0.0' ||
          h.endsWith('.local') ||
          /^127\./.test(h) ||
          /^0\./.test(h) ||
          /^10\./.test(h) ||
          /^169\.254\./.test(h) ||
          /^192\.168\./.test(h) ||
          /^172\.(1[6-9]|2\d|3[01])\./.test(h) ||
          /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(h) ||
          /^::ffff:(?:127\.|0\.|10\.|169\.254\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.|100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(h) ||
          /^::ffff:(?:7f[0-9a-f]{2}|0a[0-9a-f]{2}|a9fe|c0a8|ac1[0-9a-f]|64(?:4[0-9a-f]|[5-7][0-9a-f])|00[0-9a-f]{2}):/i.test(h) ||
          /^f[cd][0-9a-f]{2}:/i.test(h) ||
          /^fe[89ab][0-9a-f]:/i.test(h)
        ) {
          return { safe: false, host: h }
        }
        return { safe: true, host: h }
      } catch {
        return { safe: false }
      }
    }

    const rawItems = Array.isArray(opts.args.items) ? opts.args.items.slice(0, 20) : []
    const blockedHosts: string[] = []
    const allowedKinds = new Set<AppToolDownloadItemKind>(['file', 'video', 'ppt', 'assignment', 'summary_docx'])
    const items = rawItems
      .filter((it): it is Record<string, unknown> => Boolean(it && typeof it === 'object'))
      .map(it => {
        let safeUrl: string | undefined
        let hostLabel: string | undefined
        if (typeof it.url === 'string' && it.url.trim()) {
          const check = isBlockedPrivateDownloadHost(it.url.trim())
          if (check.safe) {
            safeUrl = it.url.trim()
            hostLabel = check.host
          } else {
            blockedHosts.push(check.host || it.url.slice(0, 40))
          }
        }
        const rawKind = String(it.kind || 'file') as AppToolDownloadItemKind
        const kind: AppToolDownloadItemKind = allowedKinds.has(rawKind) ? rawKind : 'file'
        return {
          id: String(it.id || ''),
          title: String(it.title || '未命名文件').slice(0, 100),
          kind,
          ...(safeUrl ? { url: safeUrl } : {}),
          ...(hostLabel ? { hostLabel } : {}),
          ...(it.video_course_id !== undefined ? { videoCourseId: String(it.video_course_id) } : {}),
          ...(it.ivs_video_id !== undefined ? { ivsVideoId: String(it.ivs_video_id) } : {}),
          ...(typeof it.ref_id === 'number' && Number.isFinite(it.ref_id) ? { refId: it.ref_id } : {}),
          ...(typeof it.video_id === 'number' && Number.isFinite(it.video_id) ? { videoId: it.video_id } : {}),
          ...(typeof it.module_item_id === 'number' && Number.isFinite(it.module_item_id) ? { moduleItemId: it.module_item_id } : {}),
          ...(typeof it.file_id === 'string' && it.file_id.trim() ? { canvasFileId: it.file_id.trim() } : {}),
          ...(typeof it.vshare_uuid === 'string' && it.vshare_uuid.trim() ? { vshareUuid: it.vshare_uuid.trim() } : {}),
          ...(typeof it.iframe_url === 'string' && it.iframe_url.trim()
            ? (() => {
                const check = isBlockedPrivateDownloadHost(it.iframe_url.trim())
                if (check.safe) return { iframeUrl: it.iframe_url.trim() }
                blockedHosts.push(check.host || it.iframe_url.slice(0, 40))
                return {}
              })()
            : {}),
          ...(typeof it.chapter === 'string' && it.chapter.trim() ? { chapter: it.chapter.trim() } : {}),
          ...(typeof it.item_type === 'string' && it.item_type.trim() ? { itemType: it.item_type.trim() } : {}),
          ...(typeof it.begin_time === 'string' && it.begin_time.trim() ? { beginTime: it.begin_time.trim() } : {}),
          ...(typeof it.teacher === 'string' && it.teacher.trim() ? { teacher: it.teacher.trim() } : {}),
          ...(typeof it.classroom === 'string' && it.classroom.trim() ? { classroom: it.classroom.trim() } : {}),
          ...(typeof it.lecture_num === 'number' && Number.isFinite(it.lecture_num) ? { lectureNum: it.lecture_num } : {})
        }
      })
      .filter(it => it.id && it.title)

    if (blockedHosts.length > 0) {
      return {
        ok: false,
        output: `安全拦截：下载目标包含受限本机或内网地址（${blockedHosts.slice(0, 3).join(', ')}），已拒绝提交。`,
        label
      }
    }

    if (!['canvas', 'audited', 'cnmooc'].includes(platform) || !courseName || items.length === 0) {
      return { ok: false, output: '参数不完整：无法构建下载审批明细，请先用 get_course_items 获取资源列表。', label }
    }

    const snap = opts.deps.getSnapshot()
    const requestedMode =
      opts.args.save_mode === 'local' || opts.args.save_mode === 'cloud' || opts.args.save_mode === 'both'
        ? opts.args.save_mode
        : undefined
    const rawCustomDir = typeof opts.args.local_dest_dir === 'string' ? opts.args.local_dest_dir.trim() : ''
    let validatedCustomDir: string | undefined
    if (rawCustomDir) {
      const check = validateSafeLocalDownloadDir(rawCustomDir)
      if (!check.ok) {
        return { ok: false, output: check.error || '自定义目录未通过安全校验', label }
      }
      validatedCustomDir = check.resolvedPath
    }

    // 若指定了自定义本地目录且未显式指定模式，自动切为本地保存，避免误落云盘
    const effectiveMode = requestedMode || (validatedCustomDir ? 'local' : snap.downloadMode || 'local')
    const defaultLocalDir = validatedCustomDir || snap.localDestRoot || '系统默认下载目录/SJTU课程'
    const modeLabel =
      effectiveMode === 'cloud'
        ? `交大云盘 (${snap.cloudDestRoot || '/SJTU课程'})`
        : effectiveMode === 'both'
          ? `本地 (${defaultLocalDir}) + 交大云盘`
          : `本地 (${defaultLocalDir})`

    const decision = await opts.approvalGate.requestApproval({
      toolName: opts.name,
      title: `加入下载队列（${items.length} 项）`,
      summary: `课程：${courseName} · 模式：${modeLabel}`,
      // [P1-18 Fix] 审批明细显式展示目标主机名，防止提示注入隐藏异常下载域名
      details: items.slice(0, 8).map(it => `[${it.kind}] ${it.title}${it.hostLabel ? ` (${it.hostLabel})` : ''}`),
      editableDir: effectiveMode !== 'cloud' ? defaultLocalDir : undefined,
      signal: opts.signal,
      onRequired: a => opts.onApprovalRequired?.(a),
      onResolved: a => opts.onApprovalResolved?.(a)
    })

    if (!decision.approved) {
      return {
        ok: false,
        output: '用户取消了此次下载请求，请勿重复尝试，直接告知用户已取消。',
        label,
        approval: decision.approval
      }
    }

    // 若用户在审批卡片里通过「改选目录」改了路径，再次通过安全目录白名单校验
    let finalLocalDir = validatedCustomDir
    if (decision.overrides?.localDestDir?.trim()) {
      const overrideCheck = validateSafeLocalDownloadDir(decision.overrides.localDestDir)
      if (!overrideCheck.ok) {
        return {
          ok: false,
          output: overrideCheck.error || '改选的目录未通过安全校验',
          label,
          approval: decision.approval
        }
      }
      finalLocalDir = overrideCheck.resolvedPath
    }

    if (!opts.deps.enqueueDownload) {
      return { ok: false, output: '下载队列服务暂不可用。', label, approval: decision.approval }
    }
    const perspective =
      opts.args.perspective === 'teacher' || opts.args.perspective === 'ppt' || opts.args.perspective === 'all'
        ? opts.args.perspective
        : undefined
    const qualityOption =
      opts.args.quality_option === 'audio_only' || opts.args.quality_option === 'origin'
        ? opts.args.quality_option
        : undefined
    const conflictStrategy =
      opts.args.conflict_strategy === 'overwrite' || opts.args.conflict_strategy === 'skip'
        ? opts.args.conflict_strategy
        : undefined
    const execRes = await opts.deps.enqueueDownload({
      platform,
      courseId: opts.args.course_id ? String(opts.args.course_id) : undefined,
      courseName,
      term: typeof opts.args.term === 'string' && opts.args.term.trim() ? opts.args.term.trim() : undefined,
      saveMode: effectiveMode,
      localDestDir: finalLocalDir,
      ...(perspective ? { perspective } : {}),
      ...(qualityOption ? { qualityOption } : {}),
      ...(opts.args.include_ppt === true ? { includePpt: true } : {}),
      ...(opts.args.include_transcript === true ? { includeTranscript: true } : {}),
      ...(conflictStrategy ? { conflictStrategy } : {}),
      items: items.map(({ hostLabel: _h, ...rest }) => rest)
    })
    const enrichedApproval =
      execRes.ok && Array.isArray(execRes.taskIds) && execRes.taskIds.length > 0
        ? { ...decision.approval, queuedTaskIds: execRes.taskIds }
        : decision.approval
    return {
      ok: execRes.ok,
      output: execRes.ok
        ? execRes.message || `已将 ${execRes.count ?? items.length} 项资源加入下载队列。`
        : execRes.error || '加入下载队列失败',
      label,
      approval: enrichedApproval
    }
  }

  if (opts.name === 'control_transfer') {
    const action =
      opts.args.action === 'resume' || opts.args.action === 'pause' || opts.args.action === 'cancel'
        ? opts.args.action
        : null
    if (!action) {
      return { ok: false, output: '非法参数：action 仅允许 pause、resume 或 cancel。', label }
    }
    const taskId = typeof opts.args.task_id === 'string' && opts.args.task_id.trim() ? opts.args.task_id.trim() : undefined
    return requestAndRunL1Action({
      toolName: opts.name,
      label,
      title: action === 'cancel' ? '高危操作确认：取消下载任务' : action === 'pause' ? '暂停下载任务' : '恢复下载任务',
      summary: taskId ? `目标任务 ID：${taskId}` : '作用范围：当前全部活动传输任务',
      details: [
        action === 'cancel'
          ? '取消后未完成的分片进度将终止，已落盘的历史文件不受影响'
          : action === 'pause'
            ? '将暂停所选进行中的下载/转存任务'
            : '将继续所选已暂停的下载/转存任务'
      ],
      danger: action === 'cancel',
      signal: opts.signal,
      approvalGate: opts.approvalGate,
      onApprovalRequired: opts.onApprovalRequired,
      onApprovalResolved: opts.onApprovalResolved,
      unavailableMessage: '传输控制接口暂不可用。',
      cancelMessage: '用户取消了此次传输控制操作。',
      run: opts.deps.controlTransfer ? () => opts.deps.controlTransfer!({ action, taskId }) : undefined,
      formatSuccess: execRes => execRes.message || '操作已完成。'
    })
  }

  if (opts.name === 'export_markdown_note') {
    const rawName = String(opts.args.file_name || '').trim()
    const content = String(opts.args.content || '')
    if (!rawName || rawName.includes('..') || /[\\/]/.test(rawName)) {
      return { ok: false, output: '安全拦截：文件名只能是纯文件名，禁止包含路径分隔符或上级目录。', label }
    }
    if (!content.trim()) {
      return { ok: false, output: '导出内容不能为空。', label }
    }
    const rawLocalDir = typeof opts.args.local_dest_dir === 'string' ? opts.args.local_dest_dir.trim() : ''
    let validatedLocalDir: string | undefined
    if (rawLocalDir) {
      const check = validateSafeLocalDownloadDir(rawLocalDir)
      if (!check.ok || !check.resolvedPath) {
        return { ok: false, output: check.error || '目标保存目录未通过安全校验。', label }
      }
      validatedLocalDir = check.resolvedPath
    }
    const safeFileName = `${sanitizeFsName(rawName.replace(/\.md$/i, '')) || 'AI笔记'}.md`
    const decision = await opts.approvalGate.requestApproval({
      toolName: opts.name,
      title: `导出 Markdown 笔记`,
      summary: `文件名：${safeFileName}（约 ${content.length} 字）`,
      details: [
        opts.headless
          ? `无头模式将安全保存至 ${validatedLocalDir || '课程下载目录/AI笔记'}`
          : '确认后将弹出系统保存窗口或写入你设定的下载目录'
      ],
      signal: opts.signal,
      onRequired: a => opts.onApprovalRequired?.(a),
      onResolved: a => opts.onApprovalResolved?.(a)
    })

    if (!decision.approved) {
      return { ok: false, output: '用户取消了笔记导出操作。', label, approval: decision.approval }
    }
    if (!opts.deps.exportMarkdownNote) {
      return { ok: false, output: '笔记导出服务暂不可用。', label, approval: decision.approval }
    }
    const execRes = await opts.deps.exportMarkdownNote({
      fileName: safeFileName,
      content,
      ...(opts.headless ? { headless: true } : {}),
      ...(validatedLocalDir ? { localDestDir: validatedLocalDir } : {})
    })
    return {
      ok: execRes.ok,
      output: execRes.ok
        ? `已成功导出笔记至：${execRes.filePath || safeFileName}`
        : execRes.error || '导出笔记失败',
      label,
      approval: decision.approval
    }
  }

  if (opts.name === 'export_lecture_transcript') {
    const platform = String(opts.args.platform || '') as 'canvas' | 'audited'
    const courseId = String(opts.args.course_id || '').trim()
    const courseName = String(opts.args.course_name || '').trim()
    if ((platform !== 'canvas' && platform !== 'audited') || !courseId || !courseName) {
      return { ok: false, output: '参数不足：需要 platform（canvas/audited）、course_id 与 course_name。', label }
    }
    const exportSrt = opts.args.export_srt !== false
    const exportMarkdown = opts.args.export_markdown !== false
    const includeOfficialSummary = opts.args.include_official_summary !== false
    if (!exportSrt && !exportMarkdown) {
      return { ok: false, output: 'export_srt 与 export_markdown 不能同时为 false。', label }
    }
    const dateFilter =
      typeof opts.args.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(opts.args.date.trim())
        ? opts.args.date.trim()
        : undefined
    const term = typeof opts.args.term === 'string' && opts.args.term.trim() ? opts.args.term.trim() : undefined
    const rawLectures = Array.isArray(opts.args.lectures) ? opts.args.lectures : []
    const lectures = rawLectures
      .filter((it): it is Record<string, unknown> => Boolean(it && typeof it === 'object'))
      .map(it => ({
        title: typeof it.title === 'string' ? it.title.trim() : undefined,
        videoCourseId: it.video_course_id !== undefined ? String(it.video_course_id).trim() : undefined,
        refId: typeof it.ref_id === 'number' && Number.isFinite(it.ref_id) ? it.ref_id : undefined,
        videoId: typeof it.video_id === 'number' && Number.isFinite(it.video_id) ? it.video_id : undefined,
        beginTime: typeof it.begin_time === 'string' ? it.begin_time.trim() : undefined
      }))
      .slice(0, 60)

    const snap = opts.deps.getSnapshot()
    const rawLocalDir =
      typeof opts.args.local_dest_dir === 'string' && opts.args.local_dest_dir.trim()
        ? opts.args.local_dest_dir.trim()
        : snap.localDestRoot && snap.localDestRoot.trim()
          ? snap.localDestRoot.trim()
          : path.join(homedir(), 'Downloads', 'SJTU课程')
    if (!path.isAbsolute(rawLocalDir)) {
      return { ok: false, output: '保存目录必须是绝对路径。', label }
    }
    const dirCheck = validateSafeLocalDownloadDir(rawLocalDir)
    if (!dirCheck.ok || !dirCheck.resolvedPath) {
      return { ok: false, output: dirCheck.error || '目标保存目录未通过安全校验。', label }
    }

    const formatParts: string[] = []
    if (exportSrt) formatParts.push('外挂字幕 (.srt)')
    if (exportMarkdown) {
      formatParts.push(includeOfficialSummary ? '完整逐字稿笔记 (.md，含官方概要与导图)' : '完整逐字稿笔记 (.md)')
    }
    const scopeText =
      lectures.length > 0
        ? `指定 ${lectures.length} 讲`
        : dateFilter
          ? `${dateFilter} 当日全部讲次`
          : '该课程全部可用讲次'

    return requestAndRunL1Action({
      toolName: opts.name,
      label,
      title: `导出完整字幕与逐字稿：${courseName}`,
      summary: `${scopeText} · ${formatParts.join(' + ')}`,
      details: [
        `来源平台：${platform === 'canvas' ? 'Canvas 课堂视频' : '交大旁听课程'}`,
        `归档规则：与视频同名同目录保存（目录不存在时自动创建）`,
        '直接调用完整逐字稿接口，不经聊天窗口截断，覆盖整节课全程'
      ],
      editableDir: dirCheck.resolvedPath,
      signal: opts.signal,
      approvalGate: opts.approvalGate,
      onApprovalRequired: opts.onApprovalRequired,
      onApprovalResolved: opts.onApprovalResolved,
      unavailableMessage: '当前环境暂未挂载完整字幕导出服务。',
      cancelMessage: '用户取消了字幕与逐字稿导出。',
      run: opts.deps.exportLectureTranscript
        ? overrides => {
            let finalDir = dirCheck.resolvedPath!
            if (overrides?.localDestDir) {
              const overrideCheck = validateSafeLocalDownloadDir(overrides.localDestDir)
              if (!overrideCheck.ok || !overrideCheck.resolvedPath) {
                return Promise.resolve({
                  ok: false,
                  error: overrideCheck.error || '所选保存目录未通过安全校验。'
                })
              }
              finalDir = overrideCheck.resolvedPath
            }
            return opts.deps.exportLectureTranscript!({
              platform,
              courseId,
              courseName,
              term,
              date: dateFilter,
              lectures: lectures.length > 0 ? lectures : undefined,
              localDestDir: finalDir,
              exportSrt,
              exportMarkdown,
              includeOfficialSummary
            })
          }
        : undefined,
      formatSuccess: res => {
        const files = res.files || []
        const parts = [
          `已导出 ${res.exportedCount ?? 0} 讲完整字幕/逐字稿`,
          res.skippedCount ? `跳过 ${res.skippedCount} 讲（暂无逐字稿）` : '',
          res.failedCount ? `失败 ${res.failedCount} 讲` : ''
        ].filter(Boolean)
        const lines = [parts.join('，')]
        if (res.outDir) lines.push(`保存根目录：${res.outDir}`)
        if (files.length > 0) {
          lines.push(`已生成文件（共 ${files.length} 个）：\n${files.slice(0, 20).map(f => `- ${f}`).join('\n')}`)
        }
        return lines.join('\n')
      }
    })
  }

  if (opts.name === 'create_or_update_todo') {
    const title = String(opts.args.title || '').trim()
    if (!title) {
      return { ok: false, output: '参数不足：请填写待办标题。', label }
    }
    const id = typeof opts.args.id === 'string' && opts.args.id.trim() ? opts.args.id.trim() : undefined
    const dueAt = typeof opts.args.due_at === 'string' && opts.args.due_at.trim() ? opts.args.due_at.trim() : undefined
    const courseName =
      typeof opts.args.course_name === 'string' && opts.args.course_name.trim()
        ? opts.args.course_name.trim()
        : undefined
    const completed = typeof opts.args.completed === 'boolean' ? opts.args.completed : undefined

    const decision = await opts.approvalGate.requestApproval({
      toolName: opts.name,
      title: id ? '更新个人待办' : '新建个人待办',
      summary: `${title}${dueAt ? `（截止 ${dueAt}）` : ''}`,
      details: [
        ...(courseName ? [`关联课程：${courseName}`] : []),
        ...(completed !== undefined ? [`目标状态：${completed ? '标记已完成' : '标记未完成'}`] : []),
        '确认后将保存至「日程与待办」并纳入云盘同步快照'
      ],
      signal: opts.signal,
      onRequired: a => opts.onApprovalRequired?.(a),
      onResolved: a => opts.onApprovalResolved?.(a)
    })

    if (!decision.approved) {
      return { ok: false, output: '用户取消了此次待办写入操作。', label, approval: decision.approval }
    }
    if (!opts.deps.createOrUpdateTodo) {
      return { ok: false, output: '个人待办持久化服务暂不可用。', label, approval: decision.approval }
    }
    const execRes = await opts.deps.createOrUpdateTodo({ id, title, dueAt, courseName, completed })
    return {
      ok: execRes.ok,
      output: execRes.ok
        ? `已保存个人待办「${execRes.todo?.title || title}」`
        : execRes.error || '保存待办失败',
      label,
      approval: decision.approval
    }
  }

  if (opts.name === 'append_daily_journal') {
    const dateKey = String(opts.args.date_key || '').trim()
    const snippet = String(opts.args.snippet || '').trim()
    const mood =
      typeof opts.args.mood === 'string' && VALID_JOURNAL_MOODS.has(opts.args.mood)
        ? (opts.args.mood as JournalMood)
        : undefined
    const tags = Array.isArray(opts.args.tags)
      ? opts.args.tags.filter((t): t is string => typeof t === 'string' && Boolean(t.trim()))
      : undefined
    if (!isValidDateKey(dateKey) || !snippet) {
      return { ok: false, output: '参数不足：需要有效的日期（YYYY-MM-DD）与非空追加正文。', label }
    }

    const decision = await opts.approvalGate.requestApproval({
      toolName: opts.name,
      title: `追加内容到 ${dateKey} 日记`,
      summary: `${snippet.slice(0, 80)}${snippet.length > 80 ? '…' : ''}`,
      details: [
        '安全策略：仅在当天日记末尾追加，绝不覆盖或清空原有手写内容',
        ...(mood ? [`附带心情：${JOURNAL_MOOD_META[mood].emoji} ${JOURNAL_MOOD_META[mood].label}`] : []),
        ...(tags && tags.length > 0 ? [`附带标签：${tags.map(t => `#${t}`).join(' ')}`] : [])
      ],
      signal: opts.signal,
      onRequired: a => opts.onApprovalRequired?.(a),
      onResolved: a => opts.onApprovalResolved?.(a)
    })

    if (!decision.approved) {
      return { ok: false, output: '用户取消了写入每日日记。', label, approval: decision.approval }
    }
    if (!opts.deps.appendDailyJournal) {
      return { ok: false, output: '每日日记持久化服务暂不可用。', label, approval: decision.approval }
    }
    const execRes = await opts.deps.appendDailyJournal({ dateKey, snippet, mood, tags })
    return {
      ok: execRes.ok,
      output: execRes.ok
        ? `已将内容追加写入 ${dateKey} 的每日日记。`
        : execRes.error || '追加每日日记失败',
      label,
      approval: decision.approval
    }
  }

  if (opts.name === 'download_cloud_entries') {
    const rawEntries = Array.isArray(opts.args.entries) ? opts.args.entries.slice(0, 30) : []
    const entries = rawEntries
      .filter((it): it is Record<string, unknown> => Boolean(it && typeof it === 'object'))
      .map(it => ({
        path: `/${String(it.path || '').trim().replace(/^\/+/, '')}`,
        type: (it.type === 'dir' ? 'dir' : 'file') as 'dir' | 'file',
        ...(typeof it.name === 'string' && it.name.trim() ? { name: it.name.trim() } : {}),
        ...(typeof it.size === 'number' && Number.isFinite(it.size) ? { size: it.size } : {})
      }))
      .filter(it => it.path.length > 1 && !it.path.includes('..'))
    if (entries.length === 0) {
      return { ok: false, output: '参数不足：请指定至少一个有效的云盘文件路径。', label }
    }
    const rawDir = typeof opts.args.local_dest_dir === 'string' ? opts.args.local_dest_dir.trim() : ''
    let validatedDir: string | undefined
    if (rawDir) {
      const check = validateSafeLocalDownloadDir(rawDir)
      if (!check.ok) return { ok: false, output: check.error || '本地目录未通过安全校验', label }
      validatedDir = check.resolvedPath
    }
    const snap = opts.deps.getSnapshot()
    const displayDir = validatedDir || snap.localDestRoot || '系统下载目录/SJTU课程'
    const useSubfolder = opts.args.use_subfolder === true
    return requestAndRunL1Action({
      toolName: opts.name,
      label,
      title: `从交大云盘下载 ${entries.length} 项内容`,
      summary: `本地保存至：${displayDir}`,
      details: entries.slice(0, 8).map(e => `[${e.type === 'dir' ? '目录' : '文件'}] ${e.path}`),
      editableDir: displayDir,
      signal: opts.signal,
      approvalGate: opts.approvalGate,
      onApprovalRequired: opts.onApprovalRequired,
      onApprovalResolved: opts.onApprovalResolved,
      unavailableMessage: '交大云盘下载服务暂不可用。',
      cancelMessage: '用户取消了云盘下载操作。',
      run: opts.deps.downloadCloudEntries
        ? async overrides => {
            let finalDir = validatedDir
            if (overrides?.localDestDir?.trim()) {
              const check = validateSafeLocalDownloadDir(overrides.localDestDir)
              if (!check.ok) return { ok: false, error: check.error || '改选的目录未通过安全校验' }
              finalDir = check.resolvedPath
            }
            return opts.deps.downloadCloudEntries!({ entries, localDestDir: finalDir, useSubfolder })
          }
        : undefined,
      formatSuccess: res => res.message || `已提交 ${res.count ?? entries.length} 项云盘下载任务。`
    })
  }

  if (opts.name === 'manage_cloud_drive') {
    const action = String(opts.args.action || '') as 'mkdir' | 'rename' | 'move' | 'delete' | 'restore_trash'
    if (!['mkdir', 'rename', 'move', 'delete', 'restore_trash'].includes(action)) {
      return { ok: false, output: `不支持的云盘操作：${action}`, label }
    }
    const rawTarget = typeof opts.args.target_path === 'string' ? opts.args.target_path.trim() : ''
    const targetPath = rawTarget ? `/${rawTarget.replace(/^\/+/, '').replace(/\/+$/, '')}` : undefined
    const rawDest = typeof opts.args.dest_dir === 'string' ? opts.args.dest_dir.trim() : ''
    const destDir = rawDest ? `/${rawDest.replace(/^\/+/, '').replace(/\/+$/, '')}` : undefined
    const newName = typeof opts.args.new_name === 'string' ? opts.args.new_name.trim() : undefined
    const trashId = typeof opts.args.trash_id === 'string' ? opts.args.trash_id.trim() : undefined
    if ([targetPath, destDir].some(p => p?.includes('..'))) {
      return { ok: false, output: '安全拦截：云盘路径不得包含上级目录引用 (..)。', label }
    }
    if (action !== 'restore_trash' && (!targetPath || targetPath === '/')) {
      return { ok: false, output: '安全拦截：必须指定具体的云盘文件或子目录路径，不允许直接操作云盘根目录。', label }
    }
    if (action === 'rename' && (!newName || /[\\/]/.test(newName) || newName.includes('..'))) {
      return { ok: false, output: '重命名参数不合法：new_name 不能包含路径分隔符或 ..。', label }
    }
    if (action === 'move' && !destDir) {
      return { ok: false, output: '移动云盘文件需要提供目标文件夹 dest_dir。', label }
    }
    if (action === 'restore_trash' && !trashId) {
      return { ok: false, output: '还原云盘回收站需要提供条目 trash_id。', label }
    }
    const isHighRisk = action === 'delete' || action === 'move'
    const titleMap: Record<typeof action, string> = {
      mkdir: '在交大云盘新建目录',
      rename: '重命名交大云盘条目',
      move: '高危操作确认：移动交大云盘条目',
      delete: '高危操作确认：以下云盘内容将移入回收站',
      restore_trash: '从交大云盘回收站还原内容'
    }
    return requestAndRunL1Action({
      toolName: opts.name,
      label,
      title: titleMap[action],
      summary: action === 'restore_trash' ? `回收站条目 ID：${trashId}` : `云盘路径：${targetPath}`,
      details: [
        ...(newName ? [`新名称：${newName}`] : []),
        ...(destDir ? [`目标文件夹：${destDir}`] : []),
        action === 'delete'
          ? '说明：仅移至交大云盘回收站，绝不彻底粉碎，可随时还原'
          : '确认后将向交大云盘发起对应操作'
      ],
      danger: isHighRisk,
      signal: opts.signal,
      approvalGate: opts.approvalGate,
      onApprovalRequired: opts.onApprovalRequired,
      onApprovalResolved: opts.onApprovalResolved,
      unavailableMessage: '交大云盘操作接口暂不可用（请检查是否已连接云盘）。',
      cancelMessage: '用户取消了此项云盘操作。',
      run: opts.deps.manageCloudDrive
        ? () =>
            opts.deps.manageCloudDrive!({
              action,
              targetPath,
              newName,
              destDir,
              isDir: typeof opts.args.is_dir === 'boolean' ? opts.args.is_dir : undefined,
              trashId
            })
        : undefined,
      formatSuccess: res => res.message || '云盘操作已完成。'
    })
  }

  if (opts.name === 'manage_local_files') {
    const action = String(opts.args.action || '') as 'rename' | 'move' | 'trash'
    if (!['rename', 'move', 'trash'].includes(action)) {
      return { ok: false, output: `不支持的本地文件操作：${action}`, label }
    }
    const relPath = typeof opts.args.rel_path === 'string' ? opts.args.rel_path.trim() : ''
    if (!relPath) return { ok: false, output: '请提供相对于课程下载目录的 rel_path。', label }
    const newName = typeof opts.args.new_name === 'string' ? opts.args.new_name.trim() : undefined
    const destRelDir = typeof opts.args.dest_rel_dir === 'string' ? opts.args.dest_rel_dir.trim() : undefined
    if (action === 'rename' && (!newName || /[\\/]/.test(newName) || newName === '.' || newName === '..')) {
      return { ok: false, output: '重命名参数不合法：new_name 不能包含斜杠或 ..。', label }
    }
    if (action === 'move' && destRelDir === undefined) {
      return { ok: false, output: '移动文件需要提供 dest_rel_dir（传空字符串表示移至下载根目录）。', label }
    }
    const snap = opts.deps.getSnapshot()
    const rootHint = snap.localDestRoot || ''
    if (rootHint) {
      const srcCheck = resolveInsideLocalRoot(rootHint, relPath, { allowRoot: false })
      if (!srcCheck.ok) return { ok: false, output: srcCheck.error || '源路径未通过目录越界校验', label }
      if (action === 'move' && destRelDir !== undefined) {
        const dstCheck = resolveInsideLocalRoot(rootHint, destRelDir, { allowRoot: true })
        if (!dstCheck.ok) return { ok: false, output: dstCheck.error || '目标文件夹未通过目录越界校验', label }
      }
    }
    const titleMap: Record<typeof action, string> = {
      rename: '重命名本地课程文件',
      move: '高危操作确认：整理移动本地课程文件',
      trash: '高危操作确认：以下本地内容将移入回收站'
    }
    return requestAndRunL1Action({
      toolName: opts.name,
      label,
      title: titleMap[action],
      summary: `下载目录内路径：${relPath}`,
      details: [
        ...(newName ? [`重命名为：${newName}`] : []),
        ...(destRelDir !== undefined ? [`移入子目录：${destRelDir || '下载根目录'}`] : []),
        action === 'trash'
          ? '安全护栏：仅调用系统回收站（可从电脑回收站还原），绝不直接粉碎，且严格限制在课程下载目录内'
          : '安全护栏：严格限制在当前课程下载目录内部执行'
      ],
      danger: action === 'trash' || action === 'move',
      signal: opts.signal,
      approvalGate: opts.approvalGate,
      onApprovalRequired: opts.onApprovalRequired,
      onApprovalResolved: opts.onApprovalResolved,
      unavailableMessage: '本地文件管理接口暂不可用。',
      cancelMessage: '用户取消了此次本地文件操作。',
      run: opts.deps.manageLocalFiles
        ? () => opts.deps.manageLocalFiles!({ action, relPath, newName, destRelDir })
        : undefined,
      formatSuccess: res => res.message || '本地课程文件操作已完成。'
    })
  }

  if (opts.name === 'manage_resource_subscription') {
    const action = String(opts.args.action || '') as 'save' | 'remove' | 'check' | 'fill'
    if (!['save', 'remove', 'check', 'fill'].includes(action)) {
      return { ok: false, output: `不支持的资源库操作：${action}`, label }
    }
    const id = typeof opts.args.id === 'string' && opts.args.id.trim() ? opts.args.id.trim() : undefined
    const source = opts.args.source as 'canvas' | 'cnmooc' | 'audited' | undefined
    const courseId = typeof opts.args.course_id === 'string' ? opts.args.course_id.trim() : undefined
    const courseName = typeof opts.args.course_name === 'string' ? opts.args.course_name.trim() : undefined
    if (action === 'save' && (!source || !courseId || !courseName)) {
      return { ok: false, output: '保存资料库订阅需要 source、course_id 与 course_name。', label }
    }
    if (action !== 'save' && !id) {
      return { ok: false, output: `操作 ${action} 需要提供订阅 ID（可先调用 query_resource_library 获取）。`, label }
    }
    const titleMap: Record<typeof action, string> = {
      save: `保存课程自动订阅：${courseName}`,
      remove: '高危操作确认：移除资料库课程订阅',
      check: '立即检查资料库更新',
      fill: '检查并补全历史遗漏文件'
    }
    return requestAndRunL1Action({
      toolName: opts.name,
      label,
      title: titleMap[action],
      summary: courseName ? `${source || ''} · ${courseName}` : `订阅 ID：${id}`,
      details: [
        action === 'remove'
          ? '移除订阅后不再自动检查该课程更新，已下载的本地与云盘文件不会被删除'
          : action === 'fill'
            ? '将扫描课程全部历史文件并自动补全缺失项'
            : action === 'check'
              ? '立即比对线上新增或变更课件'
              : `自动检查=${opts.args.enabled !== false ? '开启' : '暂停'}｜发现更新自动下载=${opts.args.auto_download ? '是' : '否'}`
      ],
      danger: action === 'remove',
      signal: opts.signal,
      approvalGate: opts.approvalGate,
      onApprovalRequired: opts.onApprovalRequired,
      onApprovalResolved: opts.onApprovalResolved,
      unavailableMessage: '资料库订阅服务暂不可用。',
      cancelMessage: '用户取消了此次资料库操作。',
      run: opts.deps.manageResourceSubscription
        ? () =>
            opts.deps.manageResourceSubscription!({
              action,
              id,
              source,
              courseId,
              courseName,
              term: typeof opts.args.term === 'string' ? opts.args.term.trim() : undefined,
              files: typeof opts.args.files === 'boolean' ? opts.args.files : undefined,
              videos: typeof opts.args.videos === 'boolean' ? opts.args.videos : undefined,
              perspective: opts.args.perspective as 'teacher' | 'ppt' | 'all' | undefined,
              enabled: typeof opts.args.enabled === 'boolean' ? opts.args.enabled : undefined,
              autoDownload: typeof opts.args.auto_download === 'boolean' ? opts.args.auto_download : undefined,
              intervalMinutes: typeof opts.args.interval_minutes === 'number' ? opts.args.interval_minutes : undefined
            })
        : undefined,
      formatSuccess: res => res.message || `资料库操作已完成${typeof res.count === 'number' ? `（处理 ${res.count} 项）` : ''}。`
    })
  }

  if (opts.name === 'summarize_lecture_note') {
    const platform = String(opts.args.platform || '') as 'canvas' | 'audited'
    const courseId = String(opts.args.course_id || '').trim()
    const courseName = String(opts.args.course_name || '').trim()
    const lectureTitle = String(opts.args.lecture_title || '').trim()
    if (!['canvas', 'audited'].includes(platform) || !courseId || !courseName || !lectureTitle) {
      return { ok: false, output: '参数不完整：需要 platform、course_id、course_name 与 lecture_title。', label }
    }
    const saveToFile = opts.args.save_to_file !== false
    return requestAndRunL1Action({
      toolName: opts.name,
      label,
      title: '生成课程总结笔记',
      summary: `${courseName} · ${lectureTitle}`,
      details: [
        saveToFile ? '将基于课堂语音逐字稿与 PPT 要点生成结构化笔记，并保存至课程目录' : '仅生成课堂总结并返回给对话使用'
      ],
      signal: opts.signal,
      approvalGate: opts.approvalGate,
      onApprovalRequired: opts.onApprovalRequired,
      onApprovalResolved: opts.onApprovalResolved,
      unavailableMessage: '课堂 AI 总结管线暂不可用。',
      cancelMessage: '用户取消了生成课程总结笔记。',
      run: opts.deps.summarizeLectureNote
        ? () =>
            opts.deps.summarizeLectureNote!({
              platform,
              courseId,
              courseName,
              term: typeof opts.args.term === 'string' ? opts.args.term.trim() : undefined,
              lectureTitle,
              videoCourseId: opts.args.video_course_id ? String(opts.args.video_course_id) : undefined,
              ivsVideoId: opts.args.ivs_video_id ? String(opts.args.ivs_video_id) : undefined,
              auditedRefId: typeof opts.args.audited_ref_id === 'number' ? opts.args.audited_ref_id : undefined,
              auditedVideoId: typeof opts.args.audited_video_id === 'number' ? opts.args.audited_video_id : undefined,
              saveToFile,
              saveMode: opts.args.save_mode as DownloadMode | undefined,
              style: opts.args.style as AiSummaryStyle | undefined
            })
        : undefined,
      formatSuccess: res => {
        const loc = [res.filePath ? `本地：${res.filePath}` : '', res.cloudPath ? `云盘：${res.cloudPath}` : '']
          .filter(Boolean)
          .join('｜')
        return `已生成「${lectureTitle}」课程总结笔记${loc ? `（${loc}）` : ''}。\n\n${(res.markdown || '').slice(0, 2500)}`.trim()
      }
    })
  }

  if (opts.name === 'export_schedule_or_journal') {
    const target = opts.args.target === 'journal' ? 'journal' : opts.args.target === 'ics' ? 'ics' : null
    if (!target) return { ok: false, output: '参数错误：target 必须为 ics 或 journal。', label }
    const format = opts.args.format === 'zip' ? 'zip' : 'md'
    const rawLocalDir = typeof opts.args.local_dest_dir === 'string' ? opts.args.local_dest_dir.trim() : ''
    let validatedLocalDir: string | undefined
    if (rawLocalDir) {
      const check = validateSafeLocalDownloadDir(rawLocalDir)
      if (!check.ok || !check.resolvedPath) {
        return { ok: false, output: check.error || '目标保存目录未通过安全校验。', label }
      }
      validatedLocalDir = check.resolvedPath
    }
    return requestAndRunL1Action({
      toolName: opts.name,
      label,
      title: target === 'journal' ? '导出每日日记学习手账' : '导出 .ics 标准课程日历',
      summary: target === 'journal' ? `导出格式：${format.toUpperCase()}` : '包含课程安排、讲座与待办截止时间',
      details: [
        opts.headless
          ? `无头模式将安全保存至 ${validatedLocalDir || '课程下载目录/日程与手账导出'}`
          : '确认后将弹出系统「另存为」窗口，由你确认最终保存位置'
      ],
      signal: opts.signal,
      approvalGate: opts.approvalGate,
      onApprovalRequired: opts.onApprovalRequired,
      onApprovalResolved: opts.onApprovalResolved,
      unavailableMessage: '导出服务暂不可用。',
      cancelMessage: '用户取消了导出操作。',
      run: opts.deps.exportScheduleOrJournal
        ? () =>
            opts.deps.exportScheduleOrJournal!({
              target,
              format,
              startDate: typeof opts.args.start_date === 'string' ? opts.args.start_date.trim() : undefined,
              endDate: typeof opts.args.end_date === 'string' ? opts.args.end_date.trim() : undefined,
              includeCourses: typeof opts.args.include_courses === 'boolean' ? opts.args.include_courses : true,
              includeActivities: typeof opts.args.include_activities === 'boolean' ? opts.args.include_activities : true,
              includeAssignments: typeof opts.args.include_assignments === 'boolean' ? opts.args.include_assignments : true,
              includePersonalTodos:
                typeof opts.args.include_personal_todos === 'boolean' ? opts.args.include_personal_todos : true,
              includeJournalSummary: opts.args.include_journal_summary === true,
              ...(opts.headless ? { headless: true } : {}),
              ...(validatedLocalDir ? { localDestDir: validatedLocalDir } : {})
            })
        : undefined,
      formatSuccess: res => `已成功导出（共 ${res.count ?? 0} 条）至：${res.filePath || '所选路径'}`
    })
  }

  if (opts.name === 'sync_planner_to_cloud') {
    return requestAndRunL1Action({
      toolName: opts.name,
      label,
      title: '备份并同步日程与日记到云盘',
      summary: '将个人待办与每日日记归档至交大云盘并拉取合并云端改动',
      details: ['要求交大云盘处于已连接状态，绝不会删除你本地的手写正文'],
      signal: opts.signal,
      approvalGate: opts.approvalGate,
      onApprovalRequired: opts.onApprovalRequired,
      onApprovalResolved: opts.onApprovalResolved,
      unavailableMessage: '云盘同步服务暂不可用。',
      cancelMessage: '用户取消了云盘同步操作。',
      run: opts.deps.syncPlannerToCloud ? () => opts.deps.syncPlannerToCloud!() : undefined,
      formatSuccess: res => res.message || `已完成备份并同步至云盘（处理 ${res.uploadedFiles ?? 0} 份数据）。`
    })
  }

  if (opts.name === 'upload_local_to_cloud') {
    const rawRelPaths = Array.isArray(opts.args.rel_paths)
      ? opts.args.rel_paths
          .map(p => String(p ?? '').trim())
          .filter(Boolean)
          .slice(0, 20)
      : []
    const rawDest = typeof opts.args.cloud_dest_dir === 'string' ? opts.args.cloud_dest_dir.trim() : ''
    const cloudDestDir = rawDest ? `/${rawDest.replace(/^\/+/, '').replace(/\/+$/, '')}` : ''
    if (rawRelPaths.length === 0 || !cloudDestDir || cloudDestDir.includes('..')) {
      return { ok: false, output: '参数不完整或非法：需要 1~20 条本地相对路径 rel_paths 与有效的云盘目标目录 cloud_dest_dir。', label }
    }
    const snap = opts.deps.getSnapshot()
    if (snap.localDestRoot) {
      for (const rel of rawRelPaths) {
        const chk = resolveInsideLocalRoot(snap.localDestRoot, rel, { allowRoot: false })
        if (!chk.ok) return { ok: false, output: chk.error || `路径「${rel}」超出课程下载目录范围`, label }
      }
    }
    const conflictStrategy = opts.args.conflict_strategy === 'overwrite' ? 'overwrite' : 'skip'
    return requestAndRunL1Action({
      toolName: opts.name,
      label,
      title: `上传 ${rawRelPaths.length} 项本地文件至交大云盘`,
      summary: `目标云盘目录：${cloudDestDir}`,
      details: [
        ...rawRelPaths.slice(0, 8).map(p => `本地路径：${p}`),
        `重名策略：${conflictStrategy === 'overwrite' ? '覆盖' : '跳过'}`
      ],
      signal: opts.signal,
      approvalGate: opts.approvalGate,
      onApprovalRequired: opts.onApprovalRequired,
      onApprovalResolved: opts.onApprovalResolved,
      unavailableMessage: '交大云盘上传服务暂不可用。',
      cancelMessage: '用户取消了上传到云盘操作。',
      run: opts.deps.uploadLocalToCloud
        ? () => opts.deps.uploadLocalToCloud!({ relPaths: rawRelPaths, cloudDestDir, conflictStrategy })
        : undefined,
      formatSuccess: res => res.message || `已提交 ${res.count ?? rawRelPaths.length} 项上传至 ${cloudDestDir}。`
    })
  }

  if (opts.name === 'manage_journal') {
    const action =
      opts.args.action === 'upsert' || opts.args.action === 'delete' || opts.args.action === 'draft_review'
        ? opts.args.action
        : null
    const dateKey = String(opts.args.date_key || '').trim()
    if (!action || !isValidDateKey(dateKey)) {
      return { ok: false, output: '参数错误：action 必须为 upsert/delete/draft_review，且 date_key 需为 YYYY-MM-DD。', label }
    }
    const content = typeof opts.args.content === 'string' ? opts.args.content : undefined
    if (action === 'upsert' && (!content || !content.trim())) {
      return { ok: false, output: 'upsert 操作必须提供非空 content 正文。', label }
    }
    const mood =
      typeof opts.args.mood === 'string' && VALID_JOURNAL_MOODS.has(opts.args.mood)
        ? (opts.args.mood as JournalMood)
        : undefined
    const tags = Array.isArray(opts.args.tags)
      ? opts.args.tags.filter((t): t is string => typeof t === 'string' && Boolean(t.trim()))
      : undefined
    const titleMap = {
      upsert: `更新 ${dateKey} 每日日记`,
      delete: `高危操作确认：删除 ${dateKey} 每日日记`,
      draft_review: `生成 ${dateKey} 学习复盘草稿`
    } as const
    return requestAndRunL1Action({
      toolName: opts.name,
      label,
      title: titleMap[action],
      summary: action === 'upsert' ? `${(content || '').trim().slice(0, 80)}…` : `目标日期：${dateKey}`,
      details: [
        action === 'delete'
          ? '确认后将删除该日期的本地日记记录'
          : action === 'draft_review'
            ? '将结合当日课表与待办起草复盘建议，不会直接覆盖原日记'
            : '确认后将使用新正文保存至每日日记'
      ],
      danger: action === 'delete',
      signal: opts.signal,
      approvalGate: opts.approvalGate,
      onApprovalRequired: opts.onApprovalRequired,
      onApprovalResolved: opts.onApprovalResolved,
      unavailableMessage: '每日日记管理服务暂不可用。',
      cancelMessage: '用户取消了每日日记操作。',
      run: opts.deps.manageJournal
        ? () => opts.deps.manageJournal!({ action, dateKey, content, mood, tags })
        : undefined,
      formatSuccess: res =>
        action === 'draft_review' && res.draftMarkdown
          ? `已起草 ${dateKey} 复盘草稿：\n\n${res.draftMarkdown.slice(0, 3500)}`
          : res.message || `已完成 ${dateKey} 日记操作。`
    })
  }

  if (opts.name === 'remove_todo') {
    const id = String(opts.args.id || '').trim()
    if (!id) return { ok: false, output: '参数不足：请提供要删除的个人待办 id。', label }
    return requestAndRunL1Action({
      toolName: opts.name,
      label,
      title: '高危操作确认：删除个人待办事项',
      summary: `待办 ID：${id}`,
      details: ['确认后将从个人待办清单中移除该条目'],
      danger: true,
      signal: opts.signal,
      approvalGate: opts.approvalGate,
      onApprovalRequired: opts.onApprovalRequired,
      onApprovalResolved: opts.onApprovalResolved,
      unavailableMessage: '待办删除服务暂不可用。',
      cancelMessage: '用户取消了删除待办操作。',
      run: opts.deps.removeTodo ? () => opts.deps.removeTodo!({ id }) : undefined,
      formatSuccess: res => res.message || `已删除待办事项 ${id}。`
    })
  }

  if (opts.name === 'maintain_transfers') {
    const action = opts.args.action === 'clear_finished' || opts.args.action === 'retry_failed' ? opts.args.action : null
    if (!action) return { ok: false, output: '参数错误：action 必须为 clear_finished 或 retry_failed。', label }
    const taskIds = Array.isArray(opts.args.task_ids)
      ? opts.args.task_ids.map(v => String(v ?? '').trim()).filter(Boolean).slice(0, 50)
      : undefined
    return requestAndRunL1Action({
      toolName: opts.name,
      label,
      title: action === 'retry_failed' ? '批量重试失败的传输任务' : '清理已完成传输记录',
      summary:
        action === 'retry_failed'
          ? taskIds && taskIds.length > 0
            ? `指定重试 ${taskIds.length} 项失败任务`
            : '重试当前全部失败任务'
          : '仅清理已完成/已跳过/已取消的历史记录，不删除本地或云盘文件',
      details: ['不会中断正在进行中的下载任务'],
      signal: opts.signal,
      approvalGate: opts.approvalGate,
      onApprovalRequired: opts.onApprovalRequired,
      onApprovalResolved: opts.onApprovalResolved,
      unavailableMessage: '传输中心维护服务暂不可用。',
      cancelMessage: '用户取消了传输中心维护操作。',
      run: opts.deps.maintainTransfers ? () => opts.deps.maintainTransfers!({ action, taskIds }) : undefined,
      formatSuccess: res => res.message || '已完成传输中心维护操作。'
    })
  }

  if (opts.name === 'update_app_preferences') {
    const patch: CopilotPreferencesPatch = {}
    const details: string[] = []
    if (opts.args.theme === 'dark' || opts.args.theme === 'light' || opts.args.theme === 'system') {
      patch.theme = opts.args.theme
      details.push(
        `外观主题 → ${
          opts.args.theme === 'light' ? '浅色' : opts.args.theme === 'system' ? '跟随系统' : '深色'
        }`
      )
    }
    if (typeof opts.args.local_dest_dir === 'string' && opts.args.local_dest_dir.trim()) {
      const check = validateSafeLocalDownloadDir(opts.args.local_dest_dir.trim())
      if (!check.ok || !check.resolvedPath) {
        return { ok: false, output: check.error || '课程下载目录未通过安全校验', label }
      }
      patch.localDestRoot = check.resolvedPath
      details.push(`课程下载目录 → ${check.resolvedPath}`)
    }
    if (typeof opts.args.cloud_dest_dir === 'string' && opts.args.cloud_dest_dir.trim()) {
      const raw = opts.args.cloud_dest_dir.trim()
      if (raw.includes('..')) return { ok: false, output: '云盘根目录不可包含 ..。', label }
      patch.cloudDestRoot = `/${raw.replace(/^\/+/, '').replace(/\/+$/, '')}`
      details.push(`云盘根目录 → ${patch.cloudDestRoot}`)
    }
    if (opts.args.download_mode === 'local' || opts.args.download_mode === 'cloud' || opts.args.download_mode === 'both') {
      patch.downloadMode = opts.args.download_mode
      details.push(`默认下载去向 → ${patch.downloadMode}`)
    }
    if (typeof opts.args.concurrency === 'number' && Number.isFinite(opts.args.concurrency)) {
      patch.concurrency = Math.max(1, Math.min(8, Math.round(opts.args.concurrency)))
      details.push(`同时下载数 → ${patch.concurrency}`)
    }
    if (typeof opts.args.max_download_speed_kbps === 'number' && Number.isFinite(opts.args.max_download_speed_kbps)) {
      patch.maxDownloadSpeedKBps = Math.max(0, Math.round(opts.args.max_download_speed_kbps))
      details.push(`全局限速 → ${patch.maxDownloadSpeedKBps === 0 ? '不限速' : `${patch.maxDownloadSpeedKBps} KB/s`}`)
    }
    if (typeof opts.args.ddl_reminder_enabled === 'boolean') {
      patch.ddlReminderEnabled = opts.args.ddl_reminder_enabled
      details.push(`DDL 提醒 → ${patch.ddlReminderEnabled ? '开启' : '关闭'}`)
    }
    if (typeof opts.args.ddl_reminder_hours_before === 'number' && Number.isFinite(opts.args.ddl_reminder_hours_before)) {
      patch.ddlReminderHoursBefore = Math.max(1, Math.min(168, Math.round(opts.args.ddl_reminder_hours_before)))
      details.push(`DDL 提前提醒 → ${patch.ddlReminderHoursBefore} 小时`)
    }
    if (typeof opts.args.ai_model === 'string' && opts.args.ai_model.trim()) {
      patch.aiModel = opts.args.ai_model.trim().slice(0, 120)
      details.push(`默认 AI 模型 → ${patch.aiModel}`)
    }
    if (typeof opts.args.ppt_save_images === 'boolean') {
      patch.pptSaveImages = opts.args.ppt_save_images
      details.push(`PPT 保留原图 → ${patch.pptSaveImages ? '开启' : '关闭'}`)
    }
    if (typeof opts.args.auto_download_update === 'boolean') {
      patch.autoDownloadUpdate = opts.args.auto_download_update
      details.push(`后台自动下载更新 → ${patch.autoDownloadUpdate ? '开启' : '关闭'}`)
    }
    if (opts.args.file_conflict_strategy === 'skip' || opts.args.file_conflict_strategy === 'overwrite') {
      patch.fileConflictStrategy = opts.args.file_conflict_strategy
      details.push(`重名文件策略 → ${patch.fileConflictStrategy === 'overwrite' ? '覆盖' : '跳过'}`)
    }
    if (details.length === 0) {
      return { ok: false, output: '未提供有效的可修改配置项。', label }
    }
    return requestAndRunL1Action({
      toolName: opts.name,
      label,
      title: '修改应用设置',
      summary: `即将更新 ${details.length} 项设置`,
      details,
      signal: opts.signal,
      approvalGate: opts.approvalGate,
      onApprovalRequired: opts.onApprovalRequired,
      onApprovalResolved: opts.onApprovalResolved,
      unavailableMessage: '应用设置桥接服务暂不可用。',
      cancelMessage: '用户取消了应用设置修改。',
      run: opts.deps.updateAppPreferences
        ? async () => {
            const res = await opts.deps.updateAppPreferences!(patch)
            if (res.ok) opts.onPreferencesUpdated?.(res.applied)
            return res
          }
        : undefined,
      formatSuccess: res => res.message || `已更新应用设置（${details.join('；')}）。`
    })
  }

  return { ok: false, output: `未处理的工具：${opts.name}`, label }
}
