/**
 * Canvas 课程作业与提交全量归档引擎 (Assignments & Submissions)
 *
 * 1. 抓取作业题干描述、分值、截止时间、教师附件；
 * 2. 抓取学生本人提交历史原件、得分成绩与助教评语；
 * 3. 结构化归档落盘：
 *    {destRoot}/Canvas课程/{term}/{courseName}/assignments/{作业名称}/
 *    ├── 作业说明与评语.md
 *    ├── attachments/ (题目附件)
 *    └── submissions/ (本人提交原件)
 * 4. 支持 Local、CloudPan 直传及 Both 模式。
 */
import type Electron from 'electron'
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs'
import { writeFile as writeFileAsync } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { tmpdir } from 'node:os'
import * as cheerio from 'cheerio'
import type {
  CanvasAssignmentItem,
  CanvasAssignmentFile,
  CanvasAssignmentComment,
  CanvasAssignmentExportOptions
} from '../../shared/types'
import { CANVAS_BASE_URL } from '../../shared/types'
import { safeFetch } from './safe-fetch'
import { getNextUrl } from './api'
import { sanitizeFsName, formatBytes, buildCloudRemoteSegments, resolveArchiveFolderSegments } from '../../shared/utils'

/** 将 HTML 题目要求转为整洁的 Markdown 格式文本 */
export function convertHtmlToMarkdown(html?: string): string {
  if (!html || !html.trim()) return '*(无题目要求描述)*'
  try {
    const $ = cheerio.load(html)
    // 移除无用元素
    $('script, style, iframe').remove()

    // 转换换行与段落
    $('p, div, br, h1, h2, h3, h4, h5, h6, li').each((_, el) => {
      $(el).append('\n')
    })

    // 处理链接
    $('a').each((_, el) => {
      const text = $(el).text().trim()
      const href = $(el).attr('href')
      if (text && href) {
        $(el).replaceWith(`[${text}](${href})`)
      }
    })

    // 处理加粗与强调
    $('strong, b').each((_, el) => {
      const text = $(el).text().trim()
      if (text) $(el).replaceWith(`**${text}**`)
    })

    // 处理列表项
    $('li').each((_, el) => {
      const text = $(el).text().trim()
      if (text) $(el).replaceWith(`- ${text}\n`)
    })

    const text = $.text()
    // 清理连续多余空行
    return text.replace(/\n{3,}/g, '\n\n').trim()
  } catch {
    return sanitizeHtmlFallback(html)
  }
}

/** 降级兜底：循环迭代剥离 HTML 标签直至稳定（防御多字符嵌套绕过 CWE-20, CWE-116） */
export function sanitizeHtmlFallback(html: string): string {
  let sanitized = html
  let prev: string
  do {
    prev = sanitized
    sanitized = sanitized.replace(/<[^>]+>/g, '')
  } while (sanitized !== prev)
  return sanitized.trim() || '*(无题目要求描述)*'
}

/** 编译成标准《作业说明与评语.md》Markdown 文档内容 */
export function compileAssignmentMarkdown(item: CanvasAssignmentItem): string {
  const lines: string[] = []

  lines.push(`# ${item.name}`)
  lines.push('')
  lines.push('## 基本信息')
  lines.push(`- **所属作业**: ${item.name}`)
  if (item.pointsPossible !== undefined) {
    lines.push(`- **满分**: ${item.pointsPossible} 分`)
  }
  lines.push(`- **截止时间**: ${item.dueAt ? item.dueAt.replace('T', ' ').replace('Z', '') : '无截止时间'}`)
  lines.push(`- **提交状态**: ${item.hasSubmission ? '已提交' : '未提交'}`)
  if (item.hasSubmission) {
    if (item.submittedAt) {
      lines.push(`- **提交时间**: ${item.submittedAt.replace('T', ' ').replace('Z', '')}`)
    }
    if (item.submissionScore !== undefined || item.submissionGrade !== undefined) {
      const scoreStr = item.submissionScore !== undefined ? `${item.submissionScore} 分` : ''
      const gradeStr = item.submissionGrade ? ` (等级: ${item.submissionGrade})` : ''
      lines.push(`- **最终得分**: ${scoreStr}${gradeStr}`)
    }
  }
  if (item.htmlUrl) {
    lines.push(`- **Canvas 网页链接**: [点击跳转](${item.htmlUrl})`)
  }

  lines.push('')
  lines.push('---')
  lines.push('')
  lines.push('## 题目要求')
  lines.push('')
  lines.push(convertHtmlToMarkdown(item.descriptionHtml))
  lines.push('')

  if (item.submissionBody && item.submissionBody.trim()) {
    lines.push('---')
    lines.push('')
    lines.push('## 在线文本提交记录')
    lines.push('')
    lines.push(convertHtmlToMarkdown(item.submissionBody))
    lines.push('')
  }

  if (item.teacherAttachments && item.teacherAttachments.length > 0) {
    lines.push('---')
    lines.push('')
    lines.push('## 题目附件')
    for (const att of item.teacherAttachments) {
      const sizeStr = att.size ? ` (${formatBytes(att.size)})` : ''
      lines.push(`- 📄 [${att.name}](./attachments/${encodeURIComponent(att.name)})${sizeStr}`)
    }
    lines.push('')
  }

  if (item.submissionFiles && item.submissionFiles.length > 0) {
    lines.push('---')
    lines.push('')
    lines.push('## 本人提交原件')
    for (const sub of item.submissionFiles) {
      const sizeStr = sub.size ? ` (${formatBytes(sub.size)})` : ''
      lines.push(`- 📦 [${sub.name}](./submissions/${encodeURIComponent(sub.name)})${sizeStr}`)
    }
    lines.push('')
  }

  if (item.comments && item.comments.length > 0) {
    lines.push('---')
    lines.push('')
    lines.push('## 教师 / 助教评语')
    for (const c of item.comments) {
      const timeStr = c.createdAt ? ` (${c.createdAt.replace('T', ' ').replace('Z', '')})` : ''
      lines.push(`> **${c.authorName || '评阅人'}${timeStr}**:`)
      lines.push(`> ${c.comment.replace(/\n/g, '\n> ')}`)
      if (c.attachments && c.attachments.length > 0) {
        for (const att of c.attachments) {
          lines.push(`> - 📎 批注附件: [${att.name}](./submissions/${encodeURIComponent(`[批注]_${att.name}`)})`)
        }
      }
      lines.push('')
    }
  }

  return lines.join('\n')
}

/** 规范化 Canvas 课程名与学期子路径 */
/** 从题目说明 HTML 富文本中提取教师内嵌的参考课件/试题附件 */
export function extractTeacherAttachmentsFromHtml(html?: string): CanvasAssignmentFile[] {
  if (!html || !html.trim()) return []
  try {
    const $ = cheerio.load(html)
    const files: CanvasAssignmentFile[] = []
    const seenIds = new Set<number>()

    $('a').each((_, el) => {
      const $el = $(el)
      const href = $el.attr('href') || ''
      const dataApi = $el.attr('data-api-endpoint') || ''
      const title = $el.attr('title') || $el.text().trim()

      const match = href.match(/\/files\/(\d+)/) || dataApi.match(/\/files\/(\d+)/)
      if (match) {
        const fileId = Number(match[1])
        if (fileId && !seenIds.has(fileId)) {
          seenIds.add(fileId)
          const name = sanitizeFsName(title || `attachment_${fileId}`)
          files.push({
            id: fileId,
            name,
            url: `${CANVAS_BASE_URL}/files/${fileId}/download?download_frd=1`
          })
        }
      }
    })
    return files
  } catch {
    return []
  }
}

/** 为同目录下的附件/提交文件去重文件名（重名时在扩展名前附加 _fileId，避免静默覆盖或跳过） */
export function deduplicateAssignmentFiles(files: CanvasAssignmentFile[]): CanvasAssignmentFile[] {
  const used = new Map<string, number>()
  return files.map((file, idx) => {
    const clean = sanitizeFsName(file.name || `file_${file.id || idx + 1}`)
    const lower = clean.toLowerCase()
    const count = used.get(lower) ?? 0
    if (count === 0) {
      used.set(lower, 1)
      return { ...file, name: clean }
    }
    const ext = extname(clean)
    const stem = ext ? clean.slice(0, -ext.length) : clean
    const suffix = file.id ? `_${file.id}` : `_${count + 1}`
    let candidate = sanitizeFsName(`${stem}${suffix}${ext}`)
    let bump = 2
    while (used.has(candidate.toLowerCase())) {
      candidate = sanitizeFsName(`${stem}${suffix}_${bump++}${ext}`)
    }
    used.set(lower, count + 1)
    used.set(candidate.toLowerCase(), 1)
    return { ...file, name: candidate }
  })
}

async function runBounded<T>(items: T[], limit: number, fn: (item: T, index: number) => Promise<void>): Promise<void> {
  if (items.length === 0) return
  let nextIdx = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (nextIdx < items.length) {
      const i = nextIdx++
      await fn(items[i], i)
    }
  })
  await Promise.all(workers)
}

/** 获取单门课程的全部作业列表（支持 Link 分页，包含题目描述、附件、学生本人提交、打分与评语） */
export async function fetchCourseAssignments(
  ses: Electron.Session,
  courseId: number
): Promise<CanvasAssignmentItem[]> {
  try {
    const items: Array<Record<string, unknown>> = []
    const seenUrls = new Set<string>()
    let nextUrl: string | null =
      `${CANVAS_BASE_URL}/api/v1/courses/${courseId}/assignments?include[]=submission&include[]=submission_comments&include[]=attachments&per_page=100`
    let pageCount = 0
    while (nextUrl && pageCount < 20) {
      if (seenUrls.has(nextUrl)) break
      seenUrls.add(nextUrl)
      pageCount++
      const resp = await safeFetch(ses, nextUrl, {
        method: 'GET',
        headers: {
          Accept: 'application/json',
          Referer: `${CANVAS_BASE_URL}/`
        }
      })

      if (!resp.ok) {
        throw new Error(`获取课程作业列表失败: HTTP ${resp.status}`)
      }

      const pageItems = (await resp.json()) as Array<Record<string, unknown>>
      if (Array.isArray(pageItems)) {
        items.push(...pageItems)
      }
      nextUrl = typeof resp.headers?.get === 'function' ? getNextUrl(resp.headers.get('link'), CANVAS_BASE_URL) : null
    }
    if (items.length === 0) return []

    const mapped: CanvasAssignmentItem[] = items.map(raw => {
      const sub = (raw.submission || {}) as Record<string, unknown>
      const hasSubmission = Boolean(sub.workflow_state && sub.workflow_state !== 'unsubmitted')

      // 提取题目附件（优先从 description HTML 提取，并兼容显式 attachments 数组）
      const descAtts = extractTeacherAttachmentsFromHtml(String(raw.description || ''))
      const rawAtts = (raw.attachments as Array<Record<string, unknown>>) || []
      const explicitAtts: CanvasAssignmentFile[] = rawAtts.map(a => ({
        id: Number(a.id || 0),
        name: sanitizeFsName(String(a.display_name || a.filename || 'attachment')),
        url: String(a.url || ''),
        size: Number(a.size || 0)
      })).filter(a => !!a.url)

      const teacherAttachmentsMap = new Map<number, CanvasAssignmentFile>()
      for (const a of explicitAtts) if (a.id) teacherAttachmentsMap.set(a.id, a)
      for (const a of descAtts) if (a.id && !teacherAttachmentsMap.has(a.id)) teacherAttachmentsMap.set(a.id, a)
      const teacherAttachments = Array.from(teacherAttachmentsMap.values())

      // 提取学生本人提交文件
      const rawSubs = (sub.attachments as Array<Record<string, unknown>>) || []
      const submissionFiles: CanvasAssignmentFile[] = rawSubs.map(s => ({
        id: Number(s.id || 0),
        name: sanitizeFsName(String(s.display_name || s.filename || 'submission')),
        url: String(s.url || ''),
        size: Number(s.size || 0)
      })).filter(s => !!s.url)

      // 提取助教评语与批注原件
      const rawComments = (sub.submission_comments as Array<Record<string, unknown>>) || []
      const comments: CanvasAssignmentComment[] = rawComments.map(c => {
        const rawCAtts = (c.attachments as Array<Record<string, unknown>>) || []
        const cAttachments: CanvasAssignmentFile[] = rawCAtts.map(a => ({
          id: Number(a.id || 0),
          name: sanitizeFsName(String(a.display_name || a.filename || 'comment_file')),
          url: String(a.url || ''),
          size: Number(a.size || 0)
        })).filter(a => !!a.url)
        return {
          authorName: String(c.author_name || '助教'),
          comment: String(c.comment || '').trim(),
          createdAt: String(c.created_at || ''),
          attachments: cAttachments.length > 0 ? cAttachments : undefined
        }
      }).filter(c => !!c.comment || (c.attachments && c.attachments.length > 0))

      // 若助教回传了批注原件，并入 submissionFiles
      for (const c of comments) {
        if (c.attachments) {
          for (const a of c.attachments) {
            if (!submissionFiles.some(sf => sf.id === a.id)) {
              submissionFiles.push({
                ...a,
                name: `[批注]_${a.name}`
              })
            }
          }
        }
      }

      // 提取在线文本提交
      const submissionBody = typeof sub.body === 'string' && sub.body.trim() ? sub.body : undefined

      return {
        id: Number(raw.id),
        name: sanitizeFsName(String(raw.name || `作业_${raw.id}`)),
        dueAt: raw.due_at ? String(raw.due_at) : undefined,
        pointsPossible: raw.points_possible != null ? Number(raw.points_possible) : undefined,
        hasSubmission,
        submittedAt: sub.submitted_at ? String(sub.submitted_at) : undefined,
        submissionScore: sub.score != null ? Number(sub.score) : undefined,
        submissionGrade: sub.grade != null ? String(sub.grade) : undefined,
        submissionBody,
        htmlUrl: raw.html_url ? String(raw.html_url) : undefined,
        descriptionHtml: raw.description ? String(raw.description) : undefined,
        teacherAttachments: deduplicateAssignmentFiles(teacherAttachments),
        submissionFiles: deduplicateAssignmentFiles(submissionFiles),
        comments
      }
    })

    return mapped
  } catch (err) {
    console.warn(`[canvas] fetchCourseAssignments course=${courseId} 异常:`, err)
    throw err
  }
}

/** 通过 ses.fetch 流式下载单个附件到本地临时文件再原子转正（防内存峰值与阻塞主进程，P2-12） */
const MAX_ASSIGNMENT_ATTACHMENT_BYTES = 512 * 1024 * 1024 // 512MB 硬上限

async function downloadSingleFile(
  ses: Electron.Session,
  url: string,
  destPath: string,
  conflictStrategy: 'skip' | 'overwrite' = 'skip'
): Promise<boolean> {
  if (conflictStrategy !== 'overwrite' && existsSync(destPath) && statSync(destPath).size > 0) {
    return true // 已存在跳过
  }
  const MAX_ATTEMPTS = 3
  const partPath = `${destPath}.part`
  let lastErr: unknown
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const resp = await safeFetch(ses, url, undefined, 2, 60_000)
      if (!resp.ok) {
        throw new Error(`下载文件失败: HTTP ${resp.status}`)
      }
      const contentLen = Number(typeof resp.headers?.get === 'function' ? resp.headers.get('content-length') || 0 : 0)
      if (Number.isFinite(contentLen) && contentLen > MAX_ASSIGNMENT_ATTACHMENT_BYTES) {
        throw new Error('附件大小超过安全上限（512MB）')
      }
      if (resp.body && typeof resp.body.getReader === 'function') {
        const reader = resp.body.getReader()
        const ws = createWriteStream(partPath)
        let written = 0
        try {
          for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            if (!value || value.byteLength === 0) continue
            written += value.byteLength
            if (written > MAX_ASSIGNMENT_ATTACHMENT_BYTES) {
              throw new Error('附件大小超过安全上限（512MB）')
            }
            const chunk = Buffer.from(value.buffer, value.byteOffset, value.byteLength)
            if (!ws.write(chunk)) {
              await new Promise<void>((resolve, reject) => {
                ws.once('drain', resolve)
                ws.once('error', reject)
              })
            }
          }
          await new Promise<void>((resolve, reject) => {
            ws.end((err?: Error | null) => (err ? reject(err) : resolve()))
          })
        } catch (streamErr) {
          try { ws.destroy() } catch { /* ignore */ }
          try { unlinkSync(partPath) } catch { /* ignore */ }
          throw streamErr
        }
        renameSync(partPath, destPath)
      } else {
        const arrayBuffer = await resp.arrayBuffer()
        if (arrayBuffer.byteLength > MAX_ASSIGNMENT_ATTACHMENT_BYTES) {
          throw new Error('附件大小超过安全上限（512MB）')
        }
        await writeFileAsync(partPath, Buffer.from(arrayBuffer))
        renameSync(partPath, destPath)
      }
      return false
    } catch (err) {
      lastErr = err
      try { unlinkSync(partPath) } catch { /* ignore */ }
      if (attempt < MAX_ATTEMPTS) {
        const msg = err instanceof Error ? err.message : ''
        if (/HTTP 4\d\d/.test(msg) && !/HTTP 429|HTTP 408/.test(msg)) break
        await new Promise(r => setTimeout(r, 400 * attempt))
      }
    }
  }
  throw lastErr instanceof Error ? lastErr : new Error(String(lastErr || '下载文件失败'))
}

export interface AssignmentDownloadOpts {
  courseName: string
  courseId: number
  assignment: CanvasAssignmentItem
  destRoot: string
  term?: string
  conflictStrategy?: 'skip' | 'overwrite'
  cloudUserToken?: string
  cloudDestRoot?: string
  namingTemplate?: string
  options?: CanvasAssignmentExportOptions
}

/** 单个作业全量归档下载 */
export async function downloadAssignmentArchive(
  ses: Electron.Session,
  opts: AssignmentDownloadOpts,
  onProgress?: (phase: string) => void
): Promise<{ ok: boolean; path?: string; cloudPath?: string; skipped?: boolean; error?: string }> {
  try {
    const { courseName, assignment, destRoot, term, conflictStrategy = 'skip', options, cloudUserToken, cloudDestRoot, namingTemplate } = opts
    const base = destRoot || mkdtempSync(join(tmpdir(), 'sjtu-canvas-assign-'))
    const assignDirName = sanitizeFsName(assignment.name)
    const folderSegs = resolveArchiveFolderSegments(namingTemplate, {
      term,
      course: courseName,
      category: '课程作业',
      subDir: assignDirName,
      platform: 'Canvas课程'
    })
    const outDir = join(base, ...folderSegs)

    const exportMd = options?.exportMarkdown ?? true
    const dlAtt = options?.downloadAttachments ?? true
    const dlSub = options?.downloadSubmissions ?? true

    const teacherAttachments = deduplicateAssignmentFiles(assignment.teacherAttachments)
    const submissionFiles = deduplicateAssignmentFiles(assignment.submissionFiles)
    const normalizedAssignment: CanvasAssignmentItem = {
      ...assignment,
      teacherAttachments,
      submissionFiles
    }

    mkdirSync(outDir, { recursive: true })
    const failures: string[] = []

    // 1. 编译并保存《作业说明与评语.md》
    if (exportMd) {
      onProgress?.(`生成说明文档: ${assignment.name}`)
      const mdPath = join(outDir, '作业说明与评语.md')
      const mdContent = compileAssignmentMarkdown(normalizedAssignment)
      writeFileSync(mdPath, mdContent, 'utf-8')
    }

    // 2. 并发下载题目附件（上限 3）
    if (dlAtt && teacherAttachments.length > 0) {
      const attDir = join(outDir, 'attachments')
      mkdirSync(attDir, { recursive: true })
      let attDone = 0
      await runBounded(teacherAttachments, 3, async (att) => {
        onProgress?.(`下载题目附件 (${attDone + 1}/${teacherAttachments.length}): ${att.name}`)
        const dest = join(attDir, att.name)
        await downloadSingleFile(ses, att.url, dest, conflictStrategy).catch(e => {
          const msg = e instanceof Error ? e.message : String(e)
          console.warn(`[assignment] 附件 ${att.name} 下载异常:`, e)
          failures.push(`题目附件 ${att.name} 下载失败: ${msg}`)
        })
        attDone++
      })
    }

    // 3. 并发下载学生本人提交原件（上限 3）
    if (dlSub && submissionFiles.length > 0) {
      const subDir = join(outDir, 'submissions')
      mkdirSync(subDir, { recursive: true })
      let subDone = 0
      await runBounded(submissionFiles, 3, async (sub) => {
        onProgress?.(`下载提交原件 (${subDone + 1}/${submissionFiles.length}): ${sub.name}`)
        const dest = join(subDir, sub.name)
        await downloadSingleFile(ses, sub.url, dest, conflictStrategy).catch(e => {
          const msg = e instanceof Error ? e.message : String(e)
          console.warn(`[assignment] 提交原件 ${sub.name} 下载异常:`, e)
          failures.push(`提交原件 ${sub.name} 下载失败: ${msg}`)
        })
        subDone++
      })
    }

    // 4. 若传入 cloudUserToken，同步转存作业归档至交大云盘
    let cloudPath: string | undefined
    if (cloudUserToken) {
      try {
        const { uploadLocalFileToCloud } = await import('../cloudpan')
        const remoteAssignDir = buildCloudRemoteSegments(cloudDestRoot, folderSegs, 'SJTU Canvas课程').join('/')
        cloudPath = remoteAssignDir

        const uploadChecked = async (label: string, localFile: string, remoteFile: string): Promise<void> => {
          try {
            await uploadLocalFileToCloud(cloudUserToken, localFile, remoteFile, conflictStrategy)
          } catch (upErr) {
            if (upErr instanceof Error && upErr.name === 'FileExistsError' && conflictStrategy === 'skip') {
              return
            }
            const msg = upErr instanceof Error ? upErr.message : String(upErr)
            failures.push(`${label} 云盘上传失败: ${msg}`)
          }
        }

        if (exportMd) {
          const mdPath = join(outDir, '作业说明与评语.md')
          if (existsSync(mdPath)) {
            onProgress?.(`转存说明文档到云盘: ${assignment.name}`)
            await uploadChecked('作业说明与评语.md', mdPath, `${remoteAssignDir}/作业说明与评语.md`)
          }
        }

        if (dlAtt && teacherAttachments.length > 0) {
          const attDir = join(outDir, 'attachments')
          if (existsSync(attDir)) {
            let upDone = 0
            await runBounded(teacherAttachments, 3, async (att) => {
              const dest = join(attDir, att.name)
              if (existsSync(dest)) {
                onProgress?.(`转存题目附件到云盘 (${upDone + 1}/${teacherAttachments.length}): ${att.name}`)
                await uploadChecked(att.name, dest, `${remoteAssignDir}/attachments/${att.name}`)
              }
              upDone++
            })
          }
        }

        if (dlSub && submissionFiles.length > 0) {
          const subDir = join(outDir, 'submissions')
          if (existsSync(subDir)) {
            let upDone = 0
            await runBounded(submissionFiles, 3, async (sub) => {
              const dest = join(subDir, sub.name)
              if (existsSync(dest)) {
                onProgress?.(`转存提交原件到云盘 (${upDone + 1}/${submissionFiles.length}): ${sub.name}`)
                await uploadChecked(sub.name, dest, `${remoteAssignDir}/submissions/${sub.name}`)
              }
              upDone++
            })
          }
        }
      } catch (cloudErr) {
        const msg = cloudErr instanceof Error ? cloudErr.message : String(cloudErr)
        console.warn(`[assignment] 转存至交大云盘异常:`, cloudErr)
        failures.push(`转存至交大云盘异常: ${msg}`)
      }
    }

    // 仅云盘转存模式下：仅全部成功时清理临时目录；上传失败保留临时目录以便重试/取证（P2-02）
    const cloudOnly = !destRoot && !!cloudUserToken
    if (failures.length > 0) {
      return {
        ok: false,
        path: existsSync(outDir) ? outDir : undefined,
        cloudPath,
        error: failures.slice(0, 3).join('；') + (failures.length > 3 ? `（共 ${failures.length} 项失败）` : '')
      }
    }

    if (cloudOnly && existsSync(base)) {
      try {
        rmSync(base, { recursive: true, force: true })
      } catch { /* ignore */ }
    }

    return { ok: true, path: cloudOnly ? undefined : outDir, cloudPath }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    return { ok: false, error: msg }
  }
}
