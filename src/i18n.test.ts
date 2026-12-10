// @ts-ignore -- Node built-in module; Orca's generated tsconfig does not include @types/node.
import * as nodeFsPromises from 'node:fs/promises'
// @ts-ignore -- Node built-in module; Orca's generated tsconfig does not include @types/node.
import * as nodePath from 'node:path'
// @ts-ignore -- Node built-in module; Orca's generated tsconfig does not include @types/node.
import { fileURLToPath as nodeFileURLToPath } from 'node:url'
import { assert, describe, test } from 'orca/testing'
import { formatClockTime, formatRelativeTime, getMessages, resolveLocale } from './i18n'
import {
  COPY_PREVIEW_CHARS,
  STATUS_BAR_TEXT_MAX_LENGTH,
  STATUS_BAR_TOOLTIP_MAX_LENGTH,
  TOOLTIP_PREVIEW_CHARS,
  fitStatusBarTooltip,
  fitStatusBarUpdate,
  getDraftPreviewLabel,
  truncatePreview
} from './model'

interface DirEntryLike {
  readonly name: string
  isDirectory(): boolean
}

const fs = nodeFsPromises as unknown as {
  readdir(dir: string, options: { withFileTypes: true }): Promise<DirEntryLike[]>
  readFile(file: string, encoding: 'utf8'): Promise<string>
}
const path = nodePath as unknown as {
  dirname(p: string): string
  join(...parts: string[]): string
  relative(from: string, to: string): string
}
const fileURLToPath = nodeFileURLToPath as unknown as (url: string) => string

async function collectTsFiles(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true })
  const out: string[] = []
  for (const entry of entries) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      out.push(...(await collectTsFiles(full)))
    } else if (entry.name.endsWith('.ts')) {
      out.push(full)
    }
  }
  return out
}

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

  test('zh-CN panel messages match V5 wording and never translate On Deck / N on deck', () => {
    const m = getMessages('zh-CN')
    assert.equal(m.locale, 'zh')
    assert.equal(m.composerLabel, '新草稿')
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
    assert.equal(
      m.copyFailedMessage,
      '没能自动复制。点进上面的文本框，按 ⌘A 再按 ⌘C，然后到输入框 ⌘V。'
    )
    assert.equal(m.manualCopyDone, '我复制好了')
    assert.equal(m.cancelButton, '取消')
    assert.equal(m.recentlyDeletedTitle, '最近删除')
    assert.equal(m.deletedAt('5 分钟前'), '删除于 5 分钟前')
    assert.equal(m.restoreButton, '恢复')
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

    // Panel V5 strings & image notices
    assert.equal(m.composerPlaceholderV5, '想到别的事？写在这里，或 ⌘V 粘贴截图')
    assert.equal(m.editPlaceholderV5, '写点什么，或 ⌘V 粘贴图片')
    assert.equal(m.doneButton, '完成')
    assert.equal(m.clickToEdit, '点击编辑')
    assert.equal(m.recentlyDeletedFooterV5, '只留最近的，最多 20 条。')
    assert.equal(m.copyTextStep(1, 3), '复制文字（1/3）')
    assert.equal(m.copyImageOnly, '复制图片')
    assert.equal(m.copyImageStep(1, 2, 3), '复制图片 1（2/3）')
    assert.equal(m.copyImageStep(2, 3, 3), '复制图片 2（3/3）')
    assert.equal(m.imageCounter(1, 3), '图片 1 / 3')
    assert.equal(m.saveAsButton, '另存为…')
    assert.equal(m.prevImage, '上一张')
    assert.equal(m.nextImage, '下一张')
    assert.equal(m.closeButton, '关闭')
    assert.equal(m.missingImage, '图片不见了')
    assert.equal(m.removeImageLabel, '移除图片')
    assert.equal(m.imageBadge(2), '［图片 2 张］')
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
  })

  test('en panel messages are complete and preserve On Deck / N on deck', () => {
    const m = getMessages('en-US')
    assert.equal(m.locale, 'en')
    assert.equal(m.composerLabel, 'New draft')
    assert.equal(m.parkButton, 'Park')
    assert.equal(m.parkedHeading, 'Parked')
    assert.equal(m.clearCopied(2), 'Clear copied (2)')
    assert.equal(m.copiedBadge('just now'), 'Copied · just now')
    assert.equal(m.deletedAt('3m ago'), 'Deleted 3m ago')
    assert.equal(
      m.copiedNotice('check skills…'),
      'Copied "check skills…". Press ⌘V in your input box to paste.'
    )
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
    assert.equal(m.imageCounter(1, 2), 'Image 1 / 2')
    assert.equal(m.saveAsButton, 'Save as…')
    assert.equal(m.prevImage, 'Previous')
    assert.equal(m.nextImage, 'Next')
    assert.equal(m.closeButton, 'Close')
    assert.equal(m.missingImage, 'Image missing')
    assert.equal(m.removeImageLabel, 'Remove image')
    assert.equal(m.imageBadge(1), '[1 image]')
    assert.equal(m.imageBadge(2), '[2 images]')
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
    assert.equal(m.imageRemovedNotice, 'Removed 1 image.')
    assert.equal(
      m.budgetFullParkNotice,
      'On Deck is full. Delete a few long drafts, then park again. Your text is still in the box.'
    )
    assert.ok(m.budgetFullRestoreNotice.includes('Recently deleted'))
    assert.ok(m.budgetFullEditNotice.includes('Retry save'))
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

  test('v0.3.2 zh-CN & en count status bar copy matches 22 V6 §3 verbatim', () => {
    const zh = getMessages('zh-CN')
    const en = getMessages('en-US')

    // Labels
    assert.equal(zh.statusBarText(0), '')
    assert.equal(zh.statusBarText(3), '3 on deck')
    assert.equal(en.statusBarText(0), '')
    assert.equal(en.statusBarText(3), '3 on deck')
    assert.equal(zh.statusBar.countOpenMissedLabel, '打不开')
    assert.equal(en.statusBar.countOpenMissedLabel, "Can't open")

    // Group-room short hints (verbatim from 22 V6 §3)
    assert.equal(
      zh.statusBar.shortHints.countGroupRoom,
      '群聊房间里打不开，到工作区或一对一聊天里点'
    )
    assert.equal(en.statusBar.shortHints.countGroupRoom, 'Opens in workspaces, 1:1 chats')
    assert.equal(en.statusBar.shortHints.countGroupRoom.length, 30)

    // Empty-state count tooltips (verbatim from 22 V6 §3)
    assert.equal(
      fitStatusBarTooltip(zh.statusBar.countTooltipEmptySegments(false)),
      'On Deck · 还没有停放的草稿 · 群聊房间里打不开，到工作区或一对一聊天里点'
    )
    assert.equal(
      fitStatusBarTooltip(en.statusBar.countTooltipEmptySegments(false)),
      'On Deck · No drafts parked · Opens in workspaces, 1:1 chats'
    )
    assert.equal(
      fitStatusBarTooltip(zh.statusBar.countTooltipEmptySegments(true)),
      'On Deck · 还没有停放的草稿 · 在右侧栏点 ✎ 标签打开 On Deck'
    )
    assert.equal(
      fitStatusBarTooltip(en.statusBar.countTooltipEmptySegments(true)),
      'On Deck · No drafts parked · Click the ✎ tab in the right sidebar to open On Deck'
    )

    // Non-empty count tooltips (verbatim from 22 V6 §3)
    assert.equal(
      fitStatusBarTooltip(zh.statusBar.countTooltipWithDraftsSegments(3, '顺便看一下 hello-orca 示例里 sto…', false)),
      '3 条草稿停放中 · 最新：顺便看一下 hello-orca 示例里 sto… · 群聊房间里打不开，到工作区或一对一聊天里点'
    )
    assert.equal(
      fitStatusBarTooltip(en.statusBar.countTooltipWithDraftsSegments(3, 'Take a look at the hello-or…', false)),
      '3 drafts parked · Latest: Take a look at the hello-or… · Opens in workspaces, 1:1 chats'
    )
    assert.equal(
      fitStatusBarTooltip(en.statusBar.countTooltipWithDraftsSegments(1, 'hello', false)),
      '1 draft parked · Latest: hello · Opens in workspaces, 1:1 chats'
    )

    // Open-miss "Last" segment (verbatim from 22 V6 §3; replaces group-room hint)
    const zhMissed = zh.statusBar.lastLine('14:07', zh.statusBar.countOpenMissedLast)
    assert.equal(
      zhMissed,
      '上次 14:07：没打开面板。群聊房间里打不开，请到工作区或一对一 bot 聊天里点'
    )
    const enMissed = en.statusBar.lastLine('14:07', en.statusBar.countOpenMissedLast)
    assert.equal(
      enMissed,
      "Last 14:07: Panel didn't open. It can't open in group rooms; click here in a workspace or 1:1 bot chat"
    )

    assert.equal(
      fitStatusBarTooltip(zh.statusBar.countTooltipWithDraftsSegments(3, '…', false, zhMissed)),
      '3 条草稿停放中 · 最新：… · 上次 14:07：没打开面板。群聊房间里打不开，请到工作区或一对一 bot 聊天里点'
    )
    assert.equal(
      fitStatusBarTooltip(en.statusBar.countTooltipWithDraftsSegments(3, '…', false, enMissed)),
      "3 drafts parked · Latest: … · Last 14:07: Panel didn't open. It can't open in group rooms; click here in a workspace or 1:1 bot chat"
    )
    assert.equal(
      fitStatusBarTooltip(zh.statusBar.countTooltipEmptySegments(false, zhMissed)),
      'On Deck · 还没有停放的草稿 · 上次 14:07：没打开面板。群聊房间里打不开，请到工作区或一对一 bot 聊天里点'
    )
    assert.equal(
      fitStatusBarTooltip(en.statusBar.countTooltipEmptySegments(false, enMissed)),
      "On Deck · No drafts parked · Last 14:07: Panel didn't open. It can't open in group rooms; click here in a workspace or 1:1 bot chat"
    )
  })

  test('Y2 cleanup: removed Park/Copy & dead v0.1 keys are absent, every remaining i18n key is used in production, and no production file imports test-support', async () => {
    const zh = getMessages('zh-CN') as unknown as Record<string, unknown>
    const en = getMessages('en-US') as unknown as Record<string, unknown>
    assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort())

    const zhSb = zh.statusBar as Record<string, unknown>
    const enSb = en.statusBar as Record<string, unknown>
    assert.deepEqual(Object.keys(zhSb).sort(), Object.keys(enSb).sort())

    // Removed top-level dead v0.1 / Park-Copy keys must NOT exist
    for (const removedKey of [
      'tooltipWithDrafts',
      'tooltipEmpty',
      'copyLatestImagesSuffix',
      'imageOnlyPreview',
      'composerPlaceholder',
      'expandButton',
      'collapseButton',
      'recentlyDeletedFooter',
      'saveImageStep',
      'savedImageNextNotice'
    ]) {
      assert.equal(removedKey in zh, false, `removed key still present in zh: ${removedKey}`)
      assert.equal(removedKey in en, false, `removed key still present in en: ${removedKey}`)
    }

    // Removed statusBar Park/Copy keys must NOT exist
    for (const removedSbKey of [
      'parkLabel',
      'copyLabel',
      'parkResultLabels',
      'copyResultLabels',
      'parkLast',
      'copyLast',
      'parkTooltipSegments',
      'copyTooltipSegments',
      'parkTooltip',
      'copyTooltip',
      'countTooltipWithDrafts',
      'countTooltipEmpty'
    ]) {
      assert.equal(
        removedSbKey in zhSb,
        false,
        `removed statusBar key still present in zh: ${removedSbKey}`
      )
      assert.equal(
        removedSbKey in enSb,
        false,
        `removed statusBar key still present in en: ${removedSbKey}`
      )
    }
    assert.deepEqual(Object.keys(zhSb.shortHints as Record<string, unknown>).sort(), [
      'countFallback',
      'countGroupRoom'
    ])

    // Scan all production files under src/ (excluding *.test.ts, src/test-support/, and src/i18n.ts)
    const srcDir = path.dirname(fileURLToPath(import.meta.url))
    const allTs = await collectTsFiles(srcDir)
    const prodFiles = allTs.filter((file) => {
      const rel = path.relative(srcDir, file).replace(/\\/g, '/')
      return !rel.endsWith('.test.ts') && !rel.startsWith('test-support/')
    })

    let prodConsumerCode = ''
    for (const file of prodFiles) {
      const rel = path.relative(srcDir, file).replace(/\\/g, '/')
      const content = await fs.readFile(file, 'utf8')
      // Test-support boundary: NO production file may import from test-support/
      assert.equal(
        content.includes('test-support'),
        false,
        `production file ${rel} must not reference test-support`
      )
      if (rel !== 'i18n.ts') {
        prodConsumerCode += `\n${content}`
      }
    }

    // Every remaining top-level Messages key must be referenced in production code
    for (const key of Object.keys(zh)) {
      const re = new RegExp(`\\.${key}\\b`)
      assert.ok(
        re.test(prodConsumerCode),
        `i18n Messages key "${key}" is unused in production code`
      )
    }

    // Every remaining StatusBarMessages key must be referenced in worker.ts (except shortHints, verified inside i18n.ts)
    const workerCode = await fs.readFile(path.join(srcDir, 'worker.ts'), 'utf8')
    for (const key of Object.keys(zhSb)) {
      if (key === 'shortHints') {
        const i18nCode = await fs.readFile(path.join(srcDir, 'i18n.ts'), 'utf8')
        assert.ok(i18nCode.includes('countGroupRoom') && i18nCode.includes('countFallback'))
        continue
      }
      const re = new RegExp(`statusBar\\.${key}\\b`)
      assert.ok(
        re.test(workerCode),
        `i18n StatusBarMessages key "${key}" is unused in worker.ts`
      )
    }
  })

  test('Exhaustive count matrix: 2 locales × all count states × worst-case previews × fallback × with/without Last satisfy <=256, <=64, single-line, " · " layout, no lone surrogates, and exact V6 hint wording', () => {
    const worstEmoji24 = truncatePreview('😀'.repeat(30), TOOLTIP_PREVIEW_CHARS)
    const worstZwj24 = truncatePreview('👩‍💻'.repeat(30), TOOLTIP_PREVIEW_CHARS)
    const worstCjk14 = truncatePreview('汉字测试预览内容超长草稿样本再来几个字', COPY_PREVIEW_CHARS)

    const previewSamples = [
      { label: 'textOnly', text: 'Normal draft text for preview', imageCount: 0 },
      { label: 'textWithImages', text: 'Draft with screenshot attachments', imageCount: 3 },
      { label: 'imageOnly1', text: '', imageCount: 1 },
      { label: 'imageOnly4', text: '', imageCount: 4 },
      { label: 'emoji24WithImages', text: '😀'.repeat(30), imageCount: 4 },
      { label: 'zwj24WithImages', text: '👩‍💻'.repeat(30), imageCount: 4 },
      { label: 'cjk14', text: worstCjk14, imageCount: 0 }
    ]

    // Sanity check worst-case previews
    assert.equal(worstEmoji24.includes('\n'), false)
    assert.equal(worstZwj24.includes('\n'), false)

    let checkedCount = 0

    for (const locale of ['zh-CN', 'en-US'] as const) {
      const m = getMessages(locale)
      const sb = m.statusBar
      const time = '23:59'
      const openMissedLast = sb.lastLine(time, sb.countOpenMissedLast)

      // Rule: "Last …" segment must NEVER contain " · " or newlines
      assert.equal(openMissedLast.includes(' · '), false)
      assert.equal(/[\r\n]/.test(openMissedLast), false)

      const countTexts = [
        m.statusBarText(0),
        m.statusBarText(1),
        m.statusBarText(9999),
        sb.countOpenMissedLabel
      ]

      for (const text of countTexts) {
        for (const fallback of [false, true]) {
          for (const lastLine of [undefined, openMissedLast]) {
            // 1) Empty count state
            const emptySegs = sb.countTooltipEmptySegments(fallback, lastLine)
            assert.ok(emptySegs.length <= 3)
            const emptyFitted = fitStatusBarUpdate({
              id: 'count',
              icon: lastLine ? 'info' : 'edit',
              text,
              tone: lastLine ? 'warning' : 'neutral',
              tooltipSegments: emptySegs
            })
            checkedCount += 1
            assert.ok(emptyFitted.text.length <= STATUS_BAR_TEXT_MAX_LENGTH)
            assert.ok(emptyFitted.tooltip.length <= STATUS_BAR_TOOLTIP_MAX_LENGTH)
            assert.equal(/[\r\n]/.test(emptyFitted.tooltip), false)
            assert.equal(emptyFitted.tooltip.includes(' · '), true)
            assert.equal(hasLoneSurrogate(emptyFitted.tooltip), false)
            assert.equal(hasLoneSurrogate(emptyFitted.text), false)
            if (lastLine !== undefined) {
              assert.equal(emptyFitted.tooltip.includes(sb.shortHints.countGroupRoom), false)
              assert.equal(emptyFitted.tooltip.includes(lastLine), true)
            } else if (!fallback) {
              assert.equal(emptyFitted.tooltip.includes(sb.shortHints.countGroupRoom), true)
            } else {
              assert.equal(emptyFitted.tooltip.includes(sb.shortHints.countFallback), true)
            }

            // 2) Non-empty count state across all draft types & worst-case previews
            for (const sample of previewSamples) {
              const draftPreview = getDraftPreviewLabel(
                {
                  text: sample.text,
                  images:
                    sample.imageCount > 0
                      ? Array.from({ length: sample.imageCount }, (_, idx) => ({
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
                  icon: lastLine ? 'info' : 'edit',
                  text,
                  tone: lastLine ? 'warning' : 'neutral',
                  tooltipSegments: segs
                })
                checkedCount += 1
                assert.ok(fitted.text.length <= STATUS_BAR_TEXT_MAX_LENGTH)
                assert.ok(
                  fitted.tooltip.length <= STATUS_BAR_TOOLTIP_MAX_LENGTH,
                  `${locale} count tooltip > 256 (n=${n}, ${sample.label}, fallback=${fallback}, hasLast=${Boolean(lastLine)}): len=${fitted.tooltip.length}`
                )
                assert.equal(/[\r\n]/.test(fitted.tooltip), false)
                assert.equal(fitted.tooltip.includes(' · '), true)
                assert.equal(hasLoneSurrogate(fitted.tooltip), false)
                assert.equal(hasLoneSurrogate(fitted.text), false)
                if (lastLine !== undefined) {
                  assert.equal(fitted.tooltip.includes(sb.shortHints.countGroupRoom), false)
                } else if (!fallback) {
                  const fullLen = segs.map((s) => s.text).join(' · ').length
                  if (fullLen <= STATUS_BAR_TOOLTIP_MAX_LENGTH) {
                    assert.equal(fitted.tooltip.includes(sb.shortHints.countGroupRoom), true)
                  }
                }
              }
            }
          }
        }
      }
    }

    assert.ok(
      checkedCount >= 400,
      `expected exhaustive count matrix to check >= 400 combinations, got ${checkedCount}`
    )
  })
})
