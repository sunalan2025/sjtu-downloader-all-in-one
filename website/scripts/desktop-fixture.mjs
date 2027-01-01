/** Example data for documentation captures. This module is never imported by the application. */
export function installDesktopFixture() {
  const noSubscription = () => () => {}
  const ok = async () => ({ ok: true })
  const courses = ['高等数学 A', '程序设计思想与方法', '大学物理', '线性代数', '大学英语'].map((name, i) => ({
    courseId: 101 + i,
    name,
    courseCode: ['MATH1201', 'CS1501', 'PHYS1201', 'MATH1205', 'ENGL1101'][i],
    term: '2026-2027-1',
    teachers: ['示例教师'],
    enrollmentState: 'active',
    url: 'https://oc.sjtu.edu.cn/courses/' + (101 + i)
  }))
  const files = [
    '第一章 课程导论.pdf',
    '第二章 基本概念.pdf',
    '第三章 线性空间与线性变换.pdf',
    '学习指南与参考资料.pptx',
    '期中复习提纲.pdf'
  ].map((displayName, i) => ({
    fileId: 501 + i,
    displayName,
    filename: displayName,
    url: 'https://oc.sjtu.edu.cn/files/' + (501 + i),
    size: (i + 1) * 1024 * 820,
    folderId: 1,
    locked: false,
    updatedAt: '2026-11-02T08:00:00Z'
  }))
  const data = { files, folderMap: { 1: '课程资料' }, moduleFiles: [], syllabusFiles: [], assignments: [] }

  // Build weekly lessons across November 2026 (focused on Week 10: 2026-11-02 ~ 2026-11-08)
  const locations = ['东中院 2-204', '东下院 103', '东中院 2-105', '东上院 201', '东下院 205']
  const weekStarts = [
    { dates: ['2026-11-02', '2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06'], label: '第十周' },
    { dates: ['2026-11-09', '2026-11-10', '2026-11-11', '2026-11-12', '2026-11-13'], label: '第十一周' },
    { dates: ['2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20'], label: '第十二周' },
    { dates: ['2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26', '2026-11-27'], label: '第十三周' }
  ]
  const lessonRows = [
    [0, '08:00', '09:40', 0],
    [0, '14:00', '15:40', 1],
    [1, '10:00', '11:40', 2],
    [1, '14:00', '15:40', 3],
    [2, '08:00', '09:40', 0],
    [2, '16:00', '17:40', 4],
    [3, '10:00', '11:40', 1],
    [4, '08:00', '09:40', 2]
  ]
  const events = []
  weekStarts.forEach((wk, wi) => {
    lessonRows.forEach(([d, start, end, c], i) => {
      events.push({
        id: `example-course-${wi}-${i}`,
        title: courses[c].name,
        courseName: courses[c].name,
        location: locations[c],
        startTime: `${wk.dates[d]} ${start}`,
        endTime: `${wk.dates[d]} ${end}`,
        type: 'course',
        teacher: '示例教师',
        weekInfo: wk.label
      })
    })
  })
  events.push(
    {
      id: 'example-assignment-1',
      title: '第三章习题',
      courseName: '线性代数',
      startTime: '2026-11-04 23:59',
      endTime: '2026-11-04 23:59',
      type: 'assignment_ddl',
      submissionStatus: 'graded',
      score: 92,
      pointsPossible: 100
    },
    {
      id: 'example-assignment-2',
      title: '力学实验数据分析报告',
      courseName: '大学物理',
      startTime: '2026-11-06 23:59',
      endTime: '2026-11-06 23:59',
      type: 'assignment_ddl',
      submissionStatus: 'unsubmitted',
      pointsPossible: 100
    },
    {
      id: 'example-assignment-3',
      title: '第四次上机编程练习',
      courseName: '程序设计思想与方法',
      startTime: '2026-11-09 23:59',
      endTime: '2026-11-09 23:59',
      type: 'assignment_ddl',
      submissionStatus: 'unsubmitted',
      pointsPossible: 100
    },
    {
      id: 'example-exam-1',
      title: '大学物理期中考试',
      courseName: '大学物理',
      location: '东中院 2-105',
      startTime: '2026-11-06 14:00',
      endTime: '2026-11-06 16:00',
      type: 'exam',
      examType: '期中考试'
    },
    {
      id: 'example-exam-2',
      title: '高等数学阶段测验',
      courseName: '高等数学 A',
      location: '东上院 102',
      startTime: '2026-11-12 18:30',
      endTime: '2026-11-12 20:10',
      type: 'exam',
      examType: '随堂测验'
    },
    {
      id: 'example-activity-1',
      title: '学术前沿讲座：科学计算与数值模拟',
      location: '图书信息楼报告厅',
      startTime: '2026-11-05 18:30',
      endTime: '2026-11-05 20:00',
      type: 'activity'
    }
  )

  const weeks = [
    { week: '第十周', startTime: '2026-11-02 00:00', endTime: '2026-11-08 23:59', title: '秋季学期' },
    { week: '第十一周', startTime: '2026-11-09 00:00', endTime: '2026-11-15 23:59', title: '秋季学期' },
    { week: '第十二周', startTime: '2026-11-16 00:00', endTime: '2026-11-22 23:59', title: '秋季学期' },
    { week: '第十三周', startTime: '2026-11-23 00:00', endTime: '2026-11-29 23:59', title: '秋季学期' }
  ]

  const plannerSnapshot = {
    version: 1,
    updatedAt: Date.parse('2026-11-04T10:15:00+08:00'),
    manualTodos: [
      {
        id: 'todo-example-1',
        title: '整理线性代数第三章矩阵特征值错题',
        dueAt: '2026-11-05T21:00',
        courseName: '线性代数',
        completed: false,
        createdAt: Date.parse('2026-11-03T19:00:00+08:00')
      },
      {
        id: 'todo-example-2',
        title: '预习高等数学微分中值定理例题',
        dueAt: '2026-11-04T20:00',
        courseName: '高等数学 A',
        completed: true,
        createdAt: Date.parse('2026-11-02T20:00:00+08:00')
      }
    ],
    todoCompletedIds: {
      'todo-example-2': true
    },
    journals: {
      '2026-11-04': {
        dateKey: '2026-11-04',
        mood: 'focused',
        tags: ['课堂复盘', '期中备考'],
        content: [
          '### 今日学习记录',
          '',
          '- **高等数学 A**：梳理了泰勒展开的拉格朗日余项与常见等价无穷小替换，整理了 6 道典型极限题。',
          '- **大学物理**：复盘刚体定轴转动与转动惯量平行轴定理，重点标注了周五期中考试高频题型。',
          '- **线性代数**：第三章习题已批改（92/100），今晚复查最后一题的基底变换步骤。',
          '',
          '### 明日计划',
          '- 完成力学实验数据分析报告并核对有效数字。',
          '- 傍晚参加图书信息楼学术前沿讲座。'
        ].join('\n'),
        createdAt: Date.parse('2026-11-04T09:50:00+08:00'),
        updatedAt: Date.parse('2026-11-04T10:15:00+08:00')
      },
      '2026-11-03': {
        dateKey: '2026-11-03',
        mood: 'calm',
        tags: ['线性代数', '实验预习'],
        content: '完成了线性空间与基变换的课堂笔记整理，并预习了力学实验数据处理步骤。',
        createdAt: Date.parse('2026-11-03T21:10:00+08:00'),
        updatedAt: Date.parse('2026-11-03T21:30:00+08:00')
      },
      '2026-11-01': {
        dateKey: '2026-11-01',
        mood: 'happy',
        tags: ['周计划'],
        content: '制定第十周复习节奏：优先收尾大学物理期中复习，周五前交齐实验报告。',
        createdAt: Date.parse('2026-11-01T20:00:00+08:00'),
        updatedAt: Date.parse('2026-11-01T20:20:00+08:00')
      }
    }
  }

  const copilotSession = {
    id: 'cp-example-demo',
    title: '本周作业截止与高等数学课件整理',
    totalTokens: 2480,
    activeContextTokens: 2480,
    createdAt: Date.parse('2026-11-04T10:10:00+08:00'),
    updatedAt: Date.parse('2026-11-04T10:18:00+08:00'),
    messages: [
      {
        id: 'msg-u-1',
        role: 'user',
        content: '帮我查一下这周待办的作业和考试，并把高等数学最新两份课件准备下载到本地。',
        createdAt: Date.parse('2026-11-04T10:16:00+08:00')
      },
      {
        id: 'msg-a-1',
        role: 'assistant',
        model: 'auto',
        elapsedSec: 2.4,
        toolTraces: [
          {
            id: 't-1',
            name: 'get_schedule',
            label: '查询本周课表、作业与考试',
            status: 'done',
            durationMs: 118,
            outputPreview: '本周共 2 项未完成截止任务、1 场期中考试'
          },
          {
            id: 't-2',
            name: 'get_course_items',
            label: '检索「高等数学 A」课件目录',
            status: 'done',
            durationMs: 164,
            outputPreview: '命中 5 份 PDF/PPTX 课件'
          }
        ],
        content: [
          '本周需优先关注以下 2 项安排：',
          '',
          '| 事项 | 时间 | 状态 |',
          '| --- | --- | --- |',
          '| **大学物理期中考试** | 11/6 14:00 · 东中院 2-105 | 剩余 2 天 |',
          '| **力学实验数据分析报告** | 11/6 23:59 截止 | 待提交 |',
          '',
          '另外，「高等数学 A」课件目录下已定位到最新的 2 份文档，确认上方卡片后即可加入本地下载队列。'
        ].join('\n'),
        approvals: [
          {
            approvalId: 'apr-example-1',
            toolName: 'queue_download',
            title: '加入本地下载队列（2 份课件）',
            summary: '高等数学 A · 课件资料 → D:\\课程资料',
            details: ['第二章 基本概念.pdf（1.6 MB）', '期中复习提纲.pdf（4.0 MB）'],
            editableDir: 'D:\\课程资料',
            createdAt: Date.parse('2026-11-04T10:17:30+08:00'),
            status: 'approved'
          }
        ],
        usage: { promptTokens: 1620, completionTokens: 860, totalTokens: 2480 },
        createdAt: Date.parse('2026-11-04T10:17:45+08:00')
      }
    ]
  }

  const qoderQuota = {
    ok: true,
    pendingSync: false,
    plan: 'SJTU Pro',
    orgName: '上海交通大学',
    quotaExceeded: false,
    userQuota: { total: 400, used: 118, remaining: 282, unit: 'credits' },
    orgResourcePackage: { total: 600, used: 145, remaining: 455, available: true, unit: 'credits' },
    combinedQuota: { total: 1000, used: 263, remaining: 737, unit: 'credits' },
    pools: [
      { id: 'user', label: '个人月度额度', total: 400, used: 118, remaining: 282, available: true, unit: 'credits' },
      { id: 'org', label: '学校组织资源包', total: 600, used: 145, remaining: 455, available: true, unit: 'credits' }
    ],
    nextResetAt: '2026-12-01T00:00:00+08:00',
    nextResetMmdd: '12-01',
    nextResetLabel: '12月1日',
    nextResetDays: 27
  }

  const cloudItems = [
    '2026 秋季课程资料',
    '课堂录播',
    '课程笔记',
    '线性代数复习提纲.pdf',
    '本周学习计划.md'
  ].map((name, i) => ({
    name,
    type: i < 3 ? 'dir' : 'file',
    size: i < 3 ? 0 : 1024 * 1024 * (i - 1),
    modificationTime: '2026-11-04T08:00:00Z'
  }))

  const group = values =>
    new Proxy(values, {
      get(target, key) {
        if (key in target) return target[key]
        return String(key).startsWith('on') ? noSubscription : ok
      }
    })
  const space = {
    availableSpace: String(80 * 1024 ** 3),
    capacity: String(100 * 1024 ** 3),
    hasPersonalSpace: true,
    size: String(20 * 1024 ** 3)
  }

  window.api = group({
    version: '2.5.9',
    platform: 'win32',
    setTheme: ok,
    getDefaultDownloadsDir: async () => 'D:\\课程资料',
    checkUpdate: async () => ({
      hasUpdate: false,
      currentVersion: '2.5.9',
      latestVersion: '2.5.9',
      releaseUrl: null,
      releaseNotes: null,
      asset: null
    }),
    window: group({
      isMaximized: async () => ({ maximized: false }),
      hasOngoingTasks: async () => ({ ongoing: false })
    }),
    auth: group({
      status: async () => ({ loggedIn: true, accountName: '交大同学' })
    }),
    credentials: group({ list: async () => [] }),
    backup: group({
      status: async () => ({ recoverableCount: 0, updateCourseCount: 0 }),
      snapshot: async () => ({ archives: [], subscriptions: [], recoverable: [] })
    }),
    download: group({
      getSnapshot: async () => [],
      onProgress: noSubscription,
      onTransferSpeed: noSubscription,
      setConcurrency: ok,
      setSpeedLimit: ok
    }),
    canvas: group({
      listCourses: async () => ({ ok: true, courses }),
      scanCourse: async () => ({ ok: true, filesTabAccessible: true, ...data }),
      classVideoScan: async () => ({ ok: true, sessions: [], teachers: [], lectures: [] }),
      moduleVideoScan: async () => ({ ok: true, tasks: [], extTools: [], extUrls: [] })
    }),
    cnmooc: group({
      status: async () => ({ ok: true, loggedIn: true, courses: [] }),
      scan: async () => ({ ok: true, courses: [] })
    }),
    vsjtu: group({
      scanAudit: async () => ({ ok: true, data: { list: [], total: 0 } })
    }),
    schedule: group({
      fetchEvents: async () => ({
        ok: true,
        events,
        weeks,
        currentWeek: '第十周',
        semesterTitle: '秋季学期'
      }),
      onEventsProgress: noSubscription,
      fetchJiaowu: async () => ({
        ok: true,
        xnm: '2026',
        xqm: '3',
        termTitle: '2026-2027学年 秋季学期',
        courses: [],
        studentGrade: '2025'
      })
    }),
    planner: group({
      load: async () => ({ ok: true, snapshot: plannerSnapshot }),
      migrateFromRenderer: async () => ({ ok: true, snapshot: plannerSnapshot, migrated: false }),
      onChanged: noSubscription
    }),
    ai: group({
      getKeyStatus: async () => ({ hasKey: true }),
      qoderStatus: async () => ({
        enabled: true,
        running: true,
        loggedIn: true,
        hasPat: true,
        binaryAvailable: true,
        baseUrl: 'http://127.0.0.1:10081',
        mcpEnabled: false,
        mcpMode: 'readonly'
      }),
      qoderModels: async () => ({ ok: true, models: ['auto', 'qwen3-coder-plus', 'claude-sonnet-4'] }),
      qoderQuota: async () => qoderQuota,
      copilotSyncContext: ok,
      copilotListSessions: async () => [
        {
          id: copilotSession.id,
          title: copilotSession.title,
          messageCount: copilotSession.messages.length,
          totalTokens: copilotSession.totalTokens,
          createdAt: copilotSession.createdAt,
          updatedAt: copilotSession.updatedAt,
          previewText: '本周需优先关注以下 2 项安排…'
        }
      ],
      copilotLoadSession: async () => copilotSession,
      copilotCreateSession: async () => copilotSession,
      onCopilotStream: noSubscription
    }),
    cloudpan: group({
      getCachedToken: async () => 'example-only-token',
      directLogin: async () => ({ ok: true, userToken: 'example-only-token' }),
      spaceInfo: async () => ({ ok: true, info: space }),
      listDirectory: async dirPath => ({
        ok: true,
        data: {
          path: dirPath || [],
          currentDirName: (dirPath || []).at(-1) || '我的云盘',
          totalNum: cloudItems.length,
          page: 1,
          pageSize: 500,
          contents: cloudItems
        }
      })
    }),
    ppt: group({}),
    feedback: group({ reportRendererLog: ok })
  })

  localStorage.setItem(
    'sjtu-course-downloader',
    JSON.stringify({
      version: 6,
      state: {
        theme: 'light',
        activeTab: 'canvas',
        lastCourseTab: 'canvas',
        hasCompletedInitialSetup: true,
        lastSetupVersion: '2.5.9',
        downloadMode: 'local',
        localDestRoot: 'D:\\课程资料',
        courseViewMode: 'grid',
        canvasSelectedTerm: '2026-2027-1',
        scheduleViewMode: 'week',
        aiProviderPreset: 'qoder',
        aiModel: 'auto'
      }
    })
  )
  window.__documentationData = { courses, data }
}
