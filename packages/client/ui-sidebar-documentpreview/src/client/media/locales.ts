/** Locale-owned media renderer labels and status text. */
export const zh = {
  title: '媒体',
  preview: '媒体预览：{name}',
  loading: '媒体加载中...',
  failed: '无法播放这个媒体文件',
  unsupported: '媒体预览不可用',
} satisfies Record<string, string>

/** Media renderer dictionary keys. */
export type MediaPreviewKey = keyof typeof zh

/** English media preview labels. */
export const en = {
  title: 'Media',
  preview: 'Media preview: {name}',
  loading: 'Loading media...',
  failed: 'This media file could not be played.',
  unsupported: 'Media preview is unavailable.',
} satisfies Record<MediaPreviewKey, string>

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface LocaleNamespaceMap {
    /** Audio/video preview accessible name and status text. */
    sidebarMedia: MediaPreviewKey
  }
}

/** Japanese media preview labels. */
export const ja = {
  title: 'メディア',
  preview: 'メディアプレビュー: {name}',
  loading: 'メディアを読み込み中...',
  failed: 'このメディアファイルを再生できませんでした。',
  unsupported: 'メディアプレビューは利用できません。',
} satisfies Record<keyof typeof en, string>

/** Spanish media preview labels. */
export const es = {
  title: 'Multimedia',
  preview: 'Vista previa multimedia: {name}',
  loading: 'Cargando multimedia...',
  failed: 'Este archivo multimedia no se pudo reproducir.',
  unsupported: 'La vista previa multimedia no está disponible.',
} satisfies Record<keyof typeof en, string>

/** French media preview labels. */
export const fr = {
  title: 'Média',
  preview: 'Aperçu du média : {name}',
  loading: 'Chargement du média...',
  failed: 'Ce fichier multimédia n’a pas pu être lu.',
  unsupported: 'L’aperçu multimédia est indisponible.',
} satisfies Record<keyof typeof en, string>

/** German media preview labels. */
export const de = {
  title: 'Medien',
  preview: 'Medienvorschau: {name}',
  loading: 'Medien werden geladen...',
  failed: 'Diese Mediendatei konnte nicht wiedergegeben werden.',
  unsupported: 'Die Medienvorschau ist nicht verfügbar.',
} satisfies Record<keyof typeof en, string>

/** Russian media preview labels. */
export const ru = {
  title: 'Медиа',
  preview: 'Просмотр медиа: {name}',
  loading: 'Загрузка медиа...',
  failed: 'Не удалось воспроизвести этот медиафайл.',
  unsupported: 'Просмотр медиа недоступен.',
} satisfies Record<keyof typeof en, string>

/** Portuguese media preview labels. */
export const pt = {
  title: 'Mídia',
  preview: 'Pré-visualização de mídia: {name}',
  loading: 'Carregando mídia...',
  failed: 'Não foi possível reproduzir este arquivo de mídia.',
  unsupported: 'A pré-visualização de mídia está indisponível.',
} satisfies Record<keyof typeof en, string>
