import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import type { CloudTrashItem } from '@shared/cloud-drive'
import { formatBytes, formatDate } from '@shared/utils'
import { Button, Dialog, EmptyState, Page, Toolbar } from '../../components/ui'
import { NetdiskViewModeSwitch } from '../../components/DownloadUI'
import { Toast } from '../../components/Toast'
import { FloatingDock } from '../../components/FloatingDock'
import { IconArrowLeft } from '../../components/Icons'
import { useToast } from '../../hooks/useToast'
import { SelectionSurface } from '../file-manager/SelectionSurface'
import { FileIcon } from './FileViews'

type ConfirmAction =
  | { type: 'purge-all' }
  | { type: 'purge-selected'; items: CloudTrashItem[] }
  | { type: 'restore-single'; item: CloudTrashItem }

export function TrashView({
  onBack,
  onChanged
}: {
  onBack: () => void
  onChanged?: (message: string) => void
}) {
  const [page, setPage] = useState(1)
  const [revision, setRevision] = useState(0)
  const [items, setItems] = useState<CloudTrashItem[]>([])
  const [total, setTotal] = useState(0)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [mode, setMode] = useState<'list' | 'grid'>(() => {
    try {
      const saved = localStorage.getItem('cloud-trash-view')
      return saved === 'grid' ? 'grid' : 'list'
    } catch {
      return 'list'
    }
  })

  const handleModeChange = (next: 'grid' | 'list' | 'column') => {
    if (next === 'list' || next === 'grid') {
      setMode(next)
      try {
        localStorage.setItem('cloud-trash-view', next)
      } catch {
        /* Optional preference */
      }
    }
  }
  const [confirmAction, setConfirmAction] = useState<ConfirmAction | null>(null)
  const { toast, showToast, hideToast } = useToast(4000)
  const lock = useRef(false)

  // 读取回收站列表
  useEffect(() => {
    let cancelled = false
    setLoading(true)
    hideToast()
    setSelected(new Set())
    void window.api.cloudpan
      .listTrash(page)
      .then(res => {
        if (cancelled) return
        if (!res.ok || !res.data) throw new Error(res.error || '回收站不可用')
        if (!res.data.contents.length && page > 1) {
          setPage(p => p - 1)
          return
        }
        setItems(res.data.contents)
        setTotal(res.data.totalNum)
      })
      .catch(err => {
        if (!cancelled) showToast(err instanceof Error ? err.message : '读取失败', 'error', 5000)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [page, revision, hideToast, showToast])

  // 回收站列表项
  const filteredItems = items

  // 全选状态与切换
  const allSelected = !!filteredItems.length && filteredItems.every(item => selected.has(item.id))
  const toggleAll = () => {
    if (allSelected) {
      setSelected(new Set())
    } else {
      setSelected(new Set(filteredItems.map(item => item.id)))
    }
  }

  // 批量还原
  const handleBatchRestore = async () => {
    const targets = filteredItems.filter(it => selected.has(it.id))
    if (!targets.length || lock.current) return
    lock.current = true
    setBusy(true)
    hideToast()
    try {
      const results = await Promise.allSettled(targets.map(it => window.api.cloudpan.restoreTrash(it.id)))
      const succeeded = results.filter(r => r.status === 'fulfilled' && r.value.ok).length
      const failed = targets.length - succeeded
      const msg = `已恢复 ${succeeded} 个项目${failed > 0 ? `（${failed} 项失败）` : ''}`
      showToast(msg, failed > 0 && succeeded === 0 ? 'error' : 'success')
      onChanged?.(msg)
      setSelected(new Set())
      setRevision(r => r + 1)
    } catch (err) {
      showToast(err instanceof Error ? err.message : '还原操作失败', 'error', 5000)
    } finally {
      lock.current = false
      setBusy(false)
    }
  }

  // 批量永久删除
  const handleBatchPurge = async (targets: CloudTrashItem[]) => {
    if (!targets.length || lock.current) return
    lock.current = true
    setBusy(true)
    hideToast()
    setConfirmAction(null)
    try {
      const results = await Promise.allSettled(targets.map(it => window.api.cloudpan.purgeTrash(it.id)))
      const succeeded = results.filter(r => r.status === 'fulfilled' && r.value.ok).length
      const failed = targets.length - succeeded
      const msg = `已永久删除 ${succeeded} 个项目${failed > 0 ? `（${failed} 项失败）` : ''}`
      showToast(msg, failed > 0 && succeeded === 0 ? 'error' : 'success')
      onChanged?.(msg)
      setSelected(new Set())
      setRevision(r => r + 1)
    } catch (err) {
      showToast(err instanceof Error ? err.message : '彻底删除失败', 'error', 5000)
    } finally {
      lock.current = false
      setBusy(false)
    }
  }

  // 清空回收站（全量翻页抓取后彻底清理所有页面）
  const handleEmptyTrash = async () => {
    if (!items.length || lock.current) return
    lock.current = true
    setBusy(true)
    hideToast()
    setConfirmAction(null)
    try {
      const seenIds = new Set<string>()
      const allIds: string[] = []
      let curPage = 1
      while (true) {
        const pageRes = await window.api.cloudpan.listTrash(curPage)
        if (!pageRes.ok || !pageRes.data) {
          throw new Error(pageRes.error || '获取回收站列表失败')
        }
        const batch = pageRes.data.contents || []
        for (const it of batch) {
          if (it.id && !seenIds.has(it.id)) {
            seenIds.add(it.id)
            allIds.push(it.id)
          }
        }
        const totalItems = pageRes.data.totalNum || allIds.length
        if (batch.length === 0 || allIds.length >= totalItems || curPage >= 200) break
        curPage += 1
      }

      let succeeded = 0
      const CHUNK = 10
      for (let i = 0; i < allIds.length; i += CHUNK) {
        const slice = allIds.slice(i, i + CHUNK)
        const results = await Promise.allSettled(slice.map(id => window.api.cloudpan.purgeTrash(id)))
        succeeded += results.filter(r => r.status === 'fulfilled' && r.value.ok).length
      }

      const msg = succeeded < allIds.length
        ? `已清空 ${succeeded}/${allIds.length} 项（部分项目清空失败）`
        : `已清空回收站共 ${succeeded} 项`
      showToast(msg, succeeded === allIds.length ? 'success' : 'error', succeeded === allIds.length ? 4000 : 5000)
      onChanged?.(msg)
      setSelected(new Set())
      setPage(1)
      setRevision(r => r + 1)
    } catch (err) {
      showToast(err instanceof Error ? err.message : '清空回收站失败', 'error', 5000)
    } finally {
      lock.current = false
      setBusy(false)
    }
  }

  // 单个还原
  const handleSingleRestore = async (item: CloudTrashItem) => {
    if (lock.current) return
    lock.current = true
    setBusy(true)
    hideToast()
    setConfirmAction(null)
    try {
      const res = await window.api.cloudpan.restoreTrash(item.id)
      if (!res.ok) throw new Error(res.error || '还原失败')
      const msg = `已恢复「${item.name}」`
      showToast(msg, 'success')
      onChanged?.(msg)
      setRevision(r => r + 1)
    } catch (err) {
      showToast(err instanceof Error ? err.message : '还原失败', 'error', 5000)
    } finally {
      lock.current = false
      setBusy(false)
    }
  }

  // 键盘快捷键监听
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if ((event.target as HTMLElement).closest('input,textarea,dialog')) return
    const modifier = event.ctrlKey || event.metaKey
    const key = event.key.toLowerCase()

    if (modifier && key === 'a') {
      event.preventDefault()
      setSelected(new Set(filteredItems.map(it => it.id)))
    } else if (key === 'escape') {
      if (selected.size > 0) {
        event.preventDefault()
        setSelected(new Set())
      } else {
        event.preventDefault()
        onBack()
      }
    } else if (key === 'delete' && selected.size > 0) {
      event.preventDefault()
      const targets = filteredItems.filter(it => selected.has(it.id))
      setConfirmAction({ type: 'purge-selected', items: targets })
    }
  }

  // 双击项目快捷还原
  const handleItemOpen = (id: string) => {
    const target = items.find(it => it.id === id)
    if (target && target.canRestore) {
      setConfirmAction({ type: 'restore-single', item: target })
    }
  }

  const totalPages = Math.max(1, Math.ceil(total / 100))

  return (
    <Page tabIndex={0} onKeyDown={onKeyDown}>
      {/* 单行 Finder 导航与操作工具栏 */}
      <Toolbar className="flex-nowrap justify-between gap-2 px-4 py-2">
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <Button disabled={busy} onClick={onBack} title="返回我的文件列表" className="!h-8 !px-2.5 !text-xs inline-flex items-center gap-1.5">
            <IconArrowLeft size={14} />
            <span>返回我的文件</span>
          </Button>
          <span className="text-text-4 text-xs">›</span>
          <span className="text-xs font-semibold text-text-1">回收站</span>
          <span className="hidden text-2xs text-text-3 md:inline">· 原路径不存在时将恢复至根目录</span>
        </div>

        <div className="ml-3 flex shrink-0 items-center gap-2">
          <Button
            variant="danger"
            disabled={busy || loading || !items.length}
            onClick={() => setConfirmAction({ type: 'purge-all' })}
            title="彻底清空回收站中所有文件"
            className="!h-8 !px-2.5 !text-xs"
          >
            清空回收站
          </Button>
          <NetdiskViewModeSwitch
            mode={mode}
            modes={['grid', 'list']}
            onChange={handleModeChange}
          />
        </div>
      </Toolbar>

      {/* 通用文件管理器画布：SelectionSurface 承载拖拽框选与多选 */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {mode === 'list' && (
          <div className="flex shrink-0 items-center border-b border-bd bg-surface-2/60 px-4 py-2 text-2xs font-semibold text-text-3">
            <div className="w-8 shrink-0" />
            <div className="min-w-0 flex-1">名称</div>
            <div className="hidden w-48 shrink-0 md:block xl:w-64">原位置</div>
            <div className="hidden w-36 shrink-0 sm:block">删除时间</div>
            <div className="w-20 shrink-0 text-right">大小</div>
            <div className="w-24 shrink-0 text-center">操作</div>
          </div>
        )}

        <SelectionSurface
          label="回收站文件列表"
          items={filteredItems.map(item => ({ id: item.id, selected: selected.has(item.id), directory: item.type === 'dir' }))}
          onSelectionChange={next => setSelected(next)}
          onOpen={handleItemOpen}
          className={`min-h-0 flex-1 overflow-auto ${mode === 'grid' ? 'ui-content pb-24' : 'pb-24'}`}
        >
          {loading ? (
            <EmptyState title="正在读取回收站…">正在拉取已删除文件列表，请稍候。</EmptyState>
          ) : !filteredItems.length ? (
            <EmptyState title="回收站为空">
              没有被删除的文件或文件夹。
            </EmptyState>
          ) : mode === 'grid' ? (
            <div className="drive-grid">
              {filteredItems.map(item => (
                <div
                  key={item.id}
                  data-selection-id={item.id}
                  tabIndex={-1}
                  role="option"
                  aria-selected={selected.has(item.id)}
                  title={`原位置：/${item.originalPath.join('/')}\n双击可快速还原`}
                  className={`drive-card cursor-default outline-none transition-colors focus-visible:ring-2 focus-visible:ring-accent ${
                    selected.has(item.id)
                      ? 'bg-accent/10 ring-1 ring-inset ring-accent/30'
                      : 'hover:bg-surface-2'
                  }`}
                >
                  <input
                    type="checkbox"
                    className="absolute left-2.5 top-2.5 h-4 w-4 shrink-0 rounded accent-accent cursor-pointer"
                    aria-label={`选择 ${item.name}`}
                    checked={selected.has(item.id)}
                    onClick={e => e.stopPropagation()}
                    onDoubleClick={e => e.stopPropagation()}
                    onChange={() => {
                      const next = new Set(selected)
                      if (next.has(item.id)) next.delete(item.id)
                      else next.add(item.id)
                      setSelected(next)
                    }}
                  />
                  <FileIcon item={item} size={44} />
                  <span className="w-full truncate text-center text-xs font-medium text-text-1">
                    {item.name}
                  </span>
                  <span className="w-full truncate text-center text-2xs text-text-3">
                    /{item.originalPath.join('/')}
                  </span>
                  <span className="text-2xs text-text-3 font-mono">
                    {formatDate(item.removalTime)}
                  </span>
                </div>
              ))}
            </div>
          ) : (
            <div>
              {filteredItems.map(item => (
                <div
                  key={item.id}
                  data-selection-id={item.id}
                  tabIndex={-1}
                  role="option"
                  aria-selected={selected.has(item.id)}
                  title={`双击可快速还原「${item.name}」`}
                  className={`drive-row cursor-default outline-none transition-colors focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent ${
                    selected.has(item.id)
                      ? 'bg-accent/10 ring-1 ring-inset ring-accent/30'
                      : 'hover:bg-surface-2'
                  }`}
                >
                  <input
                    type="checkbox"
                    className="h-4 w-4 shrink-0 rounded accent-accent cursor-pointer"
                    aria-label={`选择 ${item.name}`}
                    checked={selected.has(item.id)}
                    onClick={e => e.stopPropagation()}
                    onDoubleClick={e => e.stopPropagation()}
                    onChange={() => {
                      const next = new Set(selected)
                      if (next.has(item.id)) next.delete(item.id)
                      else next.add(item.id)
                      setSelected(next)
                    }}
                  />
                  <FileIcon item={item} size={24} />
                  <span className="min-w-0 flex-1 truncate text-xs font-medium text-text-1">
                    {item.name}
                  </span>
                  <span className="hidden w-48 shrink-0 truncate text-2xs text-text-3 md:block xl:w-64" title={`/${item.originalPath.join('/')}`}>
                    /{item.originalPath.join('/')}
                  </span>
                  <span className="hidden w-36 shrink-0 font-mono text-2xs text-text-3 sm:block">
                    {formatDate(item.removalTime)}
                  </span>
                  <span className="w-20 shrink-0 text-right font-mono text-2xs text-text-3">
                    {item.type === 'dir' ? '--' : formatBytes(item.size)}
                  </span>
                  <div className="flex w-24 shrink-0 items-center justify-center gap-1">
                    <button
                      type="button"
                      disabled={busy || !item.canRestore}
                      onClick={e => {
                        e.stopPropagation()
                        void handleSingleRestore(item)
                      }}
                      className="rounded px-1.5 py-0.5 text-2xs font-medium text-accent hover:bg-accent/10 transition-colors disabled:opacity-40"
                      title="还原到原位置"
                    >
                      还原
                    </button>
                    <button
                      type="button"
                      disabled={busy || !item.canDelete}
                      onClick={e => {
                        e.stopPropagation()
                        setConfirmAction({ type: 'purge-selected', items: [item] })
                      }}
                      className="rounded px-1.5 py-0.5 text-2xs font-medium text-danger hover:bg-danger-bg transition-colors disabled:opacity-40"
                      title="彻底删除"
                    >
                      删除
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </SelectionSurface>

        {/* 底栏分页控制 */}
        <div className="flex shrink-0 items-center justify-center gap-3 border-t border-bd bg-surface-1 p-3">
          <Button disabled={busy || loading || page <= 1} onClick={() => setPage(p => p - 1)}>
            上一页
          </Button>
          <span className="font-mono text-xs text-text-3">
            第 {page} 页 · 共 {totalPages} 页{total > 0 ? ` (共 ${total} 项)` : ''}
          </span>
          <Button disabled={busy || loading || page >= totalPages} onClick={() => setPage(p => p + 1)}>
            下一页
          </Button>
        </div>
      </div>

      {/* 二次安全确认对话框 */}
      {confirmAction?.type === 'purge-all' && (
        <Dialog
          title="清空回收站"
          onClose={() => setConfirmAction(null)}
          busy={busy}
          actions={
            <>
              <Button disabled={busy} onClick={() => setConfirmAction(null)}>
                取消
              </Button>
              <Button variant="danger" disabled={busy} onClick={() => void handleEmptyTrash()}>
                彻底清空
              </Button>
            </>
          }
        >
          <div className="space-y-2">
            <p className="text-sm text-text-1">
              确定要彻底清空回收站全部 {total > 0 ? total : items.length} 项文件吗？清空后无法恢复。
            </p>
            <p className="text-xs text-danger">
              ⚠️ 此操作不可撤销，回收站中的所有文件与文件夹将被永久彻底删除！
            </p>
          </div>
        </Dialog>
      )}

      {confirmAction?.type === 'purge-selected' && (
        <Dialog
          title="永久删除文件"
          onClose={() => setConfirmAction(null)}
          busy={busy}
          actions={
            <>
              <Button disabled={busy} onClick={() => setConfirmAction(null)}>
                取消
              </Button>
              <Button
                variant="danger"
                disabled={busy}
                onClick={() => void handleBatchPurge(confirmAction.items)}
              >
                彻底删除
              </Button>
            </>
          }
        >
          <div className="space-y-2">
            <p className="text-sm text-text-1">
              确定要彻底删除已选的 {confirmAction.items.length} 个项目吗？
            </p>
            <p className="text-xs text-danger">
              ⚠️ 选中的项目及其子内容将被永久删除，无法再次还原！
            </p>
          </div>
        </Dialog>
      )}

      {confirmAction?.type === 'restore-single' && (
        <Dialog
          title="还原文件"
          onClose={() => setConfirmAction(null)}
          busy={busy}
          actions={
            <>
              <Button disabled={busy} onClick={() => setConfirmAction(null)}>
                取消
              </Button>
              <Button
                variant="primary"
                disabled={busy}
                onClick={() => void handleSingleRestore(confirmAction.item)}
              >
                立即还原
              </Button>
            </>
          }
        >
          <div className="space-y-2 text-xs text-text-2">
            <p className="text-sm font-medium text-text-1">
              是否将「{confirmAction.item.name}」还原至原位置？
            </p>
            <p className="font-mono text-text-3">
              原路径：/{confirmAction.item.originalPath.join('/')}
            </p>
            <p className="text-2xs text-text-3">
              若原文件夹已不存在将恢复至个人根目录；若目标位置存在同名文件将自动重命名保留。
            </p>
          </div>
        </Dialog>
      )}
      <FloatingDock
        open={selected.size > 0}
        role="toolbar"
        ariaLabel="回收站已选项目批量操作"
        testId="trash-selection-bar"
        surfaceClassName="bg-surface-1/95 backdrop-blur-xl border border-bd shadow-2xl shadow-black/20 dark:shadow-[0_20px_50px_rgba(0,0,0,0.5)] rounded-2xl px-3 py-1.5 flex flex-nowrap items-center gap-1.5 select-none whitespace-nowrap"
      >
        <label className="flex shrink-0 items-center gap-1.5 text-xs font-semibold text-accent cursor-pointer pr-2 border-r border-bd whitespace-nowrap">
          <input
            type="checkbox"
            className="h-4 w-4 rounded accent-accent cursor-pointer"
            checked={allSelected}
            disabled={!filteredItems.length}
            onChange={toggleAll}
          />
          <span>已选 {selected.size} 项</span>
        </label>
        <Button
          variant="primary"
          className="shrink-0 whitespace-nowrap"
          disabled={busy}
          onClick={() => void handleBatchRestore()}
          title="将所选文件还原至原路径"
        >
          还原已选 ({selected.size})
        </Button>
        <Button
          variant="danger"
          className="shrink-0 whitespace-nowrap"
          disabled={busy}
          onClick={() => {
            const targets = filteredItems.filter(it => selected.has(it.id))
            setConfirmAction({ type: 'purge-selected', items: targets })
          }}
          title="彻底删除所选文件，无法恢复"
        >
          永久删除 ({selected.size})
        </Button>
        <Button
          onClick={() => setSelected(new Set())}
          title="取消选择 (Esc)"
          aria-label="取消选择"
          className="shrink-0 text-text-3 hover:text-text-1"
        >
          ✕
        </Button>
      </FloatingDock>
      <Toast toast={toast} position={selected.size > 0 ? 'bottom-raised' : 'bottom-center'} onClose={hideToast} />
    </Page>
  )
}
