import type { LecturePreviewMeta } from '../features/course-explorer/model'
import { useAppStore } from '../store/app'
import { cleanSummaryFileBaseName } from '@shared/utils'
import { resolveLocalDestination } from './destination'

export interface BatchAiSummaryTarget {
  title: string
  preview: LecturePreviewMeta
}

export interface BatchAiSummaryResult {
  total: number
  done: number
  failed: number
  firstError?: string
}

/**
 * 收集并按讲次/文档去重可生成 AI 总结的目标：
 * 同一讲次同时勾选了教师 MP4、PPT MP4 与 PPT PDF 时，只生成一份 AI 课堂总结，避免重复消耗额度。
 */
export function collectDeduplicatedSummaryTargets(
  items: Array<{ name: string; disabled?: boolean; lecturePreview?: LecturePreviewMeta }>
): BatchAiSummaryTarget[] {
  const seen = new Set<string>()
  const targets: BatchAiSummaryTarget[] = []
  for (const item of items) {
    if (item.disabled || !item.lecturePreview) continue
    const key = item.lecturePreview.summaryDedupeKey || item.lecturePreview.taskId
    if (seen.has(key)) continue
    seen.add(key)
    targets.push({
      title: item.name,
      preview: item.lecturePreview
    })
  }
  return targets
}

/**
 * 批量并发（2 路）为选中讲次或静态课件生成 AI Markdown 总结并写入目标目录 / 云盘，
 * 同时通过 DownloadSlice.applyProgress 实时汇报进度到「传输中心」。
 */
export async function runBatchAiSummaries(
  targets: BatchAiSummaryTarget[],
  opts: {
    concurrency?: number
    onProgressSummary?: (done: number, total: number) => void
  } = {}
): Promise<BatchAiSummaryResult> {
  if (targets.length === 0 || !window.api?.ai?.summarizeToFile) {
    return { total: 0, done: 0, failed: 0 }
  }

  const snap = useAppStore.getState()
  const mode = snap.downloadMode
  const needsLocal = mode === 'local' || mode === 'both'
  const localDestRoot = needsLocal
    ? await resolveLocalDestination(mode, snap.localDestRoot)
    : ''
  const cloudUserToken =
    mode === 'cloud' || mode === 'both' ? snap.cloudUserToken ?? undefined : undefined

  const taskIds = targets.map(
    (t, idx) => `ai_sum_${t.preview.summaryDedupeKey || t.preview.taskId}_${Date.now()}_${idx}`
  )
  snap.addBatchTaskIds(taskIds)

  for (let i = 0; i < targets.length; i++) {
    const t = targets[i]
    const cleanTitle = cleanSummaryFileBaseName(t.title)
    snap.applyProgress({
      taskId: taskIds[i],
      state: 'pending',
      received: 0,
      total: 100,
      unit: 'count',
      fileName: `${cleanTitle}-AI总结.md`,
      courseName: t.preview.courseName,
      transferKind: mode === 'cloud' ? 'cloud-stream' : 'course-download',
      message: '排队等待生成 AI 总结…'
    })
  }

  const reqToTaskMap = new Map<string, { taskId: string; fileName: string; courseName: string }>()
  const unsub = window.api.ai.onSummarizeStream?.(ev => {
    const meta = reqToTaskMap.get(ev.requestId)
    if (!meta) return
    if (ev.type === 'status' && ev.status) {
      useAppStore.getState().applyProgress({
        taskId: meta.taskId,
        state: 'downloading',
        received: 35,
        total: 100,
        unit: 'count',
        fileName: meta.fileName,
        courseName: meta.courseName,
        message: ev.status
      })
    } else if (ev.type === 'delta') {
      useAppStore.getState().applyProgress({
        taskId: meta.taskId,
        state: 'downloading',
        received: 75,
        total: 100,
        unit: 'count',
        fileName: meta.fileName,
        courseName: meta.courseName,
        message: '正在实时写入 AI 总结…'
      })
    }
  })

  const concurrency = Math.max(1, Math.min(3, opts.concurrency ?? 2))
  let nextIdx = 0
  let done = 0
  let failed = 0
  let firstError: string | undefined

  const worker = async (): Promise<void> => {
    while (nextIdx < targets.length) {
      const idx = nextIdx++
      const target = targets[idx]
      const taskId = taskIds[idx]
      const cleanTitle = cleanSummaryFileBaseName(target.title)
      const fileName = `${cleanTitle}-AI总结.md`
      const reqId = `batch_${taskId}`
      reqToTaskMap.set(reqId, {
        taskId,
        fileName,
        courseName: target.preview.courseName
      })

      const cur = useAppStore.getState()
      cur.applyProgress({
        taskId,
        state: 'downloading',
        received: 10,
        total: 100,
        unit: 'count',
        fileName,
        courseName: target.preview.courseName,
        transferKind: mode === 'cloud' ? 'cloud-stream' : 'course-download',
        message: '正在准备课堂资料…'
      })

      try {
        const r = await window.api.ai.summarizeToFile({
          requestId: reqId,
          provider: cur.aiProviderPreset,
          endpointUrl: cur.aiEndpointUrl,
          model: cur.aiModel,
          courseName: target.preview.courseName,
          term: target.preview.term,
          lectureTitle: target.title,
          fileBaseName: cleanTitle,
          destRoot: localDestRoot,
          cloudUserToken,
          cloudDestRoot: cur.cloudDestRoot,
          downloadMode: mode,
          canvasCourseId: target.preview.canvasCourseId,
          videoCourseId: target.preview.videoCourseId,
          ivsVideoId: target.preview.ivsVideoId,
          auditedResourceId: target.preview.auditedResourceId,
          auditedRefId: target.preview.auditedRefId,
          auditedVideoId: target.preview.auditedVideoId,
          documentFile: target.preview.documentFile,
          summaryStyle: cur.aiSummaryStyle,
          customSystemPrompt: cur.aiCustomSystemPrompt || undefined
        })

        if (r.ok) {
          done++
          useAppStore.getState().applyProgress({
            taskId,
            state: 'done',
            received: 100,
            total: 100,
            unit: 'count',
            fileName,
            courseName: target.preview.courseName,
            filePath: r.filePath,
            cloudPath: r.cloudPath,
            message: r.cloudPath ? 'AI 总结已生成并上传云盘' : 'AI 总结已生成'
          })
          useAppStore.getState().addDownloadHistory({
            taskId,
            fileName,
            courseName: target.preview.courseName,
            filePath: r.filePath,
            cloudPath: r.cloudPath,
            completedAt: Date.now()
          })
        } else {
          failed++
          if (!firstError) firstError = r.error || '生成失败'
          useAppStore.getState().applyProgress({
            taskId,
            state: 'error',
            received: 0,
            total: 100,
            unit: 'count',
            fileName,
            courseName: target.preview.courseName,
            message: r.error || '生成 AI 总结失败'
          })
        }
      } catch (err) {
        failed++
        const msg = err instanceof Error ? err.message : String(err)
        if (!firstError) firstError = msg
        useAppStore.getState().applyProgress({
          taskId,
          state: 'error',
          received: 0,
          total: 100,
          unit: 'count',
          fileName,
          courseName: target.preview.courseName,
          message: msg
        })
      } finally {
        reqToTaskMap.delete(reqId)
        opts.onProgressSummary?.(done + failed, targets.length)
      }
    }
  }

  try {
    await Promise.all(Array.from({ length: Math.min(concurrency, targets.length) }, () => worker()))
  } finally {
    unsub?.()
  }

  return { total: targets.length, done, failed, firstError }
}
