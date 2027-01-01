import { useEffect, useState } from 'react'
import { useToast } from '../../hooks/useToast'
import { Toast } from '../../components/Toast'
import { Spinner } from '../../components/Spinner'
import { FileTypeBadge, formatBytes } from '../../components/DownloadUI'
import { useAppStore, useEffectiveProgress } from '../../store/app'
import type { DownloadMode } from '@shared/types'
import { formatDate, getDownloadActionLabels } from '@shared/utils'
import { getFileExtension, isAudioFile, isVideoFile } from '../file-manager/files'
import { NetdiskCourseItem, NetdiskCategoryItem, NetdiskFileItem } from './model'
import { dispatchSingleDownload } from './shared'
import { LecturePreviewModal } from './LecturePreviewModal'

export interface FileDetailInspectorProps {
  item: NetdiskFileItem
  course?: NetdiskCourseItem
  category?: NetdiskCategoryItem
  onClose: () => void
  onDownloadSingle?: (item: NetdiskFileItem, course?: NetdiskCourseItem, category?: NetdiskCategoryItem) => void
  hasSelection?: boolean
  downloadMode?: DownloadMode
  /** 嵌入外层 Dialog 弹窗时隐藏重复标题栏与关闭按钮，并自适应全宽 */
  inDialog?: boolean
  /** 交由外层顶层预览弹窗打开（避免弹窗套弹窗） */
  onOpenPreview?: (item: NetdiskFileItem) => void
}

export function FileDetailInspector({
  item,
  course,
  category,
  onClose,
  onDownloadSingle,
  hasSelection,
  downloadMode: _downloadMode,
  inDialog = false,
  onOpenPreview
}: FileDetailInspectorProps) {
  const { toast, showToast, hideToast } = useToast(2500)
  const [previewOpen, setPreviewOpen] = useState(false)
  const itemProgress = useEffectiveProgress(item.id)
  const hasActiveProgress = Boolean(
    itemProgress &&
      (itemProgress.state === 'downloading' ||
        itemProgress.state === 'pending' ||
        itemProgress.state === 'error' ||
        itemProgress.state === 'paused')
  )
  const storeDownloadMode = useAppStore(s => s.downloadMode)
  const effectiveStoreMode = typeof useAppStore.getState === 'function' ? useAppStore.getState().downloadMode : storeDownloadMode
  const activeDownloadMode = _downloadMode ?? effectiveStoreMode ?? storeDownloadMode ?? 'local'
  const actionLabels = getDownloadActionLabels(activeDownloadMode)

  const handleDownloadSingle = () => {
    dispatchSingleDownload({
      item,
      course,
      category,
      onDownloadSingle,
      actionLabels,
      showToast
    })
  }

  const ext = getFileExtension(item.name, item.type)
  const isVideo = isVideoFile(item)
  const isAudio = isAudioFile(item)
  const academic = item.academicDetail
  const [loadedPageBody, setLoadedPageBody] = useState<string | null>(null)
  const [loadingPageBody, setLoadingPageBody] = useState(false)

  useEffect(() => {
    setLoadedPageBody(null)
    if (!academic || academic.kind !== 'page' || academic.bodyText || !academic.courseId || !academic.pageUrl) {
      setLoadingPageBody(false)
      return
    }
    if (!window.api?.canvas?.getPage) return
    let active = true
    setLoadingPageBody(true)
    void window.api.canvas
      .getPage(academic.courseId, academic.pageUrl)
      .then(res => {
        if (!active) return
        if (res.ok && res.page) {
          setLoadedPageBody(res.page.bodyText || '（页面正文为空）')
        } else {
          setLoadedPageBody(res.error || '未能读取页面正文')
        }
      })
      .catch(err => {
        if (!active) return
        setLoadedPageBody(err instanceof Error ? err.message : '读取页面正文失败')
      })
      .finally(() => {
        if (active) setLoadingPageBody(false)
      })
    return () => {
      active = false
    }
  }, [academic])

  if (academic) {
    const kindLabelMap: Record<typeof academic.kind, string> = {
      announcement: '课程公告',
      grade: '成绩概览',
      discussion: '讨论区',
      quiz: '在线测验',
      page: '课程页面'
    }
    const displayBody = academic.bodyText || loadedPageBody
    const openAcademicExternal = async (): Promise<void> => {
      if (!academic.htmlUrl) return
      try {
        const res = await window.api.openExternal(academic.htmlUrl)
        if (res && !res.ok) {
          showToast(res.error || '无法打开网页链接', 'error')
        }
      } catch (err) {
        showToast(err instanceof Error ? err.message : '无法打开网页链接', 'error')
      }
    }

    return (
      <div
        data-testid="file-detail-inspector"
        className={
          inDialog
            ? 'flex w-full flex-col bg-surface-1 select-none relative'
            : `flex w-80 md:w-96 shrink-0 flex-col bg-surface-1 p-5 overflow-y-auto border-l border-bd select-none h-full relative animate-fadeIn ${hasSelection ? 'pb-24' : ''}`
        }
      >
        {!inDialog && (
          <div className="flex items-center justify-between pb-3 border-b border-bd shrink-0">
            <span className="text-xs font-bold text-text-2">{kindLabelMap[academic.kind]}</span>
            <button
              type="button"
              onClick={onClose}
              className="text-text-4 hover:text-text-1 text-xs p-1 rounded-md hover:bg-surface-3 transition-colors cursor-pointer"
              title="关闭详情面板"
              aria-label="关闭详情面板"
            >
              ✕
            </button>
          </div>
        )}

        <div className="mt-3 mb-2 flex items-center gap-2 shrink-0">
          <span className="rounded-md border border-accent/25 bg-accent/10 px-2 py-0.5 text-2xs font-semibold text-accent">
            {kindLabelMap[academic.kind]}
          </span>
          {academic.subtitle && <span className="text-2xs text-text-3 truncate">{academic.subtitle}</span>}
        </div>

        <h3 className="text-sm font-bold text-text-1 break-words select-text leading-snug mb-3 shrink-0">
          {academic.title}
        </h3>

        {academic.metaRows && academic.metaRows.length > 0 && (
          <div className="w-full rounded-xl border border-bd bg-surface-2/60 p-3 text-left text-xs divide-y divide-bd space-y-1.5 mb-3 shrink-0">
            {academic.metaRows.map(row => (
              <div key={row.label} className="flex justify-between gap-2 pt-1 first:pt-0">
                <span className="text-text-3 shrink-0">{row.label}</span>
                <span className="font-medium text-text-1 text-2xs text-right break-words">{row.value}</span>
              </div>
            ))}
          </div>
        )}

        <div className="flex-1 min-h-[120px] max-h-[340px] overflow-y-auto rounded-xl border border-bd bg-surface-2/40 p-3 text-xs leading-relaxed text-text-2 whitespace-pre-wrap break-words select-text mb-3">
          {loadingPageBody ? (
            <div className="flex items-center justify-center gap-2 py-8 text-text-3">
              <Spinner size={16} />
              <span>正在加载页面内容…</span>
            </div>
          ) : (
            displayBody || '（暂无补充正文说明）'
          )}
        </div>

        <Toast toast={toast} onClose={hideToast} position={inDialog ? 'bottom-wide' : 'bottom-center'} />

        {academic.htmlUrl && (
          <div className="pt-1 shrink-0">
            <button
              type="button"
              onClick={() => void openAcademicExternal()}
              className="w-full flex items-center justify-center gap-2 rounded-xl bg-accent px-4 py-2 text-xs font-semibold text-white shadow-glow-sm hover:bg-accent-light transition-all cursor-pointer"
            >
              <span>在 Canvas 中打开</span>
            </button>
          </div>
        )}
      </div>
    )
  }

  return (
    <div
      data-testid="file-detail-inspector"
      className={
        inDialog
          ? 'flex w-full flex-col bg-surface-1 select-none relative'
          : `flex w-80 md:w-96 shrink-0 flex-col bg-surface-1 p-5 overflow-y-auto border-l border-bd select-none h-full relative animate-fadeIn ${hasSelection ? 'pb-24' : ''}`
      }
    >
      {/* 仅在分栏侧边面板模式下显示自身标题与关闭按钮；弹窗内由外层 Dialog 统一提供唯一出口 */}
      {!inDialog && (
        <div className="flex items-center justify-between pb-3 border-b border-bd shrink-0">
          <span className="text-xs font-bold text-text-2">课件详情与预览</span>
          <button
            type="button"
            onClick={onClose}
            className="text-text-4 hover:text-text-1 text-xs p-1 rounded-md hover:bg-surface-3 transition-colors cursor-pointer"
            title="关闭详情面板"
            aria-label="关闭详情面板"
          >
            ✕
          </button>
        </div>
      )}

      {/* 缩略图与大图标预览 */}
      <div className="my-4 shrink-0">
        {isVideo ? (
          <div className="relative w-full aspect-video rounded-xl overflow-hidden bg-black flex items-center justify-center shadow-md">
            <div className="flex flex-col items-center justify-center text-white/90 gap-2 p-4 text-center">
              <span className="text-4xl">🎬</span>
              <span className="text-xs font-semibold">课堂视频 / 录播课件</span>
              <span className="text-2xs text-white/60">可直接点击下方按钮即时单文件下载</span>
            </div>
          </div>
        ) : isAudio ? (
          <div className="w-full rounded-xl bg-surface-2 p-5 flex flex-col items-center border border-bd shadow-xs">
            <div className="h-16 w-16 rounded-2xl bg-cyan-500/10 text-cyan-500 flex items-center justify-center text-3xl mb-2 shadow-inner">
              🎵
            </div>
            <span className="text-xs font-medium text-text-2">音频课件</span>
          </div>
        ) : (
          <div className="w-full rounded-xl bg-surface-2/60 p-6 flex flex-col items-center justify-center border border-bd shadow-xs">
            <div className="scale-125 mb-2">
              <FileTypeBadge filename={item.name} type={item.type} />
            </div>
            <span className="text-2xs font-mono font-bold text-text-3 uppercase tracking-wider mt-2">{ext || item.type || 'DOCUMENT'}</span>
          </div>
        )}
      </div>

      {/* 文件名 */}
      <h3 className="text-sm font-bold text-text-1 break-all select-text leading-snug mb-3 shrink-0" title={item.name}>
        {item.name}
      </h3>

      {/* 详细元数据表 */}
      <div className="w-full rounded-xl border border-bd bg-surface-2/60 p-3.5 text-left text-xs divide-y divide-bd space-y-2 mb-4 shrink-0 shadow-2xs">
        {course?.name && (
          <div className="flex justify-between py-1">
            <span className="text-text-3">所属课程</span>
            <span className="font-semibold text-text-1 text-2xs truncate max-w-[180px]" title={course.name}>
              {course.name}
            </span>
          </div>
        )}
        {category?.name && (
          <div className="flex justify-between py-1">
            <span className="text-text-3">所属分类</span>
            <span className="font-semibold text-text-1 text-2xs">{category.name}</span>
          </div>
        )}
        {item.assignmentMeta ? (
          <>
            <div className="flex justify-between py-1">
              <span className="text-text-3">作业属性</span>
              <span className="font-semibold text-text-1 text-2xs">全量归档包</span>
            </div>
            <div className="flex justify-between py-1">
              <span className="text-text-3">提交状态</span>
              <span className={`text-2xs font-semibold ${item.assignmentMeta.hasSubmission ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}`}>
                {item.assignmentMeta.hasSubmission
                  ? (item.assignmentMeta.submissionScore !== undefined ? `已提交 · ${item.assignmentMeta.submissionScore}分` : '已提交待批改')
                  : '未提交'}
              </span>
            </div>
            <div className="flex justify-between py-1">
              <span className="text-text-3">包含内容</span>
              <span className="font-medium text-text-2 text-2xs">
                {item.assignmentMeta.submissionFileCount} 个原件 · {item.assignmentMeta.teacherAttachmentCount} 个附件 · 说明.md
              </span>
            </div>
            {item.assignmentMeta.dueAt && (
              <div className="flex justify-between py-1">
                <span className="text-text-3">截止时间</span>
                <span className="font-mono text-text-2 text-2xs">{formatDate(item.assignmentMeta.dueAt)}</span>
              </div>
            )}
          </>
        ) : item.size ? (
          <div className="flex justify-between py-1">
            <span className="text-text-3">文件大小</span>
            <span className="font-mono font-bold text-accent">{formatBytes(item.size)}</span>
          </div>
        ) : null}
        {item.date && (
          <div className="flex justify-between py-1">
            <span className="text-text-3">讲次/时间</span>
            <span className="font-mono text-text-2 text-2xs">{item.date}</span>
          </div>
        )}
        <div className="flex justify-between py-1">
          <span className="text-text-3">状态</span>
          <span className={`text-2xs font-medium ${item.disabled ? 'text-warning' : item.selected ? 'text-accent' : 'text-text-3'}`}>
            {item.disabled ? item.disabledReason || '不可用' : item.selected ? '已加入清单' : '未选择'}
          </span>
        </div>
      </div>

      {item.renderExtra && hasActiveProgress && (
        <div className="w-full mb-4 p-3 rounded-xl bg-surface-2/50 border border-bd text-xs shrink-0">
          <div className="text-2xs font-semibold text-text-3 mb-1.5 uppercase tracking-wider">传输进度</div>
          {item.renderExtra}
        </div>
      )}

      {/* Toast 提示浮条 */}
      <Toast toast={toast} onClose={hideToast} position={inDialog ? 'bottom-wide' : 'bottom-center'} />

      {/* 底部操作区 */}
      <div className="flex flex-col gap-2 mt-auto shrink-0 pt-2">
        {item.lecturePreview && (
          <button
            type="button"
            onClick={() => {
              if (onOpenPreview) onOpenPreview(item)
              else setPreviewOpen(true)
            }}
            className="w-full flex items-center justify-center gap-2 rounded-xl border border-accent/40 bg-accent/10 px-4 py-2 text-xs font-semibold text-accent hover:bg-accent/20 transition-all cursor-pointer"
          >
            <span>
              {item.lecturePreview.previewKind === 'document' ? '预览与 AI 总结' : '预览 · 字幕与 AI 总结'}
            </span>
          </button>
        )}

        <button
          type="button"
          data-testid="file-download-btn"
          disabled={item.disabled}
          onClick={handleDownloadSingle}
          className={`w-full flex items-center justify-center gap-2 rounded-xl px-4 py-2.5 text-xs font-semibold transition-all cursor-pointer ${
            item.disabled
              ? 'bg-surface-3 text-text-4 cursor-not-allowed opacity-60'
              : 'bg-accent text-white shadow-glow-sm hover:bg-accent-light active:scale-[0.98]'
          }`}
        >
          <span>{actionLabels.detailActionText}</span>
        </button>

        <button
          type="button"
          disabled={item.disabled}
          onClick={() => {
            if (item.disabled) return
            item.onToggle()
          }}
          className={`w-full flex items-center justify-center gap-2 rounded-xl px-4 py-2 text-xs font-medium border transition-all cursor-pointer ${
            item.disabled
              ? 'border-bd bg-surface-2 text-text-4 cursor-not-allowed opacity-60'
              : item.selected
                ? 'border-accent/40 bg-accent/10 text-accent hover:bg-accent/20'
                : 'border-bd bg-surface-2 text-text-2 hover:bg-surface-3 hover:text-text-1'
          }`}
        >
          <span>{item.selected ? '✓ 已加入清单 · 点击取消' : '+ 勾选此文件加入清单'}</span>
        </button>
      </div>

      {!inDialog && (
        <LecturePreviewModal
          open={previewOpen}
          onClose={() => setPreviewOpen(false)}
          title={item.name}
          preview={item.lecturePreview}
          isAudio={isAudio}
          onTriggerDownload={item.disabled ? undefined : handleDownloadSingle}
        />
      )}
    </div>
  )
}
