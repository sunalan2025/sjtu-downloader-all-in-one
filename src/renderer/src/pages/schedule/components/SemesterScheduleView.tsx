import type React from 'react'
import type { ScheduleEvent, ScheduleWeek, JiaowuScheduleResult } from '@shared/types'
import { cleanParenthesesInTitle } from '@shared/utils'
import type {
  PlacedEvent,
  DayEventCluster,
  UniqueJiaowuCourse,
  SemesterCourseCardItem,
  JiaowuOverviewSummary
} from '../schedule-types'
import {
  SJTU_TIME_SLOTS,
  buildScheduleEventSearchText,
  matchesMultiTermQuery
} from '../schedule-helpers'

export type { SemesterCourseCardItem, JiaowuOverviewSummary }

export interface SemesterScheduleViewProps {
  isCurrentMode: boolean
  events?: ScheduleEvent[]
  weeks?: ScheduleWeek[]
  semesterTitle?: string
  uniqueCourseNames?: string[]
  courseEventsCount?: number
  activityEventsCount?: number
  ddlEventsCount?: number
  ddlSubmittedCount?: number
  currentJiaowuResult?: JiaowuScheduleResult | null
  jiaowuOverview?: JiaowuOverviewSummary | null
  overviewTab?: 'courses' | 'activities' | 'assignments'
  setOverviewTab?: (tab: 'courses' | 'activities' | 'assignments') => void
  overviewCourseView?: 'grid' | 'cards'
  setOverviewCourseView?: (v: 'grid' | 'cards') => void
  searchQuery?: string
  hasSemesterNoonEvents?: boolean
  expandSemesterNoonSlot?: boolean
  setExpandSemesterNoonSlot?: (v: boolean) => void
  semesterOccupiedSlots?: Set<string>
  semesterDayClusters?: Map<number, DayEventCluster[]>
  courseCardsCount?: number
  filteredCourseCards?: SemesterCourseCardItem[]
  filteredJiaowuCourses?: UniqueJiaowuCourse[]
  filteredActivities?: ScheduleEvent[]
  filteredAssignments?: ScheduleEvent[]
  expandedCourseNames?: Set<string>
  toggleCourseExpand?: (name: string) => void
  handleOpenCourseModal?: (title: string) => void
  handleCardMouseEnter?: (item: PlacedEvent, e: React.MouseEvent<HTMLElement>) => void
  handleCardMouseLeave?: () => void
}

const EMPTY_SET = new Set<string>()
const EMPTY_CLUSTERS = new Map<number, DayEventCluster[]>()
const NOOP = (): void => {}

/** 学期课表视图：聚焦全学期固定节次作息网格（周一至周日 6 大时段）与历年教务官方课程目录 */
export function SemesterScheduleView({
  isCurrentMode,
  semesterTitle,
  jiaowuOverview = null,
  searchQuery = '',
  hasSemesterNoonEvents = false,
  expandSemesterNoonSlot = false,
  setExpandSemesterNoonSlot = NOOP,
  semesterOccupiedSlots = EMPTY_SET,
  semesterDayClusters = EMPTY_CLUSTERS,
  filteredJiaowuCourses = [],
  handleOpenCourseModal = NOOP,
  handleCardMouseEnter = NOOP,
  handleCardMouseLeave = NOOP
}: SemesterScheduleViewProps) {
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2.5 border-b border-bd pb-3">
        <div className="text-xs text-text-2 font-medium">
          {isCurrentMode ? (
            <span>{semesterTitle || '当前学期课表'}</span>
          ) : (
            <span>
              {semesterTitle || '历年教务学期'} · {jiaowuOverview?.uniqueCourses.length || 0} 门课程 ·{' '}
              {jiaowuOverview?.totalCredits || 0} 学分 · {jiaowuOverview?.uniqueTeachers.length || 0} 位教师
            </span>
          )}
        </div>
      </div>

      {/* 全学期作息网格（无外围圆角框壳，仅保留简洁网格线） */}
      <div className="overflow-x-auto">
        <div className="min-w-[920px]">
          <div className="grid grid-cols-[96px_repeat(7,minmax(0,1fr))] border-b border-bd bg-surface-2/40">
            <div className="min-w-0 flex items-center justify-center border-r border-bd p-3 text-xs font-semibold text-text-3 select-none">
              时段 \ 星期
            </div>
            {[
              { label: '星期一', en: 'Mon' },
              { label: '星期二', en: 'Tue' },
              { label: '星期三', en: 'Wed' },
              { label: '星期四', en: 'Thu' },
              { label: '星期五', en: 'Fri' },
              { label: '星期六', en: 'Sat' },
              { label: '星期日', en: 'Sun' }
            ].map(day => (
              <div
                key={day.label}
                className="min-w-0 flex flex-col items-center justify-center border-r border-bd p-2.5 last:border-r-0 text-text-2"
              >
                <span className="text-xs font-semibold">{day.label}</span>
                <span className="text-3xs font-mono text-text-3 opacity-70 mt-0.5">{day.en}</span>
              </div>
            ))}
          </div>

          <div
            className="grid grid-cols-[96px_repeat(7,minmax(0,1fr))] relative"
            style={{
              gridTemplateRows:
                !hasSemesterNoonEvents && !expandSemesterNoonSlot
                  ? 'minmax(110px,auto) minmax(110px,auto) 36px minmax(110px,auto) minmax(110px,auto) minmax(110px,auto)'
                  : 'repeat(6, minmax(110px, auto))'
            }}
          >
            {SJTU_TIME_SLOTS.map(slot => {
              const isNoonSlot = slot.id === 3
              if (isNoonSlot && !hasSemesterNoonEvents && !expandSemesterNoonSlot) {
                return (
                  <div
                    key={`sem-ruler-${slot.id}`}
                    style={{ gridColumn: 1, gridRow: 3 }}
                    onClick={() => setExpandSemesterNoonSlot(true)}
                    className="min-w-0 flex items-center justify-center border-b border-r border-bd bg-surface-2/20 hover:bg-surface-2/40 cursor-pointer p-1 text-center select-none group"
                    title="点击展开中午第 5-6 节时段 · 12:00 - 13:40"
                  >
                    <span className="text-3xs text-text-4 font-mono group-hover:text-text-2">
                      第 5-6 节 ▾
                    </span>
                  </div>
                )
              }

              return (
                <div
                  key={`sem-ruler-${slot.id}`}
                  style={{ gridColumn: 1, gridRow: slot.id }}
                  className={`min-w-0 flex flex-col items-center justify-center border-b border-r border-bd bg-surface-2/40 p-2 text-center select-none ${
                    slot.id === 6 ? 'border-b-0' : ''
                  }`}
                >
                  <div className="flex items-center gap-1 mb-1">
                    <span className="text-3xs font-medium text-text-3 px-1 py-0.5 rounded bg-surface-3">
                      {slot.periodHint}
                    </span>
                    {isNoonSlot && !hasSemesterNoonEvents && expandSemesterNoonSlot && (
                      <button
                        type="button"
                        onClick={e => {
                          e.stopPropagation()
                          setExpandSemesterNoonSlot(false)
                        }}
                        className="text-3xs text-text-4 hover:text-text-2 cursor-pointer"
                        title="折叠中午时段"
                      >
                        ▴
                      </button>
                    )}
                  </div>
                  <span className="text-xs font-semibold text-text-1 tracking-tight">
                    {slot.slotLabel}
                  </span>
                  <span className="text-3xs font-mono text-text-3 mt-0.5">{slot.timeRange}</span>
                </div>
              )
            })}

            {[0, 1, 2, 3, 4, 5, 6].map(dayIdx =>
              SJTU_TIME_SLOTS.map(slot => {
                const isNoonSlot = slot.id === 3
                if (isNoonSlot && !hasSemesterNoonEvents && !expandSemesterNoonSlot) {
                  return (
                    <div
                      key={`sem-bg-${dayIdx}-3`}
                      style={{ gridColumn: dayIdx + 2, gridRow: 3 }}
                      onClick={() => setExpandSemesterNoonSlot(true)}
                      className={`min-w-0 border-b border-r border-bd bg-surface-2/20 hover:bg-surface-2/40 cursor-pointer flex items-center justify-center ${
                        dayIdx === 6 ? 'border-r-0' : ''
                      }`}
                      title="点击展开中午第 5-6 节"
                    >
                      {dayIdx === 0 && (
                        <span className="text-3xs text-text-4 font-sans select-none opacity-80">
                          ☀️ 中午时段 (12:00 - 13:40) · 本学期无排课 · 点击展开
                        </span>
                      )}
                    </div>
                  )
                }

                const isOccupied = semesterOccupiedSlots.has(`${dayIdx}-${slot.id}`)
                return (
                  <div
                    key={`sem-bg-${dayIdx}-${slot.id}`}
                    style={{ gridColumn: dayIdx + 2, gridRow: slot.id }}
                    className={`min-w-0 border-b border-r border-bd p-1.5 transition-colors ${
                      dayIdx === 6 ? 'border-r-0' : ''
                    } ${slot.id === 6 ? 'border-b-0' : ''} ${
                      isOccupied ? '' : 'hover:bg-surface-2/20'
                    }`}
                  />
                )
              })
            )}

            {[0, 1, 2, 3, 4, 5, 6].map(dayIdx => {
              const clusters = semesterDayClusters.get(dayIdx) || []
              return clusters.map(cluster => (
                <div
                  key={`sem-cluster-${dayIdx}-${cluster.startSlot}-${cluster.endSlot}`}
                  style={{
                    gridColumn: dayIdx + 2,
                    gridRow: `${cluster.startSlot} / ${cluster.endSlot + 1}`,
                    zIndex: 10
                  }}
                  className="min-w-0 p-1.5 flex flex-col gap-1.5 pointer-events-auto h-full"
                >
                  {cluster.events.map(item => {
                    const isSearchMatched =
                      !searchQuery.trim() ||
                      matchesMultiTermQuery(buildScheduleEventSearchText(item), searchQuery)
                    const isLab = item.isLabOrLongSession || cluster.span >= 3
                    const isIdeological = cluster.span === 2 || (!item.startTime.includes(':') && item.startTime.includes('6-8'))

                    return (
                      <div
                        key={item.id}
                        onClick={() => handleOpenCourseModal(item.title)}
                        onMouseEnter={e => handleCardMouseEnter(item, e)}
                        onMouseLeave={handleCardMouseLeave}
                        className={`group relative h-full flex flex-col justify-between rounded-xl border p-2.5 text-2xs cursor-pointer transition-all overflow-hidden flex-1 min-w-0 ${
                          !isSearchMatched ? 'opacity-30' : ''
                        } ${
                          isLab
                            ? 'border-teal-500/30 dark:border-teal-500/35 bg-surface-1 dark:bg-teal-500/8 hover:border-teal-500/60 hover:shadow-xs'
                            : isIdeological
                              ? 'border-sky-500/30 dark:border-sky-500/35 bg-surface-1 dark:bg-sky-500/8 hover:border-sky-500/60 hover:shadow-xs'
                              : 'border-bd bg-surface-1 dark:bg-surface-2 hover:border-accent dark:hover:border-accent/60 hover:shadow-2xs'
                        }`}
                        title="点击查看课程全学期课表明细与教学信息"
                      >
                        <div
                          className={`absolute left-0 top-1.5 bottom-1.5 rounded-r shadow-sm ${
                            isLab
                              ? 'w-1.5 bg-teal-500'
                              : isIdeological
                                ? 'w-1.5 bg-sky-500'
                                : 'w-1 bg-accent'
                          }`}
                        />
                        <div className="pl-1.5 min-w-0 flex flex-col h-full justify-between gap-1.5">
                          <div className="min-w-0">
                            <div className="font-bold text-text-1 text-xs md:text-sm leading-snug break-words">
                              {cleanParenthesesInTitle(item.title)}
                            </div>
                            <div className="mt-1 flex items-center gap-1.5 flex-wrap min-w-0">
                              <span className="max-w-full whitespace-normal break-words leading-snug rounded-md bg-accent/10 dark:bg-accent/20 px-1.5 py-0.5 text-3xs font-bold text-accent border border-accent/20">
                                🗓️ {item.endTime || '全学期'}
                              </span>
                              {item.xf && (
                                <span className="shrink-0 rounded-md bg-surface-3 px-1.5 py-0.5 text-3xs text-text-3 font-medium">
                                  ⭐ {item.xf} 学分
                                </span>
                              )}
                            </div>
                            <div className="mt-1.5 space-y-0.5 text-3xs text-text-3 font-mono">
                              <div
                                className={`font-semibold ${
                                  isLab
                                    ? 'text-teal-600 dark:text-teal-400'
                                    : isIdeological
                                      ? 'text-sky-600 dark:text-sky-400'
                                      : 'text-accent'
                                }`}
                              >
                                🕒 {item.startTime}
                              </div>
                              {item.location && item.location !== '不排教室' && (
                                <div className="text-text-1 font-sans font-medium truncate">
                                  📍 {item.location}
                                </div>
                              )}
                              {item.teacher && (
                                <div className="text-text-3 font-sans truncate">
                                  👨‍🏫 {item.teacher}
                                </div>
                              )}
                            </div>
                          </div>
                          <div className="flex items-center justify-between pt-1 border-t border-bd text-3xs text-text-4">
                            <span>{item.xf ? `⭐ ${item.xf} 学分` : item.badge || '选修排课'}</span>
                            <span className="text-accent group-hover:underline font-medium">详情 ›</span>
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </div>
              ))
            })}
          </div>
        </div>
      </div>

      {/* 历史教务模式附带官方修读课程目录 */}
      {!isCurrentMode && filteredJiaowuCourses.length > 0 && (
        <div className="border-t border-bd pt-4">
          <div className="mb-2.5 flex items-center justify-between text-xs font-semibold text-text-2">
            <span>官方修读课程目录 ({filteredJiaowuCourses.length} 门)</span>
          </div>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
            {filteredJiaowuCourses.map(c => (
              <button
                key={c.name}
                type="button"
                onClick={() => handleOpenCourseModal(c.name)}
                className="flex items-center justify-between gap-2 rounded-xl border border-bd bg-surface-2/40 px-3 py-2 text-left hover:border-accent/50 transition-colors cursor-pointer"
              >
                <div className="min-w-0">
                  <div className="truncate text-xs font-semibold text-text-1">
                    {cleanParenthesesInTitle(c.name)}
                  </div>
                  <div className="truncate text-3xs text-text-3 mt-0.5">
                    {c.teachers || '未标注教师'} · {c.xf ? `${c.xf} 学分` : c.kclbmc || '课程'}
                  </div>
                </div>
                <span className="shrink-0 text-2xs text-accent">详情 ›</span>
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  )
}
