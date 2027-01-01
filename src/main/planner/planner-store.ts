import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { app } from 'electron'
import type {
  DailyJournalEntry,
  JournalMood,
  PersonalPlannerSnapshot,
  TodoItem
} from '../../shared/types'
import {
  VALID_JOURNAL_MOODS,
  hasJournalContent,
  isValidDateKey,
  normalizeJournalTags
} from '../../shared/planner-utils'

const MAX_MANUAL_TODOS = 300
const MAX_JOURNAL_CONTENT_CHARS = 50_000
const MAX_TOMBSTONES = 200
const TOMBSTONE_TTL_MS = 90 * 24 * 60 * 60 * 1000

function sanitizeTombstones(
  raw: unknown,
  keyValidator?: (k: string) => boolean,
  nowMs = Date.now()
): Record<string, number> {
  if (!raw || typeof raw !== 'object') return {}
  const entries: Array<[string, number]> = []
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const key = k.trim().slice(0, 120)
    if (!key) continue
    if (keyValidator && !keyValidator(key)) continue
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) continue
    if (nowMs - v > TOMBSTONE_TTL_MS) continue
    entries.push([key, v])
  }
  entries.sort((a, b) => b[1] - a[1])
  const out: Record<string, number> = {}
  for (const [k, ts] of entries.slice(0, MAX_TOMBSTONES)) {
    out[k] = ts
  }
  return out
}

function mergeTombstoneMaps(
  localMap?: Record<string, number>,
  incomingMap?: Record<string, number>,
  keyValidator?: (k: string) => boolean,
  nowMs = Date.now()
): { merged: Record<string, number>; changed: boolean } {
  const merged: Record<string, number> = {}
  let changed = false
  for (const [k, ts] of Object.entries(sanitizeTombstones(localMap, keyValidator, nowMs))) {
    merged[k] = ts
  }
  for (const [k, ts] of Object.entries(sanitizeTombstones(incomingMap, keyValidator, nowMs))) {
    if (!merged[k] || ts > merged[k]) {
      merged[k] = ts
      changed = true
    }
  }
  return { merged: sanitizeTombstones(merged, keyValidator, nowMs), changed }
}

function sanitizeTodoItem(raw: unknown): TodoItem | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (typeof r.id !== 'string' || !r.id.trim() || typeof r.title !== 'string' || !r.title.trim()) {
    return null
  }
  const source = r.source === 'canvas' || r.source === 'exam' ? r.source : 'manual'
  const createdAt = typeof r.createdAt === 'number' && Number.isFinite(r.createdAt) ? r.createdAt : Date.now()
  const updatedAt = typeof r.updatedAt === 'number' && Number.isFinite(r.updatedAt) ? r.updatedAt : createdAt
  return {
    id: r.id.trim().slice(0, 120),
    title: r.title.trim().slice(0, 300),
    ...(typeof r.courseName === 'string' && r.courseName.trim()
      ? { courseName: r.courseName.trim().slice(0, 120) }
      : {}),
    ...(typeof r.dueAt === 'string' && r.dueAt.trim() ? { dueAt: r.dueAt.trim().slice(0, 40) } : {}),
    source,
    completed: Boolean(r.completed),
    ...(typeof r.completedAt === 'number' && Number.isFinite(r.completedAt) ? { completedAt: r.completedAt } : {}),
    createdAt,
    updatedAt,
    ...(typeof r.url === 'string' && r.url.trim() ? { url: r.url.trim().slice(0, 500) } : {}),
    ...(typeof r.submitted === 'boolean' ? { submitted: r.submitted } : {})
  }
}

function sanitizeJournalEntry(raw: unknown): DailyJournalEntry | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (typeof r.dateKey !== 'string' || !isValidDateKey(r.dateKey)) return null
  const content = typeof r.content === 'string' ? r.content.slice(0, MAX_JOURNAL_CONTENT_CHARS) : ''
  const mood = typeof r.mood === 'string' && VALID_JOURNAL_MOODS.has(r.mood) ? (r.mood as JournalMood) : undefined
  const tags = normalizeJournalTags(r.tags)
  const createdAt = typeof r.createdAt === 'number' && Number.isFinite(r.createdAt) ? r.createdAt : Date.now()
  const updatedAt = typeof r.updatedAt === 'number' && Number.isFinite(r.updatedAt) ? r.updatedAt : createdAt
  const entry: DailyJournalEntry = {
    dateKey: r.dateKey.trim(),
    content,
    ...(mood ? { mood } : {}),
    tags,
    createdAt,
    updatedAt
  }
  return hasJournalContent(entry) ? entry : null
}

export function createEmptyPlannerSnapshot(): PersonalPlannerSnapshot {
  return {
    version: 1,
    manualTodos: [],
    todoCompletedIds: {},
    journals: {},
    updatedAt: 0
  }
}

export function sanitizePlannerSnapshot(raw: unknown): PersonalPlannerSnapshot {
  if (!raw || typeof raw !== 'object') return createEmptyPlannerSnapshot()
  const r = raw as Record<string, unknown>

  const todosRaw = Array.isArray(r.manualTodos) ? r.manualTodos : []
  const seenTodoIds = new Set<string>()
  const manualTodos: TodoItem[] = []
  for (const item of todosRaw) {
    const clean = sanitizeTodoItem(item)
    if (!clean || seenTodoIds.has(clean.id)) continue
    seenTodoIds.add(clean.id)
    manualTodos.push(clean)
    if (manualTodos.length >= MAX_MANUAL_TODOS) break
  }

  const completedRaw = r.todoCompletedIds && typeof r.todoCompletedIds === 'object' ? (r.todoCompletedIds as Record<string, unknown>) : {}
  const todoCompletedIds: Record<string, boolean> = {}
  for (const [k, v] of Object.entries(completedRaw)) {
    if (typeof k === 'string' && k.trim() && v === true) {
      todoCompletedIds[k.trim().slice(0, 120)] = true
    }
  }

  const journalsRaw = r.journals && typeof r.journals === 'object' ? (r.journals as Record<string, unknown>) : {}
  const journals: Record<string, DailyJournalEntry> = {}
  for (const [dk, val] of Object.entries(journalsRaw)) {
    const candidate = val && typeof val === 'object' ? { ...(val as Record<string, unknown>), dateKey: dk } : val
    const clean = sanitizeJournalEntry(candidate)
    if (clean) journals[clean.dateKey] = clean
  }

  const deletedTodoIds = sanitizeTombstones(r.deletedTodoIds)
  const deletedJournalDates = sanitizeTombstones(r.deletedJournalDates, isValidDateKey)

  return {
    version: 1,
    manualTodos,
    todoCompletedIds,
    journals,
    updatedAt: typeof r.updatedAt === 'number' && Number.isFinite(r.updatedAt) ? r.updatedAt : Date.now(),
    ...(typeof r.lastCloudSyncAt === 'number' && Number.isFinite(r.lastCloudSyncAt)
      ? { lastCloudSyncAt: r.lastCloudSyncAt }
      : {}),
    ...(Object.keys(deletedTodoIds).length > 0 ? { deletedTodoIds } : {}),
    ...(Object.keys(deletedJournalDates).length > 0 ? { deletedJournalDates } : {})
  }
}

/** 将两个快照按条目更新时间与 ID 幂等合并（保护新建记录与较新修改不被旧快照覆盖，并尊重删除墓碑） */
export function mergePlannerSnapshots(
  localSnap: PersonalPlannerSnapshot,
  incomingSnap: PersonalPlannerSnapshot
): { merged: PersonalPlannerSnapshot; changed: boolean } {
  let changed = false
  const todoTombsRes = mergeTombstoneMaps(localSnap.deletedTodoIds, incomingSnap.deletedTodoIds)
  const journalTombsRes = mergeTombstoneMaps(localSnap.deletedJournalDates, incomingSnap.deletedJournalDates, isValidDateKey)
  const deletedTodoIds = todoTombsRes.merged
  const deletedJournalDates = journalTombsRes.merged
  if (todoTombsRes.changed || journalTombsRes.changed) changed = true

  const todoMap = new Map<string, TodoItem>()
  for (const t of localSnap.manualTodos) {
    todoMap.set(t.id, t)
  }
  for (const inc of incomingSnap.manualTodos) {
    const cur = todoMap.get(inc.id)
    if (!cur) {
      todoMap.set(inc.id, inc)
      changed = true
    } else {
      const curTs = cur.updatedAt ?? cur.completedAt ?? cur.createdAt
      const incTs = inc.updatedAt ?? inc.completedAt ?? inc.createdAt
      if (incTs > curTs) {
        todoMap.set(inc.id, inc)
        changed = true
      }
    }
  }
  // 墓碑仲裁：若删除时间 >= 条目更新时间，删除生效；否则视为之后重新创建/更新，清除墓碑
  for (const [id, item] of Array.from(todoMap.entries())) {
    const tombTs = deletedTodoIds[id]
    if (!tombTs) continue
    const itemTs = item.updatedAt ?? item.completedAt ?? item.createdAt
    if (tombTs >= itemTs) {
      todoMap.delete(id)
      changed = true
    } else {
      delete deletedTodoIds[id]
      changed = true
    }
  }
  const mergedTodos = Array.from(todoMap.values())
    .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0))
    .slice(0, MAX_MANUAL_TODOS)

  const todoCompletedIds = { ...localSnap.todoCompletedIds }
  for (const [k, v] of Object.entries(incomingSnap.todoCompletedIds)) {
    if (v && !todoCompletedIds[k]) {
      todoCompletedIds[k] = true
      changed = true
    }
  }

  const journals: Record<string, DailyJournalEntry> = { ...localSnap.journals }
  for (const [dk, inc] of Object.entries(incomingSnap.journals)) {
    const cur = journals[dk]
    if (!cur || inc.updatedAt > cur.updatedAt) {
      journals[dk] = inc
      changed = true
    }
  }
  for (const [dk, entry] of Object.entries(journals)) {
    const tombTs = deletedJournalDates[dk]
    if (!tombTs) continue
    if (tombTs >= entry.updatedAt) {
      delete journals[dk]
      changed = true
    } else {
      delete deletedJournalDates[dk]
      changed = true
    }
  }

  // 保留本地 Markdown 上传水位，避免被远端设备的较新 lastCloudSyncAt 顶高而跳过本机未上传日记
  const localCloudSync = localSnap.lastCloudSyncAt ?? 0
  const merged: PersonalPlannerSnapshot = {
    version: 1,
    manualTodos: mergedTodos,
    todoCompletedIds,
    journals,
    updatedAt: changed ? Date.now() : Math.max(localSnap.updatedAt, incomingSnap.updatedAt),
    ...(localCloudSync > 0 ? { lastCloudSyncAt: localCloudSync } : {}),
    ...(Object.keys(deletedTodoIds).length > 0 ? { deletedTodoIds } : {}),
    ...(Object.keys(deletedJournalDates).length > 0 ? { deletedJournalDates } : {})
  }
  return { merged, changed }
}

export class PlannerStore {
  private readonly filePath: string
  private cached: PersonalPlannerSnapshot | null = null

  constructor(filePath?: string) {
    this.filePath = filePath || path.join(app.getPath('userData'), 'personal-planner-v1.json')
  }

  getSnapshot(): PersonalPlannerSnapshot {
    if (this.cached) return this.cached
    try {
      if (existsSync(this.filePath)) {
        const raw = JSON.parse(readFileSync(this.filePath, 'utf-8'))
        this.cached = sanitizePlannerSnapshot(raw)
        return this.cached
      }
    } catch (err) {
      console.warn('[planner-store] 读取个人日程与日记文件失败，已备份损坏文件并回退为空快照:', err)
      try {
        if (existsSync(this.filePath)) {
          renameSync(this.filePath, `${this.filePath}.corrupt_${Date.now()}`)
        }
      } catch {
        /* ignore backup error */
      }
    }
    this.cached = createEmptyPlannerSnapshot()
    return this.cached
  }

  private save(snapshot: PersonalPlannerSnapshot): PersonalPlannerSnapshot {
    const clean = sanitizePlannerSnapshot(snapshot)
    const dir = path.dirname(this.filePath)
    mkdirSync(dir, { recursive: true })
    const tmpPath = `${this.filePath}.${process.pid}.tmp`
    writeFileSync(tmpPath, JSON.stringify(clean, null, 2), 'utf-8')
    renameSync(tmpPath, this.filePath)
    this.cached = clean
    return clean
  }

  /** 从前端历史 localStorage 迁移个人待办与完成勾选（幂等，绝不覆盖主进程较新修改） */
  migrateFromRenderer(legacy: {
    manualTodos?: TodoItem[]
    todoCompletedIds?: Record<string, boolean>
  }): { snapshot: PersonalPlannerSnapshot; migrated: boolean } {
    const current = this.getSnapshot()
    const incoming = sanitizePlannerSnapshot({
      version: 1,
      manualTodos: legacy.manualTodos || [],
      todoCompletedIds: legacy.todoCompletedIds || {},
      journals: {},
      updatedAt: Date.now()
    })
    const { merged, changed } = mergePlannerSnapshots(current, incoming)
    if (!changed) return { snapshot: current, migrated: false }
    return { snapshot: this.save(merged), migrated: true }
  }

  upsertJournal(input: {
    dateKey: string
    content: string
    mood?: JournalMood | null
    tags?: string[]
  }): PersonalPlannerSnapshot {
    if (!isValidDateKey(input.dateKey)) {
      throw new Error('无效的日记日期格式，请使用 YYYY-MM-DD')
    }
    const current = this.getSnapshot()
    const existing = current.journals[input.dateKey]
    const now = Date.now()
    const nextMood =
      input.mood === null
        ? undefined
        : input.mood && VALID_JOURNAL_MOODS.has(input.mood)
          ? input.mood
          : existing?.mood
    const nextTags = Array.isArray(input.tags) ? normalizeJournalTags(input.tags) : existing?.tags ?? []
    const candidate: DailyJournalEntry = {
      dateKey: input.dateKey,
      content: String(input.content || '').slice(0, MAX_JOURNAL_CONTENT_CHARS),
      ...(nextMood ? { mood: nextMood } : {}),
      tags: nextTags,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now
    }

    const nextJournals = { ...current.journals }
    const nextDeletedJournals = { ...(current.deletedJournalDates || {}) }
    if (hasJournalContent(candidate)) {
      nextJournals[input.dateKey] = candidate
      delete nextDeletedJournals[input.dateKey]
    } else {
      delete nextJournals[input.dateKey]
      nextDeletedJournals[input.dateKey] = now
    }
    return this.save({
      ...current,
      journals: nextJournals,
      deletedJournalDates: nextDeletedJournals,
      updatedAt: now
    })
  }

  /** 安全追加一段文本到指定日期的日记末尾（绝不覆盖手写正文） */
  appendJournal(input: {
    dateKey: string
    snippet: string
    mood?: JournalMood
    tags?: string[]
  }): { snapshot: PersonalPlannerSnapshot; entry: DailyJournalEntry } {
    if (!isValidDateKey(input.dateKey)) {
      throw new Error('无效的日记日期格式，请使用 YYYY-MM-DD')
    }
    const snippet = String(input.snippet || '').trim()
    if (!snippet) {
      throw new Error('追加内容不能为空')
    }
    const current = this.getSnapshot()
    const existing = current.journals[input.dateKey]
    const mergedContent = existing?.content?.trim()
      ? `${existing.content.trimEnd()}\n\n${snippet}`
      : snippet
    const mergedTags = normalizeJournalTags([...(existing?.tags ?? []), ...(input.tags ?? [])])
    const saved = this.upsertJournal({
      dateKey: input.dateKey,
      content: mergedContent,
      mood: input.mood ?? existing?.mood,
      tags: mergedTags
    })
    return {
      snapshot: saved,
      entry: saved.journals[input.dateKey]
    }
  }

  deleteJournal(dateKey: string): PersonalPlannerSnapshot {
    const current = this.getSnapshot()
    if (!current.journals[dateKey]) return current
    const now = Date.now()
    const nextJournals = { ...current.journals }
    delete nextJournals[dateKey]
    const nextDeletedJournals = { ...(current.deletedJournalDates || {}) }
    if (isValidDateKey(dateKey)) {
      nextDeletedJournals[dateKey] = now
    }
    return this.save({
      ...current,
      journals: nextJournals,
      deletedJournalDates: nextDeletedJournals,
      updatedAt: now
    })
  }

  addOrUpdateManualTodo(input: {
    id?: string
    title: string
    dueAt?: string
    courseName?: string
    completed?: boolean
  }): { snapshot: PersonalPlannerSnapshot; todo: TodoItem } {
    const title = String(input.title || '').trim()
    if (!title) throw new Error('待办标题不能为空')
    const current = this.getSnapshot()
    const now = Date.now()

    if (input.id) {
      const idx = current.manualTodos.findIndex(t => t.id === input.id)
      if (idx >= 0) {
        const prev = current.manualTodos[idx]
        const nextCompleted = input.completed ?? prev.completed
        const updated: TodoItem = {
          ...prev,
          title: title.slice(0, 300),
          courseName: input.courseName !== undefined ? input.courseName.trim().slice(0, 120) || undefined : prev.courseName,
          dueAt: input.dueAt !== undefined ? input.dueAt.trim().slice(0, 40) || undefined : prev.dueAt,
          completed: nextCompleted,
          completedAt: nextCompleted ? (prev.completedAt ?? now) : undefined,
          updatedAt: now
        }
        const nextTodos = current.manualTodos.map(t => (t.id === prev.id ? updated : t))
        const nextDeletedTodos = { ...(current.deletedTodoIds || {}) }
        delete nextDeletedTodos[prev.id]
        return {
          snapshot: this.save({ ...current, manualTodos: nextTodos, deletedTodoIds: nextDeletedTodos, updatedAt: now }),
          todo: updated
        }
      }
    }

    const created: TodoItem = {
      id: `manual_${now}_${Math.random().toString(36).slice(2, 7)}`,
      title: title.slice(0, 300),
      ...(input.courseName?.trim() ? { courseName: input.courseName.trim().slice(0, 120) } : {}),
      ...(input.dueAt?.trim() ? { dueAt: input.dueAt.trim().slice(0, 40) } : {}),
      source: 'manual',
      completed: Boolean(input.completed),
      ...(input.completed ? { completedAt: now } : {}),
      createdAt: now,
      updatedAt: now
    }
    const nextTodos = [created, ...current.manualTodos].slice(0, MAX_MANUAL_TODOS)
    return {
      snapshot: this.save({ ...current, manualTodos: nextTodos, updatedAt: now }),
      todo: created
    }
  }

  toggleTodoCompleted(id: string, completed?: boolean): PersonalPlannerSnapshot {
    const cleanId = String(id || '').trim()
    if (!cleanId) return this.getSnapshot()
    const current = this.getSnapshot()
    const now = Date.now()
    const manualIdx = current.manualTodos.findIndex(t => t.id === cleanId)
    if (manualIdx >= 0) {
      const nextTodos = current.manualTodos.map(t => {
        if (t.id !== cleanId) return t
        const nextVal = completed ?? !t.completed
        return {
          ...t,
          completed: nextVal,
          completedAt: nextVal ? now : undefined,
          updatedAt: now
        }
      })
      return this.save({ ...current, manualTodos: nextTodos, updatedAt: now })
    }

    const nextVal = completed ?? !current.todoCompletedIds[cleanId]
    const nextMap = { ...current.todoCompletedIds }
    if (nextVal) nextMap[cleanId] = true
    else delete nextMap[cleanId]
    return this.save({ ...current, todoCompletedIds: nextMap, updatedAt: now })
  }

  removeManualTodo(id: string): PersonalPlannerSnapshot {
    const current = this.getSnapshot()
    const nextTodos = current.manualTodos.filter(t => t.id !== id)
    if (nextTodos.length === current.manualTodos.length) return current
    const now = Date.now()
    const nextDeletedTodos = { ...(current.deletedTodoIds || {}), [id]: now }
    return this.save({ ...current, manualTodos: nextTodos, deletedTodoIds: nextDeletedTodos, updatedAt: now })
  }

  /** 仅更新本地云同步水位线（不回合并旧快照，防止覆盖同步期间产生的新增/删除） */
  setLastCloudSyncAt(cloudSyncTs: number): PersonalPlannerSnapshot {
    const current = this.getSnapshot()
    return this.save({
      ...current,
      lastCloudSyncAt: cloudSyncTs
    })
  }

  queryJournals(opts?: {
    query?: string
    startDate?: string
    endDate?: string
    mood?: JournalMood
    tag?: string
    limit?: number
  }): DailyJournalEntry[] {
    const snap = this.getSnapshot()
    const q = (opts?.query || '').trim().toLowerCase()
    const tag = (opts?.tag || '').trim().replace(/^#+/, '').toLowerCase()
    const limit = Math.max(1, Math.min(opts?.limit ?? 40, 120))

    return Object.values(snap.journals)
      .filter(entry => {
        if (opts?.startDate && entry.dateKey < opts.startDate) return false
        if (opts?.endDate && entry.dateKey > opts.endDate) return false
        if (opts?.mood && entry.mood !== opts.mood) return false
        if (tag && !entry.tags.some(t => t.toLowerCase().includes(tag))) return false
        if (q) {
          const hay = `${entry.dateKey} ${entry.content} ${entry.tags.join(' ')}`.toLowerCase()
          if (!hay.includes(q)) return false
        }
        return true
      })
      .sort((a, b) => b.dateKey.localeCompare(a.dateKey))
      .slice(0, limit)
  }

  mergeRemoteSnapshot(remoteRaw: unknown, cloudSyncTs?: number): {
    snapshot: PersonalPlannerSnapshot
    mergedChanged: boolean
  } {
    const current = this.getSnapshot()
    const incoming = sanitizePlannerSnapshot(remoteRaw)
    const { merged, changed } = mergePlannerSnapshots(current, incoming)
    const finalSnap: PersonalPlannerSnapshot = {
      ...merged,
      ...(cloudSyncTs ? { lastCloudSyncAt: cloudSyncTs } : {})
    }
    if (!changed && !cloudSyncTs) {
      return { snapshot: current, mergedChanged: false }
    }
    return {
      snapshot: this.save(finalSnap),
      mergedChanged: changed
    }
  }
}

let singleton: PlannerStore | null = null

export function getPlannerStore(): PlannerStore {
  if (!singleton) {
    singleton = new PlannerStore()
  }
  return singleton
}

export function resetPlannerStoreForTest(customPath?: string): PlannerStore {
  singleton = new PlannerStore(customPath)
  return singleton
}
