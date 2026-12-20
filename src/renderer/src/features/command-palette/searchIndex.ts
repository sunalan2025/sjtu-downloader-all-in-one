import type {
  ActiveTab,
  CanvasCourse,
  CanvasFileItem,
  CanvasAssignmentItem,
  CanvasLectureGroup,
  CloudPanGlobalSearchItem,
  CnmoocCourse,
  CnmoocChapter,
  Course,
  DailyJournalEntry,
  VideoTask,
  PendingJumpTarget,
  ScheduleEvent,
  TodoItem
} from '@shared/types'
import { buildJournalExcerpt, hasJournalContent, JOURNAL_MOOD_META } from '@shared/planner-utils'
import {
  buildDateSearchAliases,
  buildScheduleEventSearchText
} from '../../pages/schedule/schedule-helpers'

export type GlobalSearchCategory = 'all' | 'current' | 'cloudpan' | 'shortcut' | 'course' | 'resource' | 'todo' | 'settings'

/** 格式化课程教师显示标签（最多展示 2 位） */
export function formatCourseTeachersLabel(teachers?: string[]): string {
  if (!Array.isArray(teachers) || teachers.length === 0) return ''
  const clean = teachers.map(t => t.trim()).filter(Boolean)
  if (clean.length === 0) return ''
  if (clean.length <= 2) return clean.join('、')
  return `${clean.slice(0, 2).join('、')} 等`
}

export interface GlobalSearchItem {
  id: string
  category: Exclude<GlobalSearchCategory, 'all'>
  title: string
  subtitle: string
  badge: string
  keywords: string
  target: Omit<PendingJumpTarget, 'ts'>
}

export interface GlobalSearchBuildInput {
  activeTab?: ActiveTab
  canvasCourses: CanvasCourse[]
  canvasCourseData: Record<number, {
    files: CanvasFileItem[]
    moduleFiles: CanvasFileItem[]
    syllabusFiles: CanvasFileItem[]
    assignments?: CanvasAssignmentItem[]
  }>
  canvasLectures?: Record<number, CanvasLectureGroup[]>
  auditedCourses: Course[]
  tasksByCourse: Record<number, VideoTask[]>
  cnmoocCourses: CnmoocCourse[]
  cnmoocCourseData: Record<string, { chapters: CnmoocChapter[] }>
  todos: TodoItem[]
  journalEntries?: DailyJournalEntry[]
  scheduleEvents?: ScheduleEvent[]
  activeExplorerContext?: Partial<
    Record<'canvas' | 'audited' | 'cnmooc', { courseId?: number | string; categoryId?: string }>
  >
  cloudSearchDirectory?: {
    path: string
    items: Array<{ name: string; path: string; type: 'dir' | 'file'; size?: number }>
  }
  cloudGlobalSearchItems?: CloudPanGlobalSearchItem[]
  librarySearchEntries?: Array<{
    key: string
    courseKey?: string
    courseName: string
    platform: string
    itemCount: number
    hasUpdates: boolean
    fileNames?: string[]
  }>
  transferItems?: Array<{
    taskId: string
    fileName: string
    courseName?: string
    statusLabel?: string
  }>
}

const STATIC_SHORTCUT_ITEMS: GlobalSearchItem[] = [
  { id: 'nav_canvas', category: 'shortcut', title: 'Canvas', subtitle: '浏览学期课程课件、课堂实录与作业', badge: '页面导航', keywords: 'canvas 课程 课件 录播', target: { tab: 'canvas' } },
  { id: 'nav_audited', category: 'shortcut', title: '旁听', subtitle: '浏览校内开放课堂实录与 PPT 讲义', badge: '页面导航', keywords: '旁听 课程 实录 ppt', target: { tab: 'audited' } },
  { id: 'nav_cnmooc', category: 'shortcut', title: 'CNMOOC', subtitle: '浏览好大学在线慕课视频与讲义资料', badge: '页面导航', keywords: '好大学 在线 cnmooc 慕课', target: { tab: 'cnmooc' } },
  { id: 'nav_schedule', category: 'shortcut', title: '日程', subtitle: '查看本周课表与学期视图', badge: '页面导航', keywords: '课表 日程 考试 校历 教室 教师', target: { tab: 'schedule', scheduleViewMode: 'week' } },
  { id: 'nav_todo', category: 'shortcut', title: '日历与待办', subtitle: '统一查看学期日历、重要考试、作业截止与个人待办', badge: '日历与待办', keywords: '日历 todo ddl 待办 作业 截止 提醒 学期总览', target: { tab: 'schedule', scheduleViewMode: 'todo' } },
  { id: 'nav_library', category: 'shortcut', title: '资源库', subtitle: '查看已订阅课程与增量更新', badge: '页面导航', keywords: '资源库 订阅 更新', target: { tab: 'library' } },
  { id: 'nav_cloudpan', category: 'shortcut', title: '云盘', subtitle: '管理交大云盘个人空间与课程备份', badge: '页面导航', keywords: '交大云盘 云盘 网盘 jbox', target: { tab: 'cloudpan' } },
  { id: 'nav_transfer', category: 'shortcut', title: '传输', subtitle: '查看进行中任务、速率与历史记录', badge: '页面导航', keywords: '传输中心 传输 下载 上传 队列', target: { tab: 'transfer' } },
  { id: 'set_general', category: 'settings', title: '设置 · 通用与外观', subtitle: '主题外观、临期桌面提醒与退出保护策略', badge: '设置', keywords: '设置 主题 深色 浅色 托盘 退出 视图 分栏 列表 网格 临期 桌面提醒 通知', target: { tab: 'settings', settingsNav: 'general' } },
  { id: 'set_storage', category: 'settings', title: '设置 · 存储与目录', subtitle: '保存方式、本地与云盘目录及归档结构', badge: '设置', keywords: '设置 目录 路径 本地路径 模板 命名模板 云盘 归档 覆盖 冲突', target: { tab: 'settings', settingsNav: 'storage' } },
  { id: 'set_media', category: 'settings', title: '设置 · 课件与多媒体', subtitle: '仅声音频模式、录播视角、PPT 与字幕导出', badge: '设置', keywords: '设置 音频 仅音频 视角 字幕 srt markdown ppt 作业 讲义 概要 导图', target: { tab: 'settings', settingsNav: 'media' } },
  { id: 'set_ai', category: 'settings', title: '设置 · AI 服务', subtitle: '交大 Qoder 授权、模型选择、额度查询与自定义接口', badge: '设置', keywords: '设置 ai qoder pat token 10081 模型 授权 额度 课堂总结 openai', target: { tab: 'settings', settingsNav: 'ai' } },
  { id: 'set_network', category: 'settings', title: '设置 · 网络与中转节点', subtitle: '并发连接数、限速与私有中转节点配置', badge: '设置', keywords: '设置 并发 限速 网络 中转 ssh worker 私有节点', target: { tab: 'settings', settingsNav: 'network' } },
  { id: 'set_account', category: 'settings', title: '设置 · 账号与安全', subtitle: 'jAccount 会话、交大云盘授权与本地凭据', badge: '设置', keywords: '设置 账号 登录 云盘 jaccount 凭据 注销 清理', target: { tab: 'settings', settingsNav: 'account' } },
  { id: 'set_about', category: 'settings', title: '设置 · 关于与更新', subtitle: '版本信息、更新日志与诊断工具', badge: '设置', keywords: '设置 关于 版本 更新 检查更新 日志', target: { tab: 'settings', settingsNav: 'about' } }
]

/** 构建当前激活栏目的上下文搜索条目（用于顶栏「当前页结果」置顶展示） */
export function buildCurrentPageSearchItems(input: GlobalSearchBuildInput): GlobalSearchItem[] {
  const tab = input.activeTab
  if (!tab) return []
  const items: GlobalSearchItem[] = []

  if (tab === 'cloudpan' && input.cloudSearchDirectory) {
    const dirPath = input.cloudSearchDirectory.path || '/'
    for (const entry of input.cloudSearchDirectory.items.slice(0, 120)) {
      items.push({
        id: `current_cloud_${entry.path}`,
        category: 'current',
        title: entry.name,
        subtitle: `${entry.type === 'dir' ? '文件夹' : '文件'} · ${dirPath}`,
        badge: '当前页',
        keywords: `${entry.name} ${dirPath}`,
        target: entry.type === 'dir'
          ? { tab: 'cloudpan', cloudPath: entry.path }
          : { tab: 'cloudpan', query: entry.name }
      })
    }
    return items
  }

  if (tab === 'canvas') {
    const activeCourseId = Number(input.activeExplorerContext?.canvas?.courseId)
    if (activeCourseId > 0) {
      const course = input.canvasCourses.find(c => c.courseId === activeCourseId)
      const cd = input.canvasCourseData[activeCourseId]
      const courseLabel = course?.name || `课程 ${activeCourseId}`
      if (cd) {
        const files = [...cd.files, ...cd.moduleFiles, ...cd.syllabusFiles]
        for (const f of files.slice(0, 150)) {
          items.push({
            id: `current_canvas_file_${activeCourseId}_${f.fileId}`,
            category: 'current',
            title: f.displayName,
            subtitle: `${courseLabel} · 课件资料`,
            badge: '当前页',
            keywords: `${f.displayName} ${courseLabel}`,
            target: { tab: 'canvas', courseId: activeCourseId, query: f.displayName }
          })
        }
        for (const a of (cd.assignments || []).slice(0, 80)) {
          items.push({
            id: `current_canvas_assign_${activeCourseId}_${a.id}`,
            category: 'current',
            title: a.name,
            subtitle: `${courseLabel} · 课程作业`,
            badge: '当前页',
            keywords: `${a.name} ${courseLabel}`,
            target: { tab: 'canvas', courseId: activeCourseId, query: a.name }
          })
        }
      }
    } else {
      for (const c of input.canvasCourses) {
        const teacherLabel = formatCourseTeachersLabel(c.teachers)
        items.push({
          id: `current_canvas_course_${c.courseId}`,
          category: 'current',
          title: c.name,
          subtitle: [c.courseCode, c.term, teacherLabel].filter(Boolean).join(' · ') || 'Canvas 课程',
          badge: '当前页',
          keywords: `${c.name} ${c.courseCode || ''} ${c.term || ''} ${(c.teachers || []).join(' ')}`,
          target: { tab: 'canvas', courseId: c.courseId }
        })
      }
    }
    return items
  }

  if (tab === 'audited') {
    const activeCourseId = Number(input.activeExplorerContext?.audited?.courseId)
    if (activeCourseId > 0) {
      const course = input.auditedCourses.find(c => c.id === activeCourseId)
      const courseLabel = course?.name || `课程 ${activeCourseId}`
      for (const t of (input.tasksByCourse[activeCourseId] || []).slice(0, 120)) {
        items.push({
          id: `current_audited_task_${activeCourseId}_${t.taskId}`,
          category: 'current',
          title: t.fileName,
          subtitle: [courseLabel, t.teacher, '课堂实录'].filter(Boolean).join(' · '),
          badge: '当前页',
          keywords: `${t.fileName} ${courseLabel} ${t.teacher || ''}`,
          target: { tab: 'audited', courseId: activeCourseId, query: t.fileName }
        })
      }
    } else {
      for (const c of input.auditedCourses) {
        items.push({
          id: `current_audited_course_${c.id}`,
          category: 'current',
          title: c.name,
          subtitle: [c.courseCode, c.teacher, c.org, c.term].filter(Boolean).join(' · ') || '旁听课程',
          badge: '当前页',
          keywords: `${c.name} ${c.courseCode || ''} ${c.teacher || ''} ${c.org || ''} ${c.term || ''}`,
          target: { tab: 'audited', courseId: c.id }
        })
      }
    }
    return items
  }

  if (tab === 'cnmooc') {
    const activeCourseId = String(input.activeExplorerContext?.cnmooc?.courseId || '')
    if (activeCourseId) {
      const course = input.cnmoocCourses.find(c => c.courseId === activeCourseId)
      const chData = input.cnmoocCourseData[activeCourseId]
      const courseLabel = course?.name || `课程 ${activeCourseId}`
      if (chData) {
        for (const ch of chData.chapters) {
          const chName = ch.chapter || ch.chapterTitle || ''
          for (const it of ch.items.slice(0, 80)) {
            items.push({
              id: `current_cnmooc_item_${activeCourseId}_${it.itemId}`,
              category: 'current',
              title: it.title,
              subtitle: `${courseLabel} · ${chName}`,
              badge: '当前页',
              keywords: `${it.title} ${chName} ${courseLabel}`,
              target: { tab: 'cnmooc', courseId: activeCourseId, query: it.title }
            })
          }
        }
      }
    } else {
      for (const c of input.cnmoocCourses) {
        items.push({
          id: `current_cnmooc_course_${c.courseId}`,
          category: 'current',
          title: c.name,
          subtitle: 'CNMOOC 慕课',
          badge: '当前页',
          keywords: c.name,
          target: { tab: 'cnmooc', courseId: c.courseId }
        })
      }
    }
    return items
  }

  if (tab === 'schedule') {
    const seenCourse = new Set<string>()
    for (const ev of input.scheduleEvents || []) {
      const key = `${ev.type}:${ev.title}:${ev.teacher || ''}:${ev.location || ''}:${ev.startTime || ''}`
      if (seenCourse.has(key)) continue
      seenCourse.add(key)
      const target: Omit<PendingJumpTarget, 'ts'> =
        ev.type === 'assignment_ddl'
          ? { tab: 'schedule', scheduleViewMode: 'semester', scheduleOverviewTab: 'assignments', query: ev.title }
          : ev.type === 'activity'
            ? { tab: 'schedule', scheduleViewMode: 'semester', scheduleOverviewTab: 'activities', query: ev.title }
            : { tab: 'schedule', query: ev.title }
      items.push({
        id: `current_sched_${ev.id}`,
        category: 'current',
        title: ev.title,
        subtitle: [ev.courseName !== ev.title ? ev.courseName : undefined, ev.teacher, ev.location, ev.startTime]
          .filter(Boolean)
          .join(' · ') || '日程安排',
        badge: '当前页',
        keywords: buildScheduleEventSearchText(ev),
        target
      })
      if (items.length >= 140) break
    }
    for (const todo of input.todos.slice(0, 80)) {
      const dateAliases = buildDateSearchAliases(todo.dueAt)
      const sourceLabel = todo.source === 'exam' ? '考试' : todo.source === 'manual' ? '个人 待办' : 'Canvas 作业 DDL'
      const statusLabel = todo.completed ? '已完成' : '未完成'
      items.push({
        id: `current_todo_${todo.id}`,
        category: 'current',
        title: todo.title,
        subtitle: [todo.courseName, todo.dueAt ? `截止 ${todo.dueAt}` : '待办事项'].filter(Boolean).join(' · '),
        badge: '当前页',
        keywords: `${todo.title} ${todo.courseName || ''} ${dateAliases} ${sourceLabel} ${statusLabel}`,
        target: { tab: 'schedule', scheduleViewMode: 'todo', query: todo.title }
      })
    }
    for (const entry of input.journalEntries || []) {
      if (!hasJournalContent(entry)) continue
      const moodMeta = entry.mood ? JOURNAL_MOOD_META[entry.mood] : undefined
      items.push({
        id: `current_journal_${entry.dateKey}`,
        category: 'current',
        title: `${entry.dateKey} 每日日记${moodMeta ? ` · ${moodMeta.emoji} ${moodMeta.label}` : ''}`,
        subtitle: buildJournalExcerpt(entry.content, 60) || (entry.tags.length > 0 ? entry.tags.map(t => `#${t}`).join(' ') : '随记'),
        badge: '日记',
        keywords: `${entry.dateKey} ${buildDateSearchAliases(entry.dateKey)} ${moodMeta?.label || ''} ${entry.tags.join(' ')} ${entry.content} 日记 随记`,
        target: { tab: 'schedule', scheduleViewMode: 'journal', selectedDate: entry.dateKey }
      })
    }
    return items
  }

  if (tab === 'library') {
    for (const lib of input.librarySearchEntries || []) {
      items.push({
        id: `current_lib_${lib.key}`,
        category: 'current',
        title: lib.courseName,
        subtitle: `${lib.platform} · ${lib.itemCount} 项${lib.hasUpdates ? ' · 有更新' : ''}`,
        badge: '当前页',
        keywords: `${lib.courseName} ${lib.platform}`,
        target: { tab: 'library', query: lib.courseName }
      })
    }
    return items
  }

  if (tab === 'transfer') {
    for (const tr of (input.transferItems || []).slice(0, 120)) {
      items.push({
        id: `current_transfer_${tr.taskId}`,
        category: 'current',
        title: tr.fileName,
        subtitle: [tr.courseName, tr.statusLabel].filter(Boolean).join(' · ') || '传输任务',
        badge: '当前页',
        keywords: `${tr.fileName} ${tr.courseName || ''}`,
        target: { tab: 'transfer', query: tr.fileName }
      })
    }
    return items
  }

  for (const entry of input.journalEntries || []) {
    if (!hasJournalContent(entry)) continue
    const moodMeta = entry.mood ? JOURNAL_MOOD_META[entry.mood] : undefined
    items.push({
      id: `journal_${entry.dateKey}`,
      category: 'todo',
      title: `${entry.dateKey} 每日日记${moodMeta ? ` · ${moodMeta.emoji} ${moodMeta.label}` : ''}`,
      subtitle: buildJournalExcerpt(entry.content, 60) || (entry.tags.length > 0 ? entry.tags.map(t => `#${t}`).join(' ') : '学习日记'),
      badge: '日记',
      keywords: `${entry.dateKey} ${buildDateSearchAliases(entry.dateKey)} ${moodMeta?.label || ''} ${entry.tags.join(' ')} ${entry.content} 日记 感想`,
      target: { tab: 'schedule', scheduleViewMode: 'journal', selectedDate: entry.dateKey }
    })
  }

  // 全站随时可搜：资源库订阅课程 & 传输队列历史（不再限于停留在对应 Tab 时）
  for (const lib of input.librarySearchEntries || []) {
    items.push({
      id: `lib_${lib.key}`,
      category: 'resource',
      title: lib.courseName,
      subtitle: `资源库 · ${lib.platform} · ${lib.itemCount} 项${lib.hasUpdates ? ' · 有更新' : ''}`,
      badge: '资源库',
      keywords: `${lib.courseName} ${lib.platform} 资源库 订阅 ${(lib.fileNames || []).join(' ')}`,
      target: { tab: 'library', query: lib.courseName }
    })
  }
  for (const tr of (input.transferItems || []).slice(0, 80)) {
    items.push({
      id: `transfer_${tr.taskId}`,
      category: 'resource',
      title: tr.fileName,
      subtitle: [tr.courseName, tr.statusLabel || '传输记录'].filter(Boolean).join(' · '),
      badge: '传输',
      keywords: `${tr.fileName} ${tr.courseName || ''} 传输 下载`,
      target: { tab: 'transfer', query: tr.fileName }
    })
  }

  return items
}

/**
 * 构建全局快捷搜索索引，聚合导航/设置/课程/课件资源/待办 DDL。
 */
export function buildGlobalSearchItems(input: GlobalSearchBuildInput): GlobalSearchItem[] {
  const currentItems = buildCurrentPageSearchItems(input)
  const items: GlobalSearchItem[] = [...currentItems, ...STATIC_SHORTCUT_ITEMS]

  const currentCloudPaths = new Set(
    input.activeTab === 'cloudpan' && input.cloudSearchDirectory
      ? input.cloudSearchDirectory.items.map(it => it.path)
      : []
  )
  for (const entry of input.cloudGlobalSearchItems || []) {
    const fullPath = entry.path.join('/')
    if (currentCloudPaths.has(fullPath)) continue
    const parentSegments = entry.type === 'dir' ? entry.path : entry.path.slice(0, -1)
    const parentDisplay = parentSegments.length > 0 ? `/${parentSegments.join('/')}` : '/'
    items.push({
      id: `cloud_global_${entry.type}_${fullPath}`,
      category: 'cloudpan',
      title: entry.name,
      subtitle: `${entry.type === 'dir' ? '文件夹' : '文件'} · ${parentDisplay}`,
      badge: '云盘',
      keywords: `${entry.name} ${fullPath} 云盘`,
      target:
        entry.type === 'dir'
          ? { tab: 'cloudpan', cloudPath: entry.path.join('/') }
          : { tab: 'cloudpan', cloudPath: entry.path.slice(0, -1).join('/'), query: entry.name }
    })
  }

  for (const c of input.canvasCourses) {
    const teacherLabel = formatCourseTeachersLabel(c.teachers)
    items.push({
      id: `canvas_course_${c.courseId}`,
      category: 'course',
      title: c.name,
      subtitle: [c.courseCode, c.term, teacherLabel].filter(Boolean).join(' · ') || 'Canvas',
      badge: 'Canvas',
      keywords: `${c.name} ${c.courseCode || ''} ${c.term || ''} ${(c.teachers || []).join(' ')}`,
      target: { tab: 'canvas', courseId: c.courseId }
    })

    const cd = input.canvasCourseData[c.courseId]
    if (cd) {
      const files = [...cd.files, ...cd.moduleFiles, ...cd.syllabusFiles]
      for (const f of files.slice(0, 150)) {
        items.push({
          id: `canvas_file_${c.courseId}_${f.fileId}`,
          category: 'resource',
          title: f.displayName,
          subtitle: `${c.name} · 课件资料`,
          badge: '课件',
          keywords: `${f.displayName} ${c.name} ${(c.teachers || []).join(' ')}`,
          target: { tab: 'canvas', courseId: c.courseId, query: f.displayName }
        })
      }
      for (const a of (cd.assignments || []).slice(0, 80)) {
        items.push({
          id: `canvas_assign_${c.courseId}_${a.id}`,
          category: 'resource',
          title: a.name,
          subtitle: `${c.name} · 课程作业`,
          badge: '作业',
          keywords: `${a.name} ${c.name} ${buildDateSearchAliases(a.dueAt || undefined)}`,
          target: { tab: 'canvas', courseId: c.courseId, query: a.name }
        })
      }
    }
    for (const lec of (input.canvasLectures?.[c.courseId] || []).slice(0, 80)) {
      const session = lec.teacher
      const lecTitle = session?.videoName || `第${lec.lectureNum}讲 ${lec.date || ''}`.trim()
      items.push({
        id: `canvas_lec_${c.courseId}_${session?.videoId || lec.lectureNum}`,
        category: 'resource',
        title: lecTitle,
        subtitle: [c.name, session?.teacher, '课堂录播'].filter(Boolean).join(' · '),
        badge: '录播',
        keywords: `${lecTitle} ${c.name} ${session?.teacher || ''} ${lec.date || ''} 录播 逐字稿 ppt`,
        target: { tab: 'canvas', courseId: c.courseId, query: lecTitle }
      })
    }
  }

  for (const c of input.auditedCourses) {
    items.push({
      id: `audited_course_${c.id}`,
      category: 'course',
      title: c.name,
      subtitle: [c.courseCode, c.teacher, c.org, c.term].filter(Boolean).join(' · ') || '旁听',
      badge: '旁听',
      keywords: `${c.name} ${c.courseCode || ''} ${c.teacher || ''} ${c.org || ''} ${c.term || ''}`,
      target: { tab: 'audited', courseId: c.id }
    })
    for (const t of (input.tasksByCourse[c.id] || []).slice(0, 80)) {
      items.push({
        id: `audited_task_${c.id}_${t.taskId}`,
        category: 'resource',
        title: t.fileName,
        subtitle: `${c.name} · 课堂录像`,
        badge: '旁听',
        keywords: `${t.fileName} ${c.name}`,
        target: { tab: 'audited', courseId: c.id, query: t.fileName }
      })
    }
  }

  for (const c of input.cnmoocCourses) {
    items.push({
      id: `cnmooc_course_${c.courseId}`,
      category: 'course',
      title: c.name,
      subtitle: 'CNMOOC',
      badge: 'CNMOOC',
      keywords: c.name,
      target: { tab: 'cnmooc', courseId: c.courseId }
    })
    const chData = input.cnmoocCourseData[c.courseId]
    if (chData) {
      for (const ch of chData.chapters) {
        const chName = ch.chapter || ch.chapterTitle || ''
        for (const it of ch.items.slice(0, 60)) {
          items.push({
            id: `cnmooc_item_${c.courseId}_${it.itemId}`,
            category: 'resource',
            title: it.title,
            subtitle: `${c.name} · ${chName}`,
            badge: '慕课',
            keywords: `${it.title} ${chName} ${c.name}`,
            target: { tab: 'cnmooc', courseId: c.courseId, query: it.title }
          })
        }
      }
    }
  }

  for (const todo of input.todos) {
    const dateAliases = buildDateSearchAliases(todo.dueAt)
    const badge = todo.source === 'exam' ? '考试' : todo.source === 'manual' ? '个人' : 'DDL'
    items.push({
      id: `todo_${todo.id}`,
      category: 'todo',
      title: todo.title,
      subtitle: [todo.courseName, todo.dueAt ? `截止 ${todo.dueAt}` : '无截止时间', todo.completed ? '已完成' : '未完成'].filter(Boolean).join(' · '),
      badge,
      keywords: `${todo.title} ${todo.courseName || ''} ${dateAliases} ${badge} ${todo.completed ? '已完成' : '未完成'}`,
      target: { tab: 'schedule', scheduleViewMode: 'todo', query: todo.title }
    })
  }

  const seenSchedCourses = new Set<string>()
  for (const ev of input.scheduleEvents || []) {
    if (ev.type === 'assignment_ddl' || ev.type === 'exam') continue
    const key = `${ev.type}:${ev.title}:${ev.teacher || ''}:${ev.location || ''}:${ev.startTime || ''}`
    if (seenSchedCourses.has(key)) continue
    seenSchedCourses.add(key)
    items.push({
      id: `sched_course_${ev.id}`,
      category: 'todo',
      title: ev.title,
      subtitle: [ev.teacher, ev.location, ev.startTime].filter(Boolean).join(' · ') || '课表课程',
      badge: ev.type === 'activity' ? '活动' : '排课',
      keywords: buildScheduleEventSearchText(ev),
      target: {
        tab: 'schedule',
        scheduleViewMode: 'semester',
        scheduleOverviewTab: ev.type === 'activity' ? 'activities' : 'courses',
        query: ev.title
      }
    })
  }

  for (const entry of input.journalEntries || []) {
    if (!hasJournalContent(entry)) continue
    const moodMeta = entry.mood ? JOURNAL_MOOD_META[entry.mood] : undefined
    items.push({
      id: `journal_${entry.dateKey}`,
      category: 'todo',
      title: `${entry.dateKey} 每日日记${moodMeta ? ` · ${moodMeta.emoji} ${moodMeta.label}` : ''}`,
      subtitle: buildJournalExcerpt(entry.content, 60) || (entry.tags.length > 0 ? entry.tags.map(t => `#${t}`).join(' ') : '学习日记'),
      badge: '日记',
      keywords: `${entry.dateKey} ${buildDateSearchAliases(entry.dateKey)} ${moodMeta?.label || ''} ${entry.tags.join(' ')} ${entry.content} 日记 感想`,
      target: { tab: 'schedule', scheduleViewMode: 'journal', selectedDate: entry.dateKey }
    })
  }

  // 全站随时可搜：资源库订阅课程 & 传输队列历史（不再限于停留在对应 Tab 时）
  for (const lib of input.librarySearchEntries || []) {
    items.push({
      id: `lib_${lib.key}`,
      category: 'resource',
      title: lib.courseName,
      subtitle: `资源库 · ${lib.platform} · ${lib.itemCount} 项${lib.hasUpdates ? ' · 有更新' : ''}`,
      badge: '资源库',
      keywords: `${lib.courseName} ${lib.platform} 资源库 订阅 ${(lib.fileNames || []).join(' ')}`,
      target: { tab: 'library', query: lib.courseName }
    })
  }
  for (const tr of (input.transferItems || []).slice(0, 80)) {
    items.push({
      id: `transfer_${tr.taskId}`,
      category: 'resource',
      title: tr.fileName,
      subtitle: [tr.courseName, tr.statusLabel || '传输记录'].filter(Boolean).join(' · '),
      badge: '传输',
      keywords: `${tr.fileName} ${tr.courseName || ''} 传输 下载`,
      target: { tab: 'transfer', query: tr.fileName }
    })
  }

  return items
}

/**
 * 按分类与关键词过滤搜索条目并按匹配度排序（默认限制返回 40 条以保证渲染流畅）。
 */
export function filterGlobalSearchItems(
  items: GlobalSearchItem[],
  query: string,
  category: GlobalSearchCategory = 'all',
  limit = 40
): GlobalSearchItem[] {
  const pool = category === 'all' ? items : items.filter(it => it.category === category)
  const q = query.trim().toLowerCase()
  if (!q) {
    const initialPool = category === 'all' ? pool.filter(it => it.category !== 'current') : pool
    return initialPool.slice(0, limit)
  }

  const terms = q.split(/\s+/).filter(Boolean)
  const scored: Array<{ item: GlobalSearchItem; score: number }> = []
  for (const item of pool) {
    const titleLower = item.title.toLowerCase()
    const hay = `${titleLower} ${item.subtitle.toLowerCase()} ${item.keywords.toLowerCase()}`
    if (!terms.every(t => hay.includes(t))) continue
    let score = 0
    if (titleLower === q) score += 100
    else if (titleLower.startsWith(q)) score += 60
    else if (titleLower.includes(q)) score += 35
    if (item.category === 'current') score += 120
    else if (item.category === 'course' || item.category === 'shortcut') score += 10
    scored.push({ item, score })
  }
  scored.sort((a, b) => b.score - a.score || a.item.title.localeCompare(b.item.title, 'zh-CN'))
  return scored.slice(0, limit).map(s => s.item)
}
