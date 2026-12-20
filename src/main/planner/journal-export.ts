import type {
  DailyJournalEntry,
  JournalExportOptions,
  PersonalPlannerSnapshot,
  ScheduleEvent,
  TodoItem
} from '../../shared/types'
import { JOURNAL_MOOD_META } from '../../shared/planner-utils'
import { createZipArchive, type ZipArchiveEntry } from './zip-builder'

function extractDatePrefix(raw?: string): string {
  if (!raw) return ''
  const m = String(raw).trim().match(/^(\d{4}-\d{2}-\d{2})/)
  return m ? m[1] : ''
}

function escapeYamlScalar(value: string): string {
  if (!/[:#[\]{}&*!|>'",%@`\n]/.test(value)) return value
  return JSON.stringify(value)
}

/**
 * 将单日日记序列化为带标准 YAML Front Matter 的 Markdown（兼容 Obsidian / Logseq）
 */
export function formatJournalMarkdownDocument(
  entry: DailyJournalEntry,
  opts?: {
    courses?: ScheduleEvent[]
    todos?: TodoItem[]
    includeCoursesAndTodos?: boolean
  }
): string {
  const moodMeta = entry.mood ? JOURNAL_MOOD_META[entry.mood] : undefined
  const lines: string[] = [
    '---',
    `date: ${entry.dateKey}`,
    ...(moodMeta ? [`mood: ${escapeYamlScalar(`${moodMeta.emoji} ${moodMeta.label}`)}`, `mood_key: ${moodMeta.key}`] : []),
    `tags: [${entry.tags.map(t => escapeYamlScalar(t)).join(', ')}]`,
    `updated_at: ${new Date(entry.updatedAt).toISOString()}`,
    'source: sjtu-course-downloader',
    '---',
    '',
    `# ${entry.dateKey} 每日日记`,
    ''
  ]

  if (moodMeta || entry.tags.length > 0) {
    const metaParts: string[] = []
    if (moodMeta) metaParts.push(`心情：${moodMeta.emoji} ${moodMeta.label}`)
    if (entry.tags.length > 0) metaParts.push(`标签：${entry.tags.map(t => `#${t}`).join(' ')}`)
    lines.push(`> ${metaParts.join(' · ')}`, '')
  }

  lines.push(entry.content.trim() || '（今日暂无文字随记）', '')

  if (opts?.includeCoursesAndTodos) {
    const dayCourses = (opts.courses || []).filter(
      ev => extractDatePrefix(ev.startTime) === entry.dateKey && (ev.type === 'course' || ev.type === 'activity')
    )
    const dayTodos = (opts.todos || []).filter(t => extractDatePrefix(t.dueAt) === entry.dateKey)

    if (dayCourses.length > 0) {
      lines.push('## 当日课程与活动', '')
      for (const c of dayCourses) {
        const timePart = c.startTime.slice(11, 16)
        const locPart = c.location && c.location !== '不排教室' ? ` (${c.location})` : ''
        lines.push(`- ${timePart ? `**${timePart}** ` : ''}${c.courseName || c.title}${locPart}`)
      }
      lines.push('')
    }

    if (dayTodos.length > 0) {
      lines.push('## 当日待办与作业', '')
      for (const t of dayTodos) {
        const mark = t.completed ? 'x' : ' '
        const coursePrefix = t.courseName ? `[${t.courseName}] ` : ''
        lines.push(`- [${mark}] ${coursePrefix}${t.title}`)
      }
      lines.push('')
    }
  }

  return lines.join('\n').trimEnd() + '\n'
}

export function selectJournalsForExport(
  snapshot: PersonalPlannerSnapshot,
  options: Pick<JournalExportOptions, 'scope' | 'dateKey' | 'yearMonth'>
): DailyJournalEntry[] {
  const all = Object.values(snapshot.journals).sort((a, b) => a.dateKey.localeCompare(b.dateKey))
  if (options.scope === 'day' && options.dateKey) {
    const one = snapshot.journals[options.dateKey]
    return one ? [one] : []
  }
  if (options.scope === 'month' && options.yearMonth) {
    return all.filter(j => j.dateKey.startsWith(options.yearMonth!))
  }
  return all
}

/**
 * 构建学习手账导出载荷（支持单份/合并 Markdown 文本 或 含 manifest.json 的标准 ZIP 归档）
 */
export function buildJournalExportPayload(
  snapshot: PersonalPlannerSnapshot,
  options: JournalExportOptions
): { count: number; defaultFileName: string; content: Buffer | string } {
  const entries = selectJournalsForExport(snapshot, options)
  const events = options.scheduleEvents || []
  const scopeSlug =
    options.scope === 'day' && options.dateKey
      ? options.dateKey
      : options.scope === 'month' && options.yearMonth
        ? options.yearMonth
        : '全部时期'

  if (options.format === 'md') {
    if (entries.length === 1) {
      const md = formatJournalMarkdownDocument(entries[0], {
        courses: events,
        todos: snapshot.manualTodos,
        includeCoursesAndTodos: options.includeCoursesAndTodos
      })
      return {
        count: 1,
        defaultFileName: `SJTU-每日日记-${entries[0].dateKey}.md`,
        content: md
      }
    }

    const parts: string[] = [
      `# SJTU 学习手账与每日日记（${scopeSlug}）`,
      '',
      `> 导出时间：${new Date().toLocaleString('zh-CN')} · 共 ${entries.length} 篇日记`,
      ''
    ]
    for (const entry of entries) {
      const doc = formatJournalMarkdownDocument(entry, {
        courses: events,
        todos: snapshot.manualTodos,
        includeCoursesAndTodos: options.includeCoursesAndTodos
      })
      // 去掉中间冗余的 YAML 块以保持合集连贯阅读
      const withoutYaml = doc.replace(/^---[\s\S]*?---\n\n/, '')
      parts.push('---', '', withoutYaml.trimEnd(), '')
    }
    return {
      count: entries.length,
      defaultFileName: `SJTU-学习手账-${scopeSlug}.md`,
      content: parts.join('\n')
    }
  }

  // format === 'zip'
  const zipEntries: ZipArchiveEntry[] = []
  const manifest = {
    schemaVersion: 1,
    exportedAt: new Date().toISOString(),
    scope: options.scope,
    count: entries.length,
    todoCount: snapshot.manualTodos.length
  }
  zipEntries.push({
    name: 'manifest.json',
    content: JSON.stringify(manifest, null, 2)
  })
  zipEntries.push({
    name: 'todos.json',
    content: JSON.stringify(
      {
        manualTodos: snapshot.manualTodos,
        todoCompletedIds: snapshot.todoCompletedIds
      },
      null,
      2
    )
  })
  for (const entry of entries) {
    const ym = entry.dateKey.slice(0, 7)
    const md = formatJournalMarkdownDocument(entry, {
      courses: events,
      todos: snapshot.manualTodos,
      includeCoursesAndTodos: options.includeCoursesAndTodos
    })
    zipEntries.push({
      name: `journals/${ym}/${entry.dateKey}.md`,
      content: md,
      mtime: new Date(entry.updatedAt || Date.now())
    })
  }
  return {
    count: entries.length,
    defaultFileName: `SJTU-学习手账归档-${scopeSlug}.zip`,
    content: createZipArchive(zipEntries)
  }
}
