import type Electron from 'electron'
import { rmSync, unlinkSync } from 'node:fs'
import type { PrivateWorkerConfig } from '../../shared/types'
import { buildCloudRemoteSegments, resolveArchiveFolderSegments, sanitizeFsName } from '../../shared/utils'
import { isWorkerDelegated, dispatchPrivateWorkerTask, queryPrivateWorkerTask } from '../private-worker'
import { cloudFileExists, uploadLocalFileToCloud } from '../cloudpan'
import { resolveIvsVideoId } from './video-tokens'
import { getSession } from './auth-sso'
import { ensureCanvasLtiToken, getCachedToken } from './scanner'
import { emitToRenderer, emitCanvasTaskSnapshot } from './events'
import {
  downloadPptAsPdf,
  fetchPptSliceList,
  fetchVsjtuPptSliceList,
  buildPptFileNameForLecture
} from './ppt-download'

export function canvasCoursePath(courseName: string, term?: string): string {
  const sanitized = sanitizeFsName(courseName)
  return term ? `${sanitizeFsName(term)}/${sanitized}` : sanitized
}

/** 单讲 PPT：下载图片 → 合并 PDF → （可选）转存云盘 → 清理 */
export async function runPptLecture(
  session: Electron.Session,
  token: string,
  lecture: {
    ivsVideoId: string
    refId?: number
    lectureName: string
    videoSession?: { beginTime: string; teacher: string; classroom: string }
  },
  baseOpts: { courseName: string; destRoot: string; term?: string; saveImages?: boolean; privateWorker?: PrivateWorkerConfig; source?: 'canvas' | 'vsjtu'; namingTemplate?: string },
  cloudOpts: { cloudUserToken?: string; conflictStrategy?: 'skip' | 'overwrite'; cloudDestRoot?: string },
  _cPath: string,
  taskId: string | undefined,
  onLectureProgress: (imgCurrent: number, imgTotal: number, phase: string) => void
): Promise<{ ok: boolean; skipped?: boolean; path?: string; cloudPath?: string; error?: string }> {
  const source = baseOpts.source ?? 'canvas'
  const realIvsVideoId = source === 'vsjtu'
    ? (lecture.refId ?? Number(lecture.ivsVideoId))
    : await resolveIvsVideoId(session, token, lecture.ivsVideoId)
  if (!realIvsVideoId || !Number.isFinite(realIvsVideoId)) {
    return { ok: true, skipped: true }
  }

  const folderSegs = resolveArchiveFolderSegments(baseOpts.namingTemplate, {
    term: baseOpts.term,
    course: baseOpts.courseName,
    category: 'PPT课件',
    platform: source === 'vsjtu' ? '旁听课程' : 'Canvas课程'
  })
  const buildRemotePptPath = (fileName: string): string =>
    buildCloudRemoteSegments(
      cloudOpts.cloudDestRoot,
      [...folderSegs, fileName],
      source === 'vsjtu' ? 'SJTU旁听课程' : 'SJTU Canvas课程'
    ).join('/')

  if (cloudOpts.cloudUserToken && !baseOpts.destRoot && (cloudOpts.conflictStrategy ?? 'skip') === 'skip') {
    const fileName = buildPptFileNameForLecture(lecture.lectureName, lecture.videoSession)
    const remotePath = buildRemotePptPath(fileName)
    if (await cloudFileExists(cloudOpts.cloudUserToken, remotePath)) {
      console.log(`[ppt] 云盘已存在，跳过: ${remotePath}`)
      return { ok: true, skipped: true, cloudPath: remotePath }
    }
  }

  const result = await downloadPptAsPdf(session, token, {
    ivsVideoId: realIvsVideoId,
    refId: lecture.refId,
    source,
    courseName: baseOpts.courseName,
    lectureName: lecture.lectureName,
    destRoot: baseOpts.destRoot,
    term: baseOpts.term,
    videoSession: lecture.videoSession,
    conflictStrategy: cloudOpts.conflictStrategy,
    saveImages: baseOpts.saveImages,
    privateWorker: baseOpts.privateWorker,
    namingTemplate: baseOpts.namingTemplate
  }, onLectureProgress)

  if (result.skipped && !result.path) {
    return { ok: true, skipped: true }
  }
  if (!result.ok || !result.path || !result.fileName) {
    return { ok: false, error: result.error }
  }

  if (!cloudOpts.cloudUserToken) {
    return { ok: true, skipped: result.skipped, path: result.path }
  }
  const remotePath = buildRemotePptPath(result.fileName)
  if (taskId) {
    emitToRenderer('canvas:ppt-progress', {
      taskId, ivsVideoId: realIvsVideoId,
      current: 0, total: 0, phase: `${lecture.lectureName} · 转存到云盘…`
    })
  }
  const cleanupTemp = (): void => {
    if (baseOpts.destRoot) return
    if (result.tempRoot) {
      try { rmSync(result.tempRoot, { recursive: true, force: true }) } catch { /* ignore */ }
    } else if (result.path) {
      try { unlinkSync(result.path) } catch { /* ignore */ }
    }
  }
  try {
    const r = await uploadLocalFileToCloud(
      cloudOpts.cloudUserToken,
      result.path,
      remotePath,
      cloudOpts.conflictStrategy ?? 'skip'
    )
    const cloudPath = r.path?.[0] ?? remotePath
    cleanupTemp()
    return { ok: true, path: baseOpts.destRoot ? result.path : undefined, cloudPath }
  } catch (err) {
    if (err instanceof Error && err.name === 'FileExistsError' && (cloudOpts.conflictStrategy ?? 'skip') === 'skip') {
      cleanupTemp()
      return { ok: true, skipped: true, path: baseOpts.destRoot ? result.path : undefined, cloudPath: remotePath }
    }
    const msg = err instanceof Error ? err.message : String(err)
    cleanupTemp()
    return { ok: false, path: baseOpts.destRoot ? result.path : undefined, error: `云盘转存失败: ${msg}` }
  }
}

/** 下载单讲 PPT 课件图片并合并为 PDF（可选转存云盘） */
export async function handlePptDownload(opts: {
  ltiToken?: string
  courseId?: string | number
  taskId?: string
  ivsVideoId: string
  refId?: number
  source?: 'canvas' | 'vsjtu'
  courseName: string
  lectureName: string
  destRoot: string
  cloudUserToken?: string
  conflictStrategy?: 'skip' | 'overwrite'
  term?: string
  videoSession?: { beginTime: string; teacher: string; classroom: string }
  saveImages?: boolean
  privateWorker?: PrivateWorkerConfig
  cloudDestRoot?: string
  namingTemplate?: string
}): Promise<{ ok: boolean; skipped?: boolean; path?: string; cloudPath?: string; error?: string }> {
  try {
    const session = getSession()
    const source = opts.source ?? 'canvas'
    let token =
      source === 'vsjtu'
        ? ''
        : (opts.ltiToken || (opts.courseId !== undefined ? getCachedToken(opts.courseId) : null) || '')
    if (source === 'canvas' && !token && opts.courseId !== undefined) {
      const ensured = await ensureCanvasLtiToken(session, { canvasCourseId: opts.courseId })
      if (ensured.token) token = ensured.token
      else return { ok: false, error: ensured.error || '获取课堂视频访问凭据失败，请稍后重试' }
    }
    if (source === 'canvas' && !token) {
      return { ok: false, error: '当前讲次缺少关联课程信息，请刷新课程列表后重试' }
    }
    const cPath = canvasCoursePath(opts.courseName, opts.term)
    if (opts.taskId) {
      emitCanvasTaskSnapshot({
        taskId: opts.taskId,
        state: 'downloading',
        received: 0,
        total: 1,
        unit: 'count',
        fileName: `${opts.lectureName}.pdf`,
        courseName: opts.courseName,
        transferKind: 'course-download',
        canPause: false,
        message: '准备下载 PPT 课件…'
      })
    }
    const result = await runPptLecture(
      session, token,
      { ivsVideoId: opts.ivsVideoId, refId: opts.refId, lectureName: opts.lectureName, videoSession: opts.videoSession },
      { courseName: opts.courseName, destRoot: opts.destRoot, term: opts.term, saveImages: opts.saveImages, privateWorker: opts.privateWorker, source, namingTemplate: opts.namingTemplate },
      { cloudUserToken: opts.cloudUserToken, conflictStrategy: opts.conflictStrategy, cloudDestRoot: opts.cloudDestRoot },
      cPath, opts.taskId,
      (current, total, phase) => {
        if (opts.taskId) {
          emitCanvasTaskSnapshot({
            taskId: opts.taskId,
            state: 'downloading',
            received: current,
            total: total || 1,
            unit: 'count',
            message: `${opts.lectureName} · ${phase}`
          })
        }
        emitToRenderer('canvas:ppt-progress', {
          taskId: opts.taskId, ivsVideoId: opts.refId ?? (Number(opts.ivsVideoId) || 0), current, total,
          phase: `${opts.lectureName} · ${phase}`, lectureName: opts.lectureName
        })
      }
    )
    if (opts.taskId) {
      emitCanvasTaskSnapshot({
        taskId: opts.taskId,
        state: result.skipped ? 'skipped' : result.ok ? 'done' : 'error',
        received: 1,
        total: 1,
        unit: 'count',
        filePath: result.path,
        cloudPath: result.cloudPath,
        message: result.error || (result.skipped ? '已存在，跳过' : '完成')
      })
    }
    return result
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (opts.taskId) {
      emitCanvasTaskSnapshot({
        taskId: opts.taskId,
        state: 'error',
        received: 0,
        total: 1,
        unit: 'count',
        message: msg
      })
    }
    return { ok: false, error: msg }
  }
}

/** 批量下载多讲 PPT 课件（可选转存云盘） */
export async function handlePptDownloadBatch(opts: {
  ltiToken?: string
  courseId?: string | number
  taskId?: string
  source?: 'canvas' | 'vsjtu'
  lectures: Array<{ ivsVideoId: string; refId?: number; lectureName: string; videoSession?: { beginTime: string; teacher: string; classroom: string } }>
  courseName: string
  destRoot: string
  cloudUserToken?: string
  conflictStrategy?: 'skip' | 'overwrite'
  term?: string
  saveImages?: boolean
  privateWorker?: PrivateWorkerConfig
  cloudDestRoot?: string
  namingTemplate?: string
}): Promise<{ ok: boolean; results?: Array<{ lectureName: string; ok: boolean; skipped?: boolean; path?: string; cloudPath?: string; error?: string }>; error?: string }> {
  try {
    const session = getSession()
    const source = opts.source ?? 'canvas'
    let token =
      source === 'vsjtu'
        ? ''
        : (opts.ltiToken || (opts.courseId !== undefined ? getCachedToken(opts.courseId) : null) || '')
    if (source === 'canvas' && !token && opts.courseId !== undefined) {
      const ensured = await ensureCanvasLtiToken(session, { canvasCourseId: opts.courseId })
      if (ensured.token) token = ensured.token
      else return { ok: false, error: ensured.error || '获取课堂视频访问凭据失败，请稍后重试' }
    }
    if (source === 'canvas' && !token) {
      return { ok: false, error: '当前讲次缺少关联课程信息，请刷新课程列表后重试' }
    }
    const taskId = opts.taskId
    const total = opts.lectures.length
    const results: Array<{ lectureName: string; ok: boolean; skipped?: boolean; path?: string; cloudPath?: string; error?: string }> = []

    // 私有中转服务代传接管判定
    if (isWorkerDelegated(opts.cloudUserToken ? 'cloud' : 'local', opts.privateWorker)) {
      const worker = opts.privateWorker!
      if (taskId) {
        emitCanvasTaskSnapshot({
          taskId,
          state: 'downloading',
          received: 0,
          total,
          unit: 'count',
          fileName: `${opts.courseName} PPT 课件 (${total}讲)`,
          courseName: opts.courseName,
          transferKind: 'course-download',
          canPause: false,
          message: '开始中转下载PPT课件…'
        })
      }
      for (let i = 0; i < opts.lectures.length; i++) {
        const lecture = opts.lectures[i]
        try {
          if (taskId) {
            emitCanvasTaskSnapshot({
              taskId,
              state: 'downloading',
              received: i,
              total,
              unit: 'count',
              message: `中转解析 ${lecture.lectureName}…`
            })
            emitToRenderer('canvas:ppt-progress', {
              taskId, ivsVideoId: 0, current: i, total,
              phase: `中转解析 ${lecture.lectureName}…`, lectureName: lecture.lectureName
            })
          }
          const realIvsVideoId = source === 'vsjtu'
            ? (lecture.refId ?? Number(lecture.ivsVideoId))
            : await resolveIvsVideoId(session, token, lecture.ivsVideoId)
          if (!realIvsVideoId || !Number.isFinite(realIvsVideoId)) {
            results.push({ lectureName: lecture.lectureName, ok: true, skipped: true })
            continue
          }
          const slices = source === 'vsjtu'
            ? await fetchVsjtuPptSliceList(realIvsVideoId)
            : await fetchPptSliceList(session, token, realIvsVideoId)
          if (!slices || slices.length === 0) {
            results.push({ lectureName: lecture.lectureName, ok: true, skipped: true })
            continue
          }
          const fileName = buildPptFileNameForLecture(lecture.lectureName, lecture.videoSession)
          if (taskId) {
            emitToRenderer('canvas:ppt-progress', {
              taskId, ivsVideoId: realIvsVideoId, current: i, total,
              phase: `中转派发 ${lecture.lectureName} (${slices.length}讲切片)…`, lectureName: lecture.lectureName
            })
          }
          const workerFolderSegs = resolveArchiveFolderSegments(opts.namingTemplate, {
            term: opts.term,
            course: opts.courseName,
            category: 'PPT课件',
            platform: source === 'vsjtu' ? '旁听课程' : 'Canvas课程'
          })
          const destPath = buildCloudRemoteSegments(opts.cloudDestRoot, [...workerFolderSegs, fileName], source === 'vsjtu' ? 'SJTU旁听课程' : 'SJTU Canvas课程').join('/')
          const subTaskId = `${taskId || 'ppt'}_${realIvsVideoId}`
          const dispatchRes = await dispatchPrivateWorkerTask(
            worker.endpointUrl,
            {
              taskId: subTaskId,
              url: slices[0].pptImgUrl,
              fileName,
              destPath,
              cloudUserToken: worker.storageMode === 'server_local' ? undefined : opts.cloudUserToken,
              conflictStrategy: opts.conflictStrategy,
              storageMode: worker.storageMode || 'cloudpan',
              serverDownloadDir: worker.serverDownloadDir || '~/downloads',
              courseName: opts.courseName,
              categoryName: '课堂讲义 (PPT)',
              slices: slices.map(s => ({ url: s.pptImgUrl, createSec: Number(s.createSec) })),
              saveImages: opts.saveImages
            },
            worker.authToken
          )
          if (!dispatchRes.ok) {
            results.push({ lectureName: lecture.lectureName, ok: false, error: dispatchRes.error })
            if (taskId) {
              emitToRenderer('canvas:ppt-progress', {
                taskId, ivsVideoId: realIvsVideoId, current: i + 1, total,
                phase: `${lecture.lectureName} 派发失败`, lectureName: lecture.lectureName
              })
            }
            continue
          }

          let isFinished = false
          const startPoll = Date.now()
          while (Date.now() - startPoll < 300_000) {
            await new Promise(r => setTimeout(r, 1000))
            const q = await queryPrivateWorkerTask(worker.endpointUrl, subTaskId, worker.authToken)
            if (q.ok && q.task) {
              if (q.task.status === 'completed') {
                results.push({
                  lectureName: lecture.lectureName,
                  ok: true,
                  path: worker.storageMode === 'server_local' ? destPath : undefined,
                  cloudPath: worker.storageMode === 'server_local' ? undefined : destPath
                })
                isFinished = true
                break
              }
              if (q.task.status === 'failed') {
                results.push({ lectureName: lecture.lectureName, ok: false, error: q.task.error })
                isFinished = true
                break
              }
              if (taskId) {
                emitToRenderer('canvas:ppt-progress', {
                  taskId, ivsVideoId: realIvsVideoId, current: i, total,
                  phase: `${lecture.lectureName} 远端合成转存中…`, lectureName: lecture.lectureName
                })
              }
            }
          }
          if (!isFinished) {
            results.push({ lectureName: lecture.lectureName, ok: false, error: '等待远端合成超时' })
          }
          if (taskId) {
            const lastRes = results[results.length - 1]
            emitCanvasTaskSnapshot({
              taskId,
              state: 'downloading',
              received: i + 1,
              total,
              unit: 'count',
              message: lastRes?.ok ? `${lecture.lectureName} 完成` : `${lecture.lectureName} 失败`
            })
            emitToRenderer('canvas:ppt-progress', {
              taskId, ivsVideoId: realIvsVideoId, current: i + 1, total,
              phase: lastRes?.ok ? `${lecture.lectureName} 完成` : `${lecture.lectureName} 失败`,
              lectureName: lecture.lectureName
            })
          }
        } catch (lecErr) {
          const msg = lecErr instanceof Error ? lecErr.message : String(lecErr)
          results.push({ lectureName: lecture.lectureName, ok: false, error: msg })
          if (taskId) {
            emitToRenderer('canvas:ppt-progress', {
              taskId, ivsVideoId: 0, current: i + 1, total,
              phase: `${lecture.lectureName} 失败`, lectureName: lecture.lectureName
            })
          }
        }
      }
      if (taskId) {
        const failedCount = results.filter(r => !r.ok).length
        emitCanvasTaskSnapshot({
          taskId,
          state: failedCount === total && total > 0 ? 'error' : 'done',
          received: total,
          total,
          unit: 'count',
          message: failedCount > 0 ? `完成 ${total - failedCount}/${total} 讲（${failedCount} 讲失败）` : '中转下载完成'
        })
        emitToRenderer('canvas:ppt-progress', { taskId, ivsVideoId: 0, current: total, total, phase: '中转下载完成' })
      }
      return { ok: true, results }
    }

    if (taskId) {
      emitCanvasTaskSnapshot({
        taskId,
        state: 'downloading',
        received: 0,
        total,
        unit: 'count',
        fileName: `${opts.courseName} PPT 课件 (${total}讲)`,
        courseName: opts.courseName,
        transferKind: 'course-download',
        canPause: false,
        message: '开始下载PPT课件…'
      })
      emitToRenderer('canvas:ppt-progress', { taskId, ivsVideoId: 0, current: 0, total, phase: '开始下载PPT课件…' })
    }

    for (let i = 0; i < opts.lectures.length; i++) {
      const lecture = opts.lectures[i]
      if (taskId) {
        emitToRenderer('canvas:ppt-progress', {
          taskId, ivsVideoId: lecture.refId ?? (Number(lecture.ivsVideoId) || 0), current: i, total,
          phase: `下载 ${lecture.lectureName}…`, lectureName: lecture.lectureName
        })
      }
      let result: { ok: boolean; skipped?: boolean; path?: string; cloudPath?: string; error?: string }
      try {
        result = await runPptLecture(
          session, token, lecture,
          { courseName: opts.courseName, destRoot: opts.destRoot, term: opts.term, saveImages: opts.saveImages, privateWorker: opts.privateWorker, source, namingTemplate: opts.namingTemplate },
          { cloudUserToken: opts.cloudUserToken, conflictStrategy: opts.conflictStrategy, cloudDestRoot: opts.cloudDestRoot },
          '', taskId,
          (imgCurrent, imgTotal, phase) => {
            if (!taskId) return
            emitCanvasTaskSnapshot({
              taskId,
              state: 'downloading',
              received: i,
              total,
              unit: 'count',
              message: `${lecture.lectureName} · ${phase} (${imgCurrent}/${imgTotal || 1})`
            })
            emitToRenderer('canvas:ppt-progress', {
              taskId, ivsVideoId: lecture.refId ?? (Number(lecture.ivsVideoId) || 0), current: i, total,
              phase: `${lecture.lectureName} · ${phase}`, lectureName: lecture.lectureName
            })
          }
        )
      } catch (lecErr) {
        result = { ok: false, error: lecErr instanceof Error ? lecErr.message : String(lecErr) }
      }
      results.push({ lectureName: lecture.lectureName, ...result })
      if (taskId) {
        emitCanvasTaskSnapshot({
          taskId,
          state: 'downloading',
          received: i + 1,
          total,
          unit: 'count',
          message: result.skipped ? `${lecture.lectureName} 跳过` : (result.ok ? `${lecture.lectureName} 完成` : `${lecture.lectureName} 失败`)
        })
        emitToRenderer('canvas:ppt-progress', {
          taskId, ivsVideoId: lecture.refId ?? (Number(lecture.ivsVideoId) || 0), current: i + 1, total,
          phase: result.skipped ? `${lecture.lectureName} 跳过` : (result.ok ? `${lecture.lectureName} 完成` : `${lecture.lectureName} 失败`),
          lectureName: lecture.lectureName
        })
      }
    }

    if (taskId) {
      const failedCount = results.filter(r => !r.ok).length
      emitCanvasTaskSnapshot({
        taskId,
        state: failedCount === total && total > 0 ? 'error' : 'done',
        received: total,
        total,
        unit: 'count',
        message: failedCount > 0 ? `完成 ${total - failedCount}/${total} 讲（${failedCount} 讲失败）` : '完成'
      })
      emitToRenderer('canvas:ppt-progress', { taskId, ivsVideoId: 0, current: total, total, phase: '完成' })
    }
    return { ok: true, results }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (opts.taskId) {
      emitCanvasTaskSnapshot({
        taskId: opts.taskId,
        state: 'error',
        received: 0,
        total: opts.lectures.length,
        unit: 'count',
        message: msg
      })
    }
    return { ok: false, error: msg }
  }
}
