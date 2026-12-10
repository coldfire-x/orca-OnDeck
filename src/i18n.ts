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
    readonly duplicate: (ago: string) => string
    readonly noText: string
    readonly tooLong: (formattedLength: string, formattedMax: string) => string
    readonly tooLarge: (formattedMax: string) => string
    readonly readFailed: string
    readonly saveFailed: string
  }
  readonly copyLast: {
    readonly copied: (preview: string) => string
    readonly noDrafts: string
    readonly failed: string
  }
  readonly countOpenMissedLast: string
  readonly parkTooltip: (lastLine?: string) => string
  readonly copyTooltip: (
    latest?: { preview: string; copiedAgo?: string } | null,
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

function appendOptionalLine(lines: string[], lastLine?: string): string {
  if (lastLine !== undefined && lastLine.length > 0) {
    lines.push(lastLine)
  }
  return lines.join('\n')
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
  statusBar: {
    parkLabel: '停放剪贴板',
    copyLabel: '复制最新',
    countOpenMissedLabel: '打不开',
    parkResultLabels: {
      parked: '已停放',
      duplicate: '已停放过',
      noText: '没有文字',
      tooLong: '太长了',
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
      duplicate: (ago) => `这段已经在 On Deck 里了（${ago}停放），没有重复添加`,
      noText: '剪贴板里没有文字（空的，或是图片、文件），没有停放',
      tooLong: (formattedLength, formattedMax) =>
        `剪贴板有 ${formattedLength} 字，草稿最多 ${formattedMax} 字；没有停放，剪贴板没动`,
      tooLarge: (formattedMax) =>
        `剪贴板超过 1 MB，草稿最多 ${formattedMax} 字；没有停放，剪贴板没动`,
      readFailed: '没读到剪贴板。剪贴板里的文字还在，可以再点一次',
      saveFailed: '没存上。剪贴板里的文字还在，可以再点一次'
    },
    copyLast: {
      copied: (preview) => `已复制「${preview}」。先点回输入框，再按 ⌘V`,
      noDrafts: '还没有停放的草稿，没有复制',
      failed: '没能写进剪贴板。到工作区或一对一 bot 聊天打开 On Deck，在面板里手动复制'
    },
    countOpenMissedLast: '没打开面板。群聊房间里打不开，请到工作区或一对一 bot 聊天里点',
    parkTooltip: (lastLine) =>
      appendOptionalLine(
        [
          '停放剪贴板里的文字',
          '先在输入框里剪切（⌘A 再 ⌘X），再点这里',
          '不会清空剪贴板；点完再点回输入框'
        ],
        lastLine
      ),
    copyTooltip: (latest, lastLine) =>
      appendOptionalLine(
        [
          '复制最新一条',
          latest
            ? latest.copiedAgo
              ? `「${latest.preview}」 · 已复制过 ${latest.copiedAgo}`
              : `「${latest.preview}」`
            : '还没有停放的草稿',
          '复制后先点回输入框，再按 ⌘V'
        ],
        lastLine
      ),
    countTooltipWithDrafts: (n, latestPreview, fallback = false, lastLine) =>
      appendOptionalLine(
        [
          `${n} 条草稿停放中`,
          `最新：${latestPreview}`,
          fallback ? '在右侧栏点 ✎ 标签打开 On Deck' : '点击打开 On Deck',
          '群聊房间里打不开：请到工作区或一对一 bot 聊天里点；',
          '复制、停放用左边两个按钮'
        ],
        lastLine
      ),
    countTooltipEmpty: (fallback = false, lastLine) =>
      appendOptionalLine(
        [
          'On Deck · 还没有停放的草稿',
          fallback ? '在右侧栏点 ✎ 标签打开 On Deck' : '点击打开 On Deck',
          '群聊房间里打不开：请到工作区或一对一 bot 聊天里点；',
          '复制、停放用左边两个按钮'
        ],
        lastLine
      )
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
  statusBar: {
    parkLabel: 'Park clipboard',
    copyLabel: 'Copy latest',
    countOpenMissedLabel: "Can't open",
    parkResultLabels: {
      parked: 'Parked',
      duplicate: 'Already parked',
      noText: 'No text',
      tooLong: 'Too long',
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
      duplicate: (ago) => `Already in On Deck (parked ${ago}); not added again`,
      noText: 'No text in clipboard (empty, image, or file); nothing parked',
      tooLong: (formattedLength, formattedMax) =>
        `Clipboard has ${formattedLength} chars, max draft is ${formattedMax}; nothing parked and clipboard unchanged`,
      tooLarge: (formattedMax) =>
        `Clipboard exceeds 1 MB, max draft is ${formattedMax} chars; nothing parked and clipboard unchanged`,
      readFailed: 'Could not read clipboard. Your clipboard text is still there; try clicking again',
      saveFailed: 'Could not save. Your clipboard text is still there; try clicking again'
    },
    copyLast: {
      copied: (preview) => `Copied "${preview}". Click back into your input box, then press ⌘V`,
      noDrafts: 'No parked drafts yet; nothing copied',
      failed: 'Could not copy to clipboard. Open On Deck in a workspace or 1:1 bot chat to copy manually'
    },
    countOpenMissedLast:
      'Panel did not open. Cannot open in group rooms; click in a workspace or 1:1 bot chat',
    parkTooltip: (lastLine) =>
      appendOptionalLine(
        [
          'Park text from clipboard',
          'Cut in your input box first (⌘A then ⌘X), then click here',
          'Clipboard is kept intact; click back into your input box afterward'
        ],
        lastLine
      ),
    copyTooltip: (latest, lastLine) =>
      appendOptionalLine(
        [
          'Copy latest draft',
          latest
            ? latest.copiedAgo
              ? `"${latest.preview}" · Copied ${latest.copiedAgo}`
              : `"${latest.preview}"`
            : 'No parked drafts yet',
          'Click back into your input box, then press ⌘V'
        ],
        lastLine
      ),
    countTooltipWithDrafts: (n, latestPreview, fallback = false, lastLine) =>
      appendOptionalLine(
        [
          `${n} ${n === 1 ? 'draft' : 'drafts'} parked`,
          `Latest: ${latestPreview}`,
          fallback ? 'Click the ✎ tab in the right sidebar to open On Deck' : 'Click to open On Deck',
          'Cannot open in group rooms: click in a workspace or 1:1 bot chat;',
          'use the two buttons on the left to copy or park'
        ],
        lastLine
      ),
    countTooltipEmpty: (fallback = false, lastLine) =>
      appendOptionalLine(
        [
          'On Deck · No parked drafts yet',
          fallback ? 'Click the ✎ tab in the right sidebar to open On Deck' : 'Click to open On Deck',
          'Cannot open in group rooms: click in a workspace or 1:1 bot chat;',
          'use the two buttons on the left to copy or park'
        ],
        lastLine
      )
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
