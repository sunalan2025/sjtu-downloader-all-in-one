import { Fragment } from 'react'
import { TriCheckbox, ItemCheckbox, MacOSFolderIcon, MacOSDocumentIcon, formatBytes } from '../../components/DownloadUI'
import type { DownloadMode } from '@shared/types'
import { formatDate } from '@shared/utils'
import { type VideoPerspective } from '../../components/FloatingCommandIsland'
import { NetdiskCourseItem, NetdiskNavState, NetdiskCategoryItem, NetdiskFileItem } from './model'
import { useCategoryViewLogic, getTermTriState, toggleTermCourses } from './shared'
import { Spinner } from '../../components/Spinner'
import { CourseSelectionSurface, selectableCourses, selectableCategories, selectableFiles } from './Selection'

// ─────────────────────────────────────────────────────────────
// 2. ListView (云盘 drive-row 紧凑单行列表视图)
// ─────────────────────────────────────────────────────────────

export function CourseRow({ course, onNavigate }: { course: NetdiskCourseItem; onNavigate: (next: NetdiskNavState) => void }) {
  const c = course
  const isSelected = c.state !== 'none'
  return (
    <div
      key={c.id}
      role="option"
      aria-selected={isSelected}
      data-selection-id={String(c.id)}
      data-course-id={String(c.id)}
      tabIndex={-1}
      onClick={() => c.onToggle()}
      onDoubleClick={() => {
        c.onEnter?.()
        onNavigate({ level: 'course', courseId: c.id, categoryId: c.categories[0]?.id })
      }}
      onMouseEnter={() => {
        c.onHover?.()
      }}
      className={`drive-row cursor-pointer outline-none select-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent ${
        isSelected ? 'bg-accent/10 ring-1 ring-inset ring-accent/30' : ''
      }`}
      title={`${c.name} · 单击勾选 · 双击进入`}
    >
      <span
        role="checkbox"
        aria-checked={c.state === 'some' ? 'mixed' : c.state === 'all'}
        tabIndex={0}
        onClick={e => {
          e.stopPropagation()
          c.onToggle()
        }}
        onKeyDown={e => {
          if (e.key === ' ' || e.key === 'Enter') {
            e.preventDefault()
            e.stopPropagation()
            c.onToggle()
          }
        }}
        className="shrink-0 cursor-pointer"
      >
        <TriCheckbox state={c.state} size="sm" />
      </span>
      <MacOSFolderIcon size={32} />
      <span className={`min-w-0 flex-1 truncate text-sm font-medium ${isSelected ? 'text-accent font-semibold' : 'text-text-1'}`} title={c.name}>
        {c.name}
      </span>
      <div className="flex shrink-0 items-center gap-4 text-xs text-text-3">
        {(c.term || c.teacher) && (
          <span className="hidden max-w-44 truncate md:block">{c.term || c.teacher}</span>
        )}
        <span className="w-16 text-right tabular-nums">
          {c.itemCount > 0 ? `${c.itemCount} 项` : '文件夹'}
        </span>
        <span className="hidden w-20 text-right font-mono tabular-nums xl:block">
          {c.totalBytes ? formatBytes(c.totalBytes) : '—'}
        </span>
      </div>
    </div>
  )
}

export function ListView({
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

  // 根目录列表（对齐云盘无表头 drive-row 紧凑布局）
  if (navState.level === 'root' || !currentCourse) {
    return (
      <CourseSelectionSurface key={JSON.stringify(courses.map(course => String(course.id)))} label="课程列表" items={selectableCourses(termGroups ? termGroups.flatMap(group => group.items) : courses)}
        onOpen={id => { const course = courses.find(c => String(c.id) === id); if (course) { course.onEnter?.(); onNavigate({ level: 'course', courseId: course.id }) } }}
        className={`h-full overflow-y-auto rounded-xl bg-surface-1 ${isSelected ? 'pb-28' : ''}`}>
        <div>
          {termGroups
            ? termGroups.map(group => {
                const termState = getTermTriState(group.items)
                return (
                  <Fragment key={group.term}>
                    <div data-selection-ignore className="sticky top-0 z-10 flex items-center justify-between border-y border-bd bg-surface-2/90 px-4 py-2 text-xs font-semibold text-text-2 backdrop-blur-xs select-none">
                      <div className="flex items-center gap-2.5">
                        <span
                          role="checkbox"
                          aria-checked={termState === 'some' ? 'mixed' : termState === 'all'}
                          tabIndex={0}
                          onClick={e => {
                            e.stopPropagation()
                            toggleTermCourses(group.items, termState)
                          }}
                          onKeyDown={e => {
                            if (e.key === ' ' || e.key === 'Enter') {
                              e.preventDefault()
                              e.stopPropagation()
                              toggleTermCourses(group.items, termState)
                            }
                          }}
                          className="cursor-pointer shrink-0"
                          title={termState === 'all' ? '取消本学期全选' : '全选本学期课程'}
                        >
                          <TriCheckbox state={termState} size="sm" />
                        </span>
                        <span>{group.term}</span>
                        <span className="text-2xs text-text-3 font-normal">{group.items.length} 门课程</span>
                      </div>
                      <button
                        type="button"
                        onClick={e => {
                          e.stopPropagation()
                          toggleTermCourses(group.items, termState)
                        }}
                        className="text-2xs text-accent hover:underline font-normal cursor-pointer"
                      >
                        {termState === 'all' ? '取消全选' : '全选本学期'}
                      </button>
                    </div>
                    {group.items.map(c => (
                      <CourseRow key={c.id} course={c} onNavigate={onNavigate} />
                    ))}
                  </Fragment>
                )
              })
            : courses.map(c => <CourseRow key={c.id} course={c} onNavigate={onNavigate} />)}
        </div>
      </CourseSelectionSurface>
    )
  }

  // 课程分类列表（对齐云盘无表头 drive-row，统一 MacOSFolderIcon）
  if (navState.level === 'course' || !currentCategory) {
    return (
      <CourseSelectionSurface label="课程分类列表" items={selectableCategories(currentCourse.categories)}
        onOpen={id => {
          const cat = currentCourse.categories.find(c => c.id === id)
          cat?.onEnter?.()
          onNavigate({ level: 'category', courseId: currentCourse.id, categoryId: id })
        }}
        className={`h-full overflow-y-auto rounded-xl bg-surface-1 ${isSelected ? 'pb-28' : ''}`}>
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
          <div>
            {currentCourse.categories.map(cat => {
              const isCatSelected = cat.state !== 'none'
              const unit = cat.itemUnit || (cat.chipKey === 'videos' ? '讲视频' : cat.chipKey === 'assignments' ? '项作业' : '个文件')
              return (
                <div
                  key={cat.id}
                  role="option"
                  aria-selected={isCatSelected}
                  data-selection-id={cat.id}
                  tabIndex={-1}
                  onClick={() => {
                    if (cat.readOnly) {
                      cat.onEnter?.()
                      onNavigate({ level: 'category', courseId: currentCourse.id, categoryId: cat.id })
                      return
                    }
                    cat.onToggle()
                  }}
                  onDoubleClick={e => {
                    e.stopPropagation()
                    cat.onEnter?.()
                    onNavigate({ level: 'category', courseId: currentCourse.id, categoryId: cat.id })
                  }}
                  className={`drive-row cursor-pointer outline-none select-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent ${
                    isCatSelected ? 'bg-accent/10 ring-1 ring-inset ring-accent/30' : ''
                  }`}
                  title={cat.readOnly ? `${cat.name} · 点击查看内容` : `${cat.name} · 单击勾选 · 双击进入`}
                >
                  {cat.readOnly ? (
                    <span className="inline-block w-4 shrink-0" aria-hidden="true" />
                  ) : (
                    <span
                      role="checkbox"
                      aria-checked={cat.state === 'some' ? 'mixed' : cat.state === 'all'}
                      tabIndex={0}
                      onClick={e => {
                        e.stopPropagation()
                        cat.onToggle()
                      }}
                      onKeyDown={e => {
                        if (e.key === ' ' || e.key === 'Enter') {
                          e.preventDefault()
                          e.stopPropagation()
                          cat.onToggle()
                        }
                      }}
                      className="shrink-0 cursor-pointer"
                    >
                      <TriCheckbox state={cat.state} size="sm" />
                    </span>
                  )}
                  <MacOSFolderIcon size={32} />
                  <span className={`min-w-0 flex-1 truncate text-sm font-medium ${isCatSelected ? 'text-accent font-semibold' : 'text-text-1'}`}>
                    {cat.name}
                  </span>
                  <div className="flex shrink-0 items-center gap-4 text-xs text-text-3">
                    <span className="w-20 text-right tabular-nums">{cat.items.length} {unit}</span>
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </CourseSelectionSurface>
    )
  }

  // 具体资源列表（对齐云盘无表头 drive-row，保留悬浮极速下载图标）
  return (
    <CourseSelectionSurface label="课件列表" items={selectableFiles(displayedItems)}
      onOpen={id => {
        const item = displayedItems.find(item => item.id === id)
        if (!item || item.disabled) return
        if (item.lecturePreview && onPreviewLecture) onPreviewLecture(item)
        else onInspectFile?.(item)
      }}
      className={`h-full overflow-y-auto rounded-xl bg-surface-1 ${isSelected ? 'pb-28' : 'pb-4'}`}>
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
        <div>
          {displayedItems.map(item => (
            <div
              key={item.id}
              role="option"
              aria-selected={item.selected}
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
              className={`group drive-row outline-none select-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent ${
                item.selected ? 'bg-accent/10 ring-1 ring-inset ring-accent/30' : ''
              } ${item.disabled ? 'opacity-60 cursor-not-allowed hover:bg-transparent' : 'cursor-pointer'}`}
              title={
                item.disabled
                  ? item.disabledReason
                  : item.academicDetail
                    ? `${item.name} · 点击查看内容`
                    : `${item.name} · 单击勾选 · 双击查看详情`
              }
            >
              <span className="shrink-0" onClick={e => e.stopPropagation()}>
                {item.academicDetail ? (
                  <span className="inline-block w-4" aria-hidden="true" />
                ) : (
                  <ItemCheckbox
                    checked={item.selected}
                    disabled={item.disabled}
                    onChange={() => {
                      if (item.disabled) return
                      item.onToggle()
                    }}
                  />
                )}
              </span>
              <MacOSDocumentIcon filename={item.name} type={item.type} size={32} />
              <div className="min-w-0 flex-1 flex items-center gap-2">
                <span className={`truncate text-sm font-medium ${item.disabled ? 'text-text-3' : item.selected ? 'text-accent font-semibold' : 'text-text-1'}`} title={item.name}>
                  {item.name}
                </span>
                {item.assignmentMeta && (
                  <span className={`shrink-0 rounded px-1.5 py-0.5 text-2xs font-medium border font-sans ${
                    item.assignmentMeta.hasSubmission
                      ? 'bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border-emerald-500/20'
                      : 'bg-amber-500/10 text-amber-600 dark:text-amber-400 border-amber-500/20'
                  }`}>
                    {item.assignmentMeta.hasSubmission
                      ? (item.assignmentMeta.submissionScore !== undefined ? `已提交 · ${item.assignmentMeta.submissionScore}分` : '已提交待批改')
                      : '未提交'}
                  </span>
                )}
                {item.disabledReason && (
                  <span className="shrink-0 rounded bg-surface-3/80 px-1.5 py-0.5 text-2xs text-text-3 border border-bd font-sans">
                    {item.disabledReason}
                  </span>
                )}
              </div>
              <div className="flex shrink-0 items-center gap-4 text-xs text-text-3" onClick={e => e.stopPropagation()}>
                <span className="w-20 text-right tabular-nums">
                  {item.assignmentMeta
                    ? `${item.assignmentMeta.submissionFileCount}原件 · ${item.assignmentMeta.teacherAttachmentCount}附件`
                    : (item.size ? formatBytes(item.size) : (item.type || '文件'))}
                </span>
                <span className="hidden w-36 text-right xl:block tabular-nums">
                  {item.assignmentMeta?.dueAt
                    ? `截止 ${formatDate(item.assignmentMeta.dueAt)}`
                    : (item.assignmentMeta ? '无截止时间' : (item.date || '—'))}
                </span>
                {item.renderExtra && <div className="min-w-[96px]">{item.renderExtra}</div>}
                {!item.disabled && item.lecturePreview && onPreviewLecture && (
                  <button
                    type="button"
                    data-testid="lecture-ai-preview-btn"
                    title="打开视频预览、逐字稿与 AI 课堂总结"
                    onClick={e => {
                      e.stopPropagation()
                      onPreviewLecture(item)
                    }}
                    className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-bd bg-surface-2 px-2 text-xs font-medium text-text-2 transition-all hover:border-accent/40 hover:bg-accent/10 hover:text-accent cursor-pointer"
                  >
                    <span>AI 总结 / 预览</span>
                  </button>
                )}
                {item.academicDetail && (
                  <button
                    type="button"
                    onClick={e => {
                      e.stopPropagation()
                      onInspectFile?.(item)
                    }}
                    className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-bd bg-surface-2 px-2 text-xs font-medium text-text-2 transition-all hover:border-accent/40 hover:bg-accent/10 hover:text-accent cursor-pointer"
                  >
                    <span>查看内容 ›</span>
                  </button>
                )}
                {!item.disabled && !item.academicDetail && (onDownloadSingle || item.onDownloadSingle || item.onDownload) && (
                  <button
                    type="button"
                    data-testid="single-download-btn"
                    title={`${actionLabels.ctaPrefix} ${item.name}`}
                    onClick={e => {
                      e.stopPropagation()
                      handleSingleDownload(item)
                    }}
                    className="opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-accent/20 bg-accent/10 px-2 text-xs font-medium text-accent transition-all hover:bg-accent hover:text-white focus-visible:outline-accent cursor-pointer"
                  >
                    {actionLabels.iconType === 'upload' ? (
                      <svg className="h-3 w-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M12 19V6m0 0l-4 4m4-4l4 4M4 3h16" />
                      </svg>
                    ) : actionLabels.iconType === 'both' ? (
                      <span className="text-[10px] leading-none">☁️⬇</span>
                    ) : (
                      <svg className="h-3 w-3" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round">
                        <path d="M12 3v13m0 0l-4-4m4 4l4-4M4 21h16" />
                      </svg>
                    )}
                    <span>{actionLabels.quickActionText}</span>
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </CourseSelectionSurface>
  )
}
