import { useState } from 'react'
import { useToast } from '../../hooks/useToast'
import { Toast } from '../../components/Toast'
import { FileTypeBadge, formatBytes } from '../../components/DownloadUI'
import { useAppStore, useEffectiveProgress } from '../../store/app'
import type { DownloadMode } from '@shared/types'
import { getDownloadActionLabels } from '@shared/utils'
import { NetdiskCourseItem, NetdiskCategoryItem, NetdiskFileItem } from './model'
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
    if (item.disabled) return
    // [Bug Fix] 同 Grid/ListView：无真实直下回调时禁止假"已开始下载"toast
    if (onDownloadSingle) {
      onDownloadSingle(item, course, category)
    } else if (item.onDownload) {
      item.onDownload()
    } else if (item.onDownloadSingle) {
      item.onDownloadSingle()
    } else {
      if (!item.selected) {
        item.onToggle()
      }
      showToast(actionLabels.toastPromptMessage(item.name), 'info')
      return
    }
    showToast(actionLabels.toastMessage(item.name), 'success')
  }

  const ext = item.name.split('.').pop()?.toLowerCase() || ''
  const isVideo = ['mp4', 'mkv', 'mov', 'flv', 'ts', 'webm'].includes(ext) || item.type === 'MP4'
  const isAudio = ['mp3', 'm4a', 'wav', 'aac', 'flac'].includes(ext) || item.type === 'M4A'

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
                <span className="font-mono text-text-2 text-2xs">{item.assignmentMeta.dueAt.slice(0, 16).replace('T', ' ')}</span>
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
      <Toast toast={toast} onClose={hideToast} position="bottom-wide" />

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

      <LecturePreviewModal
        open={previewOpen}
        onClose={() => setPreviewOpen(false)}
        title={item.name}
        preview={item.lecturePreview}
        isAudio={isAudio}
        onTriggerDownload={item.disabled ? undefined : handleDownloadSingle}
      />
    </div>
  )
}
