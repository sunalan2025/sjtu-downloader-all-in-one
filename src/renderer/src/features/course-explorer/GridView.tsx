import { TriCheckbox, formatBytes, MacOSFolderIcon, MacOSDocumentIcon, MacOSCircleCheckbox } from '../../components/DownloadUI'
import { Spinner } from '../../components/Spinner'
import type { DownloadMode } from '@shared/types'
import { formatDate } from '@shared/utils'
import { type VideoPerspective } from '../../components/FloatingCommandIsland'
import { NetdiskCourseItem, NetdiskNavState, NetdiskCategoryItem, NetdiskFileItem } from './model'
import { useCategoryViewLogic, getTermTriState, toggleTermCourses } from './shared'
import { CourseSelectionSurface, selectableCourses, selectableCategories, selectableFiles } from './Selection'

// ─────────────────────────────────────────────────────────────
// 1. GridView (网格大图标视图)
// ─────────────────────────────────────────────────────────────

export function CourseCard({ course, onNavigate }: { course: NetdiskCourseItem; onNavigate: (next: NetdiskNavState) => void }) {
  const c = course
  const isSelected = c.state !== 'none'
  return (
    <div
      key={c.id}
      data-selection-id={String(c.id)}
      data-course-id={String(c.id)}
      tabIndex={-1}
      onClick={() => c.onToggle()}
      onDoubleClick={e => {
        e.stopPropagation()
        c.onEnter?.()
        onNavigate({ level: 'course', courseId: c.id })
      }}
      onMouseEnter={() => {
        c.onHover?.()
      }}
      className={`drive-card group cursor-pointer select-none ${
        isSelected ? 'bg-accent/10 ring-1 ring-inset ring-accent/30' : ''
      }`}
      title={`${c.name} · 单击切换全课勾选 · 双击进入查看`}
    >
      {/* macOS 风格圆圈复选框 (左上角) */}
      <div
        data-selection-ignore className="absolute top-2 left-2 z-10"
        onClick={e => {
          e.stopPropagation()
          c.onToggle()
        }}
      >
        <MacOSCircleCheckbox
          state={c.state}
          size="sm"
          className={isSelected ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'}
        />
      </div>

      {/* 居中 macOS 风格大文件夹 (64px) */}
      <div className="flex h-16 w-16 items-center justify-center transition-transform duration-150 group-hover:scale-105 shrink-0">
        <MacOSFolderIcon size={64} />
      </div>

      {/* 居中标题与副标 (对齐云盘 drive-card 字体与基线) */}
      <span
        className={`w-full line-clamp-2 min-h-10 break-all text-center text-sm font-medium ${
          isSelected ? 'text-accent font-semibold' : 'text-text-1'
        }`}
        title={c.name}
      >
        {c.name}
      </span>
      <span className="w-full truncate text-center text-xs text-text-3 font-sans tabular-nums">
        {c.teacher ? (c.itemCount > 0 ? `${c.teacher} · ${c.itemCount} 项` : c.teacher) : c.itemCount > 0 ? `${c.itemCount} 项` : '课程文件夹'}
      </span>
    </div>
  )
}

export function GridView({
  courses,
  currentCourse,
  currentCategory,
  navState,
  onNavigate,
  groupByTerm = true,
  onDownloadSingle,
  onInspectFile,
  onPreviewLecture,
  onDownloadCourse: _onDownloadCourse,
  perspective,
  onPerspectiveChange,
  showToast,
  hasSelection,
  downloadMode
}: {
  courses: NetdiskCourseItem[]
  currentCourse?: NetdiskCourseItem
  currentCategory?: NetdiskCategoryItem
  navState: NetdiskNavState
  onNavigate: (next: NetdiskNavState) => void
  groupByTerm?: boolean
  onDownloadSingle?: (item: NetdiskFileItem, course?: NetdiskCourseItem, category?: NetdiskCategoryItem) => void
  onInspectFile?: (item: NetdiskFileItem) => void
  onPreviewLecture?: (item: NetdiskFileItem) => void
  onDownloadCourse?: (course: NetdiskCourseItem) => void
  perspective?: VideoPerspective
  onPerspectiveChange?: (perspective: VideoPerspective) => void
  showToast?: (text: string, type?: 'success' | 'info') => void
  hasSelection?: boolean
  downloadMode?: DownloadMode
}) {
  const {
    isSelected,
    termGroups,
    displayedItems,
    handleSingleDownload,
    actionLabels
  } = useCategoryViewLogic({
    courses,
    currentCourse,
    currentCategory,
    groupByTerm,
    hasSelection,
    onDownloadSingle,
    perspective,
    onPerspectiveChange,
    showToast,
    downloadMode
  })

  // 根目录：展示课程大文件夹网格
  if (navState.level === 'root' || !currentCourse) {
    return (
      <CourseSelectionSurface key={JSON.stringify(courses.map(course => String(course.id)))} label="课程网格" items={selectableCourses(termGroups ? termGroups.flatMap(group => group.items) : courses)}
        onOpen={id => { const course = courses.find(c => String(c.id) === id); if (course) { course.onEnter?.(); onNavigate({ level: 'course', courseId: course.id }) } }}
        className={`h-full overflow-y-auto px-2 py-1.5 ${isSelected ? 'pb-28' : 'pb-6'}`}>
        {termGroups ? (
          <div className="space-y-6">
            {termGroups.map(group => {
              const termState = getTermTriState(group.items)
              return (
                <div key={group.term} className="space-y-3">
                  <div data-selection-ignore className="flex items-center justify-between border-b border-bd pb-2 px-1">
                    <div className="flex items-center gap-2.5">
                      <span
                        role="checkbox"
                        aria-checked={termState === 'some' ? 'mixed' : termState === 'all'}
                        tabIndex={0}
                        onClick={() => toggleTermCourses(group.items, termState)}
                        onKeyDown={e => {
                          if (e.key === ' ' || e.key === 'Enter') {
                            e.preventDefault()
                            toggleTermCourses(group.items, termState)
                          }
                        }}
                        className="cursor-pointer shrink-0"
                        title={termState === 'all' ? '取消本学期全选' : '全选本学期课程'}
                      >
                        <TriCheckbox state={termState} size="sm" />
                      </span>
                      <h3 className="text-xs font-bold text-text-1">{group.term}</h3>
                      <span className="rounded-full bg-accent/10 px-2 py-0.5 text-2xs font-semibold text-accent">
                        {group.items.length} 门课程
                      </span>
                    </div>
                    <div className="flex items-center gap-2 select-none">
                      <button
                        type="button"
                        onClick={() => toggleTermCourses(group.items, termState)}
                        className="text-2xs text-text-3 hover:text-accent font-medium transition-colors cursor-pointer"
                      >
                        {termState === 'all' ? '取消全选' : '全选本学期'}
                      </button>
                    </div>
                  </div>
                  <div className="drive-grid">
                    {group.items.map(c => (
                      <CourseCard key={c.id} course={c} onNavigate={onNavigate} />
                    ))}
                  </div>
                </div>
              )
            })}
          </div>
        ) : (
          <div className="drive-grid">
            {courses.map(c => (
              <CourseCard key={c.id} course={c} onNavigate={onNavigate} />
            ))}
          </div>
        )}
      </CourseSelectionSurface>
    )
  }

  // 课程级目录：直接展示二级分类文件夹网格（完全对齐交大云盘，彻底去除重复头卡片）
  if (navState.level === 'course' || !currentCategory) {
    return (
      <CourseSelectionSurface label="课程分类网格" items={selectableCategories(currentCourse.categories)}
        onOpen={id => {
          const cat = currentCourse.categories.find(c => c.id === id)
          cat?.onEnter?.()
          onNavigate({ level: 'category', courseId: currentCourse.id, categoryId: id })
        }}
        className={`h-full overflow-y-auto px-2 py-1.5 ${isSelected ? 'pb-28' : 'pb-4'}`}>
        {currentCourse.categories.length === 0 ? (
          <div className="py-12 text-center text-xs text-text-3 flex items-center justify-center gap-2">
            {currentCourse.isLoading ? (
              <>
                <Spinner size={14} />
                <span>{currentCourse.loadingMessage || '正在扫描内容…'}</span>
              </>
            ) : (
              <span>该课程下暂无资源目录</span>
            )}
          </div>
        ) : (
          <div className="drive-grid pb-6">
            {currentCourse.categories.map(cat => {
              const isCatSelected = cat.state !== 'none'
              return (
                <div
                  key={cat.id}
                  data-selection-id={cat.id}
                  tabIndex={-1}
                  onClick={() => cat.onToggle()}
                  onDoubleClick={e => {
                    e.stopPropagation()
                    cat.onEnter?.()
                    onNavigate({ level: 'category', courseId: currentCourse.id, categoryId: cat.id })
                  }}
                  className={`drive-card group cursor-pointer select-none ${
                    isCatSelected ? 'bg-accent/10 ring-1 ring-inset ring-accent/30' : ''
                  }`}
                  title={`${cat.name} · 单击切换整章勾选 · 双击进入查看`}
                >
                  {/* macOS 风格圆圈复选框 (左上角；只读学业分组不显示下载复选框) */}
                  {!cat.readOnly && (
                    <div
                      data-selection-ignore className="absolute top-2 left-2 z-10"
                      onClick={e => {
                        e.stopPropagation()
                        cat.onToggle()
                      }}
                    >
                      <MacOSCircleCheckbox
                        state={cat.state}
                        size="sm"
                        className={isCatSelected ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'}
                      />
                    </div>
                  )}

                  {/* 居中大文件夹图标 (64px) */}
                  <div className="flex h-16 w-16 items-center justify-center transition-transform duration-150 group-hover:scale-105 shrink-0">
                    <MacOSFolderIcon size={64} />
                  </div>

                  {/* 居中标题与副标 */}
                  <span
                    className={`w-full line-clamp-2 min-h-10 break-all text-center text-sm font-medium ${
                      isCatSelected ? 'text-accent font-semibold' : 'text-text-1'
                    }`}
                  >
                    {cat.name}
                  </span>
                  <span className="w-full truncate text-center text-xs text-text-3 font-sans tabular-nums">
                    {cat.items.length} {cat.itemUnit || (cat.chipKey === 'videos' ? '讲视频' : cat.chipKey === 'assignments' ? '项作业' : '个文件')}
                  </span>
                </div>
              )
            })}
          </div>
        )}
      </CourseSelectionSurface>
    )
  }

  // 三级分类目录：对齐云盘 drive-grid / drive-card
  return (
    <CourseSelectionSurface label="课件网格" items={selectableFiles(displayedItems)}
      onOpen={id => {
        const item = displayedItems.find(item => item.id === id)
        if (!item || item.disabled) return
        if (item.lecturePreview && onPreviewLecture) onPreviewLecture(item)
        else onInspectFile?.(item)
      }}
      className={`h-full overflow-y-auto px-2 py-1.5 ${isSelected ? 'pb-28' : 'pb-4'}`}>
      {displayedItems.length === 0 ? (
        <div className="py-12 text-center text-xs text-text-3 flex items-center justify-center gap-2">
          {currentCategory.isLoading ? (
            <>
              <Spinner size={14} />
              <span>{currentCategory.loadingMessage || '正在加载文件…'}</span>
            </>
          ) : (
            <span>{currentCategory.emptyMessage || '该分类下暂无资源'}</span>
          )}
        </div>
      ) : (
        <div className="drive-grid pb-6 select-none">
          {displayedItems.map(item => (
            <div
              key={item.id}
              data-selection-id={item.id}
              tabIndex={-1}
              onClick={() => {
                if (item.disabled) return
                if (item.academicDetail) {
                  onInspectFile?.(item)
                  return
                }
                item.onToggle()
              }}
              onDoubleClick={() => {
                if (item.disabled) return
                if (item.lecturePreview && onPreviewLecture) {
                  onPreviewLecture(item)
                } else {
                  onInspectFile?.(item)
                }
              }}
              className={`drive-card group select-none ${
                item.disabled
                  ? 'opacity-50 cursor-not-allowed hover:bg-transparent'
                  : 'cursor-pointer ' +
                    (item.selected ? 'bg-accent/10 ring-1 ring-inset ring-accent/30' : '')
              }`}
              title={
                item.disabled
                  ? item.disabledReason
                  : item.academicDetail
                    ? `${item.name} · 点击查看内容`
                    : item.assignmentMeta
                      ? `${item.name}\n作业全量归档（含题目说明与评语.md、题目附件${item.assignmentMeta.teacherAttachmentCount > 0 ? ` [${item.assignmentMeta.teacherAttachmentCount}个]` : ''}、本人提交原件${item.assignmentMeta.submissionFileCount > 0 ? ` [${item.assignmentMeta.submissionFileCount}个]` : ''}）\n${item.assignmentMeta.hasSubmission ? (item.assignmentMeta.submissionScore !== undefined ? `得分: ${item.assignmentMeta.submissionScore}分` : '已提交待批改') : '未提交'}${item.assignmentMeta.dueAt ? `\n截止时间: ${formatDate(item.assignmentMeta.dueAt)}` : ''}`
                      : `${item.name} · 单击切换勾选 · 双击查看详情`
              }
            >
              {/* macOS 风格圆圈复选框 (左上角；只读学业条目不显示下载复选框) */}
              {!item.academicDetail && (
                <div
                  data-selection-ignore className="absolute top-2 left-2 z-10"
                  onClick={e => {
                    e.stopPropagation()
                    if (!item.disabled) item.onToggle()
                  }}
                >
                  <MacOSCircleCheckbox
                    checked={item.selected}
                    size="sm"
                    className={item.selected ? 'opacity-100' : 'opacity-0 group-hover:opacity-100 group-focus-within:opacity-100'}
                  />
                </div>
              )}

              {/* 悬停即现快捷操作（右上角：AI 总结/预览 + 下载；学业条目仅显示查看内容） */}
              {!item.disabled && !item.academicDetail && (
                <div className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 transition-all absolute top-2 right-2 z-10 flex items-center gap-1">
                  {item.lecturePreview && onPreviewLecture && (
                    <button
                      type="button"
                      data-testid="lecture-ai-preview-btn"
                      title="打开视频预览、逐字稿与 AI 课堂总结"
                      onClick={e => {
                        e.stopPropagation()
                        onPreviewLecture(item)
                      }}
                      className="inline-flex items-center px-1.5 py-0.5 rounded-md border border-bd bg-surface-1/95 text-text-2 text-[11px] font-medium shadow-sm hover:border-accent/40 hover:text-accent active:scale-95 cursor-pointer"
                    >
                      AI 总结
                    </button>
                  )}
                  <button
                    type="button"
                    data-testid="single-download-btn"
                    title={`${actionLabels.ctaPrefix} ${item.name}`}
                    onClick={e => {
                      e.stopPropagation()
                      handleSingleDownload(item)
                    }}
                    className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md bg-accent text-white text-[11px] font-medium shadow-sm hover:bg-accent-light active:scale-95 cursor-pointer"
                  >
                    {actionLabels.iconType === 'upload' ? (
                      <svg
                        className="h-2.5 w-2.5"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <path d="M12 19V6m0 0l-4 4m4-4l4 4M4 3h16" />
                      </svg>
                    ) : actionLabels.iconType === 'both' ? (
                      <span className="text-[9px] leading-none">☁️⬇</span>
                    ) : (
                      <svg
                        className="h-2.5 w-2.5"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.5"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      >
                        <path d="M12 3v13m0 0l-4-4m4 4l4-4M4 21h16" />
                      </svg>
                    )}
                    <span>{actionLabels.quickActionText}</span>
                  </button>
                </div>
              )}

              {/* 居中大文档图标 (64px) */}
              <div className="flex h-16 w-16 items-center justify-center transition-transform duration-150 group-hover:scale-105 shrink-0">
                <MacOSDocumentIcon filename={item.name} type={item.type} size={64} />
              </div>

              {/* 居中文件名与副标 (对齐云盘 drive-card) */}
              <span
                className={`w-full line-clamp-2 min-h-10 break-all text-center text-sm font-medium ${
                  item.disabled ? 'text-text-3' : item.selected ? 'text-accent font-semibold' : 'text-text-1'
                }`}
                title={item.name}
              >
                {item.name}
              </span>
              {item.assignmentMeta ? (
                <div className="text-xs flex flex-col items-center justify-center w-full font-sans tabular-nums leading-tight">
                  <span className={`truncate max-w-full font-medium ${item.assignmentMeta.hasSubmission ? 'text-emerald-600 dark:text-emerald-400' : 'text-amber-600 dark:text-amber-400'}`}>
                    {item.assignmentMeta.hasSubmission
                      ? (item.assignmentMeta.submissionScore !== undefined ? `已提交 · ${item.assignmentMeta.submissionScore}分` : '已提交待批改')
                      : '未提交'}
                  </span>
                  <span className="text-text-3 truncate max-w-full text-[11px] mt-0.5">
                    {item.assignmentMeta.submissionFileCount}原件 · {item.assignmentMeta.teacherAttachmentCount}附件
                  </span>
                </div>
              ) : (
                <span className="w-full truncate text-center text-xs text-text-3 font-sans tabular-nums">
                  {item.disabledReason || (item.size ? formatBytes(item.size) : item.date || '文件')}
                </span>
              )}

              {item.renderExtra && (
                <div data-selection-ignore className="mt-1 w-full" onClick={e => e.stopPropagation()}>
                  {item.renderExtra}
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </CourseSelectionSurface>
  )
}
