import { useState } from 'react'
import type { BackupTask } from '@shared/backup'
import { formatBytes, simplifyCourseName } from '@shared/utils'
import { Toast } from '../../components/Toast'
import { useToast } from '../../hooks/useToast'

export function RecoverableTransfers({ tasks, onChanged }: { tasks: BackupTask[]; onChanged: () => Promise<void> }) {
  const [working, setWorking] = useState(false)
  const { toast, showToast, hideToast } = useToast(3500)
  const [page, setPage] = useState(0)
  const pages = Math.max(1, Math.ceil(tasks.length / 50))
  const current = Math.min(page, pages - 1)
  const run = async (ids: string[], cancel = false) => {
    setWorking(true)
    try {
      const result = await (cancel ? window.api.backup.cancelRecovery(ids) : window.api.backup.recover(ids))
      if (result.ok) {
        showToast(`已${cancel ? '取消' : '恢复'} ${result.count ?? ids.length} 项任务`, 'success')
      } else {
        showToast(result.error || '操作失败', 'error')
      }
      await onChanged()
    } catch (error) {
      showToast(error instanceof Error ? error.message : '恢复失败', 'error')
    } finally {
      setWorking(false)
    }
  }
  if (!tasks.length) return null
  const cancelableIds = tasks.filter(t => t.backend !== 'worker').slice(0, 500).map(t => t.id)
  return (
    <section className="mb-5 space-y-2.5" aria-label="上次未完成的传输">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-bd bg-surface-2/70 px-4 py-2.5">
        <div className="min-w-0">
          <h2 className="text-xs font-semibold text-text-1">上次未完成 · {tasks.length} 项</h2>
          <p className="mt-0.5 text-2xs text-text-3">
            将自动校验已传输内容并继续；不支持断点的任务会重新安全传输。
          </p>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {cancelableIds.length > 0 && (
            <button
              type="button"
              className="rounded-lg border border-rose/30 bg-rose/10 px-3 py-1 text-xs font-medium text-rose transition-all hover:bg-rose/20 cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
              disabled={working}
              onClick={() => void run(cancelableIds, true)}
            >
              全部取消
            </button>
          )}
          <button
            type="button"
            className="rounded-lg bg-accent px-3 py-1 text-xs font-medium text-white shadow-2xs transition-all hover:bg-accent-light cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            disabled={working || tasks.every(t => !!t.recoveryWarning)}
            onClick={() => void run(tasks.filter(t => !t.recoveryWarning).slice(0, 500).map(t => t.id))}
          >
            继续可恢复任务
          </button>
        </div>
      </div>
      <Toast toast={toast} onClose={hideToast} />
      <div className="space-y-2">
        {tasks.slice(current * 50, current * 50 + 50).map(task => {
          const shortCourse = simplifyCourseName(task.spec.backupCourse?.name || task.spec.courseName, task.spec.fileName)
          const destLabel = task.backend === 'local' ? '本机保存' : task.backend === 'cloud' ? '交大云盘' : '校内节点'
          return (
            <article
              key={task.id}
              className="ui-reveal flex flex-wrap items-center gap-3 rounded-xl border border-bd bg-surface-2 px-3.5 py-2.5 shadow-2xs"
            >
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 min-w-0">
                  <h3 className="truncate text-sm font-semibold text-text-1" title={task.spec.fileName}>{task.spec.fileName}</h3>
                  {shortCourse && (
                    <span className="hidden sm:inline-block shrink-0 max-w-[180px] truncate text-2xs text-text-3" title={shortCourse}>
                      {shortCourse}
                    </span>
                  )}
                  <span className="shrink-0 rounded-md bg-surface-3 px-1.5 py-0.5 text-2xs font-medium text-text-2 border border-bd">
                    {destLabel}
                  </span>
                </div>
                <div className="mt-1 flex items-center gap-2.5 text-2xs text-text-3">
                  <span className="font-mono">{formatBytes(task.progress.received)} / {formatBytes(task.progress.total)}</span>
                  <span>·</span>
                  <span className="truncate">{task.recoveryWarning || task.progress.message || '等待继续'}</span>
                </div>
              </div>
              <div className="flex items-center gap-1.5 shrink-0">
                <button
                  type="button"
                  className="rounded-lg bg-accent px-2.5 py-1 text-xs font-medium text-white shadow-2xs hover:bg-accent-light transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                  disabled={working || !!task.recoveryWarning}
                  onClick={() => void run([task.id])}
                >
                  继续
                </button>
                {task.backend !== 'worker' && (
                  <button
                    type="button"
                    className="rounded-lg border border-bd bg-surface-1 px-2.5 py-1 text-xs font-medium text-text-2 hover:bg-surface-3 hover:text-text-1 transition-all cursor-pointer shadow-2xs disabled:opacity-50 disabled:cursor-not-allowed"
                    disabled={working}
                    title="取消此任务并清理未完成数据"
                    onClick={() => void run([task.id], true)}
                  >
                    取消
                  </button>
                )}
              </div>
            </article>
          )
        })}
      </div>
      {pages > 1 && (
        <div className="flex items-center justify-center gap-3 text-xs">
          <button
            type="button"
            className="ui-button ui-button-secondary"
            disabled={!current}
            onClick={() => setPage(current - 1)}
          >
            上一页
          </button>
          <span>
            {current + 1} / {pages}
          </span>
          <button
            type="button"
            className="ui-button ui-button-secondary"
            disabled={current + 1 >= pages}
            onClick={() => setPage(current + 1)}
          >
            下一页
          </button>
        </div>
      )}
    </section>
  )
}
