/**
 * Stylesheet injection for the slide panel. The client bundle carries the sheet
 * text (`styles.css?inline`); the plugin mounts one tagged `<style>` element
 * when its fiber activates and removes it on disposal, so a disabled plugin
 * leaves no styling behind.
 */

const PLUGIN_ATTR = '@deepseek-ai/dsh-slide'
const TAG_ID = `${PLUGIN_ATTR}/styles.css`

function findSheet(): HTMLStyleElement | null {
  if (typeof document === 'undefined') return null
  const existing = document.querySelector(`style[data-plugin-css=${JSON.stringify(TAG_ID)}]`)
  return existing !== null && existing.tagName.toLowerCase() === 'style'
    ? (existing as HTMLStyleElement)
    : null
}

/**
 * 挂上本插件的样式表；同一文档里重复调用只更新那一张 `<style>`，不会叠加。
 * 样式文本由打包期 `styles.css?inline` 注入，此处只负责生命周期。
 * @param css - lightningcss 编译后的样式文本。
 */
export function mountPluginCss(css: string): void {
  if (typeof document === 'undefined') return
  const tag = findSheet() ?? document.createElement('style')
  tag.dataset.plugin = PLUGIN_ATTR
  tag.dataset.pluginCss = TAG_ID
  tag.textContent = css
  if (tag.parentNode === null) document.head.appendChild(tag)
}

/**
 * 摘掉本插件挂的样式表；插件卸载后页面回到没有幻灯片样式的状态，
 * 重新激活时会再次挂载。
 */
export function releasePluginCss(): void {
  if (typeof document === 'undefined') return
  for (const tag of document.querySelectorAll(`style[data-plugin="${PLUGIN_ATTR}"]`)) {
    tag.remove()
  }
}
