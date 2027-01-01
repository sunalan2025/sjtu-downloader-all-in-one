import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { BackupCourse, BackupResource, BackupResult, BackupSnapshot, BackupSource, CourseSubscription, DownloadOptions } from '@shared/backup'
import { useAppStore } from '../store/app'
import { DropdownSelect, TriCheckbox, type DropdownOption } from '../components/DownloadUI'
import { pendingSubscriptionResources } from '@shared/backup'
import { formatDate, sanitizeLocalDestRootPreference } from '@shared/utils'
import { Button, Dialog } from '../components/ui'
import { IconLibrary } from '../components/Icons'
import { useToast } from '../hooks/useToast'
import { Toast } from '../components/Toast'

const sourceOptions: DropdownOption<BackupSource>[] = [
  { value: 'canvas', label: 'Canvas' },
  { value: 'cnmooc', label: 'CNMOOC' },
  { value: 'audited', label: '旁听' }
]

const perspectiveOptions: DropdownOption<'teacher' | 'ppt' | 'all'>[] = [
  { value: 'teacher', label: '教师视角' },
  { value: 'ppt', label: 'PPT 视角' },
  { value: 'all', label: '两个视角' }
]

const sources: Record<BackupSource, string> = { canvas: 'Canvas', cnmooc: 'CNMOOC', audited: '旁听' }
const empty: BackupSnapshot = { resources: [], recoverableTasks: [], subscriptions: [], busySubscriptionIds: [] }
const button = 'ui-button ui-button-secondary'

function currentOptions(): DownloadOptions {
  const s = useAppStore.getState()
  return {
    mode: s.downloadMode,
    localDestRoot: sanitizeLocalDestRootPreference(s.localDestRoot),
    cloudDestRoot: s.cloudDestRoot,
    namingTemplate: s.namingTemplate,
    conflictStrategy: 'skip',
    privateWorker: s.privateWorkerConfig
  }
}
function destination(options: DownloadOptions): string {
  const remote = options.privateWorker?.enabled
    ? options.privateWorker.storageMode === 'server_local'
      ? '远端服务器'
      : '云盘（通过中转）'
    : '交大云盘'
  return options.mode === 'both' ? `本机 + ${remote}` : options.mode === 'cloud' ? remote : '本机'
}
function destinationPaths(options: DownloadOptions): string {
  const paths: string[] = []
  if (options.mode !== 'cloud') paths.push(sanitizeLocalDestRootPreference(options.localDestRoot) || '系统默认下载目录')
  if (options.mode !== 'local')
    paths.push(
      options.privateWorker?.enabled && options.privateWorker.storageMode === 'server_local'
        ? `${options.privateWorker.endpointUrl} → ${options.privateWorker.serverDownloadDir || '~/downloads'}`
        : `云盘 /${options.cloudDestRoot || ''}`
    )
  return paths.join(' · ')
}
function time(value?: number): string {
  return value ? formatDate(value) : '尚未检查'
}

export function ResourceLibrary() {
  const activeTab = useAppStore(s => s.activeTab)
  const globalSearchQuery = useAppStore(s => s.globalSearchQuery)
  const setLibrarySearchEntries = useAppStore(s => s.setLibrarySearchEntries)
  const searchQuery = activeTab === 'library' ? globalSearchQuery : ''
  const [data, setData] = useState<BackupSnapshot>(empty)
  const { toast, showToast, hideToast } = useToast(4000)
  const [working, setWorking] = useState(false)
  const [showForm, setShowForm] = useState(false)
  const [editingId, setEditingId] = useState<string>()
  const editingSubRef = useRef<CourseSubscription | null>(null)
  const [formEnabled, setFormEnabled] = useState(true)
  const [source, setSource] = useState<BackupSource>('canvas')
  const [courses, setCourses] = useState<BackupCourse[]>([])
  const [courseId, setCourseId] = useState('')
  const courseOptions = useMemo<DropdownOption<string>[]>(
    () =>
      courses.map(c => ({
        value: c.id,
        label: `${c.term ? `${c.term} · ` : ''}${c.name}`
      })),
    [courses]
  )
  const [files, setFiles] = useState(true)
  const [videos, setVideos] = useState(false)
  const [perspective, setPerspective] = useState<'teacher' | 'ppt' | 'all'>('teacher')
  const mounted = useRef(true)
  const latestRequest = useRef(0)
  const refresh = useCallback(async () => {
    const request = ++latestRequest.current
    try {
      const snapshot = await window.api.backup.snapshot('library')
      if (!Array.isArray(snapshot.resources)) throw Error((snapshot as unknown as BackupResult).error || '资源库读取失败')
      if (mounted.current && request === latestRequest.current) setData(snapshot)
    } catch (error) {
      if (mounted.current && request === latestRequest.current) showToast(error instanceof Error ? error.message : '资源库读取失败', 'error', 4500)
    }
  }, [showToast])
  useEffect(() => {
    mounted.current = true
    void refresh()
    const unsubscribe = window.api.backup.onChanged(() => {
      void refresh()
    })
    return () => {
      mounted.current = false
      unsubscribe()
    }
  }, [refresh])
  const run = async (action: () => Promise<BackupResult>, success: string): Promise<void> => {
    setWorking(true)
    try {
      const result = await action()
      if (!result.ok) throw Error(result.error || '操作未完成')
      if (mounted.current) showToast(`${success}${result.count !== undefined ? `（${result.count} 项）` : ''}`, 'success', 3500)
      await refresh()
    } catch (error) {
      if (mounted.current) showToast(error instanceof Error ? error.message : '操作失败', 'error', 4500)
    } finally {
      if (mounted.current) setWorking(false)
    }
  }
  const loadCourses = (): void => {
    void run(async () => {
      const result = await window.api.backup.courses(source)
      if (result.ok && mounted.current) {
        setCourses(result.courses || [])
        setCourseId(result.courses?.[0]?.id || '')
      }
      return result
    }, '课程列表已更新')
  }
  const save = (): void => {
    const course = courses.find(c => c.id === courseId)
    if (!course) return
    const existing = editingId && editingSubRef.current?.id === editingId ? editingSubRef.current : null
    void run(async () => {
      const result = await window.api.backup.saveSubscription({
        id: editingId,
        course,
        selection: { files, videos, perspective },
        options: existing ? existing.options : currentOptions(),
        enabled: formEnabled,
        autoDownload: existing ? existing.autoDownload : false,
        intervalMinutes: existing ? existing.intervalMinutes : 30
      })
      if (result.ok && mounted.current) {
        setShowForm(false)
        setEditingId(undefined)
        editingSubRef.current = null
      }
      return result
    }, '收藏已保存，可立即检查课程变化')
  }
  const update = (subscription: CourseSubscription, change: Partial<Pick<CourseSubscription, 'enabled'>>): void => {
    void run(() => window.api.backup.saveSubscription({ ...subscription, ...change }), '订阅设置已保存')
  }
  const openNewForm = (): void => {
    editingSubRef.current = null
    setEditingId(undefined)
    setFormEnabled(true)
    setSource('canvas')
    setCourses([])
    setCourseId('')
    setFiles(true)
    setVideos(false)
    setPerspective('teacher')
    setShowForm(true)
  }

  const closeForm = (): void => {
    if (working) return
    setShowForm(false)
    setEditingId(undefined)
    editingSubRef.current = null
  }

  const hasSubscriptions = data.subscriptions.length > 0

  const resourcesByCourseKey = useMemo(() => {
    const map = new Map<string, BackupResource[]>()
    for (const r of data.resources) {
      const list = map.get(r.course.key)
      if (list) list.push(r)
      else map.set(r.course.key, [r])
    }
    return map
  }, [data.resources])

  useEffect(() => {
    setLibrarySearchEntries(
      data.subscriptions.map(sub => {
        const courseResources = resourcesByCourseKey.get(sub.course.key) ?? []
        const resources = sub.lastCheckedAt
          ? courseResources.filter(r => r.lastSeenAt >= sub.lastCheckedAt!)
          : courseResources
        const pending = pendingSubscriptionResources(sub, resources)
        return {
          key: sub.id,
          courseKey: sub.course.key,
          courseName: sub.course.name,
          platform: sources[sub.course.source],
          itemCount: resources.length,
          hasUpdates: pending.length > 0,
          fileNames: resources.slice(0, 60).map(r => r.spec.fileName)
        }
      })
    )
  }, [data.subscriptions, resourcesByCourseKey, setLibrarySearchEntries])

  const filteredSubscriptions = useMemo(() => {
    const q = searchQuery.trim().toLowerCase()
    if (!q) return data.subscriptions
    return data.subscriptions.filter(sub => {
      if (sub.course.name.toLowerCase().includes(q)) return true
      if (sources[sub.course.source].toLowerCase().includes(q)) return true
      if (sub.course.term && sub.course.term.toLowerCase().includes(q)) return true
      const courseResources = resourcesByCourseKey.get(sub.course.key) ?? []
      return courseResources.some(
        r =>
          r.spec.fileName.toLowerCase().includes(q) ||
          Boolean(r.spec.category && r.spec.category.toLowerCase().includes(q))
      )
    })
  }, [data.subscriptions, resourcesByCourseKey, searchQuery])

  return (
    <div className="ui-page">
      {hasSubscriptions ? (
        <div className="flex shrink-0 items-center justify-between gap-3 border-b border-bd bg-surface-1 px-6 py-2.5">
          <span className="text-xs font-medium text-text-3">已收藏 {data.subscriptions.length} 门课程</span>
          <button
            type="button"
            className={`${button} border-accent bg-accent text-white hover:brightness-110`}
            onClick={openNewForm}
            data-testid="resource-library-add-btn"
          >
            + 收藏课程
          </button>
        </div>
      ) : (
        <div className="pointer-events-none absolute right-6 top-4 z-10">
          <button
            type="button"
            className={`${button} pointer-events-auto border-accent bg-accent text-white hover:brightness-110 shadow-sm`}
            onClick={openNewForm}
            data-testid="resource-library-add-btn"
          >
            + 收藏课程
          </button>
        </div>
      )}

      <div className={`ui-content ${!hasSubscriptions ? 'flex flex-col' : ''}`}>
        {!hasSubscriptions ? (
          <div
            data-testid="resource-library-empty"
            className="flex flex-1 flex-col items-center justify-center px-6 text-center"
          >
            <div className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl border border-bd bg-surface-2 text-accent shadow-2xs">
              <IconLibrary size={22} />
            </div>
            <h2 className="text-lg font-medium text-text-1">让课程资料持续更新</h2>
            <p className="mt-2 max-w-md text-sm leading-relaxed text-text-2">
              添加课程后，先检查新增与更新，再一键补齐。下载后可在传输中心查看。
            </p>
          </div>
        ) : (
          <div className="space-y-4">
            {filteredSubscriptions.length === 0 && (
              <div className="rounded-xl border border-bd bg-surface-1 p-8 text-center text-sm text-text-3">
                没有匹配的收藏课程，请尝试更改搜索关键词
              </div>
            )}
            {filteredSubscriptions.map(sub => {
              const blocked = working || data.busySubscriptionIds.includes(sub.id)
              const courseResources = resourcesByCourseKey.get(sub.course.key) ?? []
              const resources = sub.lastCheckedAt
                ? courseResources.filter(r => r.lastSeenAt >= sub.lastCheckedAt!)
                : courseResources
              const pending = pendingSubscriptionResources(sub, resources)
              return (
                <article key={sub.id} className="ui-panel ui-reveal">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <h2 className="font-semibold">{sub.course.name}</h2>
                      <p className="mt-1 text-sm text-text-2">
                        {sources[sub.course.source]} · {sub.course.term || '未标注学期'} · {destination(sub.options)}
                      </p>
                      <p className="mt-1 break-all text-xs text-text-2">{destinationPaths(sub.options)}</p>
                    </div>
                    <span
                      className={`rounded-full px-3 py-1 text-xs ${sub.enabled ? 'bg-accent/10 text-accent' : 'bg-surface-2 text-text-2'}`}
                    >
                      {data.busySubscriptionIds.includes(sub.id)
                        ? '检查中…'
                        : sub.enabled
                          ? `每 ${sub.intervalMinutes} 分钟检查`
                          : '已暂停订阅'}
                    </span>
                  </div>
                  <p className="mt-3 text-sm">
                    {pending.length ? `${pending.length} 项待下载更新` : sub.lastCheckedAt ? '已是最新，当前没有待下载更新' : '等待首次检查'}
                  </p>
                  <p className="mt-1 text-xs text-text-2">
                    上次检查：{time(sub.lastCheckedAt)}
                    {sub.enabled ? ` · 下次检查：${time(sub.nextCheckAt)}` : ''}
                  </p>
                  {!!pending.length && <details className="mt-3 rounded-xl bg-surface-2 p-3 text-sm"><summary className="cursor-pointer text-accent">查看待下载更新（{pending.length} 项）</summary><ul className="mt-3 max-h-64 space-y-2 overflow-y-auto ui-reveal">{pending.slice(0, 100).map(resource => <li key={resource.id} className="flex gap-3"><span className="min-w-0 flex-1 truncate" title={resource.spec.fileName}>{resource.spec.fileName}</span><span className="shrink-0 text-xs text-text-3">{resource.copies.length ? '版本更新' : '尚未下载'}</span></li>)}{pending.length > 100 && <li className="text-xs text-text-3">另有 {pending.length - 100} 项，可在课程页面查看。</li>}</ul></details>}
                  {sub.warning && <p className="mt-2 text-xs leading-relaxed text-text-2">{sub.warning}</p>}
                  {sub.lastError && (
                    <p className="mt-2 text-sm text-danger" role="status">
                      {sub.lastError}
                    </p>
                  )}
                  <div className="mt-4 flex flex-wrap items-center gap-2">
                    <button
                      className={button}
                      disabled={blocked}
                      onClick={() => {
                        void run(() => window.api.backup.checkSubscription(sub.id), '课程检查已完成')
                      }}
                    >
                      检查更新
                    </button>
                    <button
                      className={`${button} bg-accent text-white`}
                      disabled={blocked}
                      onClick={() => {
                        void run(() => window.api.backup.fillMissing(sub.id), '下载已提交，请到传输中心查看')
                      }}
                    >
                      下载待更新内容
                    </button>
                    <button className={button} disabled={blocked} onClick={() => update(sub, { enabled: !sub.enabled })}>
                      {sub.enabled ? '暂停订阅' : '启用订阅'}
                    </button>
                    <button
                      className={button}
                      disabled={blocked}
                      onClick={() => {
                        editingSubRef.current = sub
                        setEditingId(sub.id)
                        setFormEnabled(sub.enabled)
                        setSource(sub.course.source)
                        setCourses([sub.course])
                        setCourseId(sub.course.id)
                        setFiles(sub.selection.files)
                        setVideos(sub.selection.videos)
                        setPerspective(sub.selection.perspective)
                        setShowForm(true)
                      }}
                    >
                      调整收藏
                    </button>

                    <button
                      className={`${button} ml-auto`}
                      disabled={blocked}
                      onClick={() => {
                        void run(() => window.api.backup.removeSubscription(sub.id), '已取消收藏，已有文件和资源记录保留')
                      }}
                    >
                      取消收藏
                    </button>
                  </div>
                </article>
              )
            })}
          </div>
        )}
      </div>

      {showForm && (
        <Dialog
          title={editingId ? '调整收藏课程' : '收藏课程'}
          onClose={closeForm}
          busy={working}
          overflowVisible
          actions={
            <>
              <Button
                disabled={working}
                onClick={() => {
                  closeForm()
                  const st = useAppStore.getState()
                  st.setPendingJumpTarget({ tab: 'settings', settingsNav: 'storage', ts: Date.now() })
                  st.setActiveTab('settings')
                }}
              >
                调整保存目录
              </Button>
              <Button
                variant="primary"
                type="submit"
                form="subscription-form"
                disabled={working || !courseId || (!files && !videos)}
              >
                保存收藏
              </Button>
            </>
          }
        >
          <form
            id="subscription-form"
            className="space-y-4"
            onSubmit={e => {
              e.preventDefault()
              save()
            }}
          >
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <div className="flex flex-col gap-1.5 text-sm">
                <span className="text-xs font-medium text-text-2">课程来源</span>
                <DropdownSelect<BackupSource>
                  value={source}
                  onChange={next => {
                    setSource(next)
                    setCourses([])
                    setCourseId('')
                    setFiles(next !== 'audited')
                    setVideos(next === 'audited')
                  }}
                  options={sourceOptions}
                  disabled={working || !!editingId}
                  fullWidth
                />
              </div>
              <div className="flex items-end">
                <button type="button" className={`${button} w-full justify-center`} disabled={working || !!editingId} onClick={loadCourses}>
                  {working ? '处理中…' : '读取可访问的课程'}
                </button>
              </div>
              <div className="flex flex-col gap-1.5 text-sm sm:col-span-2">
                <span className="text-xs font-medium text-text-2">课程</span>
                <DropdownSelect<string>
                  value={courseId}
                  onChange={setCourseId}
                  options={courseOptions}
                  placeholder={!courses.length ? '请先读取课程列表' : '请选择课程'}
                  disabled={!courses.length || !!editingId}
                  fullWidth
                />
              </div>
              <fieldset className="flex flex-wrap items-center gap-4 text-sm sm:col-span-2">
                <legend className="mb-1.5 text-xs font-medium text-text-2">关注内容</legend>
                {source !== 'audited' && (
                  <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={files}
                      onChange={e => setFiles(e.target.checked)}
                      className="sr-only"
                    />
                    <TriCheckbox state={files ? 'all' : 'none'} />
                    <span>课件</span>
                  </label>
                )}
                <label className="inline-flex items-center gap-2 cursor-pointer select-none">
                  <input
                    type="checkbox"
                    checked={videos}
                    onChange={e => setVideos(e.target.checked)}
                    className="sr-only"
                  />
                  <TriCheckbox state={videos ? 'all' : 'none'} />
                  <span>视频</span>
                </label>
                {videos && source !== 'cnmooc' && (
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-text-3">录播视角:</span>
                    <DropdownSelect<'teacher' | 'ppt' | 'all'>
                      value={perspective}
                      onChange={setPerspective}
                      options={perspectiveOptions}
                      size="sm"
                    />
                  </div>
                )}
              </fieldset>
            </div>
            <div className="rounded-xl border border-bd bg-surface-2/70 p-3 text-xs leading-relaxed text-text-2">
              {(() => {
                const displayOptions =
                  editingId && editingSubRef.current?.id === editingId ? editingSubRef.current.options : currentOptions()
                return (
                  <>
                    <p>保存目标：{destination(displayOptions)}。保存时使用当前设置中的目录，之后固定此目标；不同版本单独保留。</p>
                    <p className="mt-1 break-all font-mono text-2xs text-text-3">{destinationPaths(displayOptions)}</p>
                  </>
                )
              })()}
            </div>
          </form>
        </Dialog>
      )}

      {data.storageError && (
        <div
          role="alert"
          className="fixed bottom-6 left-6 z-40 max-w-md rounded-xl border border-danger bg-danger-bg px-4 py-3 text-sm text-danger shadow-lg backdrop-blur"
        >
          {data.storageError}
        </div>
      )}
      <Toast toast={toast} onClose={hideToast} />
    </div>
  )
}
