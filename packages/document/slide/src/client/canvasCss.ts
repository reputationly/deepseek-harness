/**
 * 预览 iframe 里覆盖画稿自带样式的 CSS 生成器。
 *
 * 放在独立的 `.ts` 模块而不是组件文件里：它是布局覆盖样式，不是产品文案，
 * 而 `verify-client-ui-i18n` 会把 `.tsx` 里显式声明 `: string` 返回值中的自然语言模板当作硬编码文案。
 */

/**
 * 把画稿压进固定画布：钉住 `html`/`body` 与舞台尺寸，并隐藏画稿自带的翻页控件。
 * @param canvasW - 目标画布宽度（像素）。
 * @param canvasH - 目标画布高度（像素）。
 * @returns 注入 iframe 的完整样式文本。
 */
export function buildStageOverrideCss(canvasW: number, canvasH: number): string {
  return `
html, body {
  width: ${canvasW}px !important;
  height: ${canvasH}px !important;
  margin: 0 !important;
  padding: 0 !important;
  overflow: hidden !important;
}
.viewport, .deck-viewport {
  position: relative !important;
  inset: 0 !important;
  width: ${canvasW}px !important;
  height: ${canvasH}px !important;
  overflow: hidden !important;
  display: block !important;
}
.deck-stage, #stage {
  position: relative !important;
  left: 0 !important;
  top: 0 !important;
  width: ${canvasW}px !important;
  height: ${canvasH}px !important;
  transform: none !important;
  box-shadow: none !important;
}
.deck-controls, .deck-nav, .slide-nav, .nav-controls, .controls, .nav-pill, .deck-hud, .hud {
  display: none !important;
}
`
}

/**
 * 缩略图用的覆盖样式：在舞台样式之上关掉交互与动画，保证同一页缩略图与画布一致。
 * @param canvasW - 目标画布宽度（像素）。
 * @param canvasH - 目标画布高度（像素）。
 * @returns 注入缩略图 iframe 的完整样式文本。
 */
export function buildThumbOverrideCss(canvasW: number, canvasH: number): string {
  return `${buildStageOverrideCss(canvasW, canvasH)}
html, body {
  pointer-events: none !important;
  user-select: none !important;
}
.slide {
  display: block !important;
  position: absolute !important;
  inset: 0 !important;
  width: ${canvasW}px !important;
  height: ${canvasH}px !important;
  opacity: 1 !important;
  visibility: visible !important;
  transform: none !important;
  animation: none !important;
  transition: none !important;
}
`
}
