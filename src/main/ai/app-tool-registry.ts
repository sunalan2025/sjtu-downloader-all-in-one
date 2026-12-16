import { randomUUID } from 'node:crypto'
import path from 'node:path'
import type {
  ActiveTab,
  AiCopilotAppSnapshot,
  AiPendingApproval,
  AiToolPermissionTier,
  AiUserQuestionPrompt,
  CanvasLectureTextSummary,
  PendingJumpTarget,
  TranscriptSegment
} from '../../shared/types'
import { formatBytes, formatMindmapOutlineMarkdown, formatTimelineMs, sanitizeFsName } from '../../shared/utils'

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
    auditedRefId?: number
    auditedVideoId?: number
    query?: string
  }) => Promise<{
    transcriptItems: TranscriptSegment[]
    pptSlides: Array<{ page: number; text: string }>
    officialSummary?: CanvasLectureTextSummary | null
  }>
  listCloudDriveDir?: (dirPath: string) => Promise<{
    path: string
    entries: Array<{ name: string; type: 'dir' | 'file'; size?: number; updatedAt?: string }>
    space?: { usedBytes: number; capacityBytes: number }
  }>
  getTransferStatus?: () => Promise<{
    active: Array<{ taskId: string; fileName: string; status: string; percent?: number; speedBps?: number }>
    recent: Array<{ taskId: string; fileName: string; courseName?: string; status: string }>
  }>
  enqueueDownload?: (opts: {
    platform: 'canvas' | 'audited' | 'cnmooc'
    courseId?: string | number
    courseName: string
    saveMode?: 'local' | 'cloud' | 'both'
    localDestDir?: string
    items: Array<{ id: string; title: string; kind: 'file' | 'video' | 'ppt'; url?: string }>
  }) => Promise<{ ok: boolean; count?: number; taskIds?: string[]; message?: string; error?: string }>
  controlTransfer?: (opts: {
    action: 'pause' | 'resume'
    taskId?: string
  }) => Promise<{ ok: boolean; message?: string; error?: string }>
  exportMarkdownNote?: (opts: {
    fileName: string
    content: string
  }) => Promise<{ ok: boolean; filePath?: string; error?: string }>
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
    updatedAt: Date.now()
  }
  return latestAppSnapshot
}

export function getCopilotAppSnapshot(): AiCopilotAppSnapshot {
  return latestAppSnapshot
}

/** 校验用户或 AI 指定的本地保存目录是否安全（必须为绝对路径，硬拦截系统目录、根目录与敏感凭据目录） */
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
  // 禁止直接写入磁盘根目录（如 C:\ 或 /）
  if (normalized.replace(/[\\/]+$/, '').toLowerCase() === parsed.root.replace(/[\\/]+$/, '').toLowerCase()) {
    return { ok: false, error: '为保护磁盘安全，不允许直接保存到磁盘根目录，请指定具体子文件夹' }
  }
  const lowerSlash = normalized.replace(/\\/g, '/').toLowerCase()
  const blockedPatterns = [
    /^\/?(?:[a-z]:)?\/windows(?:\/|$)/i,
    /^\/?(?:[a-z]:)?\/program files(?: \(x86\))?(?:\/|$)/i,
    /^\/?(?:[a-z]:)?\/programdata(?:\/|$)/i,
    /^\/?(?:[a-z]:)?\/system volume information(?:\/|$)/i,
    /^\/?(?:[a-z]:)?\/\$recycle\.bin(?:\/|$)/i,
    /\/appdata(?:\/|$)/i,
    /\/\.ssh(?:\/|$)/i,
    /\/\.gnupg(?:\/|$)/i,
    /\/\.aws(?:\/|$)/i,
    /\/\.gemini(?:\/|$)/i,
    /\/\.kube(?:\/|$)/i,
    /^\/(?:system|library|usr|bin|sbin|etc|var|private|dev|proc|sys)(?:\/|$)/i
  ]
  if (blockedPatterns.some(re => re.test(lowerSlash))) {
    return { ok: false, error: '安全拦截：禁止写入系统受保护目录或敏感配置目录' }
  }
  return { ok: true, resolvedPath: normalized }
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
        audited_ref_id: { type: 'integer', description: '旁听讲次 refId（audited 平台传入）' },
        audited_video_id: { type: 'integer', description: '旁听讲次 videoId（可选）' },
        query: { type: 'string', description: '可选：在逐字稿中检索的关键词' }
      },
      required: ['platform']
    },
    label: args => (args.query ? `检索课堂内容「${String(args.query).slice(0, 14)}」` : '查阅课堂讲次内容')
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
        settings_nav: { type: 'string', description: '可选：设置子页（general/storage/media/ai/network/account/about）' }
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
    description: '暂停或恢复正在进行的下载/转存任务（不提供取消或删除数据功能）。必须经用户点击「确认执行」才生效。',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['pause', 'resume'], description: '操作类型：pause 暂停 / resume 恢复' },
        task_id: { type: 'string', description: '可选：具体任务 ID；留空表示全部活动任务' }
      },
      required: ['action']
    },
    label: args => (args.action === 'resume' ? '申请恢复下载任务' : '申请暂停下载任务')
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
      `已同步日程条数：${snap.scheduleEvents.length} 条`,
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
export async function executeCopilotToolCall(opts: {
  name: string
  args: Record<string, unknown>
  deps: AppToolRuntimeDeps
  approvalGate: ApprovalGate
  questionGate?: QuestionGate
  signal?: AbortSignal
  onNavigate?: (target: PendingJumpTarget) => void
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
    const rawItems = Array.isArray(opts.args.items) ? opts.args.items.slice(0, 20) : []
    const items = rawItems
      .filter((it): it is Record<string, unknown> => Boolean(it && typeof it === 'object'))
      .map(it => ({
        id: String(it.id || ''),
        title: String(it.title || '未命名文件').slice(0, 100),
        kind: (it.kind === 'video' || it.kind === 'ppt' ? it.kind : 'file') as 'file' | 'video' | 'ppt',
        ...(typeof it.url === 'string' && /^https?:\/\//i.test(it.url) ? { url: it.url } : {})
      }))
      .filter(it => it.id && it.title)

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
      details: items.slice(0, 8).map(it => `[${it.kind}] ${it.title}`),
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
    const action = opts.args.action === 'resume' ? 'resume' : opts.args.action === 'pause' ? 'pause' : null
    if (!action) {
      return { ok: false, output: '非法参数：action 仅允许 pause 或 resume。', label }
    }
    const taskId = typeof opts.args.task_id === 'string' && opts.args.task_id.trim() ? opts.args.task_id.trim() : undefined
    const decision = await opts.approvalGate.requestApproval({
      toolName: opts.name,
      title: action === 'pause' ? '暂停下载任务' : '恢复下载任务',
      summary: taskId ? `目标任务 ID：${taskId}` : '作用范围：当前全部活动传输任务',
      details: [action === 'pause' ? '将暂停所选进行中的下载/转存任务' : '将继续所选已暂停的下载/转存任务'],
      signal: opts.signal,
      onRequired: a => opts.onApprovalRequired?.(a),
      onResolved: a => opts.onApprovalResolved?.(a)
    })

    if (!decision.approved) {
      return { ok: false, output: '用户取消了此次传输控制操作。', label, approval: decision.approval }
    }
    if (!opts.deps.controlTransfer) {
      return { ok: false, output: '传输控制接口暂不可用。', label, approval: decision.approval }
    }
    const execRes = await opts.deps.controlTransfer({ action, taskId })
    return {
      ok: execRes.ok,
      output: execRes.ok ? execRes.message || '操作已完成。' : execRes.error || '传输控制失败',
      label,
      approval: decision.approval
    }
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

  return { ok: false, output: `未处理的工具：${opts.name}`, label }
}
