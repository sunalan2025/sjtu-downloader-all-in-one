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
  const folderSegments = buildCloudFolderSegments(opts?.cloudDestRoot)
  const remoteBase = folderSegments.join('/')
  const snapshotRemotePath = `${remoteBase}/${CLOUD_SNAPSHOT_FILE_NAME}`
  let mergedEntries = 0

  // 1. 先尝试探测远端是否已有 planner-snapshot.json，若存在则拉取并按时间戳增量合并（不丢双端新建内容）
  try {
    const dirListing = await listDirectoryContents(userToken, folderSegments, 1, 100)
    const hasRemoteSnapshot = dirListing.contents.some(
      item => item.type === 'file' && item.name === CLOUD_SNAPSHOT_FILE_NAME
    )
    if (hasRemoteSnapshot) {
      const downloadUrl = await getFileDownloadUrl(userToken, [...folderSegments, CLOUD_SNAPSHOT_FILE_NAME])
      const resp = await sjtuSession().fetch(downloadUrl, { method: 'GET' })
      if (resp.ok) {
        const rawJson = await resp.json()
        const mergeRes = store.mergeRemoteSnapshot(rawJson)
        if (mergeRes.mergedChanged) {
          mergedEntries = Object.keys(mergeRes.snapshot.journals).length + mergeRes.snapshot.manualTodos.length
        }
      }
    }
  } catch {
    // 远端目录或快照尚不存在时属于首次同步，直接继续上传本地快照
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

    // 同步可读的每日 Markdown 文件（近期 30 篇，或上次同步后修改过的篇目）
    const lastSync = store.getSnapshot().lastCloudSyncAt ?? 0
    const allJournals = Object.values(current.journals).sort((a, b) => b.dateKey.localeCompare(a.dateKey))
    const dirtyJournals = allJournals.filter(j => j.updatedAt > lastSync || allJournals.length <= 15).slice(0, 30)

    for (const entry of dirtyJournals) {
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

    const finalRes = store.mergeRemoteSnapshot(current, syncTs)
    return {
      ok: true,
      uploadedFiles,
      mergedEntries,
      remotePath: `/${remoteBase}`,
      lastCloudSyncAt: syncTs,
      snapshot: finalRes.snapshot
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
