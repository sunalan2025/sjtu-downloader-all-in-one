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
  /** 预览类型：media=音视频讲次，ppt=讲次PPT课件，document=静态PDF/TXT/MD课件 */
  previewKind?: 'media' | 'ppt' | 'document'
  courseName: string
  term?: string
  categoryName?: string
  taskId: string
  isAudio?: boolean
  /** Canvas 课程 ID（用于按需静默换取 LTI 凭据，彻底消除重扫/重登提示） */
  canvasCourseId?: number | string
  /** 交大录播中台 AI 逐字稿/概要接口所需的 courseId (如 session.courId) */
  videoCourseId?: number | string
  /** Canvas 讲次视频的 ivsVideoId（用于在线预览和抓取该讲 PPT 切片） */
  ivsVideoId?: string
  /** 旁听课程资源 ID（课程级 resourceId，供语音转写与官方概要接口使用） */
  auditedResourceId?: number
  /** 旁听课程 PPT 切片 / 语音转写 / 官方导图接口所需的 vodId (refId) */
  auditedRefId?: number
  /** 旁听课程讲次视频 ID（videoId，无 refId 时的语音转写回退标识） */
  auditedVideoId?: number
  /** Canvas 课程文件里的静态 PDF / TXT / MD 课件信息 */
  documentFile?: {
    fileId?: number
    url: string
    fileName: string
  }
  /** 批量 AI 总结时的讲次/文档去重键（同一讲次多个视角/PPT 只生成一份笔记） */
  summaryDedupeKey?: string
  candidateFileNames: string[]
}

export interface AcademicItemDetail {
  kind: 'announcement' | 'grade' | 'discussion' | 'quiz' | 'page'
  courseId?: number
  courseName: string
  title: string
  subtitle?: string
  bodyText?: string
  htmlUrl?: string
  pageUrl?: string
  metaRows?: Array<{ label: string; value: string }>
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
  academicDetail?: AcademicItemDetail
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
  /** 只读信息分组（如课程公告/成绩概览/讨论与测验/课程页面），隐藏下载勾选框 */
  readOnly?: boolean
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
