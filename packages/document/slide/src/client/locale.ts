/**
 * 面板文案表与取值规则。中文是主语言，英文表键集与中文一致；
 * `resolveUiLocale` 把宿主给的语言标记收敛到这两者之一，未知语言回落到中文。
 *
 * 文件名是 `locale.ts` 而不是 `i18n.ts`：`verify-client-ui-i18n` 只承认 locale owner
 * （`locale.ts`、`locales.ts` 或 `/locales/` 目录）拥有产品文案，其余文件里的字面量都会被判为硬编码。
 */

export type UiLocale = 'zh' | 'en'

/**
 * 把宿主的语言标记收敛成面板语言。
 * @param raw - 宿主给的语言标记，如 `zh-CN`、`en-US`；缺省或未知时返回 `zh`。
 * @returns 面板使用的语言。
 */
export function resolveUiLocale(raw?: string | null): UiLocale {
  const normalized = (raw ?? '').trim().toLowerCase()
  if (normalized.startsWith('en')) return 'en'
  if (normalized.startsWith('zh')) return 'zh'
  if (typeof navigator !== 'undefined' && typeof navigator.language === 'string') {
    return navigator.language.toLowerCase().startsWith('en') ? 'en' : 'zh'
  }
  return 'zh'
}

const MESSAGES = {
  zh: {
    guideDesc: '设计稿画廊、可编辑 HTML 画布预览，以及离线 HTML 与原生 PPTX 导出',
    tabDrafts: '设计稿',
    tabSlides: '幻灯片',
    viewSwitchAria: '视图切换',
    compareDraft: '对比设计稿',
    exitCompare: '退出对比',
    compareSplit: '拉帘对比',
    compareFull: '整页设计稿',
    compareModeAria: '对比模式',
    compareEmpty: '本页暂无对应设计稿',
    draftBadge: '设计稿 · P{page}',
    htmlBadge: 'HTML 幻灯片 · P{page}',
    exportHtml: '导出网页',
    exportingHtml: '导出中…',
    exportPptx: '导出 PPTX',
    openPptx: '查看 PPTX',
    exportingPptx: '导出中…',
    fullscreen: '全屏查看',
    exitFullscreen: '退出全屏',
    refresh: '刷新画稿',
    prevSlide: '上一页',
    nextSlide: '下一页',
    prevImage: '上一张',
    nextImage: '下一张',
    close: '关闭',
    closeLightbox: '关闭大图',
    editSlide: '修改此页',
    editSlideTooltip: '在左侧对话中修改当前页',
    copy: '复制',
    copied: '已复制',
    slideLabel: '第 {page} 页',
    slideAlt: '第 {page} 页设计稿',
    slideThumbAlt: '第 {page} 页缩略图',
    canvasIframeTitle: '幻灯片 HTML 画布',
    copySnippet: '第 {page} 页 · 设计稿引用',
    deckCount: '共 {count} 页设计稿',
    overviewLabel: '2×2 总览',
    explorePoolTitle: '项目探索素材池（{count} 张 · AI 可随时复用到其他页）',
    exploreOption: '方案 {idx}',
    exploreLightboxLabel: '探索素材 {idx} · {name}',
    galleryEmptyTitle: '设计稿还在路上呢',
    galleryEmptyDesc: '在左侧聊聊你的想法，我会先把整套视觉稿画出来摆在这里给你看。',
    htmlMissing: '未找到可预览的 HTML 画布',
    htmlLoadFailed: '加载 HTML 画布失败',
    emptyHeading: '第一页，从这里开始',
    emptyDesc: '在左侧说说主题或丢份资料，定调封面会先画在这里。',
    statusIdle: '等待开始',
    step1Title: '定调封面',
    step1Desc: '按品牌与主题匹配画风',
    step2Title: '整套视觉稿',
    step2Desc: '每页都能放大或单页重画',
    step3Title: '画布预览',
    step3Desc: '逐页浏览并导出网页与 PPTX',
    toastRefreshFail: '刷新画稿失败',
    toastOpenedPptx: '已打开 {path}',
    toastReadyPptx: 'PPTX 已就绪：{path}',
    toastExportedPptx: '已导出 {path}',
    toastExportPptxFail: '导出 PPTX 失败',
    toastExportHtmlDone: '离线 HTML 打包好啦',
    toastExportHtmlFail: '导出 HTML 失败',
    toastEditPrefilled: '已定位到第 {page} 页，可直接输入修改意见',
    toastEditCopied: '已复制「第 {page} 页」修改前缀',
    toastCopiedRef: '已复制第 {page} 页引用',
    editPromptWithPath: '第 {page} 页（{path}）：',
    editPromptPlain: '第 {page} 页：',
    pptChip: '制作 PPT',
    pptExamplesAria: 'PPT 示例请求',
    pptExampleLaunch: '下周给全公司讲新上线的家庭共享相册，做 6 页内部发布会 PPT',
    pptExampleCourse: '初二物理《浮力》课件，10 页，要有实验示意，学生看得懂就行',
    brandName: '幻灯片',
    deckPagesShort: '{count}p',
    deckHtmlShort: 'HTML',
    exitCompareTitle: '退出对比 (Esc)',
    exitFullscreenTitle: '退出全屏 (Esc)',
    errorTitle: '幻灯片预览遇到渲染异常',
    errorReload: '重新加载预览',
  },
  en: {
    guideDesc: 'Design draft gallery, live HTML slide canvas, offline HTML, and native PPTX export',
    tabDrafts: 'Drafts',
    tabSlides: 'Slides',
    viewSwitchAria: 'View switcher',
    compareDraft: 'Compare Draft',
    exitCompare: 'Exit Compare',
    compareSplit: 'Split',
    compareFull: 'Full Draft',
    compareModeAria: 'Compare mode',
    compareEmpty: 'No matching draft for this slide',
    draftBadge: 'Draft · P{page}',
    htmlBadge: 'HTML Slide · P{page}',
    exportHtml: 'Export HTML',
    exportingHtml: 'Exporting…',
    exportPptx: 'Export PPTX',
    openPptx: 'Open PPTX',
    exportingPptx: 'Exporting…',
    fullscreen: 'Fullscreen',
    exitFullscreen: 'Exit Fullscreen',
    refresh: 'Refresh decks',
    prevSlide: 'Previous slide',
    nextSlide: 'Next slide',
    prevImage: 'Previous image',
    nextImage: 'Next image',
    close: 'Close',
    closeLightbox: 'Close lightbox',
    editSlide: 'Edit slide',
    editSlideTooltip: 'Prefill the composer to revise this slide',
    copy: 'Copy',
    copied: 'Copied',
    slideLabel: 'Slide {page}',
    slideAlt: 'Slide {page} draft',
    slideThumbAlt: 'Slide {page} thumbnail',
    canvasIframeTitle: 'Slide HTML Canvas',
    copySnippet: 'Slide {page} · Design draft reference',
    deckCount: '{count} design drafts',
    overviewLabel: '2×2 Overview',
    explorePoolTitle: 'Project Exploration Pool ({count} · reusable on any slide)',
    exploreOption: 'Opt {idx}',
    exploreLightboxLabel: 'Exploration {idx} · {name}',
    galleryEmptyTitle: 'Design drafts are on the way',
    galleryEmptyDesc: 'Share your topic or files on the left to generate design drafts here.',
    htmlMissing: 'No previewable HTML canvas found',
    htmlLoadFailed: 'Failed to load HTML canvas',
    emptyHeading: 'Your first slide starts here',
    emptyDesc: 'Share a topic or drop files on the left—the cover direction will appear here first.',
    statusIdle: 'Waiting to begin',
    step1Title: 'Cover Direction',
    step1Desc: 'Match art direction to your brand and topic',
    step2Title: 'Visual Drafts',
    step2Desc: 'Zoom any slide or redraw individual pages',
    step3Title: 'Live Canvas',
    step3Desc: 'Browse slides and export HTML or native PPTX',
    toastRefreshFail: 'Failed to refresh decks',
    toastOpenedPptx: 'Opened {path}',
    toastReadyPptx: 'PPTX ready: {path}',
    toastExportedPptx: 'Exported {path}',
    toastExportPptxFail: 'Failed to export PPTX',
    toastExportHtmlDone: 'Standalone HTML downloaded',
    toastExportHtmlFail: 'Failed to export HTML',
    toastEditPrefilled: 'Prefilled Slide {page} in composer',
    toastEditCopied: 'Copied Slide {page} prompt prefix',
    toastCopiedRef: 'Copied Slide {page} reference',
    editPromptWithPath: 'Slide {page} ({path}): ',
    editPromptPlain: 'Slide {page}: ',
    pptChip: 'Make a deck',
    pptExamplesAria: 'Deck request examples',
    pptExampleLaunch: 'A 6-page internal launch deck for our new family photo sharing, presenting to the whole company next week',
    pptExampleCourse: 'A 10-page physics lesson deck on buoyancy, with experiment diagrams students can follow',
    brandName: 'Slides',
    deckPagesShort: '{count}p',
    deckHtmlShort: 'HTML',
    exitCompareTitle: 'Exit Compare (Esc)',
    exitFullscreenTitle: 'Exit Fullscreen (Esc)',
    errorTitle: 'Slide preview hit a render error',
    errorReload: 'Reload preview',
  },
} as const

/** 文案键集，取自中文表的键；英文表必须覆盖同一组键。 */
export type UiMessageKey = keyof (typeof MESSAGES)['zh']

/**
 * 取一条文案并把 `{name}` 占位符换成实参。
 * @param locale - 面板语言。
 * @param key - 文案键。
 * @param params - 占位符到取值的映射；省略时原样返回模板。
 * @returns 替换后的文案。
 */
export function tUi(
  locale: UiLocale,
  key: UiMessageKey,
  params?: Record<string, string | number>,
): string {
  const table = MESSAGES[locale]
  let template: string = table[key]
  if (params !== undefined) {
    for (const [k, v] of Object.entries(params)) {
      template = template.replaceAll(`{${k}}`, String(v))
    }
  }
  return template
}
