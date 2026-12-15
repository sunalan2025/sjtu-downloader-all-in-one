import type React from 'react'
import { type TriState } from '../../components/DownloadUI'
import type { CourseViewMode } from '../../store/app'
import type { DownloadMode } from '@shared/types'
import { type VideoPerspective } from '../../components/FloatingCommandIsland'

export type IslandChipKey = 'files' | 'videos' | 'assignments' | 'pptPdf'

// ─────────────────────────────────────────────────────────────
// Netdisk Navigation Interfaces
// ─────────────────────────────────────────────────────────────

export interface NetdiskNavState {
  level: 'root' | 'course' | 'category'
  courseId?: number | string
  categoryId?: string
}

export interface AssignmentItemMeta {
  hasSubmission: boolean
  submittedAt?: string
  submissionScore?: number
  submissionGrade?: string
  pointsPossible?: number
  dueAt?: string
  teacherAttachmentCount: number
  submissionFileCount: number
}

export interface LecturePreviewMeta {
  platform: 'canvas' | 'audited' | 'cnmooc'
  courseName: string
  term?: string
  categoryName?: string
  taskId: string
  isAudio?: boolean
  /** 交大录播中台 AI 逐字稿/概要接口所需的 courseId (如 session.courId) */
  videoCourseId?: number | string
  /** 旁听课程 PPT 切片接口所需的 vodId (refId) */
  auditedRefId?: number
  candidateFileNames: string[]
}

export interface NetdiskFileItem {
  id: string
  name: string
  size?: number
  type?: string
  date?: string
  selected: boolean
  onToggle: () => void
  onDownload?: () => void
  onDownloadSingle?: () => void
  renderExtra?: React.ReactNode
  disabled?: boolean
  disabledReason?: string
  details?: string
  assignmentMeta?: AssignmentItemMeta
  lecturePreview?: LecturePreviewMeta
}

export interface NetdiskCategoryItem {
  id: string
  name: string
  chipKey?: IslandChipKey
  icon?: 'folder' | 'video' | 'file' | 'presentation' | 'audio' | 'assignment' | React.ReactNode
  badge?: string
  state: TriState
  onToggle: () => void
  items: NetdiskFileItem[]
  itemUnit?: string
  isLoading?: boolean
  loadingMessage?: string
  emptyMessage?: string
  onEnter?: () => void
  renderExtra?: React.ReactNode
  disabled?: boolean
  disabledReason?: string
}

/** 规范化解析分类所属的动作岛芯片（唯一事实来源，避免模糊嗅探错误分类） */
export function resolveCategoryChipKey(cat: NetdiskCategoryItem): IslandChipKey {
  if (cat.chipKey) return cat.chipKey
  const id = cat.id.toLowerCase()
  const name = cat.name.toLowerCase()
  if (id.includes('video') || name.includes('视频') || name.includes('音频') || id === 'teacher' || id === 'ppt') return 'videos'
  if (id.includes('assign') || name.includes('作业')) return 'assignments'
  if (
    id.includes('ppt_pdf') ||
    id.includes('ppt-pdf') ||
    name.includes('讲义') ||
    (id.includes('ppt') && !name.includes('视频') && !name.includes('实录'))
  )
    return 'pptPdf'
  return 'files'
}

export interface NetdiskCourseItem {
  id: number | string
  name: string
  code?: string
  term?: string
  teacher?: string
  badge?: string
  state: TriState
  itemCount: number
  totalBytes?: number
  categories: NetdiskCategoryItem[]
  onToggle: () => void
  onToggleCategory?: (categoryId: string, on: boolean) => void
  onEnter?: () => void
  onHover?: () => void
  onVisible?: () => void
  isLoading?: boolean
  loadingMessage?: string
  summary?: {
    done: number
    downloading: number
    errors: number
    inflight?: number
    total: number
  }
  perspective?: VideoPerspective
  onPerspectiveChange?: (perspective: VideoPerspective) => void
  hasPptPdf?: boolean
  onTogglePptPdf?: (enabled: boolean) => void
  onDownload?: () => void
}

export interface NetdiskCourseExplorerProps {
  courses: NetdiskCourseItem[]
  viewMode: CourseViewMode
  navState: NetdiskNavState
  onNavigate: (next: NetdiskNavState) => void
  emptyPlaceholder?: React.ReactNode
  groupByTerm?: boolean
  onDownloadSingle?: (item: NetdiskFileItem, course?: NetdiskCourseItem, category?: NetdiskCategoryItem) => void
  onDownloadEntries?: (files: NetdiskFileItem[]) => void
  onDownloadCourse?: (course: NetdiskCourseItem) => void
  /** 页面级批量下载提交入口（悬浮岛「立即下载」主按钮）。
   *  [Bug Fix] 原先岛的按钮在旁听/好大学页无任何回调可走（onDownloadCourse 与
   *  course.onDownload 均未接线）→ 点击无反应。各页必须传入自己的提交函数
   *  （如 AuditedCourses.onDownload / CnmoocBrowser.onDownload）。 */
  onStartDownload?: () => void
  perspective?: VideoPerspective
  onPerspectiveChange?: (perspective: VideoPerspective) => void
  hasPptPdf?: boolean
  onTogglePptPdf?: (enabled: boolean) => void
  downloadMode?: DownloadMode
  onViewModeChange?: (mode: CourseViewMode) => void
  /** 是否隐藏底栏动作岛的分类芯片组（极简模式） */
  hideCategoryChips?: boolean
  /** 课程列表级搜索（与统一 Finder 顶栏的智能搜索框绑定） */
  courseQuery?: string
  onCourseQueryChange?: (query: string) => void
  courseSearchPlaceholder?: string
  /** 课程筛选为空时的占位内容（保持统一顶栏常驻不卸载） */
  emptySearchPlaceholder?: React.ReactNode
  /** 顶栏左侧紧邻面包屑的轻量附属控件（如 Canvas 根目录学期下拉） */
  toolbarLeading?: React.ReactNode
  /** 顶栏右侧状态提示（如正在扫描） */
  toolbarStatus?: React.ReactNode
  /** 顶栏右侧下载控制区（如全局暂停/继续/取消） */
  toolbarControls?: React.ReactNode
  /** 「⋯」更多菜单中的页面专属扩展项 */
  moreMenuExtra?: (closeMenu: () => void) => React.ReactNode
  /** 外部扩展筛选是否处于激活态（用于「⋯」按钮指示点） */
  hasActiveExtraFilter?: boolean
}
