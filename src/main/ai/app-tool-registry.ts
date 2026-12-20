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
  CanvasLectureTextSummary,
  CopilotPreferencesPatch,
  CopilotRefreshTarget,
  DailyJournalEntry,
  DownloadMode,
  FeedbackModalPrefill,
  FeedbackType,
  JournalMood,
  PendingJumpTarget,
  ScheduleViewMode,
  TodoItem,
  TranscriptSegment
} from '../../shared/types'
import { formatBytes, formatMindmapOutlineMarkdown, formatTimelineMs, sanitizeFsName } from '../../shared/utils'
import { buildJournalExcerpt, JOURNAL_MOOD_META, VALID_JOURNAL_MOODS } from '../../shared/planner-utils'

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
  videoCourseId?: string | number
  ivsVideoId?: string | number
  canvasCourseId?: string | number
  auditedRefId?: number
  auditedVideoId?: number
}

export interface AppToolRuntimeDeps {
  getSnapshot: () => AiCopilotAppSnapshot
  fetchCourseItems?: (opts: {
    platform: 'canvas' | 'audited' | 'cnmooc'
    courseId: string | number
    query?: string
  }) => Promise<AppToolCourseItem[]>
  fetchLectureContent?: (opts: {
    platform: 'canvas' | 'audited'
    videoCourseId?: string | number
    ivsVideoId?: string | number
    canvasCourseId?: string | number
    auditedRefId?: number
    auditedVideoId?: number
    query?: string
  }) => Promise<{
    transcriptItems: TranscriptSegment[]
    pptSlides: Array<{ page: number; text: string }>
    officialSummary?: CanvasLectureTextSummary | null
  }>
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
  listCloudDriveDir?: (dirPath: string) => Promise<{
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
    saveMode?: 'local' | 'cloud' | 'both'
    localDestDir?: string
    items: Array<{ id: string; title: string; kind: 'file' | 'video' | 'ppt'; url?: string }>
  }) => Promise<{ ok: boolean; count?: number; taskIds?: string[]; message?: string; error?: string }>
  controlTransfer?: (opts: {
    action: 'pause' | 'resume' | 'cancel'
    taskId?: string
  }) => Promise<{ ok: boolean; message?: string; error?: string }>
  exportMarkdownNote?: (opts: {
    fileName: string
    content: string
  }) => Promise<{ ok: boolean; filePath?: string; error?: string }>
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
    const realRoot = realpathSync(rootDir)
    if (existsSync(candidate)) {
      const realCandidate = realpathSync(candidate)
      const realRel = path.relative(realRoot, realCandidate)
      if (!realRel || realRel === '.' || realRel.startsWith('..') || path.isAbsolute(realRel)) {
        return { ok: false, error: '安全拦截：检测到符号链接指向课程下载目录之外，已拒绝操作' }
      }
    } else if (options?.mustExist) {
      return { ok: false, error: `未找到目标文件或目录：${cleanedRel}` }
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
    description: '查询指定课程下的课件文件、课堂录播/PPT 讲次或作业清单（只读元数据，不触发下载）。',
    parameters: {
      type: 'object',
      properties: {
        platform: {
          type: 'string',
          enum: ['canvas', 'audited', 'cnmooc'],
          description: '所属平台'
        },
        course_id: { type: 'string', description: '课程 ID（从 list_courses 获取）' },
        query: { type: 'string', description: '可选：按文件名或讲次标题筛选' }
      },
      required: ['platform', 'course_id']
    },
    label: args => (args.query ? `检索课程资源「${String(args.query).slice(0, 14)}」` : '查询课程文件与讲次')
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
    description: '按需查询某讲次的语音逐字稿片段、PPT 文字要点或学校官方概要导图（只读）。',
    parameters: {
      type: 'object',
      properties: {
        platform: { type: 'string', enum: ['canvas', 'audited'], description: '讲次所属平台' },
        video_course_id: { type: 'string', description: 'Canvas 讲次 videoCourseId（canvas 平台传入）' },
        ivs_video_id: { type: 'string', description: '可选：Canvas 讲次 ivsVideoId，用于同步读取 PPT 幻灯片文字' },
        canvas_course_id: { type: 'string', description: '可选：Canvas 课程 ID' },
        audited_ref_id: { type: 'integer', description: '旁听讲次 refId（audited 平台传入）' },
        audited_video_id: { type: 'integer', description: '旁听讲次 videoId（可选）' },
        query: { type: 'string', description: '可选：在逐字稿中检索的关键词' }
      },
      required: ['platform']
    },
    label: args => (args.query ? `检索课堂内容「${String(args.query).slice(0, 14)}」` : '查阅课堂讲次内容')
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
    description: '只读查看交大云盘指定目录的文件列表与个人云盘空间占用情况（不可写、不可删除）。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '云盘目录路径，默认根目录 "/"' }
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
      '将指定课程的文件/录播/PPT 加入下载或云盘转存队列。支持本次临时指定保存模式（local 本地 / cloud 云盘 / both 双备份）及安全的本地绝对目录（如 D:\\SJTU\\课程名）。会弹出审批卡片展示明细与路径，经用户点「确认执行」后才会真正开始下载。',
    parameters: {
      type: 'object',
      properties: {
        platform: { type: 'string', enum: ['canvas', 'audited', 'cnmooc'], description: '课程所属平台' },
        course_id: { type: 'string', description: '课程 ID' },
        course_name: { type: 'string', description: '课程名称' },
        save_mode: {
          type: 'string',
          enum: ['local', 'cloud', 'both'],
          description: '可选：本次下载目标（local 仅本地 / cloud 仅云盘 / both 双备份），不传则沿用应用当前设置'
        },
        local_dest_dir: {
          type: 'string',
          description: '可选：当保存到本地时的绝对目录路径（如 D:\\SJTU\\程序设计），不能是系统受保护目录'
        },
        items: {
          type: 'array',
          description: '待下载条目列表（上限 20 项，id 取自 get_course_items）',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string' },
              title: { type: 'string' },
              kind: { type: 'string', enum: ['file', 'video', 'ppt'] },
              url: { type: 'string' }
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
    description: '将整理好的学习笔记、日程清单或复习提纲保存为本地 Markdown (.md) 文件（严格保存在允许的下载目录或系统保存框内）。必须经用户点击「确认执行」才写入。',
    parameters: {
      type: 'object',
      properties: {
        file_name: { type: 'string', description: '不含路径的建议文件名（例如 大学物理本周复习提纲.md）' },
        content: { type: 'string', description: '完整的 Markdown 文本内容' }
      },
      required: ['file_name', 'content']
    },
    label: args => `申请导出笔记「${String(args.file_name || '笔记.md').slice(0, 20)}」`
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
        include_journal_summary: { type: 'boolean', description: '导出日历时是否附带每日日记摘要（默认 false）' }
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

/** 供外部本机 MCP Server 使用的严格只读工具清单（仅 L0_READ 且 mcpExposed=true） */
export function getMcpToolDefinitions(): Array<{
  name: string
  description: string
  inputSchema: Record<string, unknown>
}> {
  return APP_TOOL_DEFINITIONS.filter(t => t.tier === 'L0_READ' && t.mcpExposed).map(t => ({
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

    if (platform === 'all' || platform === 'canvas') {
      for (const c of snap.canvasCourses) {
        if (matchQ(c.name, c.teacher, c.term)) {
          rows.push(`[canvas] id=${c.id} | ${c.name}${c.teacher ? ` | 教师:${c.teacher}` : ''}${c.term ? ` | ${c.term}` : ''}`)
        }
      }
    }
    if (platform === 'all' || platform === 'audited') {
      for (const c of snap.auditedCourses) {
        if (matchQ(c.name, c.teacher, c.term)) {
          rows.push(`[audited] id=${c.resourceId} | ${c.name}${c.teacher ? ` | 教师:${c.teacher}` : ''}${c.term ? ` | ${c.term}` : ''}`)
        }
      }
    }
    if (platform === 'all' || platform === 'cnmooc') {
      for (const c of snap.cnmoocCourses) {
        if (matchQ(c.name, c.teacher, c.term)) {
          rows.push(`[cnmooc] id=${c.courseId} | ${c.name}${c.teacher ? ` | 教师:${c.teacher}` : ''}${c.term ? ` | ${c.term}` : ''}`)
        }
      }
    }

    if (rows.length === 0) {
      return q
        ? `未在已加载课程中找到包含「${q}」的课程（当前已缓存 Canvas ${snap.canvasCourses.length} 门、旁听 ${snap.auditedCourses.length} 门、CNMOOC ${snap.cnmoocCourses.length} 门）。`
        : '当前尚未加载到任何课程列表，用户可能还未打开对应课程页或尚未登录。'
    }
    return `共找到 ${rows.length} 门课程：\n${rows.slice(0, 60).join('\n')}`.slice(0, MAX_TOOL_OUTPUT_CHARS)
  }

  if (name === 'get_course_items') {
    const platform = String(args.platform || '') as 'canvas' | 'audited' | 'cnmooc'
    const courseId = String(args.course_id || '').trim()
    const query = String(args.query || '').trim()
    if (!['canvas', 'audited', 'cnmooc'].includes(platform) || !courseId) {
      return '参数不足：请提供合法的 platform（canvas/audited/cnmooc）与 course_id。'
    }
    if (!deps.fetchCourseItems) {
      return '当前环境暂未连接课程明细读取接口。'
    }
    const items = await deps.fetchCourseItems({ platform, courseId, query: query || undefined })
    if (items.length === 0) {
      return `课程 ${courseId} 未查询到匹配的课件或讲次资源。`
    }
    const lines = items.slice(0, 40).map(item => {
      const meta: string[] = [`kind=${item.kind}`, `id=${item.id}`]
      if (item.size && item.size > 0) meta.push(formatBytes(item.size))
      if (item.dueAt) meta.push(`截止:${item.dueAt}`)
      if (item.videoCourseId) meta.push(`videoCourseId=${item.videoCourseId}`)
      if (item.ivsVideoId) meta.push(`ivsVideoId=${item.ivsVideoId}`)
      if (item.canvasCourseId) meta.push(`canvasCourseId=${item.canvasCourseId}`)
      if (item.auditedRefId) meta.push(`refId=${item.auditedRefId}`)
      if (item.url) meta.push(`url=${item.url}`)
      return `- ${item.title} (${meta.join(', ')})`
    })
    return `共查询到 ${items.length} 条资源（展示前 ${Math.min(items.length, 40)} 条）：\n${lines.join('\n')}`.slice(
      0,
      MAX_TOOL_OUTPUT_CHARS
    )
  }

  if (name === 'query_schedule') {
    const type = String(args.type || 'all')
    const startDate = String(args.start_date || '').trim()
    const endDate = String(args.end_date || '').trim()
    const q = String(args.query || '').trim().toLowerCase()

    const filtered = snap.scheduleEvents.filter(ev => {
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
      return `未找到符合条件的日程记录（当前共缓存 ${snap.scheduleEvents.length} 条日程；如为空可引导用户先打开一次「日程」页刷新）。`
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

  if (name === 'search_lecture_content') {
    const platform = String(args.platform || '') as 'canvas' | 'audited'
    if (platform !== 'canvas' && platform !== 'audited') {
      return 'platform 必须为 canvas 或 audited。'
    }
    if (!deps.fetchLectureContent) {
      return '当前环境暂不支持在线拉取讲次内容。'
    }
    const q = String(args.query || '').trim()
    const data = await deps.fetchLectureContent({
      platform,
      videoCourseId: args.video_course_id ? String(args.video_course_id) : undefined,
      ivsVideoId: args.ivs_video_id ? String(args.ivs_video_id) : undefined,
      canvasCourseId: args.canvas_course_id ? String(args.canvas_course_id) : undefined,
      auditedRefId: args.audited_ref_id ? Number(args.audited_ref_id) : undefined,
      auditedVideoId: args.audited_video_id ? Number(args.audited_video_id) : undefined,
      query: q || undefined
    })

    const parts: string[] = []
    if (data.officialSummary?.summary?.fullOverview) {
      parts.push(`【官方概要】\n${data.officialSummary.summary.fullOverview}`)
    }
    if (data.officialSummary?.mindmap?.nodes?.length) {
      parts.push(`【思维导图】\n${formatMindmapOutlineMarkdown(data.officialSummary.mindmap.nodes).slice(0, 2500)}`)
    }
    if (data.pptSlides.length > 0) {
      const pptLines = data.pptSlides
        .filter(s => s.text.trim())
        .filter(s => !q || s.text.toLowerCase().includes(q.toLowerCase()))
        .slice(0, 20)
        .map(s => `[PPT 第 ${s.page} 页] ${s.text.trim()}`)
      if (pptLines.length > 0) parts.push(`【PPT 要点】\n${pptLines.join('\n')}`)
    }
    if (data.transcriptItems.length > 0) {
      const matched = q
        ? data.transcriptItems.filter(s => s.text.toLowerCase().includes(q.toLowerCase())).slice(0, 20)
        : data.transcriptItems.slice(0, 35)
      if (matched.length > 0) {
        parts.push(
          `【语音逐字稿${q ? `（关键词「${q}」命中）` : '（前段节选）'}】\n` +
            matched.map(s => `[${formatTimelineMs(s.startTime)}] ${s.text.trim()}`).join('\n')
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
    const res = await deps.listCloudDriveDir(normalizedPath)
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
 * 严格供本机 MCP Server 调用的入口：
 * 硬性校验工具必须是 L0_READ 且 mcpExposed=true，彻底杜绝外部客户端触发 L1 写操作或 L2 禁区。
 */
export async function executeMcpToolCall(
  name: string,
  args: Record<string, unknown>,
  deps: AppToolRuntimeDeps
): Promise<{ ok: boolean; code?: 'PERMISSION_DENIED' | 'NOT_FOUND' | 'EXECUTION_ERROR'; output?: string; error?: string }> {
  const def = getAppToolDefinition(name)
  if (!def) {
    return { ok: false, code: 'NOT_FOUND', error: `工具不存在或未开放：${name}` }
  }
  if (def.tier !== 'L0_READ' || !def.mcpExposed) {
    return {
      ok: false,
      code: 'PERMISSION_DENIED',
      error: `越权拦截：本机 MCP 接口仅允许调用 L0 只读工具，禁止外部调用 ${name}`
    }
  }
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
  signal?: AbortSignal
  onNavigate?: (target: PendingJumpTarget) => void
  onFeedbackPrefill?: (prefill: FeedbackModalPrefill) => void
  onPreferencesUpdated?: (patch: CopilotPreferencesPatch) => void
  onRefreshTriggered?: (target: CopilotRefreshTarget) => void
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
      opts.onRefreshTriggered?.(target)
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
    opts.onNavigate?.(target)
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
        const h = u.hostname.toLowerCase()
        if (
          h === 'localhost' ||
          h === '::1' ||
          h.endsWith('.local') ||
          /^127\./.test(h) ||
          /^10\./.test(h) ||
          /^169\.254\./.test(h) ||
          /^192\.168\./.test(h) ||
          /^172\.(1[6-9]|2\d|3[01])\./.test(h)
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
        return {
          id: String(it.id || ''),
          title: String(it.title || '未命名文件').slice(0, 100),
          kind: (it.kind === 'video' || it.kind === 'ppt' ? it.kind : 'file') as 'file' | 'video' | 'ppt',
          ...(safeUrl ? { url: safeUrl } : {}),
          ...(hostLabel ? { hostLabel } : {})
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
    const execRes = await opts.deps.enqueueDownload({
      platform,
      courseId: opts.args.course_id ? String(opts.args.course_id) : undefined,
      courseName,
      saveMode: effectiveMode,
      localDestDir: finalLocalDir,
      items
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
      run: () => opts.deps.controlTransfer!({ action, taskId }),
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
    const safeFileName = `${sanitizeFsName(rawName.replace(/\.md$/i, '')) || 'AI笔记'}.md`
    const decision = await opts.approvalGate.requestApproval({
      toolName: opts.name,
      title: `导出 Markdown 笔记`,
      summary: `文件名：${safeFileName}（约 ${content.length} 字）`,
      details: ['确认后将弹出系统保存窗口或写入你设定的下载目录'],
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
    const execRes = await opts.deps.exportMarkdownNote({ fileName: safeFileName, content })
    return {
      ok: execRes.ok,
      output: execRes.ok
        ? `已成功导出笔记至：${execRes.filePath || safeFileName}`
        : execRes.error || '导出笔记失败',
      label,
      approval: decision.approval
    }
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
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dateKey) || !snippet) {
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
      run: async overrides => {
        let finalDir = validatedDir
        if (overrides?.localDestDir?.trim()) {
          const check = validateSafeLocalDownloadDir(overrides.localDestDir)
          if (!check.ok) return { ok: false, error: check.error || '改选的目录未通过安全校验' }
          finalDir = check.resolvedPath
        }
        return opts.deps.downloadCloudEntries!({ entries, localDestDir: finalDir, useSubfolder })
      },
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
      run: () =>
        opts.deps.manageCloudDrive!({
          action,
          targetPath,
          newName,
          destDir,
          isDir: typeof opts.args.is_dir === 'boolean' ? opts.args.is_dir : undefined,
          trashId
        }),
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
      run: () => opts.deps.manageLocalFiles!({ action, relPath, newName, destRelDir }),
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
      run: () =>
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
        }),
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
      run: () =>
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
        }),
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
    return requestAndRunL1Action({
      toolName: opts.name,
      label,
      title: target === 'journal' ? '导出每日日记学习手账' : '导出 .ics 标准课程日历',
      summary: target === 'journal' ? `导出格式：${format.toUpperCase()}` : '包含课程安排、讲座与待办截止时间',
      details: ['确认后将弹出系统「另存为」窗口，由你确认最终保存位置'],
      signal: opts.signal,
      approvalGate: opts.approvalGate,
      onApprovalRequired: opts.onApprovalRequired,
      onApprovalResolved: opts.onApprovalResolved,
      unavailableMessage: '导出服务暂不可用。',
      cancelMessage: '用户取消了导出操作。',
      run: () =>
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
          includeJournalSummary: opts.args.include_journal_summary === true
        }),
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
      run: () => opts.deps.syncPlannerToCloud!(),
      formatSuccess: res => res.message || `已完成备份并同步至云盘（处理 ${res.uploadedFiles ?? 0} 份数据）。`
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
      run: async () => {
        const res = await opts.deps.updateAppPreferences!(patch)
        if (res.ok) opts.onPreferencesUpdated?.(res.applied)
        return res
      },
      formatSuccess: res => res.message || `已更新应用设置（${details.join('；')}）。`
    })
  }

  return { ok: false, output: `未处理的工具：${opts.name}`, label }
}
