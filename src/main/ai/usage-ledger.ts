import fs from 'node:fs/promises'
import path from 'node:path'
import { app } from 'electron'
import type { AiUsageRecord, AiUsageSource, AiUsageSummary } from '../../shared/types'

const MAX_RETAINED_RECORDS = 500

interface PersistedUsageFile {
  version: 1
  archivedTotals: {
    totalTokens: number
    totalPromptTokens: number
    totalCompletionTokens: number
    totalCalls: number
    byModel: Record<string, { totalTokens: number; calls: number }>
    bySource: Record<AiUsageSource, { totalTokens: number; calls: number }>
  }
  records: AiUsageRecord[]
}

function createEmptyFile(): PersistedUsageFile {
  return {
    version: 1,
    archivedTotals: {
      totalTokens: 0,
      totalPromptTokens: 0,
      totalCompletionTokens: 0,
      totalCalls: 0,
      byModel: {},
      bySource: {
        copilot: { totalTokens: 0, calls: 0 },
        lecture: { totalTokens: 0, calls: 0 },
        batch_summary: { totalTokens: 0, calls: 0 }
      }
    },
    records: []
  }
}

function isValidSource(val: unknown): val is AiUsageSource {
  return val === 'copilot' || val === 'lecture' || val === 'batch_summary'
}

function sanitizeRecord(raw: unknown): AiUsageRecord | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  if (typeof r.id !== 'string' || !r.id) return null
  if (!isValidSource(r.source)) return null
  const promptTokens = Math.max(0, Math.floor(Number(r.promptTokens) || 0))
  const completionTokens = Math.max(0, Math.floor(Number(r.completionTokens) || 0))
  const totalTokens = Math.max(promptTokens + completionTokens, Math.floor(Number(r.totalTokens) || 0))
  return {
    id: r.id,
    ts: typeof r.ts === 'number' && Number.isFinite(r.ts) ? r.ts : Date.now(),
    source: r.source,
    model: typeof r.model === 'string' && r.model.trim() ? r.model.trim() : '未知模型',
    promptTokens,
    completionTokens,
    totalTokens,
    ...(r.estimated ? { estimated: true } : {}),
    ...(typeof r.toolCalls === 'number' && r.toolCalls > 0 ? { toolCalls: Math.floor(r.toolCalls) } : {}),
    ...(typeof r.sessionId === 'string' && r.sessionId ? { sessionId: r.sessionId } : {})
  }
}

export class AiUsageLedger {
  private readonly filePath: string
  private data: PersistedUsageFile | null = null
  private writeChain: Promise<void> = Promise.resolve()

  constructor(filePath: string) {
    this.filePath = filePath
  }

  private async ensureLoaded(): Promise<PersistedUsageFile> {
    if (this.data) return this.data
    try {
      const raw = await fs.readFile(this.filePath, 'utf-8')
      const parsed = JSON.parse(raw) as Partial<PersistedUsageFile>
      const base = createEmptyFile()
      if (parsed?.archivedTotals && typeof parsed.archivedTotals === 'object') {
        const at = parsed.archivedTotals
        base.archivedTotals.totalTokens = Math.max(0, Math.floor(Number(at.totalTokens) || 0))
        base.archivedTotals.totalPromptTokens = Math.max(0, Math.floor(Number(at.totalPromptTokens) || 0))
        base.archivedTotals.totalCompletionTokens = Math.max(0, Math.floor(Number(at.totalCompletionTokens) || 0))
        base.archivedTotals.totalCalls = Math.max(0, Math.floor(Number(at.totalCalls) || 0))
        if (at.byModel && typeof at.byModel === 'object') {
          for (const [m, stats] of Object.entries(at.byModel)) {
            if (!m || !stats) continue
            base.archivedTotals.byModel[m] = {
              totalTokens: Math.max(0, Math.floor(Number(stats.totalTokens) || 0)),
              calls: Math.max(0, Math.floor(Number(stats.calls) || 0))
            }
          }
        }
        if (at.bySource && typeof at.bySource === 'object') {
          for (const src of ['copilot', 'lecture', 'batch_summary'] as AiUsageSource[]) {
            const st = at.bySource[src]
            if (st) {
              base.archivedTotals.bySource[src] = {
                totalTokens: Math.max(0, Math.floor(Number(st.totalTokens) || 0)),
                calls: Math.max(0, Math.floor(Number(st.calls) || 0))
              }
            }
          }
        }
      }
      if (Array.isArray(parsed?.records)) {
        base.records = parsed.records
          .map(sanitizeRecord)
          .filter((item): item is AiUsageRecord => item !== null)
          .slice(-MAX_RETAINED_RECORDS)
      }
      this.data = base
    } catch {
      this.data = createEmptyFile()
    }
    return this.data
  }

  private async persist(): Promise<void> {
    const payload = this.data || createEmptyFile()
    const doWrite = async (): Promise<void> => {
      await fs.mkdir(path.dirname(this.filePath), { recursive: true })
      const tmp = `${this.filePath}.${process.pid}.${Date.now()}.tmp`
      try {
        await fs.writeFile(tmp, JSON.stringify(payload, null, 2), 'utf-8')
        await fs.rename(tmp, this.filePath)
      } catch (err) {
        await fs.unlink(tmp).catch(() => undefined)
        throw err
      }
    }
    this.writeChain = this.writeChain.then(doWrite, doWrite)
    await this.writeChain
  }

  async recordUsage(input: Omit<AiUsageRecord, 'id' | 'ts'> & { ts?: number }): Promise<AiUsageRecord> {
    const file = await this.ensureLoaded()
    const promptTokens = Math.max(0, Math.floor(input.promptTokens || 0))
    const completionTokens = Math.max(0, Math.floor(input.completionTokens || 0))
    const totalTokens = Math.max(promptTokens + completionTokens, Math.floor(input.totalTokens || 0))
    const rec: AiUsageRecord = {
      id: `u_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      ts: input.ts ?? Date.now(),
      source: input.source,
      model: (input.model || '').trim() || '未知模型',
      promptTokens,
      completionTokens,
      totalTokens,
      ...(input.estimated ? { estimated: true } : {}),
      ...(input.toolCalls && input.toolCalls > 0 ? { toolCalls: Math.floor(input.toolCalls) } : {}),
      ...(input.sessionId ? { sessionId: input.sessionId } : {})
    }

    file.records.push(rec)

    // 超出保留条数时把最旧记录滚入 archivedTotals，保证累计总量不丢且文件体积有界
    while (file.records.length > MAX_RETAINED_RECORDS) {
      const oldest = file.records.shift()
      if (!oldest) break
      file.archivedTotals.totalTokens += oldest.totalTokens
      file.archivedTotals.totalPromptTokens += oldest.promptTokens
      file.archivedTotals.totalCompletionTokens += oldest.completionTokens
      file.archivedTotals.totalCalls += 1
      const mBucket = file.archivedTotals.byModel[oldest.model] || { totalTokens: 0, calls: 0 }
      mBucket.totalTokens += oldest.totalTokens
      mBucket.calls += 1
      file.archivedTotals.byModel[oldest.model] = mBucket
      file.archivedTotals.bySource[oldest.source].totalTokens += oldest.totalTokens
      file.archivedTotals.bySource[oldest.source].calls += 1
    }

    await this.persist()
    return rec
  }

  async getSummary(nowTs = Date.now()): Promise<AiUsageSummary> {
    const file = await this.ensureLoaded()
    const startOfToday = new Date(nowTs)
    startOfToday.setHours(0, 0, 0, 0)
    const todayCutoff = startOfToday.getTime()
    const sevenDayCutoff = nowTs - 7 * 24 * 60 * 60 * 1000

    let todayTokens = 0
    let last7DaysTokens = 0
    let totalTokens = file.archivedTotals.totalTokens
    let totalPromptTokens = file.archivedTotals.totalPromptTokens
    let totalCompletionTokens = file.archivedTotals.totalCompletionTokens
    let totalCalls = file.archivedTotals.totalCalls

    const byModelMap = new Map<string, { totalTokens: number; calls: number }>()
    for (const [m, st] of Object.entries(file.archivedTotals.byModel)) {
      byModelMap.set(m, { ...st })
    }

    const bySource: Record<AiUsageSource, { totalTokens: number; calls: number }> = {
      copilot: { ...file.archivedTotals.bySource.copilot },
      lecture: { ...file.archivedTotals.bySource.lecture },
      batch_summary: { ...file.archivedTotals.bySource.batch_summary }
    }

    for (const r of file.records) {
      totalTokens += r.totalTokens
      totalPromptTokens += r.promptTokens
      totalCompletionTokens += r.completionTokens
      totalCalls += 1
      if (r.ts >= todayCutoff) todayTokens += r.totalTokens
      if (r.ts >= sevenDayCutoff) last7DaysTokens += r.totalTokens

      const m = byModelMap.get(r.model) || { totalTokens: 0, calls: 0 }
      m.totalTokens += r.totalTokens
      m.calls += 1
      byModelMap.set(r.model, m)

      bySource[r.source].totalTokens += r.totalTokens
      bySource[r.source].calls += 1
    }

    const byModel = Array.from(byModelMap.entries())
      .map(([model, st]) => ({ model, totalTokens: st.totalTokens, calls: st.calls }))
      .sort((a, b) => b.totalTokens - a.totalTokens)

    return {
      todayTokens,
      last7DaysTokens,
      totalTokens,
      totalPromptTokens,
      totalCompletionTokens,
      totalCalls,
      byModel,
      bySource,
      recentRecords: file.records.slice(-30).reverse()
    }
  }

  async clearAll(): Promise<void> {
    this.data = createEmptyFile()
    await this.persist()
  }
}

let defaultLedger: AiUsageLedger | null = null

export function getAiUsageLedger(): AiUsageLedger {
  if (!defaultLedger) {
    defaultLedger = new AiUsageLedger(path.join(app.getPath('userData'), 'ai-usage-ledger.json'))
  }
  return defaultLedger
}
