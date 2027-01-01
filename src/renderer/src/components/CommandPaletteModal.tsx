import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useShallow } from 'zustand/shallow'
import { useAppStore } from '../store/app'
import { useClickOutside } from '../hooks/useClickOutside'
import { buildMergedTodoItems } from '../pages/schedule/todo-utils'
import {
  buildGlobalSearchItems,
  filterGlobalSearchItems,
  type GlobalSearchCategory,
  type GlobalSearchItem
} from '../features/command-palette/searchIndex'

import type { CloudPanGlobalSearchItem } from '@shared/types'

export const UNIFIED_SEARCH_PLACEHOLDER = '搜索当前内容，或跳转课程、课件与设置…'

const CATEGORY_TABS: Array<{ key: GlobalSearchCategory; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'current', label: '当前页结果' },
  { key: 'cloudpan', label: '云盘文件' },
  { key: 'course', label: '课程' },
  { key: 'resource', label: '课件与视频' },
  { key: 'todo', label: '日程与待办' },
  { key: 'settings', label: '设置' },
  { key: 'shortcut', label: '页面导航' }
]

const CATEGORY_DOT_CLS: Record<Exclude<GlobalSearchCategory, 'all'>, string> = {
  current: 'bg-emerald-500',
  cloudpan: 'bg-indigo-500',
  course: 'bg-accent',
  resource: 'bg-teal-500',
  todo: 'bg-amber-500',
  settings: 'bg-sky-500',
  shortcut: 'bg-text-4'
}

/** 共享全站与当前页索引查询，避免弹窗模式与顶栏一栏重复构建 */
function useUnifiedSearchData(
  query: string,
  category: GlobalSearchCategory,
  cloudGlobalSearchItems: CloudPanGlobalSearchItem[] = []
) {
  const {
    activeTab,
    canvasCourses,
    canvasCourseData,
    canvasLectures,
    auditedCourses,
    tasksByCourse,
    cnmoocCourses,
    cnmoocCourseData,
    scheduleEventsCache,
    manualTodos,
    todoCompletedIds,
    journalByDate,
    activeExplorerContext,
    cloudSearchDirectory,
    librarySearchEntries,
    progress,
    downloadHistory
  } = useAppStore(
    useShallow(s => ({
      activeTab: s.activeTab,
      canvasCourses: s.canvasCourses,
      canvasCourseData: s.canvasCourseData,
      canvasLectures: s.canvasLectures,
      auditedCourses: s.courses,
      tasksByCourse: s.tasksByCourse,
      cnmoocCourses: s.cnmoocCourses,
      cnmoocCourseData: s.cnmoocCourseData,
      scheduleEventsCache: s.scheduleEventsCache,
      manualTodos: s.manualTodos,
      todoCompletedIds: s.todoCompletedIds,
      journalByDate: s.journalByDate,
      activeExplorerContext: s.activeExplorerContext,
      cloudSearchDirectory: s.cloudSearchDirectory,
      librarySearchEntries: s.librarySearchEntries,
      progress: s.progress,
      downloadHistory: s.downloadHistory
    }))
  )

  const transferItems = useMemo(() => {
    const out: Array<{ taskId: string; fileName: string; courseName?: string; statusLabel?: string }> = []
    const seen = new Set<string>()
    for (const p of Object.values(progress)) {
      if (!p.fileName) continue
      seen.add(p.taskId)
      out.push({
        taskId: p.taskId,
        fileName: p.fileName,
        courseName: p.courseName,
        statusLabel: p.state === 'downloading' ? '传输中' : p.state === 'paused' ? '已暂停' : p.state === 'error' ? '失败' : '任务'
      })
    }
    for (const h of downloadHistory) {
      if (!h.fileName || seen.has(h.taskId)) continue
      seen.add(h.taskId)
      out.push({
        taskId: h.taskId,
        fileName: h.fileName,
        courseName: h.courseName,
        statusLabel: '已完成'
      })
    }
    return out
  }, [progress, downloadHistory])

  const journalEntries = useMemo(() => Object.values(journalByDate), [journalByDate])

  const allItems = useMemo(() => {
    const todos = buildMergedTodoItems(scheduleEventsCache, manualTodos, todoCompletedIds)
    return buildGlobalSearchItems({
      activeTab,
      canvasCourses,
      canvasCourseData,
      canvasLectures,
      auditedCourses,
      tasksByCourse,
      cnmoocCourses,
      cnmoocCourseData,
      todos,
      journalEntries,
      scheduleEvents: scheduleEventsCache,
      activeExplorerContext,
      cloudSearchDirectory,
      cloudGlobalSearchItems,
      librarySearchEntries,
      transferItems
    })
  }, [
    activeTab,
    canvasCourses,
    canvasCourseData,
    canvasLectures,
    auditedCourses,
    tasksByCourse,
    cnmoocCourses,
    cnmoocCourseData,
    scheduleEventsCache,
    manualTodos,
    todoCompletedIds,
    journalEntries,
    activeExplorerContext,
    cloudSearchDirectory,
    cloudGlobalSearchItems,
    librarySearchEntries,
    transferItems
  ])

  return useMemo(
    () => filterGlobalSearchItems(allItems, query, category, 40),
    [allItems, query, category]
  )
}

interface SearchResultsPanelProps {
  query: string
  category: GlobalSearchCategory
  onCategoryChange: (cat: GlobalSearchCategory) => void
  filtered: GlobalSearchItem[]
  activeIndex: number
  onActiveIndexChange: (idx: number) => void
  onSelectItem: (item: GlobalSearchItem) => void
  activeRowRef: React.RefObject<HTMLButtonElement | null>
  compact?: boolean
  cloudSearching?: boolean
}

function SearchResultsPanel({
  query,
  category,
  onCategoryChange,
  filtered,
  activeIndex,
  onActiveIndexChange,
  onSelectItem,
  activeRowRef,
  compact = false,
  cloudSearching = false
}: SearchResultsPanelProps) {
  const showGroupedHeaders = category === 'all' && Boolean(query.trim())
  let renderedCurrentHeader = false
  let renderedCloudHeader = false
  let renderedGlobalHeader = false

  return (
    <>
      <div className="flex items-center gap-4 overflow-x-auto border-b border-bd bg-surface-2/40 px-3.5">
        {CATEGORY_TABS.map(tab => {
          const active = category === tab.key
          return (
            <button
              key={tab.key}
              type="button"
              onClick={() => onCategoryChange(tab.key)}
              className={`shrink-0 border-b-2 py-1.5 text-xs transition-colors cursor-pointer ${
                active
                  ? 'border-accent font-semibold text-accent'
                  : 'border-transparent text-text-3 hover:text-text-1'
              }`}
            >
              {tab.label}
            </button>
          )
        })}
      </div>

      <div className={`${compact ? 'max-h-[46vh]' : 'max-h-[50vh]'} overflow-y-auto py-1 px-1.5`}>
        {filtered.length === 0 ? (
          <div className="py-8 text-center text-xs text-text-3">
            未找到匹配结果，可尝试输入课程名、文件名、教室、教师或设置项
          </div>
        ) : (
          filtered.map((item, idx) => {
            const active = idx === activeIndex
            const dotCls = CATEGORY_DOT_CLS[item.category] || 'bg-text-4'
            let groupHeader: string | null = null
            if (showGroupedHeaders) {
              if (item.category === 'current' && !renderedCurrentHeader) {
                renderedCurrentHeader = true
                groupHeader = '当前页结果'
              } else if (item.category === 'cloudpan' && !renderedCloudHeader) {
                renderedCloudHeader = true
                groupHeader = '云盘文件'
              } else if (item.category !== 'current' && item.category !== 'cloudpan' && !renderedGlobalHeader) {
                renderedGlobalHeader = true
                groupHeader = '全站直达'
              }
            }
            return (
              <div key={item.id}>
                {groupHeader && (
                  <div className="px-2.5 pt-1.5 pb-0.5 text-3xs font-semibold text-text-4">
                    {groupHeader}
                  </div>
                )}
                <button
                  ref={active ? activeRowRef : undefined}
                  type="button"
                  onMouseEnter={() => onActiveIndexChange(idx)}
                  onMouseDown={e => e.preventDefault()}
                  onClick={() => onSelectItem(item)}
                  className={`flex w-full items-center justify-between gap-3 rounded-lg px-2.5 py-1.5 text-left transition-colors cursor-pointer ${
                    active ? 'bg-accent/12 text-text-1' : 'hover:bg-surface-2/70 text-text-1'
                  }`}
                >
                  <div className="flex min-w-0 flex-1 items-center gap-2.5">
                    <span className={`h-1.5 w-1.5 shrink-0 rounded-full ${dotCls}`} />
                    <span className={`shrink-0 max-w-[46%] truncate text-xs font-medium ${active ? 'text-accent' : 'text-text-1'}`}>
                      {item.title}
                    </span>
                    {item.subtitle && (
                      <span className="min-w-0 flex-1 truncate text-2xs text-text-3">
                        {item.subtitle}
                      </span>
                    )}
                  </div>
                  <span className={`shrink-0 text-3xs ${active ? 'text-accent font-medium' : 'text-text-4'}`}>
                    {item.badge}
                  </span>
                </button>
              </div>
            )
          })
        )}
      </div>

      <div className="flex items-center justify-between border-t border-bd bg-surface-2/40 px-3.5 py-1.5 text-3xs text-text-4">
        <span>↑↓ 选择 · Enter 直达 · Esc 收起</span>
        <div className="flex items-center gap-2.5">
          {cloudSearching && (category === 'all' || category === 'cloudpan') && (
            <span className="text-accent animate-pulse">正在检索云盘文件…</span>
          )}
          <span>共 {filtered.length} 项</span>
        </div>
      </div>
    </>
  )
}

interface ConnectedSearchPanelProps {
  query: string
  category: GlobalSearchCategory
  onCategoryChange: (cat: GlobalSearchCategory) => void
  activeIndex: number
  onActiveIndexChange: (idx: number) => void
  onSelectItem: (item: GlobalSearchItem) => void
  activeRowRef: React.RefObject<HTMLButtonElement | null>
  resultsRef: React.MutableRefObject<GlobalSearchItem[]>
  compact?: boolean
  cloudGlobalSearchItems?: CloudPanGlobalSearchItem[]
  cloudSearching?: boolean
}

/** 仅在下拉或弹窗打开时挂载，避免关闭态仍订阅 progress 并高频重建全站索引 */
function ConnectedSearchResultsPanel({
  query,
  category,
  onCategoryChange,
  activeIndex,
  onActiveIndexChange,
  onSelectItem,
  activeRowRef,
  resultsRef,
  compact = false,
  cloudGlobalSearchItems = [],
  cloudSearching = false
}: ConnectedSearchPanelProps) {
  const filtered = useUnifiedSearchData(query, category, cloudGlobalSearchItems)
  resultsRef.current = filtered

  return (
    <SearchResultsPanel
      query={query}
      category={category}
      onCategoryChange={onCategoryChange}
      filtered={filtered}
      activeIndex={activeIndex}
      onActiveIndexChange={onActiveIndexChange}
      onSelectItem={onSelectItem}
      activeRowRef={activeRowRef}
      compact={compact}
      cloudSearching={cloudSearching}
    />
  )
}

/** VS Code 式顶栏统一搜索框：直接过滤当前页面，同时在正下方锚定下拉集成当前页与全站结果 */
export function UnifiedSearchBar() {
  const [dropdownOpen, setDropdownOpen] = useState(false)
  const [category, setCategory] = useState<GlobalSearchCategory>('all')
  const [activeIndex, setActiveIndex] = useState(0)

  const containerRef = useRef<HTMLDivElement>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const activeRowRef = useRef<HTMLButtonElement>(null)
  const resultsRef = useRef<GlobalSearchItem[]>([])

  const query = useAppStore(s => s.globalSearchQuery)
  const setQuery = useAppStore(s => s.setGlobalSearchQuery)
  const activeTab = useAppStore(s => s.activeTab)
  const setActiveTab = useAppStore(s => s.setActiveTab)
  const setScheduleViewMode = useAppStore(s => s.setScheduleViewMode)
  const setPendingJumpTarget = useAppStore(s => s.setPendingJumpTarget)
  const cloudUserToken = useAppStore(s => s.cloudUserToken)

  const [cloudGlobalItems, setCloudGlobalItems] = useState<CloudPanGlobalSearchItem[]>([])
  const [cloudSearching, setCloudSearching] = useState(false)

  useEffect(() => {
    const trimmed = query.trim()
    if (!dropdownOpen || !cloudUserToken || trimmed.length < 2 || typeof window === 'undefined' || !window.api?.cloudpan?.searchGlobal) {
      setCloudGlobalItems([])
      setCloudSearching(false)
      return
    }
    let cancelled = false
    setCloudSearching(true)
    const timer = window.setTimeout(() => {
      void window.api.cloudpan
        .searchGlobal(trimmed, 20)
        .then(res => {
          if (cancelled) return
          if (res.ok && res.data?.items) {
            setCloudGlobalItems(res.data.items)
          } else {
            setCloudGlobalItems([])
          }
        })
        .catch(() => {
          if (!cancelled) setCloudGlobalItems([])
        })
        .finally(() => {
          if (!cancelled) setCloudSearching(false)
        })
    }, 300)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [dropdownOpen, query, cloudUserToken])

  const closeDropdown = useCallback(() => {
    setDropdownOpen(false)
    setCategory('all')
    setActiveIndex(0)
    resultsRef.current = []
  }, [])

  useClickOutside(containerRef, closeDropdown, { enabled: dropdownOpen })

  useEffect(() => {
    setActiveIndex(0)
  }, [query, category])

  useEffect(() => {
    if (!dropdownOpen) return
    if (typeof activeRowRef.current?.scrollIntoView === 'function') {
      activeRowRef.current.scrollIntoView({ block: 'nearest' })
    }
  }, [activeIndex, dropdownOpen])

  useEffect(() => {
    const onGlobalKeyDown = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        if (dropdownOpen && document.activeElement === inputRef.current) {
          closeDropdown()
          inputRef.current?.blur()
        } else {
          setDropdownOpen(true)
          inputRef.current?.focus()
          inputRef.current?.select()
        }
        return
      }
      if (e.key === 'Escape' && !dropdownOpen && query.trim()) {
        if (document.querySelector('[role="dialog"]')) return
        const el = document.activeElement as HTMLElement | null
        const isEditing = el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable)
        if (!isEditing || el === inputRef.current) {
          e.preventDefault()
          setQuery('')
        }
      }
    }
    window.addEventListener('keydown', onGlobalKeyDown)
    return () => window.removeEventListener('keydown', onGlobalKeyDown)
  }, [dropdownOpen, query, setQuery, closeDropdown])

  const triggerSelect = useCallback(
    (item?: GlobalSearchItem): void => {
      if (!item) return
      const target = item.target
      const sameTab = target.tab === activeTab

      if (!sameTab) {
        setActiveTab(target.tab)
        if (target.scheduleViewMode) {
          setScheduleViewMode(target.scheduleViewMode)
        }
        setPendingJumpTarget({ ...target, ts: Date.now() })
      } else {
        if (target.scheduleViewMode) {
          setScheduleViewMode(target.scheduleViewMode)
        }
        if (
          target.courseId !== undefined ||
          target.cloudPath !== undefined ||
          target.settingsNav ||
          target.scheduleOverviewTab ||
          target.selectedDate
        ) {
          setPendingJumpTarget({ ...target, ts: Date.now() })
        } else if (target.query !== undefined) {
          setQuery(target.query)
        }
      }

      closeDropdown()
      inputRef.current?.blur()
    },
    [activeTab, setActiveTab, setScheduleViewMode, setPendingJumpTarget, setQuery, closeDropdown]
  )

  return (
    <div ref={containerRef} className="no-drag relative flex-1 min-w-[160px] mx-3">
      <div
        className={`flex h-8 w-full items-center gap-2 rounded-xl border px-3 text-xs transition-all shadow-2xs ${
          dropdownOpen
            ? 'border-accent/60 bg-surface-1 text-text-1 ring-2 ring-accent/15'
            : 'border-bd bg-surface-1/85 text-text-2 hover:bg-surface-1 hover:border-bd-strong'
        }`}
      >
        <svg
          className="h-3.5 w-3.5 shrink-0 text-text-3"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <circle cx="11" cy="11" r="8" />
          <path d="m21 21-4.3-4.3" />
        </svg>
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-label="全局快捷搜索"
          aria-expanded={dropdownOpen}
          data-testid="titlebar-search-trigger"
          value={query}
          placeholder={UNIFIED_SEARCH_PLACEHOLDER}
          onFocus={() => setDropdownOpen(true)}
          onClick={() => setDropdownOpen(true)}
          onChange={e => {
            setQuery(e.target.value)
            if (!dropdownOpen) setDropdownOpen(true)
          }}
          onKeyDown={e => {
            if (e.key === 'Escape') {
              e.preventDefault()
              if (dropdownOpen) {
                closeDropdown()
                inputRef.current?.blur()
              } else if (query) {
                setQuery('')
              }
            } else if (e.key === 'ArrowDown') {
              e.preventDefault()
              if (!dropdownOpen) setDropdownOpen(true)
              const len = resultsRef.current.length
              setActiveIndex(i => (len > 0 ? (i + 1) % len : 0))
            } else if (e.key === 'ArrowUp') {
              e.preventDefault()
              if (!dropdownOpen) setDropdownOpen(true)
              const len = resultsRef.current.length
              setActiveIndex(i => (len > 0 ? (i - 1 + len) % len : 0))
            } else if (e.key === 'Enter') {
              const target = resultsRef.current[activeIndex]
              if (dropdownOpen && target) {
                e.preventDefault()
                triggerSelect(target)
              }
            }
          }}
          className="w-full min-w-0 !border-0 !bg-transparent !px-0 !py-0 !rounded-none !shadow-none text-xs text-text-1 placeholder:text-text-3 focus:!outline-none focus:!shadow-none"
        />
        {query && (
          <button
            type="button"
            aria-label="清空搜索"
            title="清空搜索"
            onMouseDown={e => e.preventDefault()}
            onClick={() => {
              setQuery('')
              inputRef.current?.focus()
            }}
            className="inline-flex h-4 w-4 shrink-0 items-center justify-center rounded-full text-text-3 hover:bg-surface-3 hover:text-text-1 cursor-pointer"
          >
            ✕
          </button>
        )}
      </div>

      {dropdownOpen && (
        <div
          aria-label="全局快捷搜索列表"
          className="absolute left-0 right-0 top-full z-50 mt-1.5 overflow-hidden rounded-xl border border-bd-strong bg-surface-1/98 shadow-2xl backdrop-blur-xl animate-fadeIn"
        >
          <ConnectedSearchResultsPanel
            query={query}
            category={category}
            onCategoryChange={setCategory}
            activeIndex={activeIndex}
            onActiveIndexChange={setActiveIndex}
            onSelectItem={triggerSelect}
            activeRowRef={activeRowRef}
            resultsRef={resultsRef}
            compact
            cloudGlobalSearchItems={cloudGlobalItems}
            cloudSearching={cloudSearching}
          />
        </div>
      )}
    </div>
  )
}

export interface CommandPaletteModalProps {
  open: boolean
  onClose: () => void
  onSelectTarget: (item: GlobalSearchItem) => void
}

/** 兼容旧调用与单元测试的独立搜索浮窗组件 */
export function CommandPaletteModal({ open, onClose, onSelectTarget }: CommandPaletteModalProps) {
  if (!open) return null
  return <CommandPaletteModalBody onClose={onClose} onSelectTarget={onSelectTarget} />
}

function CommandPaletteModalBody({ onClose, onSelectTarget }: Omit<CommandPaletteModalProps, 'open'>) {
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState<GlobalSearchCategory>('all')
  const [activeIndex, setActiveIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const activeRowRef = useRef<HTMLButtonElement>(null)

  const filtered = useUnifiedSearchData(query, category)

  useEffect(() => {
    const timer = setTimeout(() => inputRef.current?.focus(), 20)
    return () => clearTimeout(timer)
  }, [])

  useEffect(() => {
    setActiveIndex(0)
  }, [query, category])

  useEffect(() => {
    if (typeof activeRowRef.current?.scrollIntoView === 'function') {
      activeRowRef.current.scrollIntoView({ block: 'nearest' })
    }
  }, [activeIndex])

  const triggerSelect = (item?: GlobalSearchItem): void => {
    if (!item) return
    onSelectTarget(item)
    onClose()
  }

  return (
    <div
      className="fixed inset-0 z-[70] flex items-start justify-center bg-black/40 backdrop-blur-[2px] pt-[10vh] px-4"
      onClick={onClose}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-label="全局快捷搜索"
        onClick={e => e.stopPropagation()}
        onKeyDown={e => {
          if (e.key === 'Escape') {
            e.preventDefault()
            onClose()
          } else if (e.key === 'ArrowDown') {
            e.preventDefault()
            setActiveIndex(i => (filtered.length > 0 ? (i + 1) % filtered.length : 0))
          } else if (e.key === 'ArrowUp') {
            e.preventDefault()
            setActiveIndex(i => (filtered.length > 0 ? (i - 1 + filtered.length) % filtered.length : 0))
          } else if (e.key === 'Enter') {
            e.preventDefault()
            triggerSelect(filtered[activeIndex])
          }
        }}
        className="w-full max-w-xl overflow-hidden rounded-xl border border-bd-strong bg-surface-1 shadow-2xl"
      >
        <div className="flex items-center gap-2.5 border-b border-bd bg-surface-1 px-3.5 py-2.5">
          <svg
            className="h-4 w-4 shrink-0 text-text-3"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <circle cx="11" cy="11" r="8" />
            <path d="m21 21-4.3-4.3" />
          </svg>
          <input
            ref={inputRef}
            type="text"
            value={query}
            onChange={e => setQuery(e.target.value)}
            placeholder={UNIFIED_SEARCH_PLACEHOLDER}
            className="w-full min-w-0 !border-0 !bg-transparent !px-0 !py-0 !rounded-none !shadow-none text-sm text-text-1 placeholder:text-text-4 focus:!outline-none focus:!shadow-none"
          />
          {query && (
            <button
              type="button"
              onClick={() => {
                setQuery('')
                inputRef.current?.focus()
              }}
              className="shrink-0 rounded px-1.5 py-0.5 text-2xs text-text-3 hover:bg-surface-2 hover:text-text-1 cursor-pointer"
            >
              清除
            </button>
          )}
        </div>

        <SearchResultsPanel
          query={query}
          category={category}
          onCategoryChange={setCategory}
          filtered={filtered}
          activeIndex={activeIndex}
          onActiveIndexChange={setActiveIndex}
          onSelectItem={triggerSelect}
          activeRowRef={activeRowRef}
        />
      </div>
    </div>
  )
}
