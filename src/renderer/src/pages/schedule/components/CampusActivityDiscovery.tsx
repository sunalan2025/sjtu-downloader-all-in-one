import { useCallback, useEffect, useState } from 'react'
import type {
  CampusActivityCategory,
  CampusActivityChannel,
  CampusActivityItem,
  ScheduleEvent
} from '@shared/types'
import { Segmented } from '../../../components/Segmented'
import { Spinner } from '../../../components/Spinner'
import { useAppStore } from '../../../store/app'

type ActivityTabMode = 'mine' | 'discover'

interface CampusActivityDiscoveryProps {
  myActivities: ScheduleEvent[]
}

const CHANNEL_OPTIONS: Array<{ key: CampusActivityChannel; label: string }> = [
  { key: 'academic', label: '交大之声' },
  { key: 'dekt', label: '第二课堂' },
  { key: 'xsjj', label: '学思进阶' }
]

function dispatchAppToast(message: string, type: 'success' | 'info' | 'error' = 'info'): void {
  window.dispatchEvent(new CustomEvent('app:toast', { detail: { message, type } }))
}

export function CampusActivityDiscovery({ myActivities }: CampusActivityDiscoveryProps) {
  const applyPlannerSnapshot = useAppStore(s => s.applyPlannerSnapshot)
  const [subMode, setSubMode] = useState<ActivityTabMode>('discover')
  const [channel, setChannel] = useState<CampusActivityChannel>('academic')
  const [selectedCategoryId, setSelectedCategoryId] = useState<number | undefined>(undefined)
  const [keyword, setKeyword] = useState('')
  const [appliedKeyword, setAppliedKeyword] = useState('')
  const [onlyAvailable, setOnlyAvailable] = useState(false)
  const [page, setPage] = useState(1)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [categories, setCategories] = useState<CampusActivityCategory[]>([])
  const [items, setItems] = useState<CampusActivityItem[]>([])
  const [collectedItems, setCollectedItems] = useState<CampusActivityItem[]>([])
  const [loadingCollected, setLoadingCollected] = useState(false)
  const [total, setTotal] = useState<number>(0)
  const [addingId, setAddingId] = useState<string | null>(null)

  const loadCollected = useCallback(async (forceRefresh = false) => {
    if (!window.api?.schedule?.listCollectedActivities) return
    setLoadingCollected(true)
    try {
      const res = await window.api.schedule.listCollectedActivities({ forceRefresh })
      if (res.ok) setCollectedItems(res.items || [])
    } catch {
      /* ignore */
    } finally {
      setLoadingCollected(false)
    }
  }, [])

  useEffect(() => {
    if (subMode !== 'mine') return
    void loadCollected()
  }, [subMode, loadCollected])

  const loadPublic = useCallback(
    async (opts?: { forceRefresh?: boolean }) => {
      if (!window.api?.schedule?.discoverActivities) return
      setLoading(true)
      setError(null)
      try {
        const res = await window.api.schedule.discoverActivities({
          channel,
          categoryId: selectedCategoryId,
          keyword: appliedKeyword || undefined,
          onlyAvailable,
          page,
          perPage: 12,
          forceRefresh: opts?.forceRefresh
        })
        if (!res.ok) {
          setError(res.error || '加载校园讲座与活动失败')
          setItems([])
          return
        }
        setCategories(res.categories || [])
        setItems(res.items || [])
        setTotal(res.total ?? (res.items || []).length)
      } catch (err) {
        setError(err instanceof Error ? err.message : '加载校园讲座与活动失败')
      } finally {
        setLoading(false)
      }
    },
    [channel, selectedCategoryId, appliedKeyword, onlyAvailable, page]
  )

  useEffect(() => {
    if (subMode !== 'discover') return
    void loadPublic()
  }, [subMode, loadPublic])

  const openDetailUrl = async (url?: string): Promise<void> => {
    if (!url) return
    try {
      const res = await window.api.openExternal(url)
      if (res && !res.ok) {
        dispatchAppToast(res.error || '无法打开活动详情页面', 'error')
      }
    } catch (err) {
      dispatchAppToast(err instanceof Error ? err.message : '无法打开活动详情页面', 'error')
    }
  }

  const handleAddToTodo = async (entry: {
    idKey: string
    title: string
    dueAt?: string
    courseName?: string
  }): Promise<void> => {
    if (!window.api?.planner?.addTodo) return
    setAddingId(entry.idKey)
    try {
      const res = await window.api.planner.addTodo({
        title: entry.title,
        dueAt: entry.dueAt,
        courseName: entry.courseName
      })
      if (!res.ok) {
        dispatchAppToast(res.error || '加入待办失败', 'error')
        return
      }
      if (res.snapshot) applyPlannerSnapshot(res.snapshot)
      dispatchAppToast(`已加入待办：${entry.title}`, 'success')
    } catch (err) {
      dispatchAppToast(err instanceof Error ? err.message : '加入待办失败', 'error')
    } finally {
      setAddingId(null)
    }
  }

  return (
    <div className="space-y-3">
      {/* 顶栏子切换：我的活动 | 校园讲座与活动（固定单行高度，零布局位移） */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-bd pb-2.5">
        <Segmented<ActivityTabMode>
          size="sm"
          value={subMode}
          onChange={setSubMode}
          options={[
            { key: 'mine', label: `我的活动 (${myActivities.length})` },
            { key: 'discover', label: '校园讲座与活动' }
          ]}
        />

        {subMode === 'discover' && (
          <div className="flex flex-wrap items-center gap-2">
            <Segmented<CampusActivityChannel>
              size="sm"
              value={channel}
              onChange={next => {
                setChannel(next)
                setSelectedCategoryId(undefined)
                setPage(1)
              }}
              options={CHANNEL_OPTIONS}
            />
            <label className="inline-flex items-center gap-1.5 text-xs text-text-2 select-none cursor-pointer">
              <input
                type="checkbox"
                checked={onlyAvailable}
                onChange={e => {
                  setOnlyAvailable(e.target.checked)
                  setPage(1)
                }}
                className="rounded border-bd accent-accent"
              />
              <span>仅看可报名</span>
            </label>
            <form
              className="flex items-center gap-1.5"
              onSubmit={e => {
                e.preventDefault()
                setPage(1)
                setAppliedKeyword(keyword.trim())
              }}
            >
              <input
                type="text"
                value={keyword}
                onChange={e => setKeyword(e.target.value)}
                placeholder="搜索讲座主题、主办方…"
                className="h-7 w-44 rounded-lg border border-bd bg-surface-1 px-2.5 text-xs text-text-1 placeholder:text-text-4 focus:border-accent focus:outline-none"
              />
              <button
                type="submit"
                className="h-7 rounded-lg border border-bd bg-surface-2 px-2.5 text-xs font-medium text-text-1 hover:bg-surface-3 cursor-pointer"
              >
                搜索
              </button>
              <button
                type="button"
                disabled={loading}
                onClick={() => void loadPublic({ forceRefresh: true })}
                className="h-7 rounded-lg border border-bd bg-surface-2 px-2.5 text-xs font-medium text-text-2 hover:text-text-1 disabled:opacity-50 cursor-pointer"
              >
                {loading ? '刷新中…' : '刷新'}
              </button>
            </form>
          </div>
        )}
      </div>

      {subMode === 'mine' ? (
        <div className="space-y-4">
          {myActivities.length === 0 && collectedItems.length === 0 && !loadingCollected ? (
            <div className="rounded-2xl border border-dashed border-bd bg-surface-2/40 py-14 text-center text-xs text-text-3">
              当前暂无已同步的个人日历、已报名或收藏活动，可切换至「校园讲座与活动」浏览近期全校公开讲座。
            </div>
          ) : (
            <>
              {myActivities.length > 0 && (
                <div className="space-y-2">
                  <div className="text-xs font-semibold text-text-2">已报名与日历活动 ({myActivities.length})</div>
                  <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2 xl:grid-cols-3">
                    {myActivities.map(ev => (
                      <div
                        key={ev.id}
                        className="flex flex-col justify-between gap-2.5 rounded-xl border border-bd bg-surface-1 p-3.5 shadow-2xs"
                      >
                        <div className="space-y-1.5 min-w-0">
                          <div className="text-xs font-semibold text-text-1 leading-snug break-words">{ev.title}</div>
                          <div className="space-y-0.5 text-2xs text-text-3">
                            <div className="font-mono text-text-2">
                              {ev.startTime}
                              {ev.endTime && ev.endTime !== ev.startTime ? ` ~ ${ev.endTime}` : ''}
                            </div>
                            {ev.location && <div className="truncate">地点：{ev.location}</div>}
                            {ev.description && (
                              <div className="text-text-3 line-clamp-2 whitespace-pre-wrap">{ev.description}</div>
                            )}
                          </div>
                        </div>
                        <div className="flex items-center justify-end gap-2 pt-2 border-t border-bd">
                          {ev.htmlUrl && (
                            <button
                              type="button"
                              onClick={() => void openDetailUrl(ev.htmlUrl)}
                              className="rounded-lg border border-bd bg-surface-2 px-2.5 py-1 text-2xs font-medium text-text-1 hover:bg-surface-3 cursor-pointer"
                            >
                              查看详情
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={addingId === ev.id}
                            onClick={() =>
                              void handleAddToTodo({
                                idKey: ev.id,
                                title: ev.title,
                                dueAt: ev.startTime,
                                courseName: ev.calendarName || '讲座与活动'
                              })
                            }
                            className="rounded-lg bg-accent/10 border border-accent/25 px-2.5 py-1 text-2xs font-semibold text-accent hover:bg-accent hover:text-white transition-colors disabled:opacity-50 cursor-pointer"
                          >
                            {addingId === ev.id ? '添加中…' : '加入待办'}
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {(collectedItems.length > 0 || loadingCollected) && (
                <div className="space-y-2">
                  <div className="flex items-center justify-between text-xs font-semibold text-text-2">
                    <span>收藏的活动 ({collectedItems.length})</span>
                    {loadingCollected && <Spinner size={12} />}
                  </div>
                  <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2 xl:grid-cols-3">
                    {collectedItems.map(item => {
                      const idKey = `col_${item.id}`
                      return (
                        <div
                          key={idKey}
                          className="flex flex-col justify-between gap-2.5 rounded-xl border border-bd bg-surface-1 p-3.5 shadow-2xs"
                        >
                          <div className="space-y-1.5 min-w-0">
                            <div className="text-xs font-semibold text-text-1 leading-snug break-words">{item.title}</div>
                            <div className="space-y-0.5 text-2xs text-text-3">
                              {item.startTime && <div className="font-mono text-text-2">时间：{item.startTime}</div>}
                              {item.sponsor && <div className="truncate">主办：{item.sponsor}</div>}
                              {item.location && <div className="truncate">地点：{item.location}</div>}
                            </div>
                          </div>
                          <div className="flex items-center justify-end gap-2 pt-2 border-t border-bd">
                            <button
                              type="button"
                              onClick={() => void openDetailUrl(item.htmlUrl)}
                              className="rounded-lg border border-bd bg-surface-2 px-2.5 py-1 text-2xs font-medium text-text-1 hover:bg-surface-3 cursor-pointer"
                            >
                              查看详情
                            </button>
                            <button
                              type="button"
                              disabled={addingId === idKey}
                              onClick={() =>
                                void handleAddToTodo({
                                  idKey,
                                  title: item.title,
                                  dueAt: item.startTime || item.signupStartTime,
                                  courseName: item.sponsor || '收藏的活动'
                                })
                              }
                              className="rounded-lg bg-accent/10 border border-accent/25 px-2.5 py-1 text-2xs font-semibold text-accent hover:bg-accent hover:text-white transition-colors disabled:opacity-50 cursor-pointer"
                            >
                              {addingId === idKey ? '添加中…' : '加入待办'}
                            </button>
                          </div>
                        </div>
                      )
                    })}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          {categories.length > 1 && (
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                onClick={() => {
                  setSelectedCategoryId(undefined)
                  setPage(1)
                }}
                className={`rounded-lg px-2.5 py-1 text-2xs font-medium transition-colors cursor-pointer ${
                  selectedCategoryId === undefined
                    ? 'bg-accent text-white'
                    : 'border border-bd bg-surface-2 text-text-2 hover:text-text-1'
                }`}
              >
                全部分类
              </button>
              {categories.slice(0, 12).map(cat => (
                <button
                  key={cat.id}
                  type="button"
                  onClick={() => {
                    setSelectedCategoryId(cat.id)
                    setPage(1)
                  }}
                  className={`rounded-lg px-2.5 py-1 text-2xs font-medium transition-colors cursor-pointer ${
                    selectedCategoryId === cat.id
                      ? 'bg-accent text-white'
                      : 'border border-bd bg-surface-2 text-text-2 hover:text-text-1'
                  }`}
                >
                  {cat.name}
                </button>
              ))}
            </div>
          )}

          {loading && items.length === 0 ? (
            <div className="flex items-center justify-center gap-2 py-16 text-xs text-text-3">
              <Spinner size={18} />
              <span>正在加载近期校园讲座与活动…</span>
            </div>
          ) : error ? (
            <div className="rounded-xl border border-warning-ring bg-warning-bg px-4 py-3 text-xs text-warning">
              {error}
            </div>
          ) : items.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-bd bg-surface-2/40 py-14 text-center text-xs text-text-3">
              当前筛选条件下暂无匹配的校园讲座或活动。
            </div>
          ) : (
            <>
              <div className="grid grid-cols-1 gap-2.5 md:grid-cols-2 xl:grid-cols-3">
                {items.map(item => {
                  const idKey = `pub_${item.id}`
                  return (
                    <div
                      key={idKey}
                      className="flex flex-col justify-between gap-2.5 rounded-xl border border-bd bg-surface-1 p-3.5 shadow-2xs hover:border-accent/40 transition-colors"
                    >
                      <div className="space-y-1.5 min-w-0">
                        <div className="flex items-start justify-between gap-2">
                          <div className="text-xs font-semibold text-text-1 leading-snug break-words">
                            {item.title}
                          </div>
                          {item.admissionMode && (
                            <span className="shrink-0 rounded-md border border-bd bg-surface-2 px-1.5 py-0.5 text-3xs text-text-2">
                              {item.admissionMode}
                            </span>
                          )}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 text-3xs text-text-3">
                          {item.categoryName && (
                            <span className="rounded bg-accent/10 px-1.5 py-0.5 text-accent font-medium">
                              {item.categoryName}
                            </span>
                          )}
                          {item.remainingQuota != null && (
                            <span className="rounded bg-surface-2 px-1.5 py-0.5 border border-bd tabular-nums">
                              余票 {item.remainingQuota}
                              {item.quota ? `/${item.quota}` : ''}
                            </span>
                          )}
                          {item.statusText && <span>{item.statusText}</span>}
                        </div>
                        <div className="space-y-0.5 text-2xs text-text-3">
                          {item.startTime && (
                            <div className="font-mono text-text-2">
                              时间：{item.startTime}
                              {item.endTime && item.endTime !== item.startTime ? ` ~ ${item.endTime}` : ''}
                            </div>
                          )}
                          {item.location && <div className="truncate">地点：{item.location}</div>}
                          {item.sponsor && <div className="truncate">主办：{item.sponsor}</div>}
                          {item.presenter && <div className="truncate">主讲：{item.presenter}</div>}
                        </div>
                      </div>
                      <div className="flex items-center justify-end gap-2 pt-2 border-t border-bd">
                        <button
                          type="button"
                          onClick={() => void openDetailUrl(item.htmlUrl)}
                          className="rounded-lg border border-bd bg-surface-2 px-2.5 py-1 text-2xs font-medium text-text-1 hover:bg-surface-3 cursor-pointer"
                        >
                          查看详情
                        </button>
                        <button
                          type="button"
                          disabled={addingId === idKey}
                          onClick={() =>
                            void handleAddToTodo({
                              idKey,
                              title: item.title,
                              dueAt: item.startTime || item.signupEndTime,
                              courseName: item.sponsor || item.categoryName || '校园讲座与活动'
                            })
                          }
                          className="rounded-lg bg-accent/10 border border-accent/25 px-2.5 py-1 text-2xs font-semibold text-accent hover:bg-accent hover:text-white transition-colors disabled:opacity-50 cursor-pointer"
                        >
                          {addingId === idKey ? '添加中…' : '加入待办'}
                        </button>
                      </div>
                    </div>
                  )
                })}
              </div>

              <div className="flex items-center justify-between pt-1 text-2xs text-text-3">
                <span>
                  第 {page} 页{total > 0 ? ` · 共约 ${total} 项` : ''}
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={page <= 1 || loading}
                    onClick={() => setPage(p => Math.max(1, p - 1))}
                    className="rounded-lg border border-bd bg-surface-2 px-2.5 py-1 text-text-2 hover:text-text-1 disabled:opacity-40 cursor-pointer"
                  >
                    上一页
                  </button>
                  <button
                    type="button"
                    disabled={loading || items.length < 12}
                    onClick={() => setPage(p => p + 1)}
                    className="rounded-lg border border-bd bg-surface-2 px-2.5 py-1 text-text-2 hover:text-text-1 disabled:opacity-40 cursor-pointer"
                  >
                    下一页
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  )
}
