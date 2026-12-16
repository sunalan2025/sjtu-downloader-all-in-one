/**
 * 共享工具函数
 */
import type { DownloadMode } from './types'
import { APP_DEFAULTS } from './config/defaults'

/** 文件名清洗：替换 Windows/Linux 文件系统非法字符，修剪末尾点与空格，截断至 180 字符 */
export function sanitizeFsName(name: string): string {
  const cleaned = name
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/[. ]+$/, '')
    .trim()
  const trimmed = cleaned.slice(0, 180) || '未命名'
  const reservedRegex = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i
  return reservedRegex.test(trimmed) ? `_${trimmed}` : trimmed
}

/** 默认命名模板 */
export const DEFAULT_NAMING_TEMPLATE = APP_DEFAULTS.defaultNamingTemplate

/** 默认本地下载子目录（位于系统「下载」目录下） */
export const DEFAULT_LOCAL_SUBDIR = 'SJTU课程'

/** 交大云盘下载默认归档子目录（位于本地保存根目录下） */
export const CLOUDPAN_DOWNLOAD_SUBDIR = '交大云盘'

/** 命名模板内置预设列表（设置页与校验共享唯一真相） */
export const NAMING_TEMPLATE_PRESETS = [
  '{term}/{course}/{category}/{fileName}',
  '{course}/{category}/{fileName}',
  '{course}/{fileName}'
] as const

/** 判断字符串是否为跨平台合法绝对本地路径（不依赖 node:path，供主进程与渲染进程共享） */
export function isAbsoluteLocalPath(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const trimmed = value.trim()
  if (!trimmed || trimmed.includes('\0')) return false
  return /^[a-zA-Z]:[\\/]/.test(trimmed) || /^\\\\[^\\]+\\[^\\]+/.test(trimmed) || /^\//.test(trimmed)
}

/** 清洗本地保存根目录偏好：合法绝对路径原样保留，空值或遗留相对路径（如旧版 'SJTU课程'）归一为 ''（跟随系统默认目录） */
export function sanitizeLocalDestRootPreference(value: unknown): string {
  return isAbsoluteLocalPath(value) ? value.trim() : ''
}

/** 判断字符串是否疑似学号/工号（纯数字 >= 6 位，或与已知 studentId 相同），避免误作为用户姓名展示 */
export function isLikelyStudentId(value?: string | null, studentId?: string | null): boolean {
  const trimmed = typeof value === 'string' ? value.trim() : ''
  if (!trimmed) return false
  if (studentId && trimmed.toLowerCase() === studentId.trim().toLowerCase()) return true
  return /^\d{6,}$/.test(trimmed)
}

/** 从多个候选字段中选取首个真实姓名（过滤空串与纯数字学号/工号） */
export function pickDisplayName(
  candidates: Array<string | null | undefined>,
  studentId?: string | null
): string | undefined {
  for (const raw of candidates) {
    const trimmed = typeof raw === 'string' ? raw.trim() : ''
    if (trimmed && !isLikelyStudentId(trimmed, studentId)) {
      return trimmed
    }
  }
  return undefined
}

/** 提取文件路径的父目录文本用于界面展示（纯字符串实现，兼容 Windows 与 POSIX 分隔符） */
export function getParentDirDisplay(fullPath?: string): string {
  if (!fullPath) return ''
  const trimmed = fullPath.trim().replace(/[\\/]+$/, '')
  if (!trimmed) return ''
  const lastSep = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'))
  if (lastSep <= 0) return trimmed
  if (lastSep === 2 && /^[a-zA-Z]:/.test(trimmed)) return trimmed.slice(0, 3)
  return trimmed.slice(0, lastSep)
}

/** 将路径字符串按 '/' 或 '\' 分拆为安全分段（保留多级子目录并逐段消毒，剔除空段及 '.' / '..'） */
export function sanitizePathSegments(raw?: string | null): string[] {
  if (!raw || typeof raw !== 'string') return []
  return raw
    .split(/[\\/]+/)
    .map(seg => seg.trim())
    .filter(seg => seg.length > 0 && seg !== '.' && seg !== '..')
    .map(sanitizeFsName)
}

/** 路径模板占位符类型 */
export interface ArchiveTemplateVars {
  term?: string
  course?: string
  category?: string
  subDir?: string
  platform?: string
  teacher?: string
  fileName: string
  title?: string
  ext?: string
}

/** 根据自定义模板格式化落盘/云盘相对路径（单一事实来源） */
export function formatPathFromTemplate(
  template: string,
  vars: ArchiveTemplateVars
): string {
  const tpl = template.trim() || DEFAULT_NAMING_TEMPLATE
  const lastDot = vars.fileName.lastIndexOf('.')
  const derivedExt = lastDot > 0 ? vars.fileName.slice(lastDot + 1) : ''
  const derivedTitle = lastDot > 0 ? vars.fileName.slice(0, lastDot) : vars.fileName

  const cleanSubDirs = sanitizePathSegments(vars.subDir)
  const cleanCategory = sanitizePathSegments(vars.category)
  const combinedCategory = [...cleanCategory, ...cleanSubDirs].join('/')

  const multiSegKeys: Record<string, string> = {
    category: combinedCategory
  }
  const singleSegMap: Record<string, string> = {
    term: vars.term ? sanitizeFsName(vars.term) : '',
    course: vars.course ? sanitizeFsName(vars.course) : '未命名课程',
    platform: vars.platform ? sanitizeFsName(vars.platform) : '',
    teacher: vars.teacher ? sanitizeFsName(vars.teacher) : '',
    fileName: sanitizeFsName(vars.fileName),
    title: sanitizeFsName(vars.title ?? derivedTitle),
    ext: sanitizeFsName(vars.ext ?? derivedExt)
  }

  const outSegments: string[] = []
  for (const rawSeg of tpl.split('/')) {
    const trimmedSeg = rawSeg.trim()
    if (!trimmedSeg) continue
    if (/^\{category\}$/i.test(trimmedSeg)) {
      if (multiSegKeys.category) outSegments.push(...multiSegKeys.category.split('/').filter(Boolean))
      continue
    }
    let s = rawSeg
    for (const [k, v] of Object.entries({ ...singleSegMap, category: combinedCategory.replace(/\//g, '_') })) {
      s = s.replace(new RegExp(`\\{${k}\\}`, 'gi'), v)
    }
    s = s.trim()
    if (s) outSegments.push(sanitizeFsName(s))
  }

  if (!/\{fileName\}|\{title\}/i.test(tpl) && vars.fileName) {
    outSegments.push(sanitizeFsName(vars.fileName))
  }

  return outSegments.join('/')
}

/** 根据归档模板解析出目录分段（不含文件名，供本地 join(base, ...segs) 与云盘 buildCloudRemoteSegments 共用） */
export function resolveArchiveFolderSegments(
  template: string | undefined,
  vars: Omit<ArchiveTemplateVars, 'fileName'>
): string[] {
  const formatted = formatPathFromTemplate(template || DEFAULT_NAMING_TEMPLATE, {
    ...vars,
    fileName: '__item__'
  })
  const segs = formatted.split('/').filter(Boolean)
  return segs.length > 1 ? segs.slice(0, -1) : []
}

/** 根据任务 source 推导平台展示名 */
export function inferPlatformLabel(source?: string): string {
  if (!source) return ''
  if (source.startsWith('canvas')) return 'Canvas课程'
  if (source === 'cnmooc') return '好大学在线'
  if (source === 'v.sjtu' || source === 'vsjtu') return '旁听课程'
  return ''
}

/** 将新版结构化 spec 或旧版拼接了路径的 spec 统一归一化为模板字段 */
export function resolveSpecArchiveVars(spec: {
  courseName: string
  term?: string
  fileName: string
  category?: string
  subDir?: string
  platform?: string
  teacher?: string
  source?: string
}): ArchiveTemplateVars {
  const platform = spec.platform ?? inferPlatformLabel(spec.source)
  let term = spec.term?.trim() || ''
  let course = spec.courseName.trim()
  let category = spec.category?.trim() || ''
  let subDir = spec.subDir?.trim() || ''

  // 兼容旧版 Canvas 编码："Canvas课程/{term}/{course}/files/{rel}" 或 "Canvas课程/{term}/{course}/videos/课堂视频"
  if (course.startsWith('Canvas课程/')) {
    const rest = course.slice('Canvas课程/'.length).split('/').filter(Boolean)
    if (rest.length > 0 && !term && /^\d{4}-\d{4}/.test(rest[0])) {
      term = rest.shift() || ''
    }
    const filesIdx = rest.indexOf('files')
    const videosIdx = rest.indexOf('videos')
    if (filesIdx >= 0) {
      course = rest.slice(0, filesIdx).join('-') || rest[0] || course
      if (!category || category === 'files') category = '课件资料'
      if (!subDir) subDir = rest.slice(filesIdx + 1).join('/')
    } else if (videosIdx >= 0) {
      course = rest.slice(0, videosIdx).join('-') || rest[0] || course
      if (!category || category === 'videos') category = '课堂视频'
    } else if (rest.length > 0) {
      course = rest.join('-')
    }
  } else if (spec.source === 'cnmooc' && course.includes('/') && !category) {
    const parts = course.split('/').filter(Boolean)
    course = parts[0] || course
    category = parts.slice(1).join('/')
  } else {
    if (category === 'files') category = '课件资料'
    else if (category === 'videos') category = '课堂视频'
  }

  return {
    term,
    course: course || '未命名课程',
    category,
    subDir,
    platform,
    teacher: spec.teacher?.trim() || '',
    fileName: spec.fileName
  }
}

/** 基于令牌桶的全局带宽限速器 */
export class SpeedLimiter {
  private maxBytesPerSec = 0
  private tokens = 0
  private lastCheck = Date.now()

  public setLimitKBps(limitKBps: number): void {
    this.maxBytesPerSec = limitKBps > 0 ? limitKBps * 1024 : 0
    this.tokens = this.maxBytesPerSec
    this.lastCheck = Date.now()
  }

  public isLimited(): boolean {
    return this.maxBytesPerSec > 0
  }

  /**
   * 尝试消费指定字节数并返回需要暂停的延迟时间 (ms)。
   * 返回 0 表示当前令牌充足；返回 > 0 表示需调用 resp.pause() 并延迟对应时间后 resume。
   */
  public acquireDelay(bytes: number): number {
    if (this.maxBytesPerSec <= 0 || bytes <= 0) return 0

    const now = Date.now()
    const elapsedSec = (now - this.lastCheck) / 1000
    this.lastCheck = now

    // 补充令牌（上限为 1.2 秒的配额，防止突发洪峰）
    this.tokens = Math.min(this.maxBytesPerSec * 1.2, this.tokens + elapsedSec * this.maxBytesPerSec)

    if (this.tokens >= bytes) {
      this.tokens -= bytes
      return 0
    }

    const missing = bytes - this.tokens
    this.tokens = 0
    const waitMs = Math.round((missing / this.maxBytesPerSec) * 1000)
    return Math.min(Math.max(waitMs, 10), 3000)
  }

  public async consume(bytes: number): Promise<void> {
    const delay = this.acquireDelay(bytes)
    if (delay > 0) {
      await new Promise(r => setTimeout(r, delay))
    }
  }
}

export const globalSpeedLimiter = new SpeedLimiter()

/** 字节格式化：支持 KB/MB/GB/TB，保留合适的小数位数 */
export function formatBytes(b: number): string {
  if (!b || b < 0) return '0 B'
  if (b < 1024) return `${b} B`
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`
  if (b < 1024 * 1024 * 1024) return `${(b / 1024 / 1024).toFixed(1)} MB`
  if (b < 1024 * 1024 * 1024 * 1024) return `${(b / 1024 / 1024 / 1024).toFixed(2)} GB`
  return `${(b / 1024 / 1024 / 1024 / 1024).toFixed(2)} TB`
}

/**
 * 将课程按学期归类 (R2-F1)。
 * 支持 raw API 对象 (term: { name: string }) 与已解析的 CanvasCourse (term: string)。
 * term 缺失、空或 null 时归类到 '(无学期)'。
 */
export function groupCoursesByTerm<T extends { term?: string | { name?: string } | null }>(
  courses: T[]
): Record<string, T[]> {
  const grouped: Record<string, T[]> = {}
  for (const c of courses) {
    let termName = ''
    if (typeof c.term === 'string') {
      termName = c.term.trim()
    } else if (c.term && typeof c.term === 'object' && typeof c.term.name === 'string') {
      termName = c.term.name.trim()
    }
    const key = termName || '未标注学期'
    if (!grouped[key]) grouped[key] = []
    grouped[key].push(c)
  }
  return grouped
}

/**
 * 学期逆序排序 (R2-F1)。
 * 按照时间倒序排列（最新学期排在最前，'(无学期)' 排在最后）。
 */
export function sortAcademicTerms(terms: string[]): string[] {
  return [...terms].sort((a, b) => {
    if (a === '未标注学期' || a === '(无学期)') return 1
    if (b === '未标注学期' || b === '(无学期)') return -1
    return b.localeCompare(a, 'zh-CN', { numeric: true })
  })
}

/**
 * 校验外部跳转 URL 是否为安全合法的 Web 网页协议（仅允许 http/https，防 file/javascript 等危险本地命令协议）
 */
export function isSafeExternalUrl(url: unknown): boolean {
  if (typeof url !== 'string' || !url.trim()) return false
  try {
    const parsed = new URL(url.trim())
    return parsed.protocol === 'http:' || parsed.protocol === 'https:'
  } catch {
    return false
  }
}

/**
 * 确保 Canvas 相对路径被补全为完整的交大 Canvas 直链
 */
export function normalizeCanvasUrl(url?: string, defaultBase = 'https://oc.sjtu.edu.cn'): string {
  if (!url || typeof url !== 'string' || !url.trim()) return ''
  const trimmed = url.trim()
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
    return trimmed
  }
  if (trimmed.startsWith('/')) {
    return `${defaultBase.replace(/\/+$/, '')}${trimmed}`
  }
  return `${defaultBase.replace(/\/+$/, '')}/${trimmed}`
}

/**
 * 标准时间戳/日期字符串格式化工具
 * 支持 Date 对象、毫秒时间戳 (number) 及 ISO/标准日期字符串。
 * 格式化为：YYYY-MM-DD HH:mm（当 includeTime 为 true 时）或 YYYY-MM-DD（当 includeTime 为 false 时）。
 * 若解析失败或为空，返回 fallback（默认 '-'）。
 */
export function formatDate(
  val?: string | number | Date | null,
  options?: { includeTime?: boolean; fallback?: string }
): string {
  const fallback = options?.fallback ?? '-'
  if (val === null || val === undefined || val === '' || val === 0) return fallback
  try {
    const d = val instanceof Date ? val : new Date(val)
    if (isNaN(d.getTime())) {
      return typeof val === 'string' ? val : fallback
    }
    const y = d.getFullYear()
    const m = String(d.getMonth() + 1).padStart(2, '0')
    const date = String(d.getDate()).padStart(2, '0')
    if (options?.includeTime === false) {
      return `${y}-${m}-${date}`
    }
    const h = String(d.getHours()).padStart(2, '0')
    const min = String(d.getMinutes()).padStart(2, '0')
    return `${y}-${m}-${date} ${h}:${min}`
  } catch {
    return typeof val === 'string' ? val : fallback
  }
}

/** 极简相对时间格式化（用于 AI 对话消息底栏，如「刚刚」「3 分钟前」「2 小时前」「05-12」） */
export function formatRelativeTime(ts?: number | null, nowMs = Date.now()): string {
  if (typeof ts !== 'number' || !Number.isFinite(ts) || ts <= 0) return ''
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000))
  if (diffSec < 60) return '刚刚'
  const diffMin = Math.floor(diffSec / 60)
  if (diffMin < 60) return `${diffMin} 分钟前`
  const diffHr = Math.floor(diffMin / 60)
  if (diffHr < 24) return `${diffHr} 小时前`
  const diffDay = Math.floor(diffHr / 24)
  if (diffDay < 7) return `${diffDay} 天前`
  const d = new Date(ts)
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return `${m}-${day}`
}

/** 交大云盘常用根目录预设 */
export const CLOUD_DEST_PRESETS = [
  { label: '/SJTU课程备份 (默认)', value: '/SJTU课程备份' },
  { label: '云盘根目录 (/)', value: '/' },
  { label: '/我的课程', value: '/我的课程' }
] as const

/**
 * 格式化交大云盘顶层保存目录的面包屑预览（仅反映所选根路径本身）。
 */
export function formatCloudBreadcrumb(root: string): string {
  const segments = sanitizePathSegments(root)
  if (segments.length === 0) {
    return '交大云盘 (根目录)'
  }
  return `交大云盘 > ${segments.join(' > ')}`
}

/** 预览示例默认参数（本机与云盘预览共享同一示例课程，直观对比完整路径） */
export const ARCHIVE_PREVIEW_SAMPLE = {
  term: '2026-2027学年第1学期',
  course: '程序设计思想与方法',
  category: '课件资料',
  platform: 'Canvas课程',
  teacher: '张老师',
  fileName: '第1章_程序设计导论.pdf'
} as const

/** 格式化设置页云盘完整归档路径预览（根路径 + 归档模板） */
export function formatCloudArchivePreview(
  cloudDestRoot: string,
  namingTemplate: string,
  sample: ArchiveTemplateVars = ARCHIVE_PREVIEW_SAMPLE
): string {
  const rootSegs = sanitizePathSegments(cloudDestRoot)
  const relSegs = formatPathFromTemplate(namingTemplate || DEFAULT_NAMING_TEMPLATE, sample)
    .split('/')
    .filter(Boolean)
  return ['交大云盘', ...rootSegs, ...relSegs].join(' > ')
}

/** 格式化设置页本地完整归档路径预览（本地保存目录 + 归档模板） */
export function formatLocalArchivePreview(
  localDestRoot: string,
  namingTemplate: string,
  sample: ArchiveTemplateVars = ARCHIVE_PREVIEW_SAMPLE
): string {
  const base = (localDestRoot || '系统下载目录/SJTU课程').trim().replace(/[\\/]+$/, '')
  const sep = base.includes('\\') ? '\\' : '/'
  const rel = formatPathFromTemplate(namingTemplate || DEFAULT_NAMING_TEMPLATE, sample)
    .split('/')
    .filter(Boolean)
    .join(sep)
  return `${base}${sep}${rel}`
}

/**
 * 规范化交大云盘根目录路径：
 * 1. 修剪首尾空白；
 * 2. 统一将反斜杠 '\' 转换为正斜杠 '/'；
 * 3. 清理非法字符（<>:"|?* 及控制字符）；
 * 4. 合并多余连续斜杠；
 * 5. 确保以 '/' 开头；
 * 6. 若非根目录 '/'，去除尾部斜杠。
 * 空输入或仅由空格/斜杠构成时返回 '/'。
 */
export function normalizeCloudPath(pathStr: string): string {
  if (!pathStr || typeof pathStr !== 'string') return '/'
  let p = pathStr.trim().replace(/\\/g, '/')
  p = p.replace(/[<>:"|?*\x00-\x1f]/g, '')
  p = p.replace(/\/+/g, '/')
  if (!p.startsWith('/')) {
    p = '/' + p
  }
  if (p.length > 1 && p.endsWith('/')) {
    p = p.replace(/\/+$/, '')
  }
  return p || '/'
}

/**
 * 根据用户设定的云盘根目录、子目录层级以及默认前缀，计算云盘远端目录分段数组 (folder segments)。
 * - 若 destRoot 为 undefined：使用 defaultPrefix（若提供且非空则作为单元素数组 [sanitizeFsName(defaultPrefix)]，否则为空数组 []）；
 * - 若 destRoot 存在且非空（去除首尾斜杠后）：
 *   - 清洗后为空字符串（即 destRoot 原为 '/' 或 ''），表示用户指定直属云盘根目录，顶层目录段为空；
 *   - 否则按 '/' 分割作为顶层目录层级（如 ['SJTU课程备份'] 或 ['我的课程']），各段经 sanitizeFsName 清洗；
 * - 将 subSegments 经 sanitizeFsName 拼接在后返回。
 */
export function buildCloudRemoteSegments(
  destRoot: string | undefined,
  subSegments: string[],
  defaultPrefix?: string
): string[] {
  let rootSegments: string[] = []
  if (destRoot === undefined) {
    if (defaultPrefix && defaultPrefix.trim()) {
      rootSegments = [sanitizeFsName(defaultPrefix.trim())]
    }
  } else {
    const trimmed = destRoot.trim().replace(/^\/+/, '').replace(/\/+$/, '')
    if (trimmed.length > 0) {
      rootSegments = trimmed
        .split('/')
        .map(s => s.trim())
        .filter(Boolean)
        .map(sanitizeFsName)
    }
  }

  const cleanSubSegments = subSegments
    .map(s => (s || '').trim())
    .filter(Boolean)
    .map(sanitizeFsName)

  return [...rootSegments, ...cleanSubSegments]
}

// ─────────────────────────────────────────────────────────────
// 响应式资源容量预估引擎与单文件直下接口
// ─────────────────────────────────────────────────────────────

export type { SingleDownloadPayload } from './types'

export interface EstimateSizeParams {
  fileBytes?: number
  videoCount?: number
  perspective?: 'all' | 'teacher' | 'ppt' | 'audio'
  hasAssignments?: boolean
  assignmentCount?: number
  hasPptPdf?: boolean
  pptPdfCount?: number
}

export interface EstimatedSizeResult {
  totalBytes: number
  formattedSize: string // 如 "约 3.1 GB" 或 "0 B"
}

/** 视频录播机位基准容量常数（每讲字节数估算基准） */
const VIDEO_PERSPECTIVE_BENCHMARK_BYTES: Record<'all' | 'teacher' | 'ppt' | 'audio', number> = {
  all: 650 * 1024 * 1024,
  teacher: 450 * 1024 * 1024,
  ppt: 200 * 1024 * 1024,
  audio: 45 * 1024 * 1024
}

/** 作业附件与作业描述归档基准容量（每项 2MB） */
const ASSIGNMENT_BENCHMARK_BYTES = 2 * 1024 * 1024

/** PPT 讲义 PDF 合成基准容量（每讲 15MB） */
const PPT_PDF_BENCHMARK_BYTES = 15 * 1024 * 1024

/**
 * 响应式资源容量预估引擎
 * 根据当前勾选的课件文件、视频机位偏好、作业及 PPT PDF 讲义配置，毫秒级加权计算总字节数并返回友好格式化文本。
 */
export function estimateResourceSize(params: EstimateSizeParams): EstimatedSizeResult {
  const fileBytes = Math.max(0, params.fileBytes || 0)

  let videoBytes = 0
  if (params.videoCount && params.videoCount > 0) {
    const perspective = params.perspective || 'all'
    const benchmark = VIDEO_PERSPECTIVE_BENCHMARK_BYTES[perspective] ?? VIDEO_PERSPECTIVE_BENCHMARK_BYTES.all
    videoBytes = params.videoCount * benchmark
  }

  let assignmentBytes = 0
  if (params.hasAssignments) {
    const count = params.assignmentCount !== undefined ? Math.max(0, params.assignmentCount) : 1
    assignmentBytes = count * ASSIGNMENT_BENCHMARK_BYTES
  }

  let pptPdfBytes = 0
  if (params.hasPptPdf) {
    const count = params.pptPdfCount !== undefined
      ? Math.max(0, params.pptPdfCount)
      : (params.videoCount !== undefined && params.videoCount > 0 ? params.videoCount : 1)
    pptPdfBytes = count * PPT_PDF_BENCHMARK_BYTES
  }

  const totalBytes = fileBytes + videoBytes + assignmentBytes + pptPdfBytes
  const formattedSize = totalBytes > 0 ? `约 ${formatBytes(totalBytes)}` : '0 B'

  return {
    totalBytes,
    formattedSize
  }
}

/**
 * 界面标题与课程名称括号净化函数
 * 消除生硬的中文/英文括号，将教学班号（如 `(1)`）自然转化为 `1班`，
 * 将课程分类（如 `(B类)`）转化为 `B类`，彻底消除可见括号。
 *
 * 示例:
 * - `大学物理 (B类) (2)` -> `大学物理 B类 2班`
 * - `物理化学 (1)` -> `物理化学 1班`
 * - `科技实习与创新—生物信息学 (1)` -> `科技实习与创新—生物信息学 1班`
 * - `大学物理二 (B类) 第五周周二作业` -> `大学物理二 B类 第五周周二作业`
 * - `《热力学第二定律》作业 物理化学 (1)` -> `《热力学第二定律》作业 物理化学 1班`
 * - `第(1)次作业` -> `第1次作业`
 */
export function cleanParenthesesInTitle(title: string): string {
  if (!title) return ''
  return title
    .replace(/第\s*[（(]\s*(\d+)\s*[）)]\s*([次讲章节周题])/g, '第$1$2')
    .replace(/(?<!第)[（(]\s*(\d+)\s*[）)](?![次讲章节周题])/g, ' $1班 ')
    .replace(/[（(](.*?)[）)]/g, ' $1 ')
    .replace(/\s+/g, ' ')
    .trim()
}

export interface DownloadActionLabels {
  /** 动作动词：'下载' | '转存' | '备份' */
  verb: string
  /** 快捷动作标签：'下载' | '转存' | '备份' */
  quickActionText: string
  /** 悬浮岛主执行文案前缀：'立即下载' | '转存到云盘' | '下载并备份至云盘' */
  ctaPrefix: string
  /** 详情面板单项主执行文案：'⬇ 立即下载此文件' | '☁️ 转存到云盘' | '☁️⬇ 下载并备份此文件' */
  detailActionText: string
  /** 传输进行中文案：'下载进行中…' | '转存进行中…' | '下载与备份中…' */
  inProgressText: string
  /** Toast 成功反馈文案生成器 */
  toastMessage: (name: string) => string
  /** Toast 引导勾选反馈文案生成器 */
  toastPromptMessage: (name: string) => string
  /** 图标类型标识：'download' | 'upload' | 'both' */
  iconType: 'download' | 'upload' | 'both'
}

/**
 * 传输动作文案与图标单一真相来源
 * 依据全局存储模式（local / cloud / both），为底栏动作岛、详情面板与悬停按钮提供统一表述。
 */
export function getDownloadActionLabels(mode?: DownloadMode): DownloadActionLabels {
  const currentMode = mode || 'local'

  if (currentMode === 'cloud') {
    return {
      verb: '转存',
      quickActionText: '转存',
      ctaPrefix: '转存到云盘',
      detailActionText: '☁️ 转存到云盘',
      inProgressText: '转存进行中…',
      toastMessage: (name: string) => `已开始将 "${name}" 转存到云盘`,
      toastPromptMessage: (name: string) => `已勾选 "${name}"，点击「转存到云盘」开始传输`,
      iconType: 'upload'
    }
  }

  if (currentMode === 'both') {
    return {
      verb: '下载并备份',
      quickActionText: '备份',
      ctaPrefix: '下载并备份至云盘',
      detailActionText: '☁️⬇ 下载并备份此文件',
      inProgressText: '下载与备份中…',
      toastMessage: (name: string) => `已开始下载并备份 "${name}" 至交大云盘`,
      toastPromptMessage: (name: string) => `已勾选 "${name}"，点击「下载并备份至云盘」开始传输`,
      iconType: 'both'
    }
  }

  // 默认 local
  return {
    verb: '下载',
    quickActionText: '下载',
    ctaPrefix: '立即下载',
    detailActionText: '⬇ 立即下载此文件',
    inProgressText: '下载进行中…',
    toastMessage: (name: string) => `已开始下载 "${name}"`,
    toastPromptMessage: (name: string) => `已勾选 "${name}"，点击「立即下载」开始传输`,
    iconType: 'download'
  }
}

/**
 * 语义版本比较：若 latest > current 返回 true，否则返回 false。
 * 支持带或不带 'v' 前缀的版本号，按数字逐段比较。
 * 非合法版本号或解析失败时，保守返回 false。
 */
export function isNewerVersion(latest: string, current: string): boolean {
  if (!latest || !current || typeof latest !== 'string' || typeof current !== 'string') {
    return false
  }
  const cleanLatest = latest.trim().replace(/^v/i, '')
  const cleanCurrent = current.trim().replace(/^v/i, '')
  const a = cleanLatest.split('.').map(Number)
  const b = cleanCurrent.split('.').map(Number)
  if (a.some(n => Number.isNaN(n)) || b.some(n => Number.isNaN(n))) return false
  const len = Math.max(a.length, b.length)
  for (let i = 0; i < len; i++) {
    const ai = a[i] ?? 0
    const bi = b[i] ?? 0
    if (ai > bi) return true
    if (ai < bi) return false
  }
  return false
}

// ─────────────────────────────────────────────────────────────
// 传输能力元数据推导与校内节点配置导入/导出（单一真相来源）
// ─────────────────────────────────────────────────────────────

export type TransferKind = 'course-download' | 'cloud-stream' | 'manual-upload' | 'worker-relay'
export type TransferResumeMode = 'range' | 'cos-multipart' | 'remote-reattach' | 'restart'

export interface TransferCapabilityInfo {
  kind: TransferKind
  kindLabel: string
  canPause: boolean
  resumeMode: TransferResumeMode
  resumeLabel: string
}

/** 根据任务进度或持久化记录推导标准化的控制与断点恢复能力，确保传输中心各视图口径一致 */
export function inferTransferCapabilities(input: {
  taskId: string
  transferKind?: TransferKind
  canPause?: boolean
  resumeMode?: TransferResumeMode
  storageMode?: string
  isHls?: boolean
  backend?: 'local' | 'cloud' | 'worker'
  hasUploadSession?: boolean
}): TransferCapabilityInfo {
  const kind: TransferKind =
    input.transferKind ??
    (input.backend === 'worker' || input.storageMode === 'server_local'
      ? 'worker-relay'
      : input.taskId.startsWith('cloudpan_up_')
        ? 'manual-upload'
        : input.backend === 'cloud' || input.storageMode === 'cloudpan'
          ? 'cloud-stream'
          : 'course-download')

  const resumeMode: TransferResumeMode =
    input.resumeMode ??
    (kind === 'worker-relay'
      ? 'remote-reattach'
      : kind === 'manual-upload' || kind === 'cloud-stream'
        ? input.backend === 'cloud' && input.hasUploadSession === false
          ? 'restart'
          : 'cos-multipart'
        : input.isHls
          ? 'restart'
          : 'range')

  const canPause = input.canPause ?? (kind !== 'worker-relay' && !input.isHls)

  const kindLabel =
    kind === 'manual-upload'
      ? '本机上传'
      : kind === 'cloud-stream'
        ? '云盘转存'
        : kind === 'worker-relay'
          ? '校内节点'
          : '课程下载'

  const resumeLabel =
    resumeMode === 'range'
      ? '本地断点续传'
      : resumeMode === 'cos-multipart'
        ? '分片断点续传'
        : resumeMode === 'remote-reattach'
          ? '远端状态同步'
          : '安全重新传输'

  return { kind, kindLabel, canPause, resumeMode, resumeLabel }
}

/** 精简课程展示名：剥离末尾教师姓名后缀并在文件名已含课程前缀时去重，避免卡片信息臃肿 */
export function simplifyCourseName(courseName?: string, fileName?: string): string | undefined {
  if (!courseName) return undefined
  let simplified = courseName.trim()
  if (!simplified) return undefined
  if (simplified === '交大云盘上传') return '交大云盘'

  // 剥离 `课程名-教师1/教师2` 或 `课程名-未署名` 后缀（保留括号课程编号如 `(1)` 或 `（A类）`）
  const dashIdx = simplified.lastIndexOf('-')
  if (dashIdx > 0) {
    const suffix = simplified.slice(dashIdx + 1).trim()
    // 排除课程编号常见格式（如 `CS-101` / `1`）
    if (suffix && !/^\d+$/.test(suffix) && !/^[A-Za-z0-9]+$/.test(suffix)) {
      simplified = simplified.slice(0, dashIdx).trim()
    }
  }

  if (fileName) {
    const cleanFile = fileName.trim()
    if (cleanFile.startsWith(simplified + ' · ') || cleanFile.startsWith(simplified + ' - ') || cleanFile === simplified) {
      return undefined
    }
  }
  return simplified || undefined
}

export interface SharedWorkerProfile {
  endpointUrl: string
  storageMode?: 'cloudpan' | 'server_local'
  serverDownloadDir?: string
  tunnel?: {
    enabled: boolean
    host: string
    remotePort: number
    localPort: number
  }
}

/** 导出脱敏的校内加速节点配置（默认不携带任何密钥，方便宿舍/课题组安全共享） */
export function serializeWorkerShareConfig(cfg: SharedWorkerProfile): string {
  const payload: SharedWorkerProfile = {
    endpointUrl: (cfg.endpointUrl || '').trim(),
    storageMode: cfg.storageMode === 'server_local' ? 'server_local' : 'cloudpan',
    ...(cfg.storageMode === 'server_local' && cfg.serverDownloadDir
      ? { serverDownloadDir: cfg.serverDownloadDir.trim() }
      : {}),
    ...(cfg.tunnel?.enabled
      ? {
          tunnel: {
            enabled: true,
            host: (cfg.tunnel.host || '').trim(),
            remotePort: Number(cfg.tunnel.remotePort) || 6880,
            localPort: Number(cfg.tunnel.localPort) || 6880
          }
        }
      : {})
  }
  return JSON.stringify(payload, null, 2)
}

/** 解析并校验导入的校内加速节点 JSON 配置（严防异常字段与非法端口） */
export function parseWorkerShareConfig(raw: string): { ok: boolean; profile?: SharedWorkerProfile; error?: string } {
  if (!raw || typeof raw !== 'string' || !raw.trim()) {
    return { ok: false, error: '请粘贴有效的节点配置 JSON' }
  }
  try {
    const parsed = JSON.parse(raw.trim()) as Record<string, unknown>
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return { ok: false, error: '配置格式无效，应为 JSON 对象' }
    }
    const endpointUrl = typeof parsed.endpointUrl === 'string' ? parsed.endpointUrl.trim() : ''
    if (!endpointUrl) {
      return { ok: false, error: '配置缺少有效的服务节点地址 (endpointUrl)' }
    }
    const normalizedUrl = /^https?:\/\//i.test(endpointUrl) ? endpointUrl : `http://${endpointUrl}`
    const u = new URL(normalizedUrl)
    if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) {
      return { ok: false, error: '节点地址仅支持标准 HTTP/HTTPS 且不可内嵌账号密码' }
    }
    const storageMode = parsed.storageMode === 'server_local' ? 'server_local' : 'cloudpan'
    const serverDownloadDir =
      typeof parsed.serverDownloadDir === 'string' && parsed.serverDownloadDir.trim()
        ? parsed.serverDownloadDir.trim().slice(0, 512)
        : undefined
    let tunnel: SharedWorkerProfile['tunnel']
    if (parsed.tunnel && typeof parsed.tunnel === 'object' && !Array.isArray(parsed.tunnel)) {
      const t = parsed.tunnel as Record<string, unknown>
      const host = typeof t.host === 'string' ? t.host.trim() : ''
      const remotePort = Number(t.remotePort ?? 6880)
      const localPort = Number(t.localPort ?? 6880)
      if (
        !Number.isInteger(remotePort) ||
        remotePort < 1 ||
        remotePort > 65535 ||
        !Number.isInteger(localPort) ||
        localPort < 1 ||
        localPort > 65535
      ) {
        return { ok: false, error: 'SSH 端口必须在 1 到 65535 之间' }
      }
      if (host && !/^[a-zA-Z0-9_.-]{1,255}$/.test(host)) {
        return { ok: false, error: 'SSH 主机名包含非法字符' }
      }
      tunnel = { enabled: Boolean(t.enabled), host, remotePort, localPort }
    }
    return {
      ok: true,
      profile: {
        endpointUrl: normalizedUrl.replace(/\/+$/, ''),
        storageMode,
        serverDownloadDir,
        tunnel
      }
    }
  } catch {
    return { ok: false, error: 'JSON 解析失败，请检查粘贴内容是否完整' }
  }
}

/**
 * 统一判断平台错误信息是否属于登录态/会话过期问题（Single Source of Truth），
 * 供各页面决定是否呈现「重新登录」操作入口。
 */
export function isAuthSessionError(message?: string | null): boolean {
  if (!message || typeof message !== 'string') return false
  const text = message.trim()
  if (!text) return false
  const lower = text.toLowerCase()
  return (
    lower.includes('need_login') ||
    lower.includes('unauthorized') ||
    /\b401\b/.test(lower) ||
    text.includes('未登录') ||
    text.includes('请先登录') ||
    text.includes('登录失败') ||
    text.includes('登录已过期') ||
    text.includes('重新登录') ||
    text.includes('会话失效') ||
    text.includes('会话已过期') ||
    text.includes('会话过期') ||
    text.includes('认证失效') ||
    text.includes('认证已过期') ||
    text.includes('授权失效') ||
    text.includes('授权已过期')
  )
}

/** 格式化毫秒时间戳为 mm:ss 或 HH:mm:ss */
export function formatTimelineMs(ms: number): string {
  const safeMs = Math.max(0, Math.floor(Number.isFinite(ms) ? ms : 0))
  const hours = Math.floor(safeMs / 3_600_000)
  const mins = Math.floor((safeMs % 3_600_000) / 60_000)
  const secs = Math.floor((safeMs % 60_000) / 1000)
  const mm = String(mins).padStart(2, '0')
  const ss = String(secs).padStart(2, '0')
  return hours > 0 ? `${String(hours).padStart(2, '0')}:${mm}:${ss}` : `${mm}:${ss}`
}

/** 将毫秒时间戳格式化为标准 SRT 时间码: HH:mm:ss,SSS */
export function formatSrtTimestamp(ms: number): string {
  const safeMs = Math.max(0, Math.floor(Number.isFinite(ms) ? ms : 0))
  const hours = Math.floor(safeMs / 3_600_000)
  const minutes = Math.floor((safeMs % 3_600_000) / 60_000)
  const seconds = Math.floor((safeMs % 60_000) / 1000)
  const millis = safeMs % 1000
  return `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')},${String(millis).padStart(3, '0')}`
}

/** 将语音逐字稿片段编译为标准 SubRip (.srt) 字幕文本（全项目唯一实现） */
export function formatTranscriptAsSrt(
  items: Array<{ startTime: number; endTime: number; text: string }>
): string {
  if (!Array.isArray(items) || items.length === 0) return ''
  const blocks: string[] = []
  for (let i = 0; i < items.length; i++) {
    const item = items[i]
    const timecode = `${formatSrtTimestamp(item.startTime)} --> ${formatSrtTimestamp(item.endTime)}`
    blocks.push(`${i + 1}\r\n${timecode}\r\n${item.text}\r\n`)
  }
  return blocks.join('\r\n')
}

export interface MindmapOutlineNode {
  label: string
  timeRanges?: Array<{ start: number; end: number }>
  children?: MindmapOutlineNode[] | null
}

/** 将递归思维导图树编译为 Markdown 列表大纲 */
export function formatMindmapOutlineMarkdown(nodes: MindmapOutlineNode[], depth = 0): string {
  if (!Array.isArray(nodes) || nodes.length === 0) return ''
  const lines: string[] = []
  const indent = '  '.repeat(depth)
  for (const node of nodes) {
    if (!node || typeof node.label !== 'string' || !node.label.trim()) continue
    const firstRange = node.timeRanges?.[0]
    const timeSuffix =
      firstRange && Number.isFinite(firstRange.start) && firstRange.start > 0
        ? ` (${formatTimelineMs(firstRange.start)})`
        : ''
    lines.push(`${indent}- ${node.label.trim()}${timeSuffix}`)
    if (Array.isArray(node.children) && node.children.length > 0) {
      const sub = formatMindmapOutlineMarkdown(node.children, depth + 1)
      if (sub) lines.push(sub)
    }
  }
  return lines.join('\n')
}

/**
 * 清洗课程讲次标题中的冗余视角/格式后缀（如 "(PPT MP4)"、"(教师 MP4)"、"PPT课件"），
 * 让导出的 Markdown 总结文件名整洁易归档。
 */
export function cleanSummaryFileBaseName(raw: string): string {
  let name = (raw || '').trim()
  name = name.replace(/\.(mp4|m4a|mp3|pdf|txt|md|markdown)$/i, '').trim()
  name = name
    .replace(
      /\s*[（(]\s*(?:PPT\s*MP4|教师\s*MP4|教师音频\s*M4A|PPT\s*纯画面[^）)]*|MP4|M4A|PDF)\s*[）)]\s*/gi,
      ' '
    )
    .replace(/\s+(?:PPT课件|教师视角|PPT投影视角|原声音频|音频)\s*$/gi, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/[-–—_\s]+$/, '')
    .trim()
  return name || '课堂总结'
}

/** 从实时模型列表中动态挑选初始选中项（全项目唯一事实来源：优先 DeepSeek Flash，其次其他轻量档位） */
export function pickPreferredLiveModel(models: string[], currentModel?: string): string {
  if (!Array.isArray(models) || models.length === 0) return ''
  const trimmed = (currentModel || '').trim()
  if (trimmed && models.includes(trimmed)) return trimmed
  const deepseekFast = models.find(m => /deepseek.*flash/i.test(m))
  if (deepseekFast) return deepseekFast
  const qwenFast = models.find(m => /qwen.*flash/i.test(m))
  if (qwenFast) return qwenFast
  const fastCandidate = models.find(m => /flash|mini|lite/i.test(m))
  return fastCandidate || models[0]
}
