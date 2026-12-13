import { useState } from 'react'
import type { BackupTask } from '@shared/backup'
import { formatBytes, inferTransferCapabilities } from '@shared/utils'

export function RecoverableTransfers({ tasks, onChanged }: { tasks: BackupTask[]; onChanged: () => Promise<void> }) {
  const [working, setWorking] = useState(false)
  const [message, setMessage] = useState('')
  const [page, setPage] = useState(0)
  const pages = Math.max(1, Math.ceil(tasks.length / 50))
  const current = Math.min(page, pages - 1)
  const run = async (ids: string[], cancel = false) => {
    setWorking(true)
    try {
      const result = await (cancel ? window.api.backup.cancelRecovery(ids) : window.api.backup.recover(ids))
      setMessage(result.ok ? `已${cancel ? '取消' : '恢复'} ${result.count ?? ids.length} 项任务` : result.error || '操作失败')
      await onChanged()
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '恢复失败')
    } finally {
      setWorking(false)
    }
  }
  if (!tasks.length) return null
  return (
    <section className="mb-6 space-y-3" aria-label="上次未完成的传输">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-bd bg-surface-2/70 px-4 py-3">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold text-text-1">上次未完成 · {tasks.length} 项</h2>
          <p className="mt-0.5 text-xs text-text-3">
            将自动校验文件并从断点继续；直播流视频或已过期的云盘会话会安全地重新传输。
          </p>
        </div>
        <button
          type="button"
          className="rounded-xl bg-accent px-3.5 py-1.5 text-xs font-medium text-white shadow-2xs transition-all hover:bg-accent-light cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
          disabled={working || tasks.every(t => !!t.recoveryWarning)}
          onClick={() => void run(tasks.filter(t => !t.recoveryWarning).slice(0, 500).map(t => t.id))}
        >
          继续可恢复任务
        </button>
      </div>
      {message && (
        <p role="status" className="text-xs text-text-2 px-1">
          {message}
        </p>
      )}
      <div className="space-y-2.5">
        {tasks.slice(current * 50, current * 50 + 50).map(task => {
          const cap = inferTransferCapabilities({
            taskId: task.spec.taskId,
            backend: task.backend,
            isHls: task.spec.isHls,
            storageMode: task.options.privateWorker?.storageMode,
            hasUploadSession: Boolean(task.uploadSession)
          })
          return (
            <article
              key={task.id}
              className="ui-reveal flex flex-wrap items-center gap-4 rounded-2xl border border-bd bg-surface-2 p-4 shadow-card"
            >
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="break-words text-sm font-semibold text-text-1">{task.spec.fileName}</h3>
                  <span className="shrink-0 rounded-md bg-surface-3 px-2 py-0.5 text-2xs font-medium text-text-2 border border-bd/60">
                    {task.backend === 'local' ? '本机下载' : task.backend === 'cloud' ? '交大云盘' : '校内节点'}
                  </span>
                  <span className="shrink-0 rounded-md bg-accent/10 px-1.5 py-0.5 text-2xs font-medium text-accent border border-accent/20">
                    {cap.resumeLabel}
                  </span>
                </div>
                <p className="mt-1 truncate text-xs text-text-3" title={task.spec.courseName}>
                  {task.spec.backupCourse?.name || task.spec.courseName}
                </p>
                <p className="mt-1.5 font-mono text-xs text-text-2">
                  {formatBytes(task.progress.received)} / {formatBytes(task.progress.total)}
                </p>
                <p className="mt-1 text-xs text-text-3">
                  {task.recoveryWarning || task.progress.message || '等待继续'}
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  className="rounded-xl bg-accent px-3 py-1 text-xs font-medium text-white shadow-2xs hover:bg-accent-light transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
                  disabled={working || !!task.recoveryWarning}
                  onClick={() => void run([task.id])}
                >
                  继续任务
                </button>
                {task.backend !== 'worker' && (
                  <button
                    type="button"
                    className="rounded-xl border border-bd bg-surface-1 px-3 py-1 text-xs font-medium text-text-2 hover:bg-surface-3 hover:text-text-1 transition-all cursor-pointer shadow-2xs disabled:opacity-50 disabled:cursor-not-allowed"
                    disabled={working}
                    title="取消此任务并清理其未完成分片"
                    onClick={() => void run([task.id], true)}
                  >
                    取消任务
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
