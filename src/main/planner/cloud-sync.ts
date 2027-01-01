import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { PersonalPlannerSnapshot, PlannerCloudSyncResult, ScheduleEvent } from '../../shared/types'
import {
  getCachedUserToken,
  getFileDownloadUrl,
  listDirectoryContents,
  uploadLocalFileToCloud
} from '../cloudpan'
import { sjtuSession } from '../session'
import { sanitizeFsName } from '../../shared/utils'
import { formatJournalMarkdownDocument } from './journal-export'
import { getPlannerStore } from './planner-store'

const CLOUD_PLANNER_FOLDER_NAME = '个人日程与日记'
const CLOUD_SNAPSHOT_FILE_NAME = 'planner-snapshot.json'

function buildCloudFolderSegments(cloudDestRoot?: string): string[] {
  const cleanRoot = String(cloudDestRoot || '')
    .split(/[\\/]+/)
    .map(s => sanitizeFsName(s.trim()))
    .filter(s => Boolean(s) && s !== '.' && s !== '..')
  return [...cleanRoot, CLOUD_PLANNER_FOLDER_NAME]
}

function isRemoteNotFoundError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err || '')
  return /\b404\b|not[_\s-]*found|no[_\s-]*such|不存在|路径错误|目录不存在|file not exist/i.test(msg)
}

/**
 * 将个人待办与每日日记与交大云盘进行双向增量合并与可读 Markdown 上传同步
 */
export async function syncPlannerWithCloud(opts?: {
  cloudDestRoot?: string
  scheduleEvents?: ScheduleEvent[]
}): Promise<PlannerCloudSyncResult> {
  const userToken = getCachedUserToken()
  if (!userToken) {
    return {
      ok: false,
      uploadedFiles: 0,
      mergedEntries: 0,
      error: '尚未登录交大云盘，请先在账号设置中完成云盘授权'
    }
  }

  const store = getPlannerStore()
  const prevLastSync = store.getSnapshot().lastCloudSyncAt ?? 0
  const folderSegments = buildCloudFolderSegments(opts?.cloudDestRoot)
  const remoteBase = folderSegments.join('/')
  const snapshotRemotePath = `${remoteBase}/${CLOUD_SNAPSHOT_FILE_NAME}`
  let mergedEntries = 0

  // 1. 先尝试探测远端是否已有 planner-snapshot.json，若存在则拉取并按时间戳增量合并（不丢双端新建内容与删除墓碑）
  let hasRemoteSnapshot = false
  try {
    const dirListing = await listDirectoryContents(userToken, folderSegments, 1, 100)
    hasRemoteSnapshot = dirListing.contents.some(
      item => item.type === 'file' && item.name === CLOUD_SNAPSHOT_FILE_NAME
    )
  } catch (err) {
    if (!isRemoteNotFoundError(err)) {
      return {
        ok: false,
        uploadedFiles: 0,
        mergedEntries: 0,
        error: `读取云盘同步目录失败，已中止上传以避免覆盖远端记录：${err instanceof Error ? err.message : String(err)}`
      }
    }
  }

  if (hasRemoteSnapshot) {
    try {
      const downloadUrl = await getFileDownloadUrl(userToken, [...folderSegments, CLOUD_SNAPSHOT_FILE_NAME])
      const resp = await sjtuSession().fetch(downloadUrl, { method: 'GET' })
      if (!resp.ok) {
        return {
          ok: false,
          uploadedFiles: 0,
          mergedEntries: 0,
          error: `拉取云端快照失败 (HTTP ${resp.status})，已中止上传以避免覆盖远端记录`
        }
      }
      const rawJson = await resp.json()
      if (!rawJson || typeof rawJson !== 'object' || Array.isArray(rawJson)) {
        return {
          ok: false,
          uploadedFiles: 0,
          mergedEntries: 0,
          error: '云端快照内容格式异常，已中止上传以避免覆盖远端记录'
        }
      }
      const mergeRes = store.mergeRemoteSnapshot(rawJson)
      if (mergeRes.mergedChanged) {
        mergedEntries = Object.keys(mergeRes.snapshot.journals).length + mergeRes.snapshot.manualTodos.length
      }
    } catch (err) {
      return {
        ok: false,
        uploadedFiles: 0,
        mergedEntries: 0,
        error: `拉取或解析云端快照失败，已中止上传以避免覆盖远端记录：${err instanceof Error ? err.message : String(err)}`
      }
    }
  }

  const tmpDir = mkdtempSync(path.join(tmpdir(), 'sjtu-planner-sync-'))
  let uploadedFiles = 0
  try {
    const syncTs = Date.now()
    const current: PersonalPlannerSnapshot = {
      ...store.getSnapshot(),
      lastCloudSyncAt: syncTs
    }

    const localSnapFile = path.join(tmpDir, CLOUD_SNAPSHOT_FILE_NAME)
    writeFileSync(localSnapFile, JSON.stringify(current, null, 2), 'utf-8')
    await uploadLocalFileToCloud(userToken, localSnapFile, snapshotRemotePath, 'overwrite')
    uploadedFiles++

    // 同步可读的每日 Markdown 文件：基于合并前的 prevLastSync，按时间升序取最多 30 篇，确保超 30 篇时水位不越过未上传篇目
    const allJournalsAsc = Object.values(current.journals).sort(
      (a, b) => a.updatedAt - b.updatedAt || a.dateKey.localeCompare(b.dateKey)
    )
    const dirtyAll =
      allJournalsAsc.length <= 15
        ? allJournalsAsc
        : allJournalsAsc.filter(j => j.updatedAt > prevLastSync)
    const batch = dirtyAll.slice(0, 30)

    for (const entry of batch) {
      const ym = entry.dateKey.slice(0, 7)
      const mdText = formatJournalMarkdownDocument(entry, {
        courses: opts?.scheduleEvents || [],
        todos: current.manualTodos,
        includeCoursesAndTodos: true
      })
      const localMdFile = path.join(tmpDir, `${entry.dateKey}.md`)
      writeFileSync(localMdFile, mdText, 'utf-8')
      const remoteMdPath = `${remoteBase}/${ym}/${entry.dateKey}.md`
      await uploadLocalFileToCloud(userToken, localMdFile, remoteMdPath, 'overwrite')
      uploadedFiles++
    }

    const hasRemainingDirty = dirtyAll.length > batch.length
    const nextWatermark = hasRemainingDirty
      ? Math.max(prevLastSync, batch[batch.length - 1].updatedAt - 1)
      : syncTs
    const finalSnap = store.setLastCloudSyncAt(nextWatermark)
    return {
      ok: true,
      uploadedFiles,
      mergedEntries,
      remotePath: `/${remoteBase}`,
      lastCloudSyncAt: nextWatermark,
      snapshot: finalSnap
    }
  } catch (err) {
    return {
      ok: false,
      uploadedFiles,
      mergedEntries,
      error: err instanceof Error ? err.message : String(err)
    }
  } finally {
    try {
      rmSync(tmpDir, { recursive: true, force: true })
    } catch {
      /* ignore cleanup error */
    }
  }
}
