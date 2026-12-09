import { assert, describe, test } from 'orca/testing'
import { formatRelativeTime, getMessages, resolveLocale } from './i18n'

describe('On Deck i18n (zh-CN & en)', () => {
  test('resolveLocale picks zh for zh* locales and en otherwise', () => {
    assert.equal(resolveLocale('zh'), 'zh')
    assert.equal(resolveLocale('zh-CN'), 'zh')
    assert.equal(resolveLocale('ZH-Hant-TW'), 'zh')
    assert.equal(resolveLocale(' zh_CN '), 'zh')
    assert.equal(resolveLocale('en'), 'en')
    assert.equal(resolveLocale('en-US'), 'en')
    assert.equal(resolveLocale('ja-JP'), 'en')
    assert.equal(resolveLocale(''), 'en')
    assert.equal(resolveLocale(undefined), 'en')
    assert.equal(resolveLocale(null), 'en')
  })

  test('zh-CN messages match 22 V3 exact wording and never translate On Deck / N on deck', () => {
    const m = getMessages('zh-CN')
    assert.equal(m.locale, 'zh')
    assert.equal(m.composerLabel, '新草稿')
    assert.equal(m.composerPlaceholder, '想到别的事？写在这里，写完点「停放」')
    assert.equal(m.composerHintEmpty, '没点「停放」也会自动保存')
    assert.equal(m.saving, '保存中…')
    assert.equal(m.saved, '✓ 已保存')
    assert.equal(m.unsaved, '未保存')
    assert.equal(m.parkButton, '停放')
    assert.equal(m.parkedHeading, '停放中')
    assert.equal(m.clearCopied(3), '清除已复制（3）')
    assert.equal(m.clearCopiedTooltip, '删除所有标了「已复制」的草稿，可撤销')
    assert.equal(m.draftContentLabel, '草稿内容')
    assert.equal(m.copiedBadge('刚刚'), '已复制 · 刚刚')
    assert.equal(m.copyButton, '复制')
    assert.equal(m.deleteLabel, '删除')
    assert.equal(m.expandButton, '展开')
    assert.equal(m.collapseButton, '收起')
    assert.equal(
      m.copyFailedMessage,
      '没能自动复制。点进上面的文本框，按 ⌘A 再按 ⌘C，然后到输入框 ⌘V。'
    )
    assert.equal(m.manualCopyDone, '我复制好了')
    assert.equal(m.cancelButton, '取消')
    assert.equal(m.recentlyDeletedTitle, '最近删除')
    assert.equal(m.deletedAt('5 分钟前'), '删除于 5 分钟前')
    assert.equal(m.restoreButton, '恢复')
    assert.equal(m.recentlyDeletedFooter, '只留最近 20 条。')
    assert.equal(m.recentlyDeletedEmpty, '删除的草稿会在这里留着，可恢复。')
    assert.equal(
      m.emptyState,
      '还没有停放的草稿。agent 运行时想到别的事，写在上面，点「停放」。要用时点「复制」，到输入框粘贴。'
    )
    assert.equal(m.loadingText, '正在读取草稿…')
    assert.equal(m.loadFailedText, '读不到草稿。插件存储暂时打不开，草稿没有丢。')
    assert.equal(m.retryButton, '重试')
    assert.equal(m.saveFailedText, '没保存上。文字还在这里，先别关 Orca。')
    assert.equal(m.retrySaveButton, '重试保存')
    assert.equal(m.undoButton, '撤销')
    assert.equal(m.copiedNotice('检查 skills…'), '已复制「检查 skills…」，到输入框按 ⌘V 粘贴。')
    assert.equal(m.deletedNotice('检查 skills…'), '已删除「检查 skills…」。')
    assert.equal(m.clearedNotice(2), '已清除 2 条已复制的草稿。')
    assert.equal(m.actionLabels.park, '停放')
    assert.equal(m.actionLabels.copyMark, '标记已复制')
    assert.equal(m.actionLabels.delete, '删除')
    assert.equal(m.actionLabels.clearCopied, '清除已复制')
    assert.equal(m.actionLabels.undo, '撤销')
    assert.equal(m.actionLabels.restore, '恢复')
    assert.equal(m.actionSaveFailed(m.actionLabels.copyMark), '「标记已复制」没保存上，请重试。')
    assert.equal(m.actionSaveFailed(m.actionLabels.delete), '「删除」没保存上，请重试。')
    assert.equal(m.parkClearComposeFailedNotice, '已停放，但输入框未能清空，请重试保存。')

    // Never translate "On Deck" or "N on deck"
    assert.equal(m.statusBarText(0), '')
    assert.equal(m.statusBarText(3), '3 on deck')
    assert.equal(
      m.tooltipWithDrafts(3, '最新预览…', false),
      '3 条草稿停放中\n最新：最新预览…\n点击打开 On Deck'
    )
    assert.equal(
      m.tooltipWithDrafts(3, '最新预览…', true),
      '3 条草稿停放中\n最新：最新预览…\n在右侧栏点 ✎ 标签打开 On Deck'
    )
    assert.equal(
      m.tooltipEmpty(false),
      'On Deck · 还没有停放的草稿\n点击打开 On Deck'
    )
    assert.equal(
      m.tooltipEmpty(true),
      'On Deck · 还没有停放的草稿\n在右侧栏点 ✎ 标签打开 On Deck'
    )
  })

  test('en messages are complete and preserve On Deck / N on deck', () => {
    const m = getMessages('en-US')
    assert.equal(m.locale, 'en')
    assert.equal(m.composerLabel, 'New draft')
    assert.equal(m.parkButton, 'Park')
    assert.equal(m.parkedHeading, 'Parked')
    assert.equal(m.clearCopied(2), 'Clear copied (2)')
    assert.equal(m.copiedBadge('just now'), 'Copied · just now')
    assert.equal(m.deletedAt('3m ago'), 'Deleted 3m ago')
    assert.equal(m.copiedNotice('check skills…'), 'Copied "check skills…". Press ⌘V in your input box to paste.')
    assert.equal(m.deletedNotice('check skills…'), 'Deleted "check skills…".')
    assert.equal(m.clearedNotice(2), 'Cleared 2 copied drafts.')
    assert.equal(m.actionLabels.park, 'Park')
    assert.equal(m.actionLabels.copyMark, 'Mark as copied')
    assert.equal(m.actionLabels.delete, 'Delete')
    assert.equal(m.actionLabels.clearCopied, 'Clear copied')
    assert.equal(m.actionLabels.undo, 'Undo')
    assert.equal(m.actionLabels.restore, 'Restore')
    assert.equal(
      m.actionSaveFailed(m.actionLabels.copyMark),
      'Could not save "Mark as copied". Please try again.'
    )
    assert.equal(
      m.actionSaveFailed(m.actionLabels.delete),
      'Could not save "Delete". Please try again.'
    )
    assert.equal(
      m.parkClearComposeFailedNotice,
      'Parked, but could not clear the input box. Retry save.'
    )
    assert.equal(m.statusBarText(0), '')
    assert.equal(m.statusBarText(5), '5 on deck')
    assert.equal(
      m.tooltipWithDrafts(1, 'hello', false),
      '1 draft parked\nLatest: hello\nClick to open On Deck'
    )
    assert.equal(
      m.tooltipWithDrafts(2, 'hello', true),
      '2 drafts parked\nLatest: hello\nClick the ✎ tab in the right sidebar to open On Deck'
    )
    assert.equal(
      m.tooltipEmpty(false),
      'On Deck · No parked drafts yet\nClick to open On Deck'
    )
    assert.equal(
      m.tooltipEmpty(true),
      'On Deck · No parked drafts yet\nClick the ✎ tab in the right sidebar to open On Deck'
    )
  })

  test('formatRelativeTime formats seconds, minutes, hours, and days for zh and en', () => {
    const base = 1_700_000_000_000
    assert.equal(formatRelativeTime(base, base, 'zh-CN'), '刚刚')
    assert.equal(formatRelativeTime(base + 5000, base, 'zh-CN'), '刚刚')
    assert.equal(formatRelativeTime(base - 59_000, base, 'zh-CN'), '刚刚')
    assert.equal(formatRelativeTime(base - 60_000, base, 'zh-CN'), '1 分钟前')
    assert.equal(formatRelativeTime(base - 59 * 60_000, base, 'zh-CN'), '59 分钟前')
    assert.equal(formatRelativeTime(base - 60 * 60_000, base, 'zh-CN'), '1 小时前')
    assert.equal(formatRelativeTime(base - 23 * 3_600_000, base, 'zh-CN'), '23 小时前')
    assert.equal(formatRelativeTime(base - 24 * 3_600_000, base, 'zh-CN'), '1 天前')
    assert.equal(formatRelativeTime(base - 72 * 3_600_000, base, 'zh-CN'), '3 天前')

    assert.equal(formatRelativeTime(base, base, 'en-US'), 'just now')
    assert.equal(formatRelativeTime(base - 59_000, base, 'en-US'), 'just now')
    assert.equal(formatRelativeTime(base - 5 * 60_000, base, 'en-US'), '5m ago')
    assert.equal(formatRelativeTime(base - 2 * 3_600_000, base, 'en-US'), '2h ago')
    assert.equal(formatRelativeTime(base - 4 * 86_400_000, base, 'en-US'), '4d ago')
  })
})
