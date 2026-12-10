import { assert, describe, test } from 'orca/testing'
import { formatClockTime, formatRelativeTime, getMessages, resolveLocale } from './i18n'
import {
  COPY_PREVIEW_CHARS,
  MAX_DRAFT_LENGTH,
  STATUS_BAR_TEXT_MAX_LENGTH,
  STATUS_BAR_TOOLTIP_MAX_LENGTH,
  TOOLTIP_PREVIEW_CHARS,
  fitStatusBarUpdate,
  formatNumber,
  getDraftPreviewLabel,
  truncatePreview
} from './model'

function hasLoneSurrogate(text: string): boolean {
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i)
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = text.charCodeAt(i + 1)
      if (!(next >= 0xdc00 && next <= 0xdfff)) {
        return true
      }
      i += 1
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return true
    }
  }
  return false
}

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

  test('U2-10: relative time for status bar matches panel copiedBadge at 0s, 59s, 9m, 2h, and cross-day', () => {
    const now = 1_700_000_000_000
    const samples: Array<{ offsetMs: number; zh: string; en: string }> = [
      { offsetMs: 0, zh: '刚刚', en: 'just now' },
      { offsetMs: 59_000, zh: '刚刚', en: 'just now' },
      { offsetMs: 9 * 60_000, zh: '9 分钟前', en: '9m ago' },
      { offsetMs: 2 * 3_600_000, zh: '2 小时前', en: '2h ago' },
      { offsetMs: 30 * 3_600_000, zh: '1 天前', en: '1d ago' }
    ]

    const zh = getMessages('zh-CN')
    const en = getMessages('en-US')
    for (const sample of samples) {
      const ts = now - sample.offsetMs
      const agoZh = formatRelativeTime(ts, now, 'zh-CN')
      const agoEn = formatRelativeTime(ts, now, 'en-US')
      assert.equal(agoZh, sample.zh)
      assert.equal(agoEn, sample.en)
      assert.equal(zh.copiedBadge(agoZh), `已复制 · ${sample.zh}`)
      assert.equal(en.copiedBadge(agoEn), `Copied · ${sample.en}`)
      assert.ok(
        zh.statusBar.copyTooltip({ preview: '测试', copiedAgo: agoZh }).includes(`· 已复制过 ${sample.zh}`)
      )
      assert.ok(
        en.statusBar.copyTooltip({ preview: 'test', copiedAgo: agoEn }).includes(`· Copied ${sample.en}`)
      )
    }
  })

  test('formatClockTime returns zero-padded 24-hour HH:MM', () => {
    const t1 = new Date(2026, 11, 10, 9, 5, 30).getTime()
    const t2 = new Date(2026, 11, 10, 14, 2, 0).getTime()
    const t3 = new Date(2026, 11, 10, 0, 0, 0).getTime()
    const t4 = new Date(2026, 11, 10, 23, 59, 59).getTime()

    assert.equal(formatClockTime(t1), '09:05')
    assert.equal(formatClockTime(t2), '14:02')
    assert.equal(formatClockTime(t3), '00:00')
    assert.equal(formatClockTime(t4), '23:59')
    assert.equal(formatClockTime(Number.NaN), '00:00')
  })

  test('U2-11: status bar previews reuse 14/24-char grapheme truncation with newlines collapsed', () => {
    const zh = getMessages('zh-CN')
    const raw = '顺便看一下\nhello-orca 示例里 storage 的用法😀👩‍💻补充内容'
    const lastPreview = truncatePreview(raw, COPY_PREVIEW_CHARS)
    const tipPreview = truncatePreview(raw, TOOLTIP_PREVIEW_CHARS)

    assert.equal(lastPreview.includes('\n'), false)
    assert.equal(tipPreview.includes('\n'), false)
    assert.equal(lastPreview.endsWith('…'), true)
    assert.equal(tipPreview.endsWith('…'), true)

    const copyLast = zh.statusBar.lastLine('14:05', zh.statusBar.copyLast.copied(lastPreview))
    const copyTip = zh.statusBar.copyTooltip({ preview: tipPreview, copiedAgo: '9 分钟前' }, copyLast)
    assert.ok(copyTip.includes(`「${tipPreview}」 · 已复制过 9 分钟前`))
    assert.ok(copyTip.includes(`上次 14:05：已复制「${lastPreview}」。先点回输入框，再按 ⌘V`))
  })

  test('U2-12: every status bar result label is <= its normal label length in BOTH zh-CN and en', () => {
    for (const locale of ['zh-CN', 'en-US'] as const) {
      const m = getMessages(locale)
      const sb = m.statusBar

      for (const [key, label] of Object.entries(sb.parkResultLabels)) {
        assert.ok(
          label.length <= sb.parkLabel.length,
          `${locale} parkResultLabels.${key} ("${label}", len=${label.length}) must be <= "${sb.parkLabel}" (len=${sb.parkLabel.length})`
        )
      }

      for (const [key, label] of Object.entries(sb.copyResultLabels)) {
        assert.ok(
          label.length <= sb.copyLabel.length,
          `${locale} copyResultLabels.${key} ("${label}", len=${label.length}) must be <= "${sb.copyLabel}" (len=${sb.copyLabel.length})`
        )
      }
    }
  })

  test('v0.2 zh-CN status bar copy matches 22 V4 §2-§4 verbatim and keeps On Deck / N on deck untranslated', () => {
    const m = getMessages('zh-CN')
    const sb = m.statusBar

    // Normal & result labels
    assert.equal(sb.parkLabel, '停放剪贴板')
    assert.equal(sb.copyLabel, '复制最新')
    assert.equal(sb.countOpenMissedLabel, '打不开')
    assert.equal(m.statusBarText(0), '')
    assert.equal(m.statusBarText(3), '3 on deck')
    assert.deepEqual(sb.parkResultLabels, {
      parked: '已停放',
      duplicate: '已停放过',
      noText: '没有文字',
      tooLong: '太长了',
      imageTooBig: '图片太大',
      failed: '停放失败'
    })
    assert.deepEqual(sb.copyResultLabels, {
      copied: '已复制',
      noDrafts: '没有草稿',
      failed: '复制失败'
    })

    // Park base tooltip + all "上次" segments (one-line ' · ' layout, park keeps short hint + Last)
    assert.equal(sb.shortHints.park, '先 ⌘A ⌘X 剪切，再点这里')
    assert.equal(sb.shortHints.copy, '复制后点回输入框，再按 ⌘V')
    assert.equal(sb.shortHints.countGroupRoom, '群聊房间里打不开，用左边两个按钮')
    assert.equal(
      sb.parkTooltip(),
      '停放剪贴板里的文字 · 先 ⌘A ⌘X 剪切，再点这里'
    )
    assert.equal(
      sb.lastLine('14:02', sb.parkLast.parked('把 better-notes 的 RE…')),
      '上次 14:02：已停放「把 better-notes 的 RE…」。点回输入框继续打字'
    )
    assert.equal(
      sb.parkLast.duplicate('9 分钟前'),
      '这段已经在 On Deck 里了（9 分钟前停放），没有重复添加'
    )
    assert.equal(
      sb.parkLast.noText,
      '剪贴板里没有文字（空的，或是图片、文件），没有停放'
    )
    assert.equal(
      sb.parkLast.tooLong('12,000', '5,000'),
      '剪贴板有 12,000 字，草稿最多 5,000 字；没有停放，剪贴板没动'
    )
    assert.equal(
      sb.parkLast.tooLarge('5,000'),
      '剪贴板超过 1 MB，草稿最多 5,000 字；没有停放，剪贴板没动'
    )
    assert.equal(
      sb.parkLast.readFailed,
      '没读到剪贴板。剪贴板里的文字还在，可以再点一次'
    )
    assert.equal(
      sb.parkLast.saveFailed,
      '没存上。剪贴板里的文字还在，可以再点一次'
    )
    assert.equal(
      sb.parkTooltip(sb.lastLine('14:02', sb.parkLast.parked('测试…'))),
      '停放剪贴板里的文字 · 先 ⌘A ⌘X 剪切，再点这里 · 上次 14:02：已停放「测试…」。点回输入框继续打字'
    )

    // Copy base tooltips + all "上次" segments (Last replaces short hint; empty has no short hint)
    assert.equal(
      sb.copyTooltip({ preview: '顺便看一下 hello-orca 示例里 sto…', copiedAgo: '9 分钟前' }),
      '复制最新一条 · 「顺便看一下 hello-orca 示例里 sto…」 · 已复制过 9 分钟前 · 复制后点回输入框，再按 ⌘V'
    )
    assert.equal(
      sb.copyTooltip({ preview: '还没复制过的草稿' }),
      '复制最新一条 · 「还没复制过的草稿」 · 复制后点回输入框，再按 ⌘V'
    )
    assert.equal(
      sb.copyTooltip(null),
      '复制最新一条 · 还没有停放的草稿'
    )
    assert.equal(
      sb.lastLine('14:05', sb.copyLast.copied('顺便看一下 hello-orca…')),
      '上次 14:05：已复制「顺便看一下 hello-orca…」。先点回输入框，再按 ⌘V'
    )
    assert.equal(
      sb.copyTooltip(
        { preview: '顺便看一下 hello-orca 示例里 sto…', copiedAgo: '9 分钟前' },
        sb.lastLine('14:05', sb.copyLast.copied('顺便看一下 hello-orca…'))
      ),
      '复制最新一条 · 「顺便看一下 hello-orca 示例里 sto…」 · 已复制过 9 分钟前 · 上次 14:05：已复制「顺便看一下 hello-orca…」。先点回输入框，再按 ⌘V'
    )
    assert.equal(
      sb.copyTooltip(null, sb.lastLine('14:05', sb.copyLast.noDrafts)),
      '复制最新一条 · 还没有停放的草稿 · 上次 14:05：还没有停放的草稿，没有复制'
    )
    assert.equal(sb.copyLast.noDrafts, '还没有停放的草稿，没有复制')
    assert.equal(
      sb.copyLast.failed,
      '没能写进剪贴板。到工作区或一对一 bot 聊天打开 On Deck，在面板里手动复制'
    )

    // Count tooltip (with drafts / empty / fallback / open-missed; Last replaces group-room hint)
    assert.equal(
      sb.countTooltipWithDrafts(3, '最新预览…', false),
      '3 条草稿停放中 · 最新：最新预览… · 群聊房间里打不开，用左边两个按钮'
    )
    assert.equal(
      sb.countTooltipWithDrafts(3, '最新预览…', true),
      '3 条草稿停放中 · 最新：最新预览… · 在右侧栏点 ✎ 标签打开 On Deck'
    )
    const missedLine = sb.lastLine('14:10', sb.countOpenMissedLast)
    assert.equal(
      missedLine,
      '上次 14:10：没打开面板。群聊房间里打不开，请到工作区或一对一 bot 聊天里点'
    )
    assert.equal(
      sb.countTooltipWithDrafts(3, '最新预览…', false, missedLine),
      '3 条草稿停放中 · 最新：最新预览… · 上次 14:10：没打开面板。群聊房间里打不开，请到工作区或一对一 bot 聊天里点'
    )
    assert.equal(
      sb.countTooltipEmpty(false),
      'On Deck · 还没有停放的草稿 · 群聊房间里打不开，用左边两个按钮'
    )
    assert.equal(
      sb.countTooltipEmpty(false, missedLine),
      'On Deck · 还没有停放的草稿 · 上次 14:10：没打开面板。群聊房间里打不开，请到工作区或一对一 bot 聊天里点'
    )
  })

  test('v0.2 en status bar copy is complete and preserves On Deck / N on deck', () => {
    const m = getMessages('en-US')
    const sb = m.statusBar

    assert.equal(sb.parkLabel, 'Park clipboard')
    assert.equal(sb.copyLabel, 'Copy latest')
    assert.equal(sb.countOpenMissedLabel, "Can't open")
    assert.equal(m.statusBarText(0), '')
    assert.equal(m.statusBarText(4), '4 on deck')
    assert.deepEqual(sb.parkResultLabels, {
      parked: 'Parked',
      duplicate: 'Already parked',
      noText: 'No text',
      tooLong: 'Too long',
      imageTooBig: 'Image too big',
      failed: 'Park failed'
    })
    assert.deepEqual(sb.copyResultLabels, {
      copied: 'Copied',
      noDrafts: 'No drafts',
      failed: 'Copy failed'
    })

    assert.equal(sb.shortHints.park, 'Cut with ⌘A ⌘X, then click')
    assert.equal(sb.shortHints.copy, 'Click the chat box, then ⌘V')
    assert.equal(sb.shortHints.countGroupRoom, 'Group rooms: use Park or Copy')
    assert.ok(sb.shortHints.park.length <= 30)
    assert.ok(sb.shortHints.copy.length <= 30)
    assert.ok(sb.shortHints.countGroupRoom.length <= 30)

    assert.equal(sb.parkTooltip(), 'Park text from clipboard · Cut with ⌘A ⌘X, then click')
    assert.ok(sb.parkLast.duplicate('5m ago').includes('On Deck'))
    assert.ok(sb.parkLast.tooLong('12,000', '5,000').includes('12,000'))
    assert.ok(sb.parkLast.tooLarge('5,000').includes('1 MB'))
    assert.ok(sb.parkLast.readFailed.length > 0)
    assert.ok(sb.parkLast.saveFailed.length > 0)

    assert.equal(
      sb.copyTooltip({ preview: 'hello', copiedAgo: '3m ago' }),
      'Copy latest draft · "hello" · Copied 3m ago · Click the chat box, then ⌘V'
    )
    assert.equal(
      sb.copyTooltip({ preview: 'hello' }),
      'Copy latest draft · "hello" · Click the chat box, then ⌘V'
    )
    assert.equal(sb.copyTooltip(null), 'Copy latest draft · No parked drafts yet')
    assert.ok(sb.lastLine('14:05', sb.copyLast.copied('hello')).startsWith('Last 14:05: Copied "hello"'))
    assert.ok(sb.copyLast.noDrafts.length > 0)
    assert.ok(sb.copyLast.failed.includes('On Deck'))

    const countTip = sb.countTooltipWithDrafts(
      1,
      'hello',
      false,
      sb.lastLine('14:10', sb.countOpenMissedLast)
    )
    assert.equal(
      countTip,
      '1 draft parked · Latest: hello · Last 14:10: Panel did not open. Cannot open in group rooms; click in a workspace or 1:1 bot chat'
    )
    assert.equal(countTip.includes(sb.shortHints.countGroupRoom), false)

    const emptyNormalTip = sb.countTooltipEmpty(false)
    assert.equal(emptyNormalTip, 'On Deck · No parked drafts yet · Group rooms: use Park or Copy')
    const emptyTip = sb.countTooltipEmpty(true)
    assert.equal(
      emptyTip,
      'On Deck · No parked drafts yet · Click the ✎ tab in the right sidebar to open On Deck'
    )
  })

  test('v0.3 zh-CN panel & status bar V5 copy matches 22 V5 §2-§7 verbatim', () => {
    const m = getMessages('zh-CN')
    const sb = m.statusBar

    // Panel V5 strings
    assert.equal(m.composerPlaceholderV5, '想到别的事？写在这里，或 ⌘V 粘贴截图')
    assert.equal(m.editPlaceholderV5, '写点什么，或 ⌘V 粘贴图片')
    assert.equal(m.doneButton, '完成')
    assert.equal(m.clickToEdit, '点击编辑')
    assert.equal(m.recentlyDeletedFooterV5, '只留最近的，最多 20 条。')

    // Sequential copy button labels
    assert.equal(m.copyTextStep(1, 3), '复制文字（1/3）')
    assert.equal(m.copyImageOnly, '复制图片')
    assert.equal(m.copyImageStep(1, 2, 3), '复制图片 1（2/3）')
    assert.equal(m.copyImageStep(2, 3, 3), '复制图片 2（3/3）')
    assert.equal(m.saveImageStep(1, 2, 3), '另存为图片 1（2/3）')

    // Image UI
    assert.equal(m.imageCounter(1, 3), '图片 1 / 3')
    assert.equal(m.saveAsButton, '另存为…')
    assert.equal(m.prevImage, '上一张')
    assert.equal(m.nextImage, '下一张')
    assert.equal(m.closeButton, '关闭')
    assert.equal(m.missingImage, '图片不见了')
    assert.equal(m.removeImageLabel, '移除图片')
    assert.equal(m.imageBadge(2), '［图片 2 张］')
    assert.equal(m.imageOnlyPreview, '［图片］')
    assert.equal(m.copyLatestImagesSuffix(2), '· 图片 2 张')

    // All 16 panel V5 notices
    assert.equal(m.copiedTextOnlyNotice, '已复制，到输入框按 ⌘V 粘贴。')
    assert.equal(m.copiedTextNextImageNotice, '已复制文字。到输入框 ⌘V 后，回来点「复制图片 1」。')
    assert.equal(
      m.copiedImageNextImageNotice(1, 2),
      '已复制图片 1，到输入框按 ⌘V 粘贴。之后回来点「复制图片 2」。'
    )
    assert.equal(m.copiedImageDoneNotice(2), '已复制图片 2，到输入框按 ⌘V 粘贴。')
    assert.equal(
      m.copyImageFailedNotice,
      '没能把图片放进剪贴板。点「另存为…」存成文件，再拖进输入框。'
    )
    assert.equal(m.imageTooBigNotice('12.1 MB'), '这张图片 12.1 MB，每张最多 10 MB，没有加进来。')
    assert.equal(m.tooManyImagesNotice(2), '一条草稿最多 4 张图片，多出的 2 张没加进来。')
    assert.equal(m.imagesFullNotice, 'On Deck 的图片已经占满 300 MB，删掉几条带图片的草稿再加。')
    assert.equal(m.imageReadFailedNotice, '没能读到这张图片，没有加进来。可以再粘贴一次。')
    assert.equal(m.imageSaveFailedNotice, '图片没存上。文字还在；图片可以再粘贴一次。')
    assert.equal(m.duplicateImageNotice, '这张图片已经在这条草稿里了，没有重复添加。')
    assert.equal(
      m.savedImageNextNotice(1, 2),
      '图片 1 已存成文件，把它拖进输入框。之后回来点「另存为图片 2」。'
    )
    assert.equal(m.savedImageNextNotice(2), '图片 2 已存成文件，把它拖进输入框。')
    assert.equal(m.imageRemovedNotice, '已移除 1 张图片')
    assert.equal(
      m.budgetFullParkNotice,
      'On Deck 存不下更多草稿了。删掉几条长草稿再停放；你写的字还在输入框里。'
    )
    assert.equal(
      m.budgetFullRestoreNotice,
      'On Deck 存不下更多草稿了。删掉几条长草稿再恢复；这条还在「最近删除」里。'
    )
    assert.equal(
      m.budgetFullEditNotice,
      'On Deck 存不下更多草稿了，这次修改没保存。删掉几条长草稿，再点「重试保存」；先别关 Orca。'
    )

    // Status bar V5 additions
    assert.equal(sb.parkResultLabels.imageTooBig, '图片太大')
    assert.ok(sb.parkResultLabels.imageTooBig.length <= sb.parkLabel.length)
    assert.equal(
      sb.parkLast.parkedImage(1280, 720, '0.8 MB'),
      '已停放一张图片（1280×720，0.8 MB）。点回输入框继续打字'
    )
    assert.equal(
      sb.parkLast.imageTooBig('12.1 MB'),
      '剪贴板里的图片 12.1 MB，每张最多 10 MB；没有停放'
    )
    assert.equal(sb.parkLast.imagesFull, 'On Deck 的图片已经占满 300 MB；没有停放')
    assert.equal(sb.parkLast.budgetFull, 'On Deck 存不下更多草稿了；删掉几条长草稿再停放')
    assert.equal(sb.copyLast.copiedImage, '已复制一张图片。先点回输入框，再按 ⌘V')
    assert.equal(
      sb.copyLast.copiedTextWithImages('检查 skills…', 2),
      '已复制「检查 skills…」。这条还有 2 张图片，到面板里复制'
    )
    assert.equal(
      sb.copyLast.copyImageFailed,
      '没能把图片放进剪贴板。到工作区或一对一 bot 聊天打开 On Deck，另存为文件'
    )
    assert.ok(
      sb.copyTooltip({ preview: '测试草稿', copiedAgo: '3 分钟前', imageCount: 2 }).includes(
        '「测试草稿」 · 已复制过 3 分钟前 · 图片 2 张'
      )
    )
  })

  test('v0.3 en panel & status bar V5 copy is complete and satisfies U2-12 length invariant', () => {
    const m = getMessages('en-US')
    const sb = m.statusBar

    assert.equal(
      m.composerPlaceholderV5,
      'Something else on your mind? Write here, or press ⌘V to paste a screenshot'
    )
    assert.equal(m.editPlaceholderV5, 'Write something, or press ⌘V to paste an image')
    assert.equal(m.doneButton, 'Done')
    assert.equal(m.clickToEdit, 'Click to edit')
    assert.equal(m.recentlyDeletedFooterV5, 'Keeps the most recent, up to 20.')

    assert.equal(m.copyTextStep(1, 3), 'Copy text (1/3)')
    assert.equal(m.copyImageOnly, 'Copy image')
    assert.equal(m.copyImageStep(1, 2, 3), 'Copy image 1 (2/3)')
    assert.equal(m.saveImageStep(1, 2, 3), 'Save image 1 as… (2/3)')

    assert.equal(m.imageCounter(1, 2), 'Image 1 / 2')
    assert.equal(m.saveAsButton, 'Save as…')
    assert.equal(m.prevImage, 'Previous')
    assert.equal(m.nextImage, 'Next')
    assert.equal(m.closeButton, 'Close')
    assert.equal(m.missingImage, 'Image missing')
    assert.equal(m.removeImageLabel, 'Remove image')
    assert.equal(m.imageBadge(1), '[1 image]')
    assert.equal(m.imageBadge(2), '[2 images]')
    assert.equal(m.imageOnlyPreview, '[Image]')
    assert.equal(m.copyLatestImagesSuffix(1), '· 1 image')
    assert.equal(m.copyLatestImagesSuffix(3), '· 3 images')

    assert.ok(m.copiedTextOnlyNotice.includes('⌘V'))
    assert.ok(m.copiedTextNextImageNotice.includes('Copy image 1'))
    assert.ok(m.copiedImageNextImageNotice(1, 2).includes('Copy image 2'))
    assert.ok(m.copiedImageDoneNotice(2).includes('image 2'))
    assert.ok(m.copyImageFailedNotice.includes('Save as…'))
    assert.ok(m.imageTooBigNotice('12.1 MB').includes('12.1 MB'))
    assert.ok(m.tooManyImagesNotice(1).includes('1 extra image was'))
    assert.ok(m.tooManyImagesNotice(2).includes('2 extra images were'))
    assert.ok(m.imagesFullNotice.includes('On Deck'))
    assert.ok(m.imagesFullNotice.includes('300 MB'))
    assert.ok(m.imageReadFailedNotice.length > 0)
    assert.ok(m.imageSaveFailedNotice.length > 0)
    assert.equal(
      m.duplicateImageNotice,
      "This image is already in this draft, so it wasn't added again."
    )
    assert.ok(m.savedImageNextNotice(1, 2).includes('Save image 2 as…'))
    assert.equal(m.savedImageNextNotice(2).includes('come back'), false)
    assert.equal(m.imageRemovedNotice, 'Removed 1 image.')
    assert.equal(
      m.budgetFullParkNotice,
      'On Deck is full. Delete a few long drafts, then park again. Your text is still in the box.'
    )
    assert.ok(m.budgetFullRestoreNotice.includes('Recently deleted'))
    assert.ok(m.budgetFullEditNotice.includes('Retry save'))

    assert.equal(sb.parkResultLabels.imageTooBig, 'Image too big')
    assert.ok(sb.parkResultLabels.imageTooBig.length <= sb.parkLabel.length)
    assert.ok(sb.parkLast.parkedImage(1280, 720, '0.8 MB').includes('1280×720, 0.8 MB'))
    assert.ok(sb.parkLast.imageTooBig('12.1 MB').includes('12.1 MB'))
    assert.ok(sb.parkLast.imagesFull.includes('300 MB'))
    assert.ok(sb.parkLast.budgetFull.includes('On Deck'))
    assert.ok(sb.copyLast.copiedImage.includes('⌘V'))
    assert.ok(sb.copyLast.copiedTextWithImages('hello', 1).includes('1 image'))
    assert.ok(sb.copyLast.copiedTextWithImages('hello', 2).includes('2 images'))
    assert.ok(sb.copyLast.copyImageFailed.includes('On Deck'))
    assert.ok(
      sb.copyTooltip({ preview: 'hello', copiedAgo: '3m ago', imageCount: 2 }).includes(
        '"hello" · Copied 3m ago · 2 images'
      )
    )
  })

  test('X1 exhaustive matrix: 2 locales × 3 items × all states × worst-case previews × with/without Last satisfy <=256, <=64, single-line, no lone surrogates, and exact layout rules', () => {
    const worstEmoji24 = truncatePreview('😀'.repeat(30), TOOLTIP_PREVIEW_CHARS) // 24 * 2 + 1 = 49 UTF-16 units
    const worstZwj24 = truncatePreview('👩‍💻'.repeat(30), TOOLTIP_PREVIEW_CHARS) // 24 * 5 + 1 = 121 UTF-16 units
    const worstCjk14 = truncatePreview('汉字测试预览内容超长草稿样本再来几个字', COPY_PREVIEW_CHARS)
    const worstEmoji14 = truncatePreview('😀'.repeat(20), COPY_PREVIEW_CHARS)
    const worstZwj14 = truncatePreview('👩‍💻'.repeat(20), COPY_PREVIEW_CHARS)

    const previewSamples = [
      { label: 'emoji24', preview: worstEmoji24, copiedAgoZh: '59 分钟前', copiedAgoEn: '59m ago', imageCount: 4 },
      { label: 'zwj24', preview: worstZwj24, copiedAgoZh: '23 小时前', copiedAgoEn: '23h ago', imageCount: 4 },
      { label: 'cjk14', preview: worstCjk14, copiedAgoZh: '刚刚', copiedAgoEn: 'just now', imageCount: 0 },
      { label: 'imageOnly', preview: '', copiedAgoZh: undefined, copiedAgoEn: undefined, imageCount: 4 }
    ]

    let checkedCount = 0

    for (const locale of ['zh-CN', 'en-US'] as const) {
      const m = getMessages(locale)
      const sb = m.statusBar
      const isZh = m.locale === 'zh'
      const time = '23:59'
      const maxFmt = formatNumber(MAX_DRAFT_LENGTH)

      // All possible Last details across park, copy, count
      const parkLastDetails = [
        sb.parkLast.parked(worstCjk14),
        sb.parkLast.parked(worstEmoji14),
        sb.parkLast.parked(worstZwj14),
        sb.parkLast.parkedImage(3840, 2160, '9.9 MB'),
        sb.parkLast.duplicate(isZh ? '365 天前' : '365d ago'),
        sb.parkLast.noText,
        sb.parkLast.tooLong(formatNumber(999_999), maxFmt),
        sb.parkLast.tooLarge(maxFmt),
        sb.parkLast.imageTooBig('123.4 MB'),
        sb.parkLast.imagesFull,
        sb.parkLast.budgetFull,
        sb.parkLast.readFailed,
        sb.parkLast.saveFailed
      ]

      const copyLastDetails = [
        sb.copyLast.copied(worstCjk14),
        sb.copyLast.copied(worstEmoji14),
        sb.copyLast.copied(worstZwj14),
        sb.copyLast.copiedTextWithImages(worstEmoji14, 4),
        sb.copyLast.copiedTextWithImages(worstZwj14, 4),
        sb.copyLast.copiedImage,
        sb.copyLast.noDrafts,
        sb.copyLast.failed,
        sb.copyLast.copyImageFailed
      ]

      const countLastDetails = [sb.countOpenMissedLast]

      // Rule: "Last …" segments must NEVER themselves contain " · "
      for (const detail of [...parkLastDetails, ...copyLastDetails, ...countLastDetails]) {
        const line = sb.lastLine(time, detail)
        assert.equal(
          line.includes(' · '),
          false,
          `${locale} Last segment must not contain " · ": ${line}`
        )
        assert.equal(/[\r\n]/.test(line), false, `${locale} Last segment must not contain newlines`)
      }

      // 1) Park item: normal + all result labels × (without Last, every parkLast)
      const parkTexts = [sb.parkLabel, ...Object.values(sb.parkResultLabels)]
      for (const text of parkTexts) {
        const lastVariants: Array<string | undefined> = [
          undefined,
          ...parkLastDetails.map((d) => sb.lastLine(time, d))
        ]
        for (const lastLine of lastVariants) {
          const segments = sb.parkTooltipSegments(lastLine)
          assert.ok(segments.length <= 3, `${locale} park must have <= 3 segments`)
          const fitted = fitStatusBarUpdate({
            id: 'park',
            icon: 'download',
            text,
            tone: 'neutral',
            tooltipSegments: segments
          })
          checkedCount += 1
          assert.ok(fitted.text.length <= STATUS_BAR_TEXT_MAX_LENGTH)
          assert.ok(fitted.tooltip.length <= STATUS_BAR_TOOLTIP_MAX_LENGTH, `${locale} park tooltip > 256: len=${fitted.tooltip.length}`)
          assert.equal(/[\r\n]/.test(fitted.tooltip), false, `${locale} park tooltip contains newline`)
          assert.equal(hasLoneSurrogate(fitted.tooltip), false)
          assert.equal(hasLoneSurrogate(fitted.text), false)
          // Park keeps BOTH short hint AND Last (when total fits within 256)
          if (lastLine !== undefined) {
            const fullLen = segments.map((s) => s.text).join(' · ').length
            if (fullLen <= STATUS_BAR_TOOLTIP_MAX_LENGTH) {
              assert.equal(fitted.tooltip.includes(sb.shortHints.park), true)
              assert.equal(fitted.tooltip.includes(lastLine), true)
            }
          } else {
            assert.equal(fitted.tooltip.includes(sb.shortHints.park), true)
          }
        }
      }

      // 2) Copy item: normal + all result labels × (empty + worst-case previews) × (without Last, every copyLast)
      const copyTexts = [sb.copyLabel, ...Object.values(sb.copyResultLabels)]
      const copyLatestVariants = [
        null,
        ...previewSamples.map((p) => ({
          preview: p.preview.length > 0 ? p.preview : m.imageOnlyPreview,
          copiedAgo: isZh ? p.copiedAgoZh : p.copiedAgoEn,
          imageCount: p.imageCount
        }))
      ]
      for (const text of copyTexts) {
        for (const latest of copyLatestVariants) {
          const lastVariants: Array<string | undefined> = [
            undefined,
            ...copyLastDetails.map((d) => sb.lastLine(time, d))
          ]
          for (const lastLine of lastVariants) {
            const segments = sb.copyTooltipSegments(latest, lastLine)
            assert.ok(segments.length <= 3, `${locale} copy must have <= 3 segments`)
            const fitted = fitStatusBarUpdate({
              id: 'copy',
              icon: 'copy',
              text,
              tone: 'neutral',
              tooltipSegments: segments
            })
            checkedCount += 1
            assert.ok(fitted.text.length <= STATUS_BAR_TEXT_MAX_LENGTH)
            assert.ok(fitted.tooltip.length <= STATUS_BAR_TOOLTIP_MAX_LENGTH, `${locale} copy tooltip > 256: len=${fitted.tooltip.length}`)
            assert.equal(/[\r\n]/.test(fitted.tooltip), false, `${locale} copy tooltip contains newline`)
            assert.equal(hasLoneSurrogate(fitted.tooltip), false)
            assert.equal(hasLoneSurrogate(fitted.text), false)
            if (latest === null) {
              // Empty copy has NO short hint
              assert.equal(fitted.tooltip.includes(sb.shortHints.copy), false)
            } else if (lastLine !== undefined) {
              // Copy with Last replaces short hint
              assert.equal(fitted.tooltip.includes(sb.shortHints.copy), false)
            } else {
              // Copy with drafts and no Last includes short hint (unless dropped for > 256)
              const fullLen = segments.map((s) => s.text).join(' · ').length
              if (fullLen <= STATUS_BAR_TOOLTIP_MAX_LENGTH) {
                assert.equal(fitted.tooltip.includes(sb.shortHints.copy), true)
              }
            }
          }
        }
      }

      // 3) Count (pencil) item: empty + with drafts (1, 9999) × fallback false/true × worst-case previews × with/without Last
      const countTexts = [m.statusBarText(0), m.statusBarText(1), m.statusBarText(9999), sb.countOpenMissedLabel]
      for (const text of countTexts) {
        for (const fallback of [false, true]) {
          const lastVariants: Array<string | undefined> = [
            undefined,
            sb.lastLine(time, sb.countOpenMissedLast)
          ]
          for (const lastLine of lastVariants) {
            // Empty pencil
            const emptySegs = sb.countTooltipEmptySegments(fallback, lastLine)
            assert.ok(emptySegs.length <= 3)
            const emptyFitted = fitStatusBarUpdate({
              id: 'count',
              icon: 'edit',
              text,
              tone: 'neutral',
              tooltipSegments: emptySegs
            })
            checkedCount += 1
            assert.ok(emptyFitted.text.length <= STATUS_BAR_TEXT_MAX_LENGTH)
            assert.ok(emptyFitted.tooltip.length <= STATUS_BAR_TOOLTIP_MAX_LENGTH)
            assert.equal(/[\r\n]/.test(emptyFitted.tooltip), false)
            assert.equal(hasLoneSurrogate(emptyFitted.tooltip), false)
            if (lastLine !== undefined) {
              assert.equal(emptyFitted.tooltip.includes(sb.shortHints.countGroupRoom), false)
              assert.equal(emptyFitted.tooltip.includes(lastLine), true)
            } else if (!fallback) {
              assert.equal(emptyFitted.tooltip.includes(sb.shortHints.countGroupRoom), true)
            }

            // Non-empty pencil across all worst-case previews
            for (const p of previewSamples) {
              const draftPreview = getDraftPreviewLabel(
                {
                  text: p.preview.length > 0 ? (p.label === 'zwj24' ? '👩‍💻'.repeat(30) : p.label === 'emoji24' ? '😀'.repeat(30) : p.preview) : '',
                  images: p.imageCount > 0
                    ? Array.from({ length: p.imageCount }, (_, idx) => ({
                        id: String(idx).repeat(32),
                        mime: 'image/png' as const,
                        bytes: 1024,
                        w: 100,
                        h: 100,
                        sha256: String(idx).repeat(64)
                      }))
                    : undefined
                },
                locale,
                TOOLTIP_PREVIEW_CHARS
              )
              for (const n of [1, 9999]) {
                const segs = sb.countTooltipWithDraftsSegments(n, draftPreview, fallback, lastLine)
                assert.ok(segs.length <= 3)
                const fitted = fitStatusBarUpdate({
                  id: 'count',
                  icon: 'edit',
                  text,
                  tone: 'neutral',
                  tooltipSegments: segs
                })
                checkedCount += 1
                assert.ok(fitted.text.length <= STATUS_BAR_TEXT_MAX_LENGTH)
                assert.ok(
                  fitted.tooltip.length <= STATUS_BAR_TOOLTIP_MAX_LENGTH,
                  `${locale} count tooltip > 256 (n=${n}, ${p.label}, fallback=${fallback}, hasLast=${Boolean(lastLine)}): len=${fitted.tooltip.length}`
                )
                assert.equal(/[\r\n]/.test(fitted.tooltip), false)
                assert.equal(hasLoneSurrogate(fitted.tooltip), false)
                assert.equal(hasLoneSurrogate(fitted.text), false)
                if (lastLine !== undefined) {
                  assert.equal(fitted.tooltip.includes(sb.shortHints.countGroupRoom), false)
                }
              }
            }
          }
        }
      }
    }

    assert.ok(checkedCount >= 600, `expected exhaustive matrix to check >= 600 combinations, got ${checkedCount}`)
  })
})
