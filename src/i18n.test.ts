import { assert, describe, test } from 'orca/testing'
import { formatClockTime, formatRelativeTime, getMessages, resolveLocale } from './i18n'
import { COPY_PREVIEW_CHARS, TOOLTIP_PREVIEW_CHARS, truncatePreview } from './model'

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
      failed: '停放失败'
    })
    assert.deepEqual(sb.copyResultLabels, {
      copied: '已复制',
      noDrafts: '没有草稿',
      failed: '复制失败'
    })

    // Park base tooltip + all 7 "上次" lines
    assert.equal(
      sb.parkTooltip(),
      [
        '停放剪贴板里的文字',
        '先在输入框里剪切（⌘A 再 ⌘X），再点这里',
        '不会清空剪贴板；点完再点回输入框'
      ].join('\n')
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
      [
        '停放剪贴板里的文字',
        '先在输入框里剪切（⌘A 再 ⌘X），再点这里',
        '不会清空剪贴板；点完再点回输入框',
        '上次 14:02：已停放「测试…」。点回输入框继续打字'
      ].join('\n')
    )

    // Copy base tooltips + all 3 "上次" lines
    assert.equal(
      sb.copyTooltip({ preview: '顺便看一下 hello-orca 示例里 sto…', copiedAgo: '9 分钟前' }),
      [
        '复制最新一条',
        '「顺便看一下 hello-orca 示例里 sto…」 · 已复制过 9 分钟前',
        '复制后先点回输入框，再按 ⌘V'
      ].join('\n')
    )
    assert.equal(
      sb.copyTooltip({ preview: '还没复制过的草稿' }),
      ['复制最新一条', '「还没复制过的草稿」', '复制后先点回输入框，再按 ⌘V'].join('\n')
    )
    assert.equal(
      sb.copyTooltip(null),
      ['复制最新一条', '还没有停放的草稿', '复制后先点回输入框，再按 ⌘V'].join('\n')
    )
    assert.equal(
      sb.lastLine('14:05', sb.copyLast.copied('顺便看一下 hello-orca…')),
      '上次 14:05：已复制「顺便看一下 hello-orca…」。先点回输入框，再按 ⌘V'
    )
    assert.equal(sb.copyLast.noDrafts, '还没有停放的草稿，没有复制')
    assert.equal(
      sb.copyLast.failed,
      '没能写进剪贴板。到工作区或一对一 bot 聊天打开 On Deck，在面板里手动复制'
    )

    // Count tooltip (with drafts / empty / fallback / open-missed)
    assert.equal(
      sb.countTooltipWithDrafts(3, '最新预览…', false),
      [
        '3 条草稿停放中',
        '最新：最新预览…',
        '点击打开 On Deck',
        '群聊房间里打不开：请到工作区或一对一 bot 聊天里点；',
        '复制、停放用左边两个按钮'
      ].join('\n')
    )
    assert.equal(
      sb.countTooltipWithDrafts(3, '最新预览…', true),
      [
        '3 条草稿停放中',
        '最新：最新预览…',
        '在右侧栏点 ✎ 标签打开 On Deck',
        '群聊房间里打不开：请到工作区或一对一 bot 聊天里点；',
        '复制、停放用左边两个按钮'
      ].join('\n')
    )
    const missedLine = sb.lastLine('14:10', sb.countOpenMissedLast)
    assert.equal(
      missedLine,
      '上次 14:10：没打开面板。群聊房间里打不开，请到工作区或一对一 bot 聊天里点'
    )
    assert.equal(
      sb.countTooltipEmpty(false, missedLine),
      [
        'On Deck · 还没有停放的草稿',
        '点击打开 On Deck',
        '群聊房间里打不开：请到工作区或一对一 bot 聊天里点；',
        '复制、停放用左边两个按钮',
        '上次 14:10：没打开面板。群聊房间里打不开，请到工作区或一对一 bot 聊天里点'
      ].join('\n')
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
      failed: 'Park failed'
    })
    assert.deepEqual(sb.copyResultLabels, {
      copied: 'Copied',
      noDrafts: 'No drafts',
      failed: 'Copy failed'
    })

    assert.ok(sb.parkTooltip().includes('Park text from clipboard'))
    assert.ok(sb.parkLast.duplicate('5m ago').includes('On Deck'))
    assert.ok(sb.parkLast.tooLong('12,000', '5,000').includes('12,000'))
    assert.ok(sb.parkLast.tooLarge('5,000').includes('1 MB'))
    assert.ok(sb.parkLast.readFailed.length > 0)
    assert.ok(sb.parkLast.saveFailed.length > 0)

    assert.ok(sb.copyTooltip({ preview: 'hello', copiedAgo: '3m ago' }).includes('"hello" · Copied 3m ago'))
    assert.ok(sb.copyTooltip({ preview: 'hello' }).includes('"hello"'))
    assert.ok(sb.copyTooltip(null).includes('No parked drafts yet'))
    assert.ok(sb.lastLine('14:05', sb.copyLast.copied('hello')).startsWith('Last 14:05: Copied "hello"'))
    assert.ok(sb.copyLast.noDrafts.length > 0)
    assert.ok(sb.copyLast.failed.includes('On Deck'))

    const countTip = sb.countTooltipWithDrafts(
      1,
      'hello',
      false,
      sb.lastLine('14:10', sb.countOpenMissedLast)
    )
    assert.ok(countTip.includes('1 draft parked'))
    assert.ok(countTip.includes('Click to open On Deck'))
    assert.ok(countTip.includes('group rooms'))
    assert.ok(countTip.includes('Last 14:10: Panel did not open.'))

    const emptyTip = sb.countTooltipEmpty(true)
    assert.ok(emptyTip.includes('On Deck · No parked drafts yet'))
    assert.ok(emptyTip.includes('Click the ✎ tab in the right sidebar to open On Deck'))
  })
})
