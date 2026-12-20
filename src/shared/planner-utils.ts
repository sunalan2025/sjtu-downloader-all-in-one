import type { DailyJournalEntry, JournalMood } from './types'

export interface JournalMoodMeta {
  key: JournalMood
  label: string
  emoji: string
  badgeClass: string
}

export const JOURNAL_MOOD_META: Record<JournalMood, JournalMoodMeta> = {
  fulfilled: {
    key: 'fulfilled',
    label: '充实',
    emoji: '✨',
    badgeClass: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 border-emerald-500/25'
  },
  happy: {
    key: 'happy',
    label: '开心',
    emoji: '😊',
    badgeClass: 'bg-amber-500/15 text-amber-700 dark:text-amber-400 border-amber-500/25'
  },
  calm: {
    key: 'calm',
    label: '平静',
    emoji: '☕',
    badgeClass: 'bg-sky-500/15 text-sky-700 dark:text-sky-400 border-sky-500/25'
  },
  tired: {
    key: 'tired',
    label: '疲惫',
    emoji: '🌙',
    badgeClass: 'bg-purple-500/15 text-purple-700 dark:text-purple-400 border-purple-500/25'
  },
  anxious: {
    key: 'anxious',
    label: '焦虑',
    emoji: '⚡',
    badgeClass: 'bg-rose-500/15 text-rose-700 dark:text-rose-400 border-rose-500/25'
  }
}

export const JOURNAL_MOOD_OPTIONS: JournalMoodMeta[] = [
  JOURNAL_MOOD_META.fulfilled,
  JOURNAL_MOOD_META.happy,
  JOURNAL_MOOD_META.calm,
  JOURNAL_MOOD_META.tired,
  JOURNAL_MOOD_META.anxious
]

export const VALID_JOURNAL_MOODS: ReadonlySet<string> = new Set<JournalMood>([
  'fulfilled',
  'happy',
  'calm',
  'tired',
  'anxious'
])

/** 校验 YYYY-MM-DD 本地日期键格式与日历有效性 */
export function isValidDateKey(dateKey: string): boolean {
  const m = String(dateKey || '').trim().match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!m) return false
  const year = Number(m[1])
  const month = Number(m[2])
  const day = Number(m[3])
  if (month < 1 || month > 12 || day < 1 || day > 31) return false
  const d = new Date(year, month - 1, day)
  return d.getFullYear() === year && d.getMonth() === month - 1 && d.getDate() === day
}

/** 规范化日记标签（去 # 号、去重、限长） */
export function normalizeJournalTags(tags: unknown): string[] {
  if (!Array.isArray(tags)) return []
  const seen = new Set<string>()
  const clean: string[] = []
  for (const raw of tags) {
    if (typeof raw !== 'string') continue
    const t = raw.trim().replace(/^#+/, '').slice(0, 24)
    if (!t || seen.has(t)) continue
    seen.add(t)
    clean.push(t)
    if (clean.length >= 12) break
  }
  return clean
}

/** 从日记全文提取纯文本单行摘要，供搜索、AI 上下文和摘要预览使用 */
export function buildJournalExcerpt(content: string, maxChars = 120): string {
  const plain = String(content || '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/[*_`>[\]()]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (plain.length <= maxChars) return plain
  return `${plain.slice(0, maxChars).trimEnd()}…`
}

/** 统计日记近似字数/字符数（去除纯空白） */
export function countJournalChars(content: string): number {
  return String(content || '').replace(/\s+/g, '').length
}

/** 判断一条日记是否包含实质性内容 */
export function hasJournalContent(entry?: Pick<DailyJournalEntry, 'content' | 'mood' | 'tags'> | null): boolean {
  if (!entry) return false
  return Boolean(
    String(entry.content || '').trim() ||
    entry.mood ||
    (Array.isArray(entry.tags) && entry.tags.length > 0)
  )
}
