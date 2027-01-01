import month01Img from '../../assets/calendar/month-01.webp'
import month02Img from '../../assets/calendar/month-02.webp'
import month03Img from '../../assets/calendar/month-03.webp'
import month04Img from '../../assets/calendar/month-04.webp'
import month05Img from '../../assets/calendar/month-05.webp'
import month06Img from '../../assets/calendar/month-06.webp'
import month07Img from '../../assets/calendar/month-07.webp'
import month08Img from '../../assets/calendar/month-08.webp'
import month09Img from '../../assets/calendar/month-09.webp'
import month10Img from '../../assets/calendar/month-10.webp'
import month11Img from '../../assets/calendar/month-11.webp'
import month12Img from '../../assets/calendar/month-12.webp'

export interface CalendarMonthArtworkMeta {
  /** 月份 1..12（跨任意年份复用） */
  month: number
  /** 补零两位月标，如 '03' */
  monthPadded: string
  /** 中文月名，如 '三月' */
  chineseMonth: string
  /** 英文月名，如 'March' */
  englishName: string
  /** 画面对应的交大地标与时节 */
  landmark: string
  /** 月日历顶部景窗展示的克制单句诗韵 */
  shortPoem: string
  /** 原画赏析弹窗中展示的官方完整月度短诗 */
  fullPoem: readonly string[]
  /** 内置离线官方手绘校园插画 */
  defaultSrc: string
  /** 月日历顶部画景窗焦点坐标（CSS object-position） */
  canopyPosition: string
  /** 年日历纤细画眉焦点坐标（CSS object-position） */
  yearStripPosition: string
  /** 用于约 5% 极淡氛围微光的低饱和 RGB 元组 */
  ambientRgb: string
}

export interface ResolvedCalendarMonthArtwork extends CalendarMonthArtworkMeta {
  src: string
}

export const SJTU_CALENDAR_MONTHS: readonly CalendarMonthArtworkMeta[] = [
  {
    month: 1,
    monthPadded: '01',
    chineseMonth: '一月',
    englishName: 'January',
    landmark: '饮水思源碑 · 晴雪',
    shortPoem: '瑞雪迎新，岁序初开',
    fullPoem: [
      '瑞雪迎新，岁序初开',
      '年味初现，万物蛰伏',
      '怀揣一整年的期许',
      '交大人步履坚定阔步向前'
    ],
    defaultSrc: month01Img,
    canopyPosition: '50% 42%',
    yearStripPosition: '50% 38%',
    ambientRgb: '68, 118, 182'
  },
  {
    month: 2,
    monthPadded: '02',
    chineseMonth: '二月',
    englishName: 'February',
    landmark: '暮色红砖馆 · 华灯',
    shortPoem: '余寒未褪，春在萌发',
    fullPoem: [
      '余寒未褪，春在萌发',
      '花蕊初绽，悄悄点亮校园一隅',
      '爆竹声声辞旧岁，新春如约而至',
      '每一份崭新的春意，都藏在岁月的沉淀之中'
    ],
    defaultSrc: month02Img,
    canopyPosition: '50% 44%',
    yearStripPosition: '50% 42%',
    ambientRgb: '176, 108, 72'
  },
  {
    month: 3,
    monthPadded: '03',
    chineseMonth: '三月',
    englishName: 'March',
    landmark: '窗外白玉兰 · 春晴',
    shortPoem: '惊蛰风暖，花信如期',
    fullPoem: [
      '惊蛰风暖，花信如期',
      '暖阳漫过窗沿，玉兰在枝头舒展',
      '抽枝吐绿，处处皆是生机',
      '最是一年春好处，莫负春光莫负时'
    ],
    defaultSrc: month03Img,
    canopyPosition: '50% 36%',
    yearStripPosition: '50% 32%',
    ambientRgb: '98, 134, 178'
  },
  {
    month: 4,
    monthPadded: '04',
    chineseMonth: '四月',
    englishName: 'April',
    landmark: '樱花窗景阶梯教室',
    shortPoem: '春风和煦，晴光正好',
    fullPoem: [
      '春风和煦，晴光正好',
      '佳木舒展枝叶，青草铺展生机',
      '风拂林间，摇曳生姿',
      '处处彰显校园蓬勃向上的朝气'
    ],
    defaultSrc: month04Img,
    canopyPosition: '50% 34%',
    yearStripPosition: '50% 30%',
    ambientRgb: '164, 120, 96'
  },
  {
    month: 5,
    monthPadded: '05',
    chineseMonth: '五月',
    englishName: 'May',
    landmark: '凯旋门 · 红郁金香',
    shortPoem: '初夏拉开五月的序幕',
    fullPoem: [
      '初夏拉开五月的序幕',
      '草木沉静，自有蓬勃的力量',
      '迎着明朗晴光笃步前行',
      '我们追风逐光，向阳生长'
    ],
    defaultSrc: month05Img,
    canopyPosition: '50% 48%',
    yearStripPosition: '50% 44%',
    ambientRgb: '158, 78, 86'
  },
  {
    month: 6,
    monthPadded: '06',
    chineseMonth: '六月',
    englishName: 'June',
    landmark: '暮光东门 · 水影',
    shortPoem: '六月风至，迎来告别的时节',
    fullPoem: [
      '六月风至，迎来告别的时节',
      '呦呦鹿鸣，伴着毕业季的歌声',
      '挥手作别，带走交大的珍藏回忆',
      '奔赴全新的山海征途'
    ],
    defaultSrc: month06Img,
    canopyPosition: '50% 42%',
    yearStripPosition: '50% 38%',
    ambientRgb: '82, 114, 174'
  },
  {
    month: 7,
    monthPadded: '07',
    chineseMonth: '七月',
    englishName: 'July',
    landmark: '思源湖夜亭 · 柳影',
    shortPoem: '蝉鸣盛夏，风荷摇曳',
    fullPoem: [
      '蝉鸣盛夏，风荷摇曳',
      '小暑大暑接连而至',
      '热浪一层压着一层',
      '草木在骄阳下舒展，校园满是热烈的夏日模样'
    ],
    defaultSrc: month07Img,
    canopyPosition: '50% 44%',
    yearStripPosition: '50% 42%',
    ambientRgb: '112, 134, 78'
  },
  {
    month: 8,
    monthPadded: '08',
    chineseMonth: '八月',
    englishName: 'August',
    landmark: '雨霁校园 · 晴虹',
    shortPoem: '晴空如洗，风载曙光',
    fullPoem: [
      '晴空如洗，白鸽结伴飞过',
      '风载曙光，吹开满园新绿',
      '在深耕与求索中',
      '时光默默积蓄力量'
    ],
    defaultSrc: month08Img,
    canopyPosition: '50% 56%',
    yearStripPosition: '50% 52%',
    ambientRgb: '78, 110, 166'
  },
  {
    month: 9,
    monthPadded: '09',
    chineseMonth: '九月',
    englishName: 'September',
    landmark: '图书馆秋窗 · 书页',
    shortPoem: '书页轻启，新的旅程自此展开',
    fullPoem: [
      '暑热未尽，新学期的钟声敲响',
      '清风掠过林荫，校园迎来新生的身影',
      '书页轻启，新的旅程自此展开',
      '以实干为笔，奔赴新的征程'
    ],
    defaultSrc: month09Img,
    canopyPosition: '50% 52%',
    yearStripPosition: '50% 48%',
    ambientRgb: '166, 118, 66'
  },
  {
    month: 10,
    monthPadded: '10',
    chineseMonth: '十月',
    englishName: 'October',
    landmark: '湖心秋亭 · 俯瞰层林',
    shortPoem: '清风拂面，秋意渐浓',
    fullPoem: [
      '清风拂面，秋意渐浓',
      '垂柳轻拂，影落思源湖畔的长椅',
      '层林染彩，迎来收获的季节',
      '岁月的耕耘，终在时光里结出硕果'
    ],
    defaultSrc: month10Img,
    canopyPosition: '50% 48%',
    yearStripPosition: '50% 48%',
    ambientRgb: '64, 118, 122'
  },
  {
    month: 11,
    monthPadded: '11',
    chineseMonth: '十一月',
    englishName: 'November',
    landmark: '校园水杉 · 龙舟竞渡',
    shortPoem: '龙舟破浪而行，满载意气',
    fullPoem: [
      '龙舟破浪而行，满载意气',
      '每一滴汗水，都留有回响',
      '挥桨不停，奋楫争先',
      '以热忱赴前路，一往无前'
    ],
    defaultSrc: month11Img,
    canopyPosition: '50% 48%',
    yearStripPosition: '50% 46%',
    ambientRgb: '176, 108, 62'
  },
  {
    month: 12,
    monthPadded: '12',
    chineseMonth: '十二月',
    englishName: 'December',
    landmark: '22 号楼 · 冬日银杏',
    shortPoem: '岁序将尽，驻足回望，慢慢沉淀',
    fullPoem: [
      '岁序将尽，驻足回望，慢慢沉淀',
      '静静积蓄暖意，等待春风归来',
      '走过的每一段耕耘',
      '都成为此刻丰盈的收获与前行的底气'
    ],
    defaultSrc: month12Img,
    canopyPosition: '50% 56%',
    yearStripPosition: '50% 52%',
    ambientRgb: '164, 138, 64'
  }
] as const

export const SJTU_CALENDAR_ATTRIBUTION = '画幅源自上海交通大学官方台历（南洋通讯社）'

/**
 * 解析任意月份（1..12，按模归约兼容跨年偏移）的内置交大官方台历画幅与元数据。
 */
export function resolveCalendarMonthArtwork(month: number): ResolvedCalendarMonthArtwork {
  const normalized = (((Math.trunc(month) - 1) % 12) + 12) % 12
  const meta = SJTU_CALENDAR_MONTHS[normalized]
  return {
    ...meta,
    src: meta.defaultSrc
  }
}
