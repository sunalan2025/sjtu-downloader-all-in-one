import type React from 'react'
import { useEffect, useRef, useState } from 'react'
import type { DailyJournalEntry, JournalMood, ScheduleEvent, TodoItem } from '@shared/types'
import {
  JOURNAL_MOOD_META,
  JOURNAL_MOOD_OPTIONS,
  countJournalChars,
  hasJournalContent,
  normalizeJournalTags
} from '@shared/planner-utils'
import { MarkdownRenderer } from '../../../components/MarkdownRenderer'
import { useAppStore } from '../../../store/app'

export interface DailyJournalPanelProps {
  dateKey: string
  entry?: DailyJournalEntry
  dayCourses: ScheduleEvent[]
  dayTodos: TodoItem[]
  onSaveJournal: (input: {
    dateKey: string
    content: string
    mood?: JournalMood | null
    tags?: string[]
  }) => void
  onAppendJournal: (input: {
    dateKey: string
    snippet: string
    mood?: JournalMood
    tags?: string[]
  }) => void
  onExportDayMarkdown?: (dateKey: string) => Promise<void>
  onOpenExportModal?: () => void
}

function formatCurrentTimeStamp(): string {
  const d = new Date()
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`
}

export function DailyJournalPanel({
  dateKey,
  entry,
  dayCourses,
  dayTodos,
  onSaveJournal,
  onAppendJournal,
  onExportDayMarkdown,
  onOpenExportModal
}: DailyJournalPanelProps) {
  const aiProviderPreset = useAppStore(s => s.aiProviderPreset)
  const aiEndpointUrl = useAppStore(s => s.aiEndpointUrl)
  const aiModel = useAppStore(s => s.aiModel)

  const [draftContent, setDraftContent] = useState(entry?.content ?? '')
  const [draftMood, setDraftMood] = useState<JournalMood | undefined>(entry?.mood)
  const [draftTags, setDraftTags] = useState<string[]>(entry?.tags ?? [])
  const [tagInput, setTagInput] = useState('')
  const [viewTab, setViewTab] = useState<'edit' | 'preview'>('edit')
  const [saveHint, setSaveHint] = useState<'idle' | 'saving' | 'saved'>('idle')
  const [aiDrafting, setAiDrafting] = useState(false)
  const [aiDraftPreview, setAiDraftPreview] = useState<string | null>(null)

  const latestPayloadRef = useRef({
    dateKey,
    content: entry?.content ?? '',
    mood: entry?.mood as JournalMood | undefined,
    tags: entry?.tags ?? []
  })
  const debounceTimerRef = useRef<number | null>(null)

  // 日期切换或外部（如 AI Copilot / 云盘同步）更新当前日期条目时同步表单
  useEffect(() => {
    if (debounceTimerRef.current) {
      window.clearTimeout(debounceTimerRef.current)
      debounceTimerRef.current = null
    }
    const nextContent = entry?.content ?? ''
    const nextMood = entry?.mood
    const nextTags = entry?.tags ?? []
    setDraftContent(nextContent)
    setDraftMood(nextMood)
    setDraftTags(nextTags)
    setAiDraftPreview(null)
    setSaveHint(
      hasJournalContent({ content: nextContent, mood: nextMood, tags: nextTags }) ? 'saved' : 'idle'
    )
    latestPayloadRef.current = { dateKey, content: nextContent, mood: nextMood, tags: nextTags }
  }, [dateKey, entry?.updatedAt, entry?.content, entry?.mood, entry?.tags])

  useEffect(() => {
    return () => {
      if (debounceTimerRef.current) {
        window.clearTimeout(debounceTimerRef.current)
      }
    }
  }, [])

  const schedulePersist = (next: {
    content: string
    mood?: JournalMood
    tags: string[]
  }, immediate = false) => {
    latestPayloadRef.current = {
      dateKey,
      content: next.content,
      mood: next.mood,
      tags: next.tags
    }
    setSaveHint('saving')
    if (debounceTimerRef.current) {
      window.clearTimeout(debounceTimerRef.current)
      debounceTimerRef.current = null
    }
    const commit = () => {
      const p = latestPayloadRef.current
      onSaveJournal({
        dateKey: p.dateKey,
        content: p.content,
        mood: p.mood ?? null,
        tags: p.tags
      })
      setSaveHint('saved')
    }
    if (immediate) {
      commit()
    } else {
      debounceTimerRef.current = window.setTimeout(commit, 320)
    }
  }

  const handleMoodClick = (moodKey: JournalMood) => {
    const nextMood = draftMood === moodKey ? undefined : moodKey
    setDraftMood(nextMood)
    schedulePersist({ content: draftContent, mood: nextMood, tags: draftTags }, true)
  }

  const handleAddTag = (rawTag: string) => {
    const cleaned = normalizeJournalTags([...draftTags, rawTag])
    if (cleaned.length === draftTags.length) {
      setTagInput('')
      return
    }
    setDraftTags(cleaned)
    setTagInput('')
    schedulePersist({ content: draftContent, mood: draftMood, tags: cleaned }, true)
  }

  const handleRemoveTag = (tagToRemove: string) => {
    const nextTags = draftTags.filter(t => t !== tagToRemove)
    setDraftTags(nextTags)
    schedulePersist({ content: draftContent, mood: draftMood, tags: nextTags }, true)
  }

  const handleInsertTimeBlock = () => {
    const stamp = formatCurrentTimeStamp()
    const prefix = draftContent.trim() ? `${draftContent.trimEnd()}\n\n### ${stamp}\n` : `### ${stamp}\n`
    setDraftContent(prefix)
    setViewTab('edit')
    schedulePersist({ content: prefix, mood: draftMood, tags: draftTags }, true)
  }

  const handleGenerateAiDraft = async () => {
    if (aiDrafting) return
    if (typeof window === 'undefined' || !window.api?.planner?.draftJournalReview) return
    setAiDrafting(true)
    try {
      const res = await window.api.planner.draftJournalReview({
        dateKey,
        courses: dayCourses,
        todos: dayTodos,
        provider: aiProviderPreset,
        endpointUrl: aiEndpointUrl,
        model: aiModel
      })
      if (!res.ok || !res.draftMarkdown) {
        throw new Error(res.error || '生成今日复盘失败，请检查 AI 服务配置')
      }
      setAiDraftPreview(res.draftMarkdown)
    } catch (err) {
      const msg = err instanceof Error ? err.message : '生成今日复盘失败'
      window.dispatchEvent(new CustomEvent('app:toast', { detail: { message: msg, type: 'error' } }))
    } finally {
      setAiDrafting(false)
    }
  }

  const handleApplyAiDraft = () => {
    if (!aiDraftPreview) return
    onAppendJournal({
      dateKey,
      snippet: aiDraftPreview,
      mood: draftMood,
      tags: draftTags
    })
    setAiDraftPreview(null)
    window.dispatchEvent(new CustomEvent('app:toast', { detail: { message: '已追加 AI 复盘草稿到日记末尾', type: 'success' } }))
  }

  const charCount = countJournalChars(draftContent)
  const moodMeta = draftMood ? JOURNAL_MOOD_META[draftMood] : undefined

  return (
    <section
      aria-label="每日日记"
      className="border-t border-bd pt-4 space-y-3"
    >
      {/* 标题与状态栏 */}
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="h-2.5 w-2.5 rounded-full bg-cyan-500 shrink-0" aria-hidden="true" />
          <h4 className="text-sm font-bold text-text-1 whitespace-nowrap">每日日记</h4>
          {moodMeta && (
            <span className={`inline-flex items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] font-medium ${moodMeta.badgeClass}`}>
              <span>{moodMeta.emoji}</span>
              <span>{moodMeta.label}</span>
            </span>
          )}
        </div>

        <div className="flex items-center gap-2 text-[11px] text-text-3 shrink-0">
          <span className="tabular-nums">
            {saveHint === 'saving'
              ? '保存中…'
              : charCount > 0 || moodMeta || draftTags.length > 0
                ? `已保存 · ${charCount} 字`
                : '未记录'}
          </span>
          <div role="tablist" className="inline-flex rounded-lg bg-surface-3 p-0.5">
            <button
              type="button"
              role="tab"
              aria-selected={viewTab === 'edit'}
              onClick={() => setViewTab('edit')}
              className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors cursor-pointer ${
                viewTab === 'edit' ? 'bg-surface-1 text-text-1 shadow-2xs' : 'text-text-3 hover:text-text-1'
              }`}
            >
              编辑
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={viewTab === 'preview'}
              onClick={() => setViewTab('preview')}
              className={`rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors cursor-pointer ${
                viewTab === 'preview' ? 'bg-surface-1 text-text-1 shadow-2xs' : 'text-text-3 hover:text-text-1'
              }`}
            >
              预览
            </button>
          </div>
        </div>
      </div>

      {/* 今日心情选择（5档紧凑胶囊） */}
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-xs text-text-3 mr-0.5">今日心情：</span>
        {JOURNAL_MOOD_OPTIONS.map(opt => {
          const active = draftMood === opt.key
          return (
            <button
              key={opt.key}
              type="button"
              aria-pressed={active}
              onClick={() => handleMoodClick(opt.key)}
              className={`inline-flex items-center gap-1 rounded-lg border px-2 py-1 text-xs font-medium transition-all cursor-pointer ${
                active
                  ? `${opt.badgeClass} shadow-2xs`
                  : 'border-bd bg-surface-2/60 text-text-2 hover:bg-surface-2 hover:text-text-1'
              }`}
            >
              <span>{opt.emoji}</span>
              <span>{opt.label}</span>
            </button>
          )
        })}
      </div>

      {/* 自定义标签 */}
      <div className="flex flex-wrap items-center gap-1.5">
        {draftTags.map(tag => (
          <span
            key={tag}
            className="inline-flex items-center gap-1 rounded-md border border-bd bg-surface-2 px-2 py-0.5 text-xs text-text-2"
          >
            <span>#{tag}</span>
            <button
              type="button"
              onClick={() => handleRemoveTag(tag)}
              aria-label={`移除标签 ${tag}`}
              className="text-text-4 hover:text-rose-500 cursor-pointer"
            >
              ✕
            </button>
          </span>
        ))}
        <input
          type="text"
          value={tagInput}
          onChange={e => setTagInput(e.target.value)}
          onKeyDown={(e: React.KeyboardEvent<HTMLInputElement>) => {
            if (e.key === 'Enter' || e.key === ',') {
              e.preventDefault()
              if (tagInput.trim()) handleAddTag(tagInput)
            }
          }}
          onBlur={() => {
            if (tagInput.trim()) handleAddTag(tagInput)
          }}
          placeholder="+ 添加标签（如 复习）"
          aria-label="添加日记标签"
          className="h-6 min-w-[120px] flex-1 rounded-md border border-transparent bg-transparent px-1.5 text-xs text-text-1 placeholder:text-text-4 focus:border-bd focus:bg-surface-2/60 focus:outline-none"
        />
      </div>

      {/* 正文编辑 / Markdown 预览 */}
      {viewTab === 'edit' ? (
        <textarea
          value={draftContent}
          onChange={e => {
            const val = e.target.value
            setDraftContent(val)
            schedulePersist({ content: val, mood: draftMood, tags: draftTags }, false)
          }}
          onBlur={() => {
            if (debounceTimerRef.current) {
              schedulePersist({ content: draftContent, mood: draftMood, tags: draftTags }, true)
            }
          }}
          rows={5}
          placeholder={`记录 ${dateKey} 的学习心得、课堂灵感或每日感想（支持 Markdown 与公式）…`}
          aria-label="每日日记正文"
          className="w-full resize-y rounded-xl border border-bd bg-surface-2/60 px-3 py-2.5 text-sm leading-relaxed text-text-1 placeholder:text-text-4 focus:border-accent focus:bg-surface-1 focus:outline-none transition-colors"
        />
      ) : (
        <div className="min-h-[120px] max-h-72 overflow-y-auto rounded-xl border border-bd bg-surface-2/40 px-3.5 py-2.5 text-sm text-text-1">
          {draftContent.trim() ? (
            <MarkdownRenderer content={draftContent} />
          ) : (
            <p className="py-6 text-center text-xs text-text-3">暂无日记正文，可切换到「编辑」写下今天的心得</p>
          )}
        </div>
      )}

      {/* AI 复盘草稿预审卡片（先预览再确认追加，绝不直接覆写原手写文字） */}
      {aiDraftPreview && (
        <div className="rounded-xl border border-accent/35 bg-accent/5 p-3 space-y-2.5">
          <div className="flex items-center justify-between text-xs font-semibold text-accent">
            <span>AI 生成今日复盘草稿（确认后追加至末尾）</span>
          </div>
          <div className="max-h-48 overflow-y-auto rounded-lg border border-bd bg-surface-1 p-2.5 text-xs text-text-1">
            <MarkdownRenderer content={aiDraftPreview} />
          </div>
          <div className="flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={() => setAiDraftPreview(null)}
              className="rounded-lg border border-bd px-2.5 py-1 text-xs text-text-2 hover:bg-surface-2 cursor-pointer"
            >
              放弃
            </button>
            <button
              type="button"
              onClick={handleApplyAiDraft}
              className="rounded-lg bg-accent px-3 py-1 text-xs font-semibold text-white hover:bg-accent/90 cursor-pointer"
            >
              追加到日记末尾
            </button>
          </div>
        </div>
      )}

      {/* 快捷操作底条 */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
        <div className="flex flex-wrap items-center gap-1.5">
          <button
            type="button"
            onClick={handleInsertTimeBlock}
            className="rounded-lg border border-bd bg-surface-2/60 px-2.5 py-1 text-xs font-medium text-text-2 hover:bg-surface-2 hover:text-text-1 cursor-pointer transition-colors"
            title="在正文末尾插入当前时间段落"
          >
            插入当前时间
          </button>
          <button
            type="button"
            disabled={aiDrafting}
            onClick={() => void handleGenerateAiDraft()}
            className="rounded-lg border border-accent/35 bg-accent/8 px-2.5 py-1 text-xs font-medium text-accent hover:bg-accent/15 disabled:opacity-50 cursor-pointer transition-colors"
            title="结合今日课程、作业完成情况与随记由 AI 起草复盘段落"
          >
            {aiDrafting ? '正在生成复盘…' : 'AI 生成今日复盘'}
          </button>
        </div>

        <div className="flex items-center gap-2">
          {onExportDayMarkdown && hasJournalContent({ content: draftContent, mood: draftMood, tags: draftTags }) && (
            <button
              type="button"
              onClick={() => void onExportDayMarkdown(dateKey)}
              className="text-xs font-medium text-text-2 hover:text-accent cursor-pointer transition-colors"
              title="导出今日日记为 Markdown 文档"
            >
              导出今日
            </button>
          )}
          {onOpenExportModal && (
            <button
              type="button"
              onClick={onOpenExportModal}
              className="text-xs font-medium text-accent hover:underline cursor-pointer"
              title="导出学习手账压缩包或同步至交大云盘"
            >
              导出学习手账 ›
            </button>
          )}
        </div>
      </div>
    </section>
  )
}
