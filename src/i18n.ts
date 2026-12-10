import { fitStatusBarTooltip, type StatusBarTooltipSegment } from './model'

export type Locale = 'zh' | 'en'

export type DraftActionKey =
  | 'park'
  | 'copyMark'
  | 'delete'
  | 'clearCopied'
  | 'undo'
  | 'restore'

export interface StatusBarMessages {
  readonly parkLabel: string
  readonly copyLabel: string
  readonly countOpenMissedLabel: string
  readonly parkResultLabels: {
    readonly parked: string
    readonly duplicate: string
    readonly noText: string
    readonly tooLong: string
    readonly imageTooBig: string
    readonly failed: string
  }
  readonly copyResultLabels: {
    readonly copied: string
    readonly noDrafts: string
    readonly failed: string
  }
  readonly lastLine: (time: string, detail: string) => string
  readonly parkLast: {
    readonly parked: (preview: string) => string
    readonly parkedImage: (w: number, h: number, sizeLabel: string) => string
    readonly duplicate: (ago: string) => string
    readonly noText: string
    readonly tooLong: (formattedLength: string, formattedMax: string) => string
    readonly tooLarge: (formattedMax: string) => string
    readonly imageTooBig: (sizeLabel: string) => string
    readonly imagesFull: string
    readonly budgetFull: string
    readonly readFailed: string
    readonly saveFailed: string
  }
  readonly copyLast: {
    readonly copied: (preview: string) => string
    readonly copiedImage: string
    readonly copiedTextWithImages: (preview: string, imageCount: number) => string
    readonly noDrafts: string
    readonly failed: string
    readonly copyImageFailed: string
  }
  readonly countOpenMissedLast: string
  readonly shortHints: {
    readonly park: string
    readonly copy: string
    readonly countGroupRoom: string
    readonly countFallback: string
  }
  readonly parkTooltipSegments: (lastLine?: string) => StatusBarTooltipSegment[]
  readonly copyTooltipSegments: (
    latest?: { preview: string; copiedAgo?: string; imageCount?: number } | null,
    lastLine?: string
  ) => StatusBarTooltipSegment[]
  readonly countTooltipWithDraftsSegments: (
    n: number,
    latestPreview: string,
    fallback?: boolean,
    lastLine?: string
  ) => StatusBarTooltipSegment[]
  readonly countTooltipEmptySegments: (
    fallback?: boolean,
    lastLine?: string
  ) => StatusBarTooltipSegment[]
  readonly parkTooltip: (lastLine?: string) => string
  readonly copyTooltip: (
    latest?: { preview: string; copiedAgo?: string; imageCount?: number } | null,
    lastLine?: string
  ) => string
  readonly countTooltipWithDrafts: (
    n: number,
    latestPreview: string,
    fallback?: boolean,
    lastLine?: string
  ) => string
  readonly countTooltipEmpty: (fallback?: boolean, lastLine?: string) => string
}

export interface Messages {
  readonly locale: Locale
  readonly composerLabel: string
  readonly composerPlaceholder: string
  readonly composerHintEmpty: string
  readonly saving: string
  readonly saved: string
  readonly unsaved: string
  readonly parkButton: string
  readonly parkedHeading: string
  readonly clearCopied: (k: number) => string
  readonly clearCopiedTooltip: string
  readonly draftContentLabel: string
  readonly copiedBadge: (ago: string) => string
  readonly copyButton: string
  readonly deleteLabel: string
  readonly expandButton: string
  readonly collapseButton: string
  readonly copyFailedMessage: string
  readonly manualCopyDone: string
  readonly cancelButton: string
  readonly recentlyDeletedTitle: string
  readonly deletedAt: (ago: string) => string
  readonly restoreButton: string
  readonly recentlyDeletedFooter: string
  readonly recentlyDeletedEmpty: string
  readonly emptyState: string
  readonly loadingText: string
  readonly loadFailedText: string
  readonly retryButton: string
  readonly saveFailedText: string
  readonly retrySaveButton: string
  readonly undoButton: string
  readonly copiedNotice: (preview: string) => string
  readonly deletedNotice: (preview: string) => string
  readonly clearedNotice: (k: number) => string
  readonly actionLabels: Readonly<Record<DraftActionKey, string>>
  readonly actionSaveFailed: (actionName: string) => string
  readonly parkClearComposeFailedNotice: string
  readonly statusBarText: (n: number) => string
  readonly tooltipWithDrafts: (n: number, latestPreview: string, fallback?: boolean) => string
  readonly tooltipEmpty: (fallback?: boolean) => string
  readonly composerPlaceholderV5: string
  readonly editPlaceholderV5: string
  readonly doneButton: string
  readonly clickToEdit: string
  readonly recentlyDeletedFooterV5: string
  readonly copyTextStep: (step: number, total: number) => string
  readonly copyImageOnly: string
  readonly copyImageStep: (imgNum: number, step: number, total: number) => string
  readonly saveImageStep: (imgNum: number, step: number, total: number) => string
  readonly imageCounter: (i: number, n: number) => string
  readonly saveAsButton: string
  readonly prevImage: string
  readonly nextImage: string
  readonly closeButton: string
  readonly missingImage: string
  readonly removeImageLabel: string
  readonly imageBadge: (n: number) => string
  readonly imageOnlyPreview: string
  readonly copyLatestImagesSuffix: (n: number) => string
  readonly copiedTextOnlyNotice: string
  readonly copiedTextNextImageNotice: string
  readonly copiedImageNextImageNotice: (i: number, next: number) => string
  readonly copiedImageDoneNotice: (i: number) => string
  readonly copyImageFailedNotice: string
  readonly imageTooBigNotice: (sizeLabel: string) => string
  readonly tooManyImagesNotice: (extraCount: number) => string
  readonly imagesFullNotice: string
  readonly imageReadFailedNotice: string
  readonly imageSaveFailedNotice: string
  readonly duplicateImageNotice: string
  readonly savedImageNextNotice: (i: number, next?: number) => string
  readonly imageRemovedNotice: string
  readonly budgetFullParkNotice: string
  readonly budgetFullRestoreNotice: string
  readonly budgetFullEditNotice: string
  readonly statusBar: StatusBarMessages
}

export function resolveLocale(locale?: string | null): Locale {
  if (typeof locale === 'string' && locale.trim().toLowerCase().startsWith('zh')) {
    return 'zh'
  }
  return 'en'
}

function formatStatusBarText(n: number): string {
  return n > 0 ? `${n} on deck` : ''
}

function hasNonEmptyText(value?: string): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

const ZH_STATUS_BAR_SHORT_HINTS = {
  park: '先 ⌘A ⌘X 剪切，再点这里',
  copy: '复制后点回输入框，再按 ⌘V',
  countGroupRoom: '群聊房间里打不开，用左边两个按钮',
  countFallback: '在右侧栏点 ✎ 标签打开 On Deck'
} as const

const EN_STATUS_BAR_SHORT_HINTS = {
  park: 'Cut with ⌘A ⌘X, then click',
  copy: 'Click the chat box, then ⌘V',
  countGroupRoom: 'Group rooms: use Park or Copy',
  countFallback: 'Click the ✎ tab in the right sidebar to open On Deck'
} as const

function buildZhParkTooltipSegments(lastLine?: string): StatusBarTooltipSegment[] {
  const segments: StatusBarTooltipSegment[] = [
    { text: '停放剪贴板里的文字', priority: 1 },
    { text: ZH_STATUS_BAR_SHORT_HINTS.park, priority: 4 }
  ]
  if (hasNonEmptyText(lastLine)) {
    segments.push({ text: lastLine, priority: 2 })
  }
  return segments
}

function buildZhCopyTooltipSegments(
  latest?: { preview: string; copiedAgo?: string; imageCount?: number } | null,
  lastLine?: string
): StatusBarTooltipSegment[] {
  const segments: StatusBarTooltipSegment[] = [{ text: '复制最新一条', priority: 1 }]
  if (latest) {
    const parts = [`「${latest.preview}」`]
    if (latest.copiedAgo) {
      parts.push(`· 已复制过 ${latest.copiedAgo}`)
    }
    if (latest.imageCount && latest.imageCount > 0) {
      parts.push(`· 图片 ${latest.imageCount} 张`)
    }
    segments.push({ text: parts.join(' '), priority: 3 })
    if (hasNonEmptyText(lastLine)) {
      segments.push({ text: lastLine, priority: 2 })
    } else {
      segments.push({ text: ZH_STATUS_BAR_SHORT_HINTS.copy, priority: 4 })
    }
  } else {
    segments.push({ text: '还没有停放的草稿', priority: 3 })
    if (hasNonEmptyText(lastLine)) {
      segments.push({ text: lastLine, priority: 2 })
    }
  }
  return segments
}

function buildZhCountTooltipWithDraftsSegments(
  n: number,
  latestPreview: string,
  fallback = false,
  lastLine?: string
): StatusBarTooltipSegment[] {
  const segments: StatusBarTooltipSegment[] = [
    { text: `${n} 条草稿停放中`, priority: 1 },
    { text: `最新：${latestPreview}`, priority: 3 }
  ]
  if (hasNonEmptyText(lastLine)) {
    segments.push({ text: lastLine, priority: 2 })
  } else {
    segments.push({
      text: fallback ? ZH_STATUS_BAR_SHORT_HINTS.countFallback : ZH_STATUS_BAR_SHORT_HINTS.countGroupRoom,
      priority: 4
    })
  }
  return segments
}

function buildZhCountTooltipEmptySegments(
  fallback = false,
  lastLine?: string
): StatusBarTooltipSegment[] {
  const segments: StatusBarTooltipSegment[] = [{ text: 'On Deck · 还没有停放的草稿', priority: 1 }]
  if (hasNonEmptyText(lastLine)) {
    segments.push({ text: lastLine, priority: 2 })
  } else {
    segments.push({
      text: fallback ? ZH_STATUS_BAR_SHORT_HINTS.countFallback : ZH_STATUS_BAR_SHORT_HINTS.countGroupRoom,
      priority: 4
    })
  }
  return segments
}

function buildEnParkTooltipSegments(lastLine?: string): StatusBarTooltipSegment[] {
  const segments: StatusBarTooltipSegment[] = [
    { text: 'Park text from clipboard', priority: 1 },
    { text: EN_STATUS_BAR_SHORT_HINTS.park, priority: 4 }
  ]
  if (hasNonEmptyText(lastLine)) {
    segments.push({ text: lastLine, priority: 2 })
  }
  return segments
}

function buildEnCopyTooltipSegments(
  latest?: { preview: string; copiedAgo?: string; imageCount?: number } | null,
  lastLine?: string
): StatusBarTooltipSegment[] {
  const segments: StatusBarTooltipSegment[] = [{ text: 'Copy latest draft', priority: 1 }]
  if (latest) {
    const parts = [`"${latest.preview}"`]
    if (latest.copiedAgo) {
      parts.push(`· Copied ${latest.copiedAgo}`)
    }
    if (latest.imageCount && latest.imageCount > 0) {
      parts.push(`· ${latest.imageCount} ${latest.imageCount === 1 ? 'image' : 'images'}`)
    }
    segments.push({ text: parts.join(' '), priority: 3 })
    if (hasNonEmptyText(lastLine)) {
      segments.push({ text: lastLine, priority: 2 })
    } else {
      segments.push({ text: EN_STATUS_BAR_SHORT_HINTS.copy, priority: 4 })
    }
  } else {
    segments.push({ text: 'No parked drafts yet', priority: 3 })
    if (hasNonEmptyText(lastLine)) {
      segments.push({ text: lastLine, priority: 2 })
    }
  }
  return segments
}

function buildEnCountTooltipWithDraftsSegments(
  n: number,
  latestPreview: string,
  fallback = false,
  lastLine?: string
): StatusBarTooltipSegment[] {
  const segments: StatusBarTooltipSegment[] = [
    { text: `${n} ${n === 1 ? 'draft' : 'drafts'} parked`, priority: 1 },
    { text: `Latest: ${latestPreview}`, priority: 3 }
  ]
  if (hasNonEmptyText(lastLine)) {
    segments.push({ text: lastLine, priority: 2 })
  } else {
    segments.push({
      text: fallback ? EN_STATUS_BAR_SHORT_HINTS.countFallback : EN_STATUS_BAR_SHORT_HINTS.countGroupRoom,
      priority: 4
    })
  }
  return segments
}

function buildEnCountTooltipEmptySegments(
  fallback = false,
  lastLine?: string
): StatusBarTooltipSegment[] {
  const segments: StatusBarTooltipSegment[] = [{ text: 'On Deck · No parked drafts yet', priority: 1 }]
  if (hasNonEmptyText(lastLine)) {
    segments.push({ text: lastLine, priority: 2 })
  } else {
    segments.push({
      text: fallback ? EN_STATUS_BAR_SHORT_HINTS.countFallback : EN_STATUS_BAR_SHORT_HINTS.countGroupRoom,
      priority: 4
    })
  }
  return segments
}

const ZH_MESSAGES: Messages = {
  locale: 'zh',
  composerLabel: '新草稿',
  composerPlaceholder: '想到别的事？写在这里，写完点「停放」',
  composerHintEmpty: '没点「停放」也会自动保存',
  saving: '保存中…',
  saved: '✓ 已保存',
  unsaved: '未保存',
  parkButton: '停放',
  parkedHeading: '停放中',
  clearCopied: (k) => `清除已复制（${k}）`,
  clearCopiedTooltip: '删除所有标了「已复制」的草稿，可撤销',
  draftContentLabel: '草稿内容',
  copiedBadge: (ago) => `已复制 · ${ago}`,
  copyButton: '复制',
  deleteLabel: '删除',
  expandButton: '展开',
  collapseButton: '收起',
  copyFailedMessage: '没能自动复制。点进上面的文本框，按 ⌘A 再按 ⌘C，然后到输入框 ⌘V。',
  manualCopyDone: '我复制好了',
  cancelButton: '取消',
  recentlyDeletedTitle: '最近删除',
  deletedAt: (ago) => `删除于 ${ago}`,
  restoreButton: '恢复',
  recentlyDeletedFooter: '只留最近 20 条。',
  recentlyDeletedEmpty: '删除的草稿会在这里留着，可恢复。',
  emptyState:
    '还没有停放的草稿。agent 运行时想到别的事，写在上面，点「停放」。要用时点「复制」，到输入框粘贴。',
  loadingText: '正在读取草稿…',
  loadFailedText: '读不到草稿。插件存储暂时打不开，草稿没有丢。',
  retryButton: '重试',
  saveFailedText: '没保存上。文字还在这里，先别关 Orca。',
  retrySaveButton: '重试保存',
  undoButton: '撤销',
  copiedNotice: (preview) => `已复制「${preview}」，到输入框按 ⌘V 粘贴。`,
  deletedNotice: (preview) => `已删除「${preview}」。`,
  clearedNotice: (k) => `已清除 ${k} 条已复制的草稿。`,
  actionLabels: {
    park: '停放',
    copyMark: '标记已复制',
    delete: '删除',
    clearCopied: '清除已复制',
    undo: '撤销',
    restore: '恢复'
  },
  actionSaveFailed: (actionName) => `「${actionName}」没保存上，请重试。`,
  parkClearComposeFailedNotice: '已停放，但输入框未能清空，请重试保存。',
  statusBarText: formatStatusBarText,
  tooltipWithDrafts: (n, latestPreview, fallback = false) =>
    [
      `${n} 条草稿停放中`,
      `最新：${latestPreview}`,
      fallback ? '在右侧栏点 ✎ 标签打开 On Deck' : '点击打开 On Deck'
    ].join('\n'),
  tooltipEmpty: (fallback = false) =>
    [
      'On Deck · 还没有停放的草稿',
      fallback ? '在右侧栏点 ✎ 标签打开 On Deck' : '点击打开 On Deck'
    ].join('\n'),
  composerPlaceholderV5: '想到别的事？写在这里，或 ⌘V 粘贴截图',
  editPlaceholderV5: '写点什么，或 ⌘V 粘贴图片',
  doneButton: '完成',
  clickToEdit: '点击编辑',
  recentlyDeletedFooterV5: '只留最近的，最多 20 条。',
  copyTextStep: (step, total) => `复制文字（${step}/${total}）`,
  copyImageOnly: '复制图片',
  copyImageStep: (imgNum, step, total) => `复制图片 ${imgNum}（${step}/${total}）`,
  saveImageStep: (imgNum, step, total) => `另存为图片 ${imgNum}（${step}/${total}）`,
  imageCounter: (i, n) => `图片 ${i} / ${n}`,
  saveAsButton: '另存为…',
  prevImage: '上一张',
  nextImage: '下一张',
  closeButton: '关闭',
  missingImage: '图片不见了',
  removeImageLabel: '移除图片',
  imageBadge: (n) => `［图片 ${n} 张］`,
  imageOnlyPreview: '［图片］',
  copyLatestImagesSuffix: (n) => `· 图片 ${n} 张`,
  copiedTextOnlyNotice: '已复制，到输入框按 ⌘V 粘贴。',
  copiedTextNextImageNotice: '已复制文字。到输入框 ⌘V 后，回来点「复制图片 1」。',
  copiedImageNextImageNotice: (i, next) =>
    `已复制图片 ${i}，到输入框按 ⌘V 粘贴。之后回来点「复制图片 ${next}」。`,
  copiedImageDoneNotice: (i) => `已复制图片 ${i}，到输入框按 ⌘V 粘贴。`,
  copyImageFailedNotice: '没能把图片放进剪贴板。点「另存为…」存成文件，再拖进输入框。',
  imageTooBigNotice: (sizeLabel) => `这张图片 ${sizeLabel}，每张最多 10 MB，没有加进来。`,
  tooManyImagesNotice: (extraCount) => `一条草稿最多 4 张图片，多出的 ${extraCount} 张没加进来。`,
  imagesFullNotice: 'On Deck 的图片已经占满 300 MB，删掉几条带图片的草稿再加。',
  imageReadFailedNotice: '没能读到这张图片，没有加进来。可以再粘贴一次。',
  imageSaveFailedNotice: '图片没存上。文字还在；图片可以再粘贴一次。',
  duplicateImageNotice: '这张图片已经在这条草稿里了，没有重复添加。',
  savedImageNextNotice: (i, next) =>
    next !== undefined
      ? `图片 ${i} 已存成文件，把它拖进输入框。之后回来点「另存为图片 ${next}」。`
      : `图片 ${i} 已存成文件，把它拖进输入框。`,
  imageRemovedNotice: '已移除 1 张图片',
  budgetFullParkNotice: 'On Deck 存不下更多草稿了。删掉几条长草稿再停放；你写的字还在输入框里。',
  budgetFullRestoreNotice: 'On Deck 存不下更多草稿了。删掉几条长草稿再恢复；这条还在「最近删除」里。',
  budgetFullEditNotice:
    'On Deck 存不下更多草稿了，这次修改没保存。删掉几条长草稿，再点「重试保存」；先别关 Orca。',
  statusBar: {
    parkLabel: '停放剪贴板',
    copyLabel: '复制最新',
    countOpenMissedLabel: '打不开',
    parkResultLabels: {
      parked: '已停放',
      duplicate: '已停放过',
      noText: '没有文字',
      tooLong: '太长了',
      imageTooBig: '图片太大',
      failed: '停放失败'
    },
    copyResultLabels: {
      copied: '已复制',
      noDrafts: '没有草稿',
      failed: '复制失败'
    },
    lastLine: (time, detail) => `上次 ${time}：${detail}`,
    parkLast: {
      parked: (preview) => `已停放「${preview}」。点回输入框继续打字`,
      parkedImage: (w, h, sizeLabel) =>
        `已停放一张图片（${w}×${h}，${sizeLabel}）。点回输入框继续打字`,
      duplicate: (ago) => `这段已经在 On Deck 里了（${ago}停放），没有重复添加`,
      noText: '剪贴板里没有文字（空的，或是图片、文件），没有停放',
      tooLong: (formattedLength, formattedMax) =>
        `剪贴板有 ${formattedLength} 字，草稿最多 ${formattedMax} 字；没有停放，剪贴板没动`,
      tooLarge: (formattedMax) =>
        `剪贴板超过 1 MB，草稿最多 ${formattedMax} 字；没有停放，剪贴板没动`,
      imageTooBig: (sizeLabel) => `剪贴板里的图片 ${sizeLabel}，每张最多 10 MB；没有停放`,
      imagesFull: 'On Deck 的图片已经占满 300 MB；没有停放',
      budgetFull: 'On Deck 存不下更多草稿了；删掉几条长草稿再停放',
      readFailed: '没读到剪贴板。剪贴板里的文字还在，可以再点一次',
      saveFailed: '没存上。剪贴板里的文字还在，可以再点一次'
    },
    copyLast: {
      copied: (preview) => `已复制「${preview}」。先点回输入框，再按 ⌘V`,
      copiedImage: '已复制一张图片。先点回输入框，再按 ⌘V',
      copiedTextWithImages: (preview, imageCount) =>
        `已复制「${preview}」。这条还有 ${imageCount} 张图片，到面板里复制`,
      noDrafts: '还没有停放的草稿，没有复制',
      failed: '没能写进剪贴板。到工作区或一对一 bot 聊天打开 On Deck，在面板里手动复制',
      copyImageFailed:
        '没能把图片放进剪贴板。到工作区或一对一 bot 聊天打开 On Deck，另存为文件'
    },
    countOpenMissedLast: '没打开面板。群聊房间里打不开，请到工作区或一对一 bot 聊天里点',
    shortHints: ZH_STATUS_BAR_SHORT_HINTS,
    parkTooltipSegments: buildZhParkTooltipSegments,
    copyTooltipSegments: buildZhCopyTooltipSegments,
    countTooltipWithDraftsSegments: buildZhCountTooltipWithDraftsSegments,
    countTooltipEmptySegments: buildZhCountTooltipEmptySegments,
    parkTooltip: (lastLine) => fitStatusBarTooltip(buildZhParkTooltipSegments(lastLine)),
    copyTooltip: (latest, lastLine) =>
      fitStatusBarTooltip(buildZhCopyTooltipSegments(latest, lastLine)),
    countTooltipWithDrafts: (n, latestPreview, fallback = false, lastLine) =>
      fitStatusBarTooltip(buildZhCountTooltipWithDraftsSegments(n, latestPreview, fallback, lastLine)),
    countTooltipEmpty: (fallback = false, lastLine) =>
      fitStatusBarTooltip(buildZhCountTooltipEmptySegments(fallback, lastLine))
  }
}

const EN_MESSAGES: Messages = {
  locale: 'en',
  composerLabel: 'New draft',
  composerPlaceholder: 'Something else on your mind? Write it here, then click Park',
  composerHintEmpty: 'Auto-saves even without clicking Park',
  saving: 'Saving…',
  saved: '✓ Saved',
  unsaved: 'Unsaved',
  parkButton: 'Park',
  parkedHeading: 'Parked',
  clearCopied: (k) => `Clear copied (${k})`,
  clearCopiedTooltip: 'Delete all drafts marked Copied (can undo)',
  draftContentLabel: 'Draft content',
  copiedBadge: (ago) => `Copied · ${ago}`,
  copyButton: 'Copy',
  deleteLabel: 'Delete',
  expandButton: 'Expand',
  collapseButton: 'Collapse',
  copyFailedMessage:
    'Could not copy automatically. Click the text box above, press ⌘A then ⌘C, and paste with ⌘V.',
  manualCopyDone: 'I copied it',
  cancelButton: 'Cancel',
  recentlyDeletedTitle: 'Recently deleted',
  deletedAt: (ago) => `Deleted ${ago}`,
  restoreButton: 'Restore',
  recentlyDeletedFooter: 'Keeps only the last 20.',
  recentlyDeletedEmpty: 'Deleted drafts stay here so you can restore them.',
  emptyState:
    'No parked drafts yet. When something else comes up while an agent runs, write it above and click Park. Click Copy when ready and paste into any input.',
  loadingText: 'Loading drafts…',
  loadFailedText:
    'Could not read drafts. Plugin storage is temporarily unavailable; your drafts are not lost.',
  retryButton: 'Retry',
  saveFailedText: 'Could not save. Your text is still here—please do not close Orca yet.',
  retrySaveButton: 'Retry save',
  undoButton: 'Undo',
  copiedNotice: (preview) => `Copied "${preview}". Press ⌘V in your input box to paste.`,
  deletedNotice: (preview) => `Deleted "${preview}".`,
  clearedNotice: (k) => `Cleared ${k} copied drafts.`,
  actionLabels: {
    park: 'Park',
    copyMark: 'Mark as copied',
    delete: 'Delete',
    clearCopied: 'Clear copied',
    undo: 'Undo',
    restore: 'Restore'
  },
  actionSaveFailed: (actionName) => `Could not save "${actionName}". Please try again.`,
  parkClearComposeFailedNotice: 'Parked, but could not clear the input box. Retry save.',
  statusBarText: formatStatusBarText,
  tooltipWithDrafts: (n, latestPreview, fallback = false) =>
    [
      `${n} ${n === 1 ? 'draft' : 'drafts'} parked`,
      `Latest: ${latestPreview}`,
      fallback ? 'Click the ✎ tab in the right sidebar to open On Deck' : 'Click to open On Deck'
    ].join('\n'),
  tooltipEmpty: (fallback = false) =>
    [
      'On Deck · No parked drafts yet',
      fallback ? 'Click the ✎ tab in the right sidebar to open On Deck' : 'Click to open On Deck'
    ].join('\n'),
  composerPlaceholderV5:
    'Something else on your mind? Write here, or press ⌘V to paste a screenshot',
  editPlaceholderV5: 'Write something, or press ⌘V to paste an image',
  doneButton: 'Done',
  clickToEdit: 'Click to edit',
  recentlyDeletedFooterV5: 'Keeps the most recent, up to 20.',
  copyTextStep: (step, total) => `Copy text (${step}/${total})`,
  copyImageOnly: 'Copy image',
  copyImageStep: (imgNum, step, total) => `Copy image ${imgNum} (${step}/${total})`,
  saveImageStep: (imgNum, step, total) => `Save image ${imgNum} as… (${step}/${total})`,
  imageCounter: (i, n) => `Image ${i} / ${n}`,
  saveAsButton: 'Save as…',
  prevImage: 'Previous',
  nextImage: 'Next',
  closeButton: 'Close',
  missingImage: 'Image missing',
  removeImageLabel: 'Remove image',
  imageBadge: (n) => `[${n} ${n === 1 ? 'image' : 'images'}]`,
  imageOnlyPreview: '[Image]',
  copyLatestImagesSuffix: (n) => `· ${n} ${n === 1 ? 'image' : 'images'}`,
  copiedTextOnlyNotice: 'Copied. Press ⌘V in your input box to paste.',
  copiedTextNextImageNotice:
    'Copied text. Paste with ⌘V in your input box, then come back and click "Copy image 1".',
  copiedImageNextImageNotice: (i, next) =>
    `Copied image ${i}. Press ⌘V in your input box to paste, then come back and click "Copy image ${next}".`,
  copiedImageDoneNotice: (i) => `Copied image ${i}. Press ⌘V in your input box to paste.`,
  copyImageFailedNotice:
    'Could not copy image to clipboard. Click "Save as…" to save it as a file, then drag it into your input box.',
  imageTooBigNotice: (sizeLabel) =>
    `This image is ${sizeLabel} (max 10 MB per image), so it wasn't added.`,
  tooManyImagesNotice: (extraCount) =>
    `Up to 4 images per draft; ${extraCount} extra ${extraCount === 1 ? 'image was' : 'images were'} not added.`,
  imagesFullNotice:
    'On Deck image storage is full (300 MB). Delete a few drafts with images and try again.',
  imageReadFailedNotice: "Could not read this image, so it wasn't added. Try pasting again.",
  imageSaveFailedNotice:
    'Could not save the image. Your text is still here; try pasting the image again.',
  duplicateImageNotice: "This image is already in this draft, so it wasn't added again.",
  savedImageNextNotice: (i, next) =>
    next !== undefined
      ? `Saved image ${i} as a file. Drag it into your input box, then come back and click "Save image ${next} as…".`
      : `Saved image ${i} as a file. Drag it into your input box.`,
  imageRemovedNotice: 'Removed 1 image.',
  budgetFullParkNotice:
    'On Deck is full. Delete a few long drafts, then park again. Your text is still in the box.',
  budgetFullRestoreNotice:
    'On Deck is full. Delete a few long drafts, then restore again. This draft is still in Recently deleted.',
  budgetFullEditNotice:
    'On Deck is full, so this edit was not saved. Delete a few long drafts and click "Retry save"; please do not close Orca yet.',
  statusBar: {
    parkLabel: 'Park clipboard',
    copyLabel: 'Copy latest',
    countOpenMissedLabel: "Can't open",
    parkResultLabels: {
      parked: 'Parked',
      duplicate: 'Already parked',
      noText: 'No text',
      tooLong: 'Too long',
      imageTooBig: 'Image too big',
      failed: 'Park failed'
    },
    copyResultLabels: {
      copied: 'Copied',
      noDrafts: 'No drafts',
      failed: 'Copy failed'
    },
    lastLine: (time, detail) => `Last ${time}: ${detail}`,
    parkLast: {
      parked: (preview) => `Parked "${preview}". Click back into your input box to keep typing`,
      parkedImage: (w, h, sizeLabel) =>
        `Parked an image (${w}×${h}, ${sizeLabel}). Click back into your input box to keep typing`,
      duplicate: (ago) => `Already in On Deck (parked ${ago}); not added again`,
      noText: 'No text in clipboard (empty, image, or file); nothing parked',
      tooLong: (formattedLength, formattedMax) =>
        `Clipboard has ${formattedLength} chars, max draft is ${formattedMax}; nothing parked and clipboard unchanged`,
      tooLarge: (formattedMax) =>
        `Clipboard exceeds 1 MB, max draft is ${formattedMax} chars; nothing parked and clipboard unchanged`,
      imageTooBig: (sizeLabel) =>
        `Clipboard image is ${sizeLabel} (max 10 MB per image); nothing parked`,
      imagesFull: 'On Deck image storage is full (300 MB); nothing parked',
      budgetFull: 'On Deck is full; delete a few long drafts, then park again',
      readFailed: 'Could not read clipboard. Your clipboard text is still there; try clicking again',
      saveFailed: 'Could not save. Your clipboard text is still there; try clicking again'
    },
    copyLast: {
      copied: (preview) => `Copied "${preview}". Click back into your input box, then press ⌘V`,
      copiedImage: 'Copied an image. Click back into your input box, then press ⌘V',
      copiedTextWithImages: (preview, imageCount) =>
        `Copied "${preview}". This draft also has ${imageCount} ${imageCount === 1 ? 'image' : 'images'}; open the panel to copy`,
      noDrafts: 'No parked drafts yet; nothing copied',
      failed: 'Could not copy to clipboard. Open On Deck in a workspace or 1:1 bot chat to copy manually',
      copyImageFailed:
        'Could not copy image to clipboard. Open On Deck in a workspace or 1:1 bot chat to save it as a file'
    },
    countOpenMissedLast:
      'Panel did not open. Cannot open in group rooms; click in a workspace or 1:1 bot chat',
    shortHints: EN_STATUS_BAR_SHORT_HINTS,
    parkTooltipSegments: buildEnParkTooltipSegments,
    copyTooltipSegments: buildEnCopyTooltipSegments,
    countTooltipWithDraftsSegments: buildEnCountTooltipWithDraftsSegments,
    countTooltipEmptySegments: buildEnCountTooltipEmptySegments,
    parkTooltip: (lastLine) => fitStatusBarTooltip(buildEnParkTooltipSegments(lastLine)),
    copyTooltip: (latest, lastLine) =>
      fitStatusBarTooltip(buildEnCopyTooltipSegments(latest, lastLine)),
    countTooltipWithDrafts: (n, latestPreview, fallback = false, lastLine) =>
      fitStatusBarTooltip(buildEnCountTooltipWithDraftsSegments(n, latestPreview, fallback, lastLine)),
    countTooltipEmpty: (fallback = false, lastLine) =>
      fitStatusBarTooltip(buildEnCountTooltipEmptySegments(fallback, lastLine))
  }
}

export function getMessages(locale?: string | null): Messages {
  return resolveLocale(locale) === 'zh' ? ZH_MESSAGES : EN_MESSAGES
}

const MS_PER_MINUTE = 60_000
const MS_PER_HOUR = 60 * MS_PER_MINUTE
const MS_PER_DAY = 24 * MS_PER_HOUR

export function formatRelativeTime(
  timestamp: number,
  now: number,
  locale?: string | null
): string {
  const lang = resolveLocale(locale)
  const diffMs = Math.max(0, now - timestamp)

  if (diffMs < MS_PER_MINUTE) {
    return lang === 'zh' ? '刚刚' : 'just now'
  }
  if (diffMs < MS_PER_HOUR) {
    const minutes = Math.floor(diffMs / MS_PER_MINUTE)
    return lang === 'zh' ? `${minutes} 分钟前` : `${minutes}m ago`
  }
  if (diffMs < MS_PER_DAY) {
    const hours = Math.floor(diffMs / MS_PER_HOUR)
    return lang === 'zh' ? `${hours} 小时前` : `${hours}h ago`
  }
  const days = Math.floor(diffMs / MS_PER_DAY)
  return lang === 'zh' ? `${days} 天前` : `${days}d ago`
}

export function formatClockTime(timestamp: number): string {
  if (!Number.isFinite(timestamp)) return '00:00'
  const date = new Date(timestamp)
  const hours = String(date.getHours()).padStart(2, '0')
  const minutes = String(date.getMinutes()).padStart(2, '0')
  return `${hours}:${minutes}`
}
