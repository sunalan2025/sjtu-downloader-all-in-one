import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react'
import type { CloudConflict, CloudEntry, CloudOperationKind } from '@shared/cloud-drive'
import { formatBytes, isAuthSessionError, sanitizeLocalDestRootPreference } from '@shared/utils'
import { useAppStore } from '../../store/app'
import { Button, EmptyState, Page, Toolbar } from '../../components/ui'
import { NetdiskViewModeSwitch, TriCheckbox, triStateFromCount } from '../../components/DownloadUI'
import { Toast } from '../../components/Toast'
import { FloatingDock } from '../../components/FloatingDock'
import { IconArrowLeft, IconArrowRight, IconArrowUp, IconFolderPlus } from '../../components/Icons'
import { useToast } from '../../hooks/useToast'
import { useClickOutside } from '../../hooks/useClickOutside'
import { useRelogin } from '../../hooks/useSharedBrowserHooks'
import { prefetchCloudConnection } from '../../services/prefetch'
import { ColumnView, FileList, type FileSelection, type SelectFiles, type CloudContextMenu } from './FileViews'
import { ContextMenu, type MenuAction, type MenuPoint } from '../file-manager/ContextMenu'
import { copyFileText, matchesFile, type FileInfo, type FileKind } from '../file-manager/files'
import { PropertiesDialog } from '../file-manager/PropertiesDialog'
import { fileKindOptions } from '../file-manager/DirectoryFilter'
import { useNavigationHistory } from '../file-manager/useNavigationHistory'
import { DestinationDialog } from './DestinationDialog'
import { PreviewDialog } from './PreviewDialog'
import { NameDialog, DeleteDialog, type NameTarget } from './MutationDialogs'
import {
  getCompletedMoveEntries,
  isPathAffectedByRemoval,
  reconcileClipboardAfterRemoval,
  reconcileClipboardAfterRename,
  reconcilePathAfterRemoval,
  reconcilePathAfterRename
} from './path-reconcile'
import { OperationResults } from './OperationResults'
import { TrashView } from './TrashView'
import { DirectoryCacheContext, useDirectory } from './useDirectory'
import { createDirectoryCache } from './directory-cache'
import { useOperations } from './useOperations'
import { sortItems, type SortKey } from './directory'

type Clipboard = { kind: CloudOperationKind; entries: CloudEntry[] }

const sortOptions: Array<{ value: SortKey; label: string }> = [
  { value: 'name', label: '按名称' },
  { value: 'modified', label: '按修改时间' },
  { value: 'size', label: '按大小' }
]

export function CloudDrive() {
  const [cache] = useState(createDirectoryCache)
  return <DirectoryCacheContext.Provider value={cache}><CloudDriveContent /></DirectoryCacheContext.Provider>
}

function CloudDriveContent() {
  const localDestRoot = useAppStore(state => state.localDestRoot)
  const space = useAppStore(state => state.cloudSpaceInfo)
  const activeTab = useAppStore(state => state.activeTab)
  const globalSearchQuery = useAppStore(state => state.globalSearchQuery)
  const setGlobalSearchQuery = useAppStore(state => state.setGlobalSearchQuery)
  const pendingJumpTarget = useAppStore(state => state.pendingJumpTarget)
  const setPendingJumpTarget = useAppStore(state => state.setPendingJumpTarget)
  const setCloudSearchDirectory = useAppStore(state => state.setCloudSearchDirectory)
  const [path, setPath] = useState<string[]>([])
  const [revision, setRevision] = useState(0)
  const [mode, setMode] = useState<'list' | 'grid' | 'column'>(() => {
    try {
      const saved = localStorage.getItem('cloud-drive-view')
      return saved === 'grid' || saved === 'column' ? saved : 'list'
    } catch {
      return 'list'
    }
  })
  const [sort, setSort] = useState<SortKey>('name')
  const [descending, setDescending] = useState(false)
  const query = activeTab === 'cloudpan' ? globalSearchQuery : ''
  const [kind, setKind] = useState<FileKind>('all')
  const [properties, setProperties] = useState<FileInfo[] | null>(null)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [selectionContext, setSelectionContext] = useState<{ path: string[]; items: import('@shared/types').CloudPanItem[] } | null>(null)
  const [clipboard, setClipboard] = useState<Clipboard | null>(null)
  const [destination, setDestination] = useState<Clipboard | null>(null)
  const [destinationPath, setDestinationPath] = useState<string[] | null>(null)
  const [menu, setMenu] = useState<{ point: MenuPoint; parent: string[]; files: FileSelection[]; sourceItems: import('@shared/types').CloudPanItem[] } | null>(null)
  const [nameTarget, setNameTarget] = useState<NameTarget | null>(null)
  const [deleteEntries, setDeleteEntries] = useState<CloudEntry[] | null>(null)
  const [preview, setPreview] = useState<FileSelection | null>(null)
  const [working, setWorking] = useState(false)
  const [inTrash, setInTrash] = useState(false)
  const [moreMenuOpen, setMoreMenuOpen] = useState(false)
  const moreMenuRef = useRef<HTMLDivElement>(null)
  const [uploadMenuOpen, setUploadMenuOpen] = useState(false)
  const uploadMenuRef = useRef<HTMLDivElement>(null)
  const [toolbarMoreOpen, setToolbarMoreOpen] = useState(false)
  const toolbarMoreRef = useRef<HTMLDivElement>(null)
  useClickOutside(uploadMenuRef, () => setUploadMenuOpen(false), { enabled: uploadMenuOpen })
  useClickOutside(toolbarMoreRef, () => setToolbarMoreOpen(false), { enabled: toolbarMoreOpen })
  useClickOutside(moreMenuRef, () => setMoreMenuOpen(false), { enabled: moreMenuOpen })
  const { toast, showToast, hideToast } = useToast(4000)
  const lock = useRef(false)
  const directory = useDirectory(path, revision)
  useEffect(() => {
    const dirStr = path.length > 0 ? `/${path.join('/')}` : '/'
    setCloudSearchDirectory({
      path: dirStr,
      items: directory.items.map(it => ({
        name: it.name,
        path: [...path, it.name].join('/'),
        type: it.type,
        size: it.size
      }))
    })
  }, [path, directory.items, setCloudSearchDirectory])
  useEffect(() => {
    return () => {
      setCloudSearchDirectory({ path: '/', items: [] })
    }
  }, [setCloudSearchDirectory])
  const refresh = useCallback(() => {
    setRevision(value => value + 1)
    setSelected(new Set())
    setSelectionContext(null)
  }, [])
  const handleRelogin = useRelogin()
  const handleReconnectCloud = useCallback(async () => {
    await prefetchCloudConnection()
    refresh()
  }, [refresh])
  const operations = useOperations(refresh)
  const items = useMemo(() => sortItems(directory.items.filter(item => matchesFile({ name: item.name, directory: item.type === 'dir' }, query, kind)), '', sort, descending), [directory.items, sort, descending, query, kind])
  const pathKey = JSON.stringify(path)
  const selectionPath = selectionContext?.path ?? path
  const selectionPathKey = JSON.stringify(selectionPath)
  const selectionItems = selectionContext?.items ?? items
  const selection = selectionItems.filter(item => selected.has(item.name))
  const entries: CloudEntry[] = selection.map(item => ({ path: [...selectionPath, item.name], type: item.type }))
  const blocked = working || operations.busy
  useEffect(() => {
    if (entries.length === 0) setMoreMenuOpen(false)
  }, [entries.length])
  useEffect(() => {
    let cancelled = false
    if (!useAppStore.getState().cloudUserToken) {
      useAppStore.getState().setCloudSpaceInfo(null)
      return
    }
    void window.api.cloudpan
      .spaceInfo()
      .then(res => {
        if (cancelled) return
        if (res.ok && res.info) useAppStore.getState().setCloudSpaceInfo(res.info)
        else useAppStore.getState().setCloudSpaceInfo(null)
      })
      .catch(() => {
        if (!cancelled) useAppStore.getState().setCloudSpaceInfo(null)
      })
    return () => {
      cancelled = true
    }
  }, [revision])
  const navigate = (next: string[]) => {
    setMenu(null)
    if (!useAppStore.getState().pendingJumpTarget) {
      setGlobalSearchQuery('')
    }
    setKind('all')
    setPath(next)
    setSelected(new Set())
    setSelectionContext(null)
    setPreview(null)
  }
  useEffect(() => {
    if (pendingJumpTarget?.tab !== 'cloudpan') return
    if (pendingJumpTarget.cloudPath !== undefined) {
      const nextParts = pendingJumpTarget.cloudPath.split('/').filter(Boolean)
      setInTrash(false)
      setMenu(null)
      setKind('all')
      setSelected(new Set())
      setSelectionContext(null)
      setPreview(null)
      setPath(nextParts)
      setGlobalSearchQuery(pendingJumpTarget.query || '')
      setPendingJumpTarget(null)
    } else if (pendingJumpTarget.query !== undefined) {
      setInTrash(false)
      setGlobalSearchQuery(pendingJumpTarget.query)
      setPendingJumpTarget(null)
    }
  }, [pendingJumpTarget, setGlobalSearchQuery, setPendingJumpTarget])
  const history = useNavigationHistory(path, navigate)
  const filterChanged = () => { setSelected(new Set()); setSelectionContext(null); setMenu(null) }
  const fileInfo = (files: FileSelection[]): FileInfo[] => files.map(file => ({ name: file.item.name, path: `交大云盘:/${[...file.parent, file.item.name].join('/')}`, directory: file.item.type === 'dir', size: file.item.size, modified: file.item.modificationTime }))
  const open = (file: FileSelection) => (file.item.type === 'dir' ? navigate([...file.parent, file.item.name]) : setPreview(file))
  const selectAt: SelectFiles = (parent, sourceItems, next) => {
    setSelectionContext({ path: parent, items: sourceItems })
    setSelected(next)
  }
  const currentSelection = selectionPathKey === pathKey ? selected : new Set<string>()
  const selectionTotal = selectionItems.length
  const allSelected = selectionTotal > 0 && selectionItems.every(item => selected.has(item.name))
  const toggleAll = () => selectAt(selectionPath, selectionItems, allSelected ? new Set() : new Set(selectionItems.map(item => item.name)))
  const copy = (kind: CloudOperationKind) => {
    if (entries.length) {
      setClipboard({ kind, entries })
      showToast(`已${kind === 'copy' ? '复制' : '剪切'} ${entries.length} 个项目，进入目标文件夹后粘贴`, 'info')
    }
  }
  async function run(action: () => Promise<void>) {
    if (lock.current || operations.busy) return
    lock.current = true
    setWorking(true)
    hideToast()
    try {
      await action()
    } catch (err) {
      showToast(err instanceof Error ? err.message : '操作失败', 'error', 5000)
    } finally {
      lock.current = false
      setWorking(false)
    }
  }
  const download = (targets: CloudEntry[], customDir?: string) =>
    void run(async () => {
      const hasCustomDir = Boolean(customDir)
      const preferredRoot = hasCustomDir ? customDir : sanitizeLocalDestRootPreference(localDestRoot) || undefined
      const res = await window.api.cloudpan.downloadEntries(targets, preferredRoot, !hasCustomDir)
      if (!res.ok) throw new Error([`已加入 ${res.count ?? 0} 个下载任务`, res.error, ...(res.errors || [])].filter(Boolean).join('；'))
      const dirHint = res.targetDir ? `，将保存至「${res.targetDir}」` : ''
      showToast(`已将 ${res.count ?? 0} 个文件加入传输队列${dirHint}`, 'success', 5000)
    })
  const downloadToCustomDir = (targets: CloudEntry[]) => {
    if (!targets.length || blocked) return
    void window.api
      .selectFolder()
      .then(chosen => {
        if (chosen) download(targets, chosen)
      })
      .catch(err => {
        showToast(err instanceof Error ? err.message : '选择目录失败', 'error', 5000)
      })
  }
  const upload = (folder: boolean, target = path) =>
    void run(async () => {
      const res = await window.api.cloudpan.uploadFiles(target, folder)
      if (!res.ok) throw new Error(res.error || '上传失败')
      if (!res.count) return
      showToast(`已提交 ${res.count} 个文件上传，同名文件将保留原件`, 'success', 4500)
      refresh()
    })
  const rename = () => {
    if (selection.length === 1)
      setNameTarget({ path: [...selectionPath, selection[0].name], name: selection[0].name, type: selection[0].type, create: false })
  }
  const web = (remote: string[]) =>
    void run(async () => {
      const res = await window.api.cloudpan.openInBrowser(remote)
      if (!res.ok) throw new Error(res.error || '无法打开网页端')
    })
  const confirmOperation = async (target: string[], conflict: CloudConflict) => {
    if (!destination) return
    const outcome = await operations.submit({ ...destination, destination: target, conflict })
    if (outcome.ok) {
      if (destination.kind === 'move') {
        const completedMoves = getCompletedMoveEntries(destination.entries, outcome.results)
        if (completedMoves.length > 0) {
          setClipboard(prev => reconcileClipboardAfterRemoval(prev, completedMoves))
          history.prune(entry => !isPathAffectedByRemoval(entry, completedMoves))
          const nextPath = reconcilePathAfterRemoval(path, completedMoves)
          if (nextPath.length !== path.length) setPath(nextPath)
          if (preview && isPathAffectedByRemoval([...preview.parent, preview.item.name], completedMoves)) {
            setPreview(null)
          }
        }
      }
      setDestination(null)
      setDestinationPath(null)
    }
  }
  const onKey = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!blocked) history.onKeyDown(event)
    if (event.defaultPrevented) return
    // Checkboxes keep focus after selecting a file; file shortcuts must still work there.
    // Preserve native editing shortcuts only in text fields and modal dialogs.
    if (
      (event.target as HTMLElement).closest(
        'input:not([type="checkbox"]):not([type="radio"]),textarea,select,dialog,[contenteditable]:not([contenteditable="false"])'
      ) ||
      blocked
    )
      return
    const modifier = event.ctrlKey || event.metaKey
    const key = event.key.toLowerCase()
    if (modifier && ['a', 'c', 'x', 'v'].includes(key)) {
      event.preventDefault()
      if (key === 'a') selectAt(path, items, new Set(items.map(item => item.name)))
      if (key === 'c') copy('copy')
      if (key === 'x') copy('move')
      if (key === 'v' && clipboard) setDestination(clipboard)
    } else if (key === 'escape') {
      if (moreMenuOpen || uploadMenuOpen || toolbarMoreOpen) {
        event.preventDefault()
        setMoreMenuOpen(false)
        setUploadMenuOpen(false)
        setToolbarMoreOpen(false)
      } else if (entries.length) {
        event.preventDefault()
        setSelected(new Set())
        setSelectionContext(null)
      }
    } else if (key === 'f2' && entries.length === 1) {
      event.preventDefault()
      rename()
    } else if (key === 'delete' && entries.length) {
      event.preventDefault()
      setDeleteEntries(entries)
    }
  }
  const used = Number(space?.size) || 0
  const capacity = Number(space?.capacity) || 0
  const available = Math.max(0, capacity - used)
  const usedPercent = capacity > 0 ? Math.min(100, Math.round((used / capacity) * 100)) : 0
  const quotaBarTone = usedPercent >= 90 ? 'bg-danger' : usedPercent >= 80 ? 'bg-warning' : 'bg-accent'
  const activeKindLabel = kind !== 'all' ? fileKindOptions.find(opt => opt.value === kind)?.label : undefined
  const contextMenu: CloudContextMenu = (parent, sourceItems, request) => {
    if (blocked) return
    setMenu({ point: { x: request.x, y: request.y }, parent, sourceItems,
      files: sourceItems.filter(item => request.selectedIds.includes(item.name)).map(item => ({ parent, item })) })
  }
  const menuActions: MenuAction[] = []
  if (menu) {
    const targets: CloudEntry[] = menu.files.map(file => ({ path: [...file.parent, file.item.name], type: file.item.type }))
    const single = menu.files.length === 1 ? menu.files[0] : undefined
    const chooseDestination = (value: Clipboard) => { setDestinationPath(menu.parent); setDestination(value) }
    if (single) menuActions.push({ id: 'open', label: single.item.type === 'dir' ? '打开文件夹' : '预览 / 详情', shortcut: 'Enter', run: () => open(single) })
    if (targets.length) {
      menuActions.push(
        { id: 'download', label: `下载${targets.length > 1 ? ` ${targets.length} 项` : ''}`, run: () => download(targets) },
        { id: 'download-to', label: '下载到指定位置…', run: () => downloadToCustomDir(targets) },
        { id: 'copy', label: '复制', shortcut: 'Ctrl/Cmd+C', divider: true, run: () => { setClipboard({ kind: 'copy', entries: targets }); showToast(`已复制 ${targets.length} 项`, 'info') } },
        { id: 'cut', label: '剪切', shortcut: 'Ctrl/Cmd+X', run: () => { setClipboard({ kind: 'move', entries: targets }); showToast(`已剪切 ${targets.length} 项`, 'info') } },
        { id: 'copy-to', label: '复制到…', run: () => chooseDestination({ kind: 'copy', entries: targets }) },
        { id: 'move-to', label: '移动到…', run: () => chooseDestination({ kind: 'move', entries: targets }) }
      )
      if (single) menuActions.push({ id: 'rename', label: '重命名', shortcut: 'F2', run: () => setNameTarget({ path: targets[0].path, name: single.item.name, type: single.item.type, create: false }) })
      menuActions.push({ id: 'delete', label: `删除${targets.length > 1 ? ` ${targets.length} 项` : ''}…`, shortcut: 'Delete', danger: true, divider: true, run: () => setDeleteEntries(targets) })
      menuActions.push(
        { id: 'copy-name', label: '复制名称', divider: true, run: () => void run(async () => { await copyFileText(menu.files.map(file => file.item.name).join('\n')); showToast('已复制名称', 'success') }) },
        { id: 'copy-path', label: '复制目录路径', run: () => void run(async () => { await copyFileText(fileInfo(menu.files).map(file => file.path).join('\n')); showToast('已复制云盘路径', 'success') }) },
        { id: 'properties', label: '属性', run: () => setProperties(fileInfo(menu.files)) }
      )
    } else {
      menuActions.push(
        { id: 'new-folder', label: '新建文件夹…', run: () => setNameTarget({ path: menu.parent, name: '', type: 'dir', create: true }) },
        { id: 'upload', label: '上传文件…', run: () => upload(false, menu.parent) },
        { id: 'upload-folder', label: '上传文件夹…', run: () => upload(true, menu.parent) },
        { id: 'paste', label: '粘贴到此文件夹…', shortcut: 'Ctrl/Cmd+V', disabled: !clipboard, divider: true, run: () => { if (clipboard) chooseDestination(clipboard) } },
        { id: 'select-all', label: '全选', shortcut: 'Ctrl/Cmd+A', disabled: !menu.sourceItems.length, run: () => selectAt(menu.parent, menu.sourceItems, new Set(menu.sourceItems.map(item => item.name))) },
        { id: 'refresh', label: '刷新', divider: true, run: refresh }
      )
    }
  }

  if (inTrash) {
    return (
      <TrashView
        onBack={() => {
          setInTrash(false)
          refresh()
        }}
        onChanged={(message, type = 'success') => {
          showToast(message, type)
        }}
      />
    )
  }

  return (
    <Page tabIndex={0} onKeyDown={onKey}>
      <Toolbar data-testid="cloud-finder-toolbar" className="flex-nowrap justify-between gap-2 px-4 py-2">
        {/* 左侧：macOS Finder 风格导航按钮 + 路径面包屑 */}
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <div className="inline-flex shrink-0 items-center gap-0.5 rounded-lg border border-bd bg-surface-2 p-0.5 shadow-2xs">
            <button
              type="button"
              disabled={!history.canBack}
              onClick={history.back}
              title="后退 (Alt+←)"
              aria-label="后退"
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-text-1 transition-colors hover:bg-surface-1 active:scale-95 disabled:text-text-3/65 disabled:pointer-events-none cursor-pointer"
            >
              <IconArrowLeft size={15} />
            </button>
            <button
              type="button"
              disabled={!history.canForward}
              onClick={history.forward}
              title="前进 (Alt+→)"
              aria-label="前进"
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-text-1 transition-colors hover:bg-surface-1 active:scale-95 disabled:text-text-3/65 disabled:pointer-events-none cursor-pointer"
            >
              <IconArrowRight size={15} />
            </button>
            <span className="mx-0.5 h-3.5 w-px bg-bd" aria-hidden="true" />
            <button
              type="button"
              disabled={path.length === 0}
              onClick={() => navigate(path.slice(0, -1))}
              title="返回上一级"
              aria-label="返回上一级"
              className="inline-flex h-7 w-7 items-center justify-center rounded-md text-text-1 transition-colors hover:bg-surface-1 active:scale-95 disabled:text-text-3/65 disabled:pointer-events-none cursor-pointer"
            >
              <IconArrowUp size={15} />
            </button>
          </div>

          <nav aria-label="云盘路径" className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto text-xs select-none">
            <button
              type="button"
              className={`shrink-0 rounded-md px-2 py-1 transition-colors hover:bg-surface-2 cursor-pointer ${
                path.length === 0 ? 'font-semibold text-text-1' : 'text-text-2'
              }`}
              onClick={() => navigate([])}
            >
              个人根目录
            </button>
            {path.map((part, index) => {
              const isLast = index === path.length - 1
              return (
                <span key={index} className="flex min-w-0 shrink-0 items-center gap-0.5">
                  <span className="text-text-4">›</span>
                  <button
                    type="button"
                    className={`max-w-40 truncate rounded-md px-2 py-1 transition-colors hover:bg-surface-2 cursor-pointer ${
                      isLast ? 'font-semibold text-text-1' : 'text-text-2'
                    }`}
                    title={part}
                    onClick={() => navigate(path.slice(0, index + 1))}
                  >
                    {part}
                  </button>
                </span>
              )
            })}
          </nav>
        </div>

        {/* 右侧：核心操作（新建 / 上传 ▾ / 粘贴）+ 视图切换 + 紧凑搜索 + ⋯ 更多 */}
        <div className="flex shrink-0 items-center gap-1.5">
          {clipboard && !entries.length && (
            <Button
              variant="primary"
              disabled={blocked}
              onClick={() => setDestination(clipboard)}
              title="粘贴到当前文件夹 (Ctrl/Cmd+V)"
              className="!h-8 !px-2.5 !text-xs shadow-glow-sm"
            >
              粘贴 ({clipboard.entries.length})
            </Button>
          )}

          <button
            type="button"
            disabled={blocked}
            onClick={() => setNameTarget({ path, name: '', type: 'dir', create: true })}
            title="新建文件夹"
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-bd bg-surface-2 px-2.5 text-xs font-medium text-text-2 transition-colors hover:border-bd-strong hover:bg-surface-1 hover:text-text-1 disabled:opacity-45 cursor-pointer select-none whitespace-nowrap"
          >
            <IconFolderPlus size={14} />
            <span>新建文件夹</span>
          </button>

          <div ref={uploadMenuRef} className="relative">
            <button
              type="button"
              disabled={blocked}
              onClick={() => {
                setToolbarMoreOpen(false)
                setUploadMenuOpen(v => !v)
              }}
              aria-haspopup="menu"
              aria-expanded={uploadMenuOpen}
              className="inline-flex h-8 items-center gap-1 rounded-lg bg-accent px-2.5 text-xs font-semibold text-white shadow-2xs transition-all hover:bg-accent-light active:scale-[0.98] disabled:opacity-45 cursor-pointer select-none whitespace-nowrap"
            >
              <span>上传</span>
              <span className="text-2xs opacity-85">▾</span>
            </button>
            {uploadMenuOpen && (
              <div
                role="menu"
                className="absolute right-0 top-full z-50 mt-1.5 min-w-[132px] rounded-xl border border-bd bg-surface-1/98 p-1 shadow-xl backdrop-blur-xl animate-fadeIn"
              >
                <button
                  type="button"
                  role="menuitem"
                  disabled={blocked}
                  onClick={() => {
                    setUploadMenuOpen(false)
                    upload(false)
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-text-1 transition-colors hover:bg-surface-2 cursor-pointer"
                >
                  上传文件
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled={blocked}
                  onClick={() => {
                    setUploadMenuOpen(false)
                    upload(true)
                  }}
                  className="flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-xs text-text-1 transition-colors hover:bg-surface-2 cursor-pointer"
                >
                  上传文件夹
                </button>
              </div>
            )}
          </div>

          <NetdiskViewModeSwitch
            mode={mode}
            onChange={next => {
              setMode(next)
              try {
                localStorage.setItem('cloud-drive-view', next)
              } catch {
                /* Optional preference. */
              }
            }}
          />

          <div ref={toolbarMoreRef} className="relative">
            <button
              type="button"
              onClick={() => {
                setUploadMenuOpen(false)
                setToolbarMoreOpen(v => !v)
              }}
              aria-label="更多操作"
              aria-haspopup="menu"
              aria-expanded={toolbarMoreOpen}
              title="排序、筛选与更多操作"
              className={`relative inline-flex h-8 w-8 items-center justify-center rounded-lg border text-sm font-semibold transition-colors cursor-pointer select-none ${
                toolbarMoreOpen
                  ? 'border-accent/40 bg-accent/10 text-accent'
                  : 'border-bd bg-surface-2 text-text-2 hover:border-bd-strong hover:bg-surface-1 hover:text-text-1'
              }`}
            >
              ⋯
              {kind !== 'all' && (
                <span className="absolute right-1 top-1 h-1.5 w-1.5 rounded-full bg-accent" aria-hidden="true" />
              )}
            </button>
            {toolbarMoreOpen && (
              <div
                role="menu"
                className="absolute right-0 top-full z-50 mt-1.5 w-56 rounded-xl border border-bd bg-surface-1/98 p-1.5 shadow-xl backdrop-blur-xl animate-fadeIn text-xs"
              >
                <div className="px-2 py-1 text-2xs font-medium text-text-4">排序方式</div>
                {sortOptions.map(opt => (
                  <button
                    key={opt.value}
                    type="button"
                    role="menuitemradio"
                    aria-checked={sort === opt.value}
                    onClick={() => setSort(opt.value)}
                    className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-text-1 transition-colors hover:bg-surface-2 cursor-pointer"
                  >
                    <span>{opt.label}</span>
                    {sort === opt.value && <span className="text-accent font-semibold">✓</span>}
                  </button>
                ))}
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => setDescending(v => !v)}
                  className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-text-2 transition-colors hover:bg-surface-2 hover:text-text-1 cursor-pointer"
                >
                  <span>排序方向</span>
                  <span className="font-medium text-text-1">{descending ? '降序 ↓' : '升序 ↑'}</span>
                </button>

                <div className="my-1 border-t border-bd" />
                <div className="flex items-center justify-between px-2 py-1 text-2xs font-medium text-text-4">
                  <span>文件类型</span>
                  {kind !== 'all' && (
                    <button
                      type="button"
                      onClick={() => {
                        filterChanged()
                        setKind('all')
                      }}
                      className="text-accent hover:underline cursor-pointer"
                    >
                      重置
                    </button>
                  )}
                </div>
                <div className="grid grid-cols-2 gap-1 px-1 pb-1">
                  {fileKindOptions.map(opt => (
                    <button
                      key={opt.value}
                      type="button"
                      role="menuitemradio"
                      aria-checked={kind === opt.value}
                      onClick={() => {
                        filterChanged()
                        setKind(opt.value)
                      }}
                      className={`rounded-md px-2 py-1 text-left transition-colors cursor-pointer ${
                        kind === opt.value
                          ? 'bg-accent/12 font-semibold text-accent'
                          : 'text-text-2 hover:bg-surface-2 hover:text-text-1'
                      }`}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>

                <div className="my-1 border-t border-bd" />
                <button
                  type="button"
                  role="menuitem"
                  disabled={blocked}
                  onClick={() => {
                    setToolbarMoreOpen(false)
                    refresh()
                  }}
                  className="flex w-full items-center rounded-lg px-2.5 py-1.5 text-left text-text-1 transition-colors hover:bg-surface-2 disabled:opacity-45 cursor-pointer"
                >
                  刷新
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled={blocked}
                  onClick={() => {
                    setToolbarMoreOpen(false)
                    setInTrash(true)
                  }}
                  className="flex w-full items-center rounded-lg px-2.5 py-1.5 text-left text-text-1 transition-colors hover:bg-surface-2 disabled:opacity-45 cursor-pointer"
                >
                  回收站
                </button>
                <button
                  type="button"
                  role="menuitem"
                  disabled={blocked}
                  onClick={() => {
                    setToolbarMoreOpen(false)
                    web(path)
                  }}
                  className="flex w-full items-center rounded-lg px-2.5 py-1.5 text-left text-text-1 transition-colors hover:bg-surface-2 disabled:opacity-45 cursor-pointer"
                >
                  在网页端打开
                </button>
              </div>
            )}
          </div>
        </div>
      </Toolbar>
      <OperationResults results={operations.results} onClear={operations.clear} raised={entries.length > 0} />
      {mode === 'column' ? (
        <ColumnView path={path} revision={revision} items={items} selected={selected} selectionPath={selectionPath}
          onSelectionChange={selectAt} onOpen={open} onRetry={refresh} onNavigate={navigate} disabled={blocked} onContextMenu={contextMenu} />
      ) : directory.loading ? (
        <EmptyState title="正在读取文件夹…" />
      ) : directory.error ? (
        isAuthSessionError(directory.error) ? (
          <EmptyState title="未连接交大云盘">
            <p className="mb-3 break-all text-text-2">jAccount 登录已过期或尚未连接云盘，请重新登录</p>
            <div className="flex flex-wrap items-center justify-center gap-2.5">
              <Button variant="primary" onClick={() => void handleReconnectCloud()}>重新连接</Button>
              <Button onClick={handleRelogin}>重新登录</Button>
            </div>
          </EmptyState>
        ) : (
          <EmptyState title="读取失败">
            <p className="mb-3 break-all text-danger">{directory.error}</p>
            <Button onClick={refresh}>重新加载</Button>
          </EmptyState>
        )
      ) : (
        <FileList items={items} path={path} selected={currentSelection} onSelectionChange={selectAt} onOpen={open} grid={mode === 'grid'} disabled={blocked} onContextMenu={contextMenu} />
      )}
      <footer
        data-testid="cloud-status-footer"
        className="flex shrink-0 items-center justify-between gap-3 border-t border-bd bg-surface-1 px-4 py-2 text-xs text-text-3 select-none"
      >
        <div className="flex min-w-0 items-center gap-2.5 truncate">
          <span className="shrink-0 tabular-nums text-text-2">
            {items.length === directory.items.length
              ? `${directory.items.length} 项`
              : `${items.length} / ${directory.items.length} 项`}
          </span>
          {activeKindLabel && (
            <button
              type="button"
              onClick={() => {
                filterChanged()
                setKind('all')
              }}
              className="inline-flex shrink-0 items-center gap-1 rounded-full bg-accent/10 px-2 py-0.5 text-2xs font-medium text-accent hover:bg-accent/20 transition-colors cursor-pointer"
              title="点击清除类型筛选"
            >
              <span>筛选：{activeKindLabel}</span>
              <span>×</span>
            </button>
          )}
          <span className="hidden truncate text-text-4 lg:inline">
            {blocked ? '正在处理，请稍候…' : 'Ctrl/Cmd+C、X、V、A · F2 重命名 · Delete 删除'}
          </span>
        </div>

        {capacity > 0 && (
          <div
            data-testid="cloud-storage-quota"
            className="flex shrink-0 items-center gap-2.5"
            title={`已用 ${formatBytes(used)}（${usedPercent}%）· 可用 ${formatBytes(available)} / 共 ${formatBytes(capacity)}`}
          >
            <div
              role="progressbar"
              aria-label="交大云盘空间使用进度"
              aria-valuenow={usedPercent}
              aria-valuemin={0}
              aria-valuemax={100}
              className="h-1.5 w-24 overflow-hidden rounded-full bg-surface-3"
            >
              <div
                className={`h-full rounded-full transition-all duration-300 ${quotaBarTone}`}
                style={{ width: `${usedPercent}%` }}
              />
            </div>
            <span className="tabular-nums text-text-2">
              可用 {formatBytes(available)} / 共 {formatBytes(capacity)}
            </span>
          </div>
        )}
      </footer>
      <FloatingDock
        open={entries.length > 0}
        contain={false}
        role="toolbar"
        ariaLabel="已选文件批量操作"
        testId="cloud-selection-bar"
        surfaceClassName="relative bg-surface-1/95 backdrop-blur-xl border border-bd shadow-2xl shadow-black/20 dark:shadow-[0_20px_50px_rgba(0,0,0,0.5)] rounded-2xl px-3 py-1.5 flex flex-nowrap items-center gap-1.5 select-none whitespace-nowrap"
      >
        <label className="flex shrink-0 items-center gap-1.5 text-xs font-semibold text-accent cursor-pointer pr-2 border-r border-bd whitespace-nowrap select-none">
          <input
            type="checkbox"
            className="sr-only"
            checked={allSelected}
            disabled={!selectionTotal}
            onChange={toggleAll}
          />
          <TriCheckbox state={selectionTotal > 0 ? triStateFromCount(entries.length, selectionTotal) : 'none'} />
          <span>已选 {entries.length} 项</span>
        </label>
        <Button variant="primary" className="shrink-0 whitespace-nowrap" disabled={blocked || !entries.length} onClick={() => download(entries)}>
          下载
        </Button>
        <Button className="shrink-0 whitespace-nowrap" disabled={blocked || !entries.length} onClick={() => downloadToCustomDir(entries)}>
          下载到指定位置…
        </Button>
        <Button className="shrink-0 whitespace-nowrap" disabled={blocked || !entries.length} onClick={() => setDestination({ kind: 'copy', entries })}>
          复制到…
        </Button>
        <Button className="shrink-0 whitespace-nowrap" disabled={blocked || !entries.length} onClick={() => setDestination({ kind: 'move', entries })}>
          移动到…
        </Button>
        <Button
          className="shrink-0 whitespace-nowrap"
          disabled={blocked || entries.length !== 1}
          onClick={rename}
          title={entries.length > 1 ? '仅支持单个文件重命名' : '重命名文件 (F2)'}
        >
          重命名
        </Button>
        <Button variant="danger" className="shrink-0 whitespace-nowrap" disabled={blocked || !entries.length} onClick={() => setDeleteEntries(entries)} title="删除已选文件 (Delete)">
          删除
        </Button>
        <div ref={moreMenuRef} className="relative shrink-0">
          <Button
            className="shrink-0 whitespace-nowrap"
            disabled={blocked || !entries.length}
            aria-expanded={moreMenuOpen}
            aria-haspopup="menu"
            data-testid="cloud-more-actions"
            onClick={() => setMoreMenuOpen(v => !v)}
            title="更多操作（复制、剪切、粘贴、属性）"
          >
            更多 ⋯
          </Button>
          {moreMenuOpen && (
            <div
              role="menu"
              aria-label="更多文件操作"
              className="absolute bottom-full right-0 mb-2 min-w-[152px] rounded-xl border border-bd-strong bg-surface-1 p-1 shadow-2xl z-50 animate-fadeIn"
            >
              <button
                type="button"
                role="menuitem"
                disabled={blocked || !entries.length}
                onClick={() => {
                  setMoreMenuOpen(false)
                  copy('copy')
                }}
                className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs text-text-1 hover:bg-surface-2 disabled:opacity-40 cursor-pointer"
              >
                <span>复制</span>
                <span className="text-2xs text-text-4">Ctrl+C</span>
              </button>
              <button
                type="button"
                role="menuitem"
                disabled={blocked || !entries.length}
                onClick={() => {
                  setMoreMenuOpen(false)
                  copy('move')
                }}
                className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs text-text-1 hover:bg-surface-2 disabled:opacity-40 cursor-pointer"
              >
                <span>剪切</span>
                <span className="text-2xs text-text-4">Ctrl+X</span>
              </button>
              {clipboard && (
                <button
                  type="button"
                  role="menuitem"
                  disabled={blocked}
                  onClick={() => {
                    setMoreMenuOpen(false)
                    setDestination(clipboard)
                  }}
                  className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs text-text-1 hover:bg-surface-2 disabled:opacity-40 cursor-pointer"
                >
                  <span>粘贴 ({clipboard.entries.length})</span>
                  <span className="text-2xs text-text-4">Ctrl+V</span>
                </button>
              )}
              <div className="my-1 border-t border-bd" />
              <button
                type="button"
                role="menuitem"
                disabled={!entries.length}
                onClick={() => {
                  setMoreMenuOpen(false)
                  setProperties(fileInfo(selection.map(item => ({ item, parent: selectionPath }))))
                }}
                className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left text-xs text-text-1 hover:bg-surface-2 disabled:opacity-40 cursor-pointer"
              >
                <span>属性</span>
              </button>
            </div>
          )}
        </div>
        <Button
          onClick={() => {
            setMoreMenuOpen(false)
            setSelected(new Set())
            setSelectionContext(null)
          }}
          title="取消选择 (Esc)"
          aria-label="取消选择"
          className="shrink-0 text-text-3 hover:text-text-1"
        >
          ✕
        </Button>
      </FloatingDock>
      <FloatingDock
        open={Boolean(operations.error)}
        bottomClass="bottom-20"
        zIndexClass="z-[65]"
        role="alert"
        ariaLive="assertive"
        surfaceClassName="flex max-w-[min(90vw,36rem)] items-center gap-3 rounded-xl border border-rose-500/40 bg-surface-1/95 px-4 py-2.5 text-xs text-danger shadow-xl backdrop-blur-md"
      >
        <p className="min-w-0 flex-1 break-words">{operations.error}</p>
        <Button onClick={operations.resume}>重新查询</Button>
      </FloatingDock>
      <Toast toast={toast} position={entries.length > 0 ? 'bottom-raised' : 'bottom-center'} onClose={hideToast} />
      {destination && (
        <DestinationDialog
          kind={destination.kind}
          entries={destination.entries}
          initialPath={destinationPath ?? path}
          busy={operations.busy}
          error={operations.error}
          onClose={() => { setDestination(null); setDestinationPath(null) }}
          onConfirm={(target, conflict) => {
            void confirmOperation(target, conflict)
          }}
        />
      )}
      {nameTarget && (
        <NameDialog
          target={nameTarget}
          onClose={() => setNameTarget(null)}
          onDone={newName => {
            if (!nameTarget.create && newName) {
              setClipboard(prev => reconcileClipboardAfterRename(prev, nameTarget.path, newName))
              history.rewrite(entry => reconcilePathAfterRename(entry, nameTarget.path, newName))
              const nextPath = reconcilePathAfterRename(path, nameTarget.path, newName)
              if (JSON.stringify(nextPath) !== pathKey) {
                setPath(nextPath)
              }
              if (preview) {
                const full = [...preview.parent, preview.item.name]
                const renamed = reconcilePathAfterRename(full, nameTarget.path, newName)
                if (renamed !== full) {
                  setPreview({
                    item: { ...preview.item, name: renamed[renamed.length - 1] },
                    parent: renamed.slice(0, -1)
                  })
                }
              }
            }
            refresh()
          }}
        />
      )}
      {menu && <ContextMenu point={menu.point} actions={menuActions} onClose={() => setMenu(null)} />}
      {properties && <PropertiesDialog files={properties} onClose={() => setProperties(null)} />}
      {deleteEntries && (
        <DeleteDialog
          entries={deleteEntries}
          onClose={() => setDeleteEntries(null)}
          onDone={(text, error, deletedEntries) => {
            if (deletedEntries.length > 0) {
              setClipboard(prev => reconcileClipboardAfterRemoval(prev, deletedEntries))
              history.prune(entry => !isPathAffectedByRemoval(entry, deletedEntries))
              const nextPath = reconcilePathAfterRemoval(path, deletedEntries)
              if (nextPath.length !== path.length) {
                setPath(nextPath)
              }
              if (preview && isPathAffectedByRemoval([...preview.parent, preview.item.name], deletedEntries)) {
                setPreview(null)
              }
            }
            refresh()
            showToast(text, error ? 'error' : 'success', error ? 5000 : 4000)
          }}
        />
      )}
      {preview && (
        <PreviewDialog
          key={JSON.stringify([...preview.parent, preview.item.name])}
          file={preview}
          onClose={() => setPreview(null)}
          onDownload={() => {
            download([{ path: [...preview.parent, preview.item.name], type: 'file' }])
            setPreview(null)
          }}
          onWeb={() => {
            web([...preview.parent, preview.item.name])
            setPreview(null)
          }}
        />
      )}
    </Page>
  )
}
