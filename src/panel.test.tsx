import { assert, describe, hostError, mockHost, mount, mountWorker, test } from 'orca/testing'
import type { JsonValue } from 'orca'
import type { OrcaWorkerApi } from 'orca/worker'
import type { TestPanel } from 'orca/testing'
import * as panel from './panel'
import { AUTO_SAVE_DEBOUNCE_MS } from './panel'
import { getMessages } from './i18n'
import { MAX_DRAFT_LENGTH } from './model'

const NOW = Date.now()
const MIN = 60_000

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function assertClean(view: TestPanel, label = ''): void {
  const suffix = label ? ` (${label})` : ''
  assert.deepEqual(view.errors, [], `expected no errors${suffix}`)
  assert.deepEqual(view.warnings, [], `expected no warnings${suffix}`)
  assert.deepEqual(view.refusals, [], `expected no refusals${suffix}`)
}

function nonLocaleSetCalls(host: { callsOf(method: string): unknown[] }): {
  key: string
  value: unknown
}[] {
  return (host.callsOf('storage.set') as { key: string; value: unknown }[]).filter(
    (entry) => entry.key !== 'uiLocale'
  )
}

function makeDraft(
  id: string,
  text: string,
  parkedAt: number,
  copiedAt?: number
): Record<string, JsonValue> {
  const item: Record<string, JsonValue> = {
    id,
    text,
    parkedAt,
    updatedAt: parkedAt
  }
  if (copiedAt !== undefined) {
    item.copiedAt = copiedAt
  }
  return item
}

function makeDraftsStorage(
  items: Record<string, JsonValue>[],
  deleted: Record<string, JsonValue>[] = []
): JsonValue {
  return {
    v: 1,
    items,
    deleted
  }
}

describe('On Deck panel (P-01 ~ P-22)', () => {
  test('P-01: loading state shows 2 skeletons, loading text, and disabled composer', async () => {
    // Verify loading state directly before storage read settles.
    const host = mockHost({
      capabilities: ['storage:own']
    })

    const view = await mount(panel, {
      host,
      locale: 'zh-CN',
      persisted: { plugin: { __checkPreview: { forceLoading: true } } }
    })
    const msg = getMessages('zh-CN')

    assertClean(view, 'P-01 loading')
    assert.equal(view.findAll({ type: 'Skeleton' }).length, 2)
    assert.ok(view.find({ text: msg.loadingText }), 'loading text should be visible')

    const composer = view.find({ testId: 'composer' })
    assert.ok(composer, 'composer should exist during loading')
    assert.equal(composer.disabled, true, 'composer must be disabled while loading')

    const parkBtn = view.find({ testId: 'park-button' })
    assert.ok(parkBtn)
    assert.equal(parkBtn.disabled, true, 'park button must be disabled while loading')

    await view.unmount()
  })

  test('P-02: storage read error shows danger Callout + Retry, disables composer, performs ZERO writes, and recovers on Retry', async () => {
    let shouldFail = true
    const host = mockHost({
      capabilities: ['storage:own'],
      results: {
        'storage.keys': () => {
          if (shouldFail) throw hostError('unavailable', 'Storage read failed')
          return { keys: [] }
        },
        'storage.get': () => {
          if (shouldFail) throw hostError('unavailable', 'Storage read failed')
          return { value: null }
        }
      }
    })

    const view = await mount(panel, { host, locale: 'zh-CN' })
    const msg = getMessages('zh-CN')

    assertClean(view, 'P-02 load error')
    const errorCallout = view.find({ testId: 'load-error' })
    assert.ok(errorCallout, 'danger Callout should render on load error')
    assert.equal(errorCallout.props.tone, 'danger')
    assert.ok(errorCallout.text.includes(msg.loadFailedText))

    const composer = view.find({ testId: 'composer' })
    assert.ok(composer)
    assert.equal(composer.disabled, true, 'composer must be disabled on load error')

    // Security & safety invariant: ZERO storage writes on read error!
    assert.deepEqual(host.callsOf('storage.set'), [])
    assert.deepEqual(host.callsOf('storage.delete'), [])

    // Retry succeeds on second attempt.
    shouldFail = false
    await view.press({ testId: 'retry-load' })
    await view.settled()

    assertClean(view, 'P-02 recovered')
    assert.equal(view.find({ testId: 'load-error' }), null)
    assert.equal(view.find({ testId: 'composer' })?.disabled, false)
    assert.ok(view.find({ testId: 'empty-state' }))
    assert.deepEqual(nonLocaleSetCalls(host), [])

    await view.unmount()
  })

  test('P-03: corrupt storage backs up verbatim BEFORE resetting; failed backup leaves original key untouched', async () => {
    // Part A: Backup succeeds -> backup written strictly before drafts reset.
    const corruptRaw = { v: 9 } as unknown as JsonValue
    const hostOk = mockHost({
      capabilities: ['storage:own'],
      storage: { drafts: corruptRaw }
    })

    const viewOk = await mount(panel, { host: hostOk, locale: 'zh-CN' })
    assertClean(viewOk, 'P-03 backup ok')

    const setCalls = nonLocaleSetCalls(hostOk)
    assert.equal(setCalls.length, 2, 'should write backup first, then reset drafts')
    assert.match(setCalls[0].key, /^drafts\.backup\.\d+/)
    assert.deepEqual(setCalls[0].value, { v: 9 })
    assert.equal(setCalls[1].key, 'drafts')
    assert.deepEqual(setCalls[1].value, { v: 1, items: [], deleted: [] })

    const persisted = viewOk.persisted.storage
    assert.deepEqual(persisted[setCalls[0].key], { v: 9 })
    assert.deepEqual(persisted.drafts, { v: 1, items: [], deleted: [] })
    assert.ok(viewOk.find({ testId: 'empty-state' }))
    await viewOk.unmount()

    // Part B: Explicitly stored `null` (key present in storage.keys()) is also corrupt and backed up.
    const hostNull = mockHost({
      capabilities: ['storage:own'],
      storage: { drafts: null }
    })
    const viewNull = await mount(panel, { host: hostNull, locale: 'zh-CN' })
    assertClean(viewNull, 'P-03 explicit null')
    const nullSetCalls = nonLocaleSetCalls(hostNull)
    assert.equal(nullSetCalls.length, 2)
    assert.match(nullSetCalls[0].key, /^drafts\.backup\.\d+/)
    assert.equal(nullSetCalls[0].value, null)
    assert.equal(nullSetCalls[1].key, 'drafts')
    await viewNull.unmount()

    // Part C: Backup write fails -> drafts MUST NOT be overwritten!
    const hostFailBackup = mockHost({
      capabilities: ['storage:own'],
      storage: { drafts: corruptRaw },
      results: {
        'storage.set': (params: { key: string; value: JsonValue }) => {
          if (params.key.startsWith('drafts.backup.')) {
            throw hostError('unavailable', 'Backup write failed')
          }
          return { ok: true }
        }
      }
    })
    const viewFail = await mount(panel, { host: hostFailBackup, locale: 'zh-CN' })
    assertClean(viewFail, 'P-03 backup failed')

    const failedSetCalls = hostFailBackup.callsOf('storage.set') as { key: string }[]
    assert.equal(failedSetCalls.length, 1, 'must NOT attempt to overwrite drafts after backup fails')
    assert.match(failedSetCalls[0].key, /^drafts\.backup\.\d+/)
    assert.deepEqual(hostFailBackup.data().storage.drafts, { v: 9 })
    assert.ok(viewFail.find({ testId: 'load-error' }), 'should show load error when backup fails')
    assert.equal(viewFail.find({ testId: 'composer' })?.disabled, true)

    await viewFail.unmount()

    // Part D: Corrupt compose value is also backed up to compose.backup.<ts> before reset.
    const hostCorruptCompose = mockHost({
      capabilities: ['storage:own'],
      storage: { compose: 'corrupt-compose-string' }
    })
    const viewCompose = await mount(panel, { host: hostCorruptCompose, locale: 'zh-CN' })
    assertClean(viewCompose, 'P-03 corrupt compose')
    const composeSetCalls = nonLocaleSetCalls(hostCorruptCompose)
    assert.equal(composeSetCalls.length, 2)
    assert.match(composeSetCalls[0].key, /^compose\.backup\.\d+/)
    assert.equal(composeSetCalls[0].value, 'corrupt-compose-string')
    assert.equal(composeSetCalls[1].key, 'compose')
    assert.equal((composeSetCalls[1].value as { text: string }).text, '')
    await viewCompose.unmount()
  })

  test('P-04: empty fresh install shows composer + empty state, disabled Park, and creates no backup', async () => {
    const host = mockHost({ capabilities: ['storage:own'], storage: {} })
    const view = await mount(panel, { host, locale: 'zh-CN' })
    const msg = getMessages('zh-CN')

    assertClean(view, 'P-04')
    assert.ok(view.find({ testId: 'composer' }))
    assert.equal(view.find({ testId: 'composer' })?.disabled, false)
    assert.equal(view.find({ testId: 'park-button' })?.disabled, true)
    assert.ok(view.find({ text: msg.emptyState }))
    assert.ok(view.find({ text: msg.composerHintEmpty }))
    assert.deepEqual(nonLocaleSetCalls(host), [], 'empty install must not write drafts/compose or backup')
    assert.equal(view.persisted.storage.drafts, undefined)
    assert.equal(view.persisted.storage.compose, undefined)
    assert.deepEqual(view.persisted.storage.uiLocale, { v: 1, locale: 'zh-CN' })

    await view.unmount()
  })

  test('P-05: typing in composer debounces save to compose, shows Saved, and enables Park', async () => {
    const host = mockHost({ capabilities: ['storage:own'], storage: {} })
    const view = await mount(panel, { host, locale: 'zh-CN' })
    const msg = getMessages('zh-CN')

    await view.type({ testId: 'composer' }, '记得确认发布说明')
    assert.equal(view.find({ testId: 'park-button' })?.disabled, false)
    assert.equal(view.find({ testId: 'composer-status' })?.text, msg.saving)

    await sleep(AUTO_SAVE_DEBOUNCE_MS + 100)
    await view.settled()

    assertClean(view, 'P-05')
    const savedCompose = view.persisted.storage.compose as { v: number; text: string; updatedAt: number }
    assert.equal(savedCompose.v, 1)
    assert.equal(savedCompose.text, '记得确认发布说明')
    assert.equal(view.find({ testId: 'composer-status' })?.text, msg.saved)
    assert.equal(view.find({ testId: 'park-button' })?.disabled, false)

    await view.unmount()
  })

  test('P-06: unparked composer text persists across unmount and remount', async () => {
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {
        compose: { v: 1, text: '还没停放的半句话', updatedAt: NOW - 1000 }
      }
    })

    const first = await mount(panel, { host, locale: 'zh-CN' })
    assertClean(first, 'P-06 first mount')
    assert.equal(first.valueOf({ testId: 'composer' }), '还没停放的半句话')
    await first.unmount()

    const second = await mount(panel, { host, locale: 'zh-CN' })
    assertClean(second, 'P-06 second mount')
    assert.equal(second.valueOf({ testId: 'composer' }), '还没停放的半句话')
    assert.equal(second.find({ testId: 'park-button' })?.disabled, false)
    await second.unmount()
  })

  test('P-07: pressing Park trims trailing whitespace, prepends to drafts, clears compose and notice', async () => {
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {
        compose: { v: 1, text: 'x  ', updatedAt: NOW - 1000 },
        drafts: makeDraftsStorage([makeDraft('d-old', '旧草稿', NOW - 5 * MIN)])
      },
      requests: { copy: { ok: true } }
    })

    const view = await mount(panel, { host, locale: 'zh-CN' })
    // Create a top notice first by copying the old draft so we verify Park clears the notice.
    await view.press({ testId: 'copy-button-d-old' })
    assert.ok(view.find({ testId: 'top-notice' }), 'notice should exist before park')

    await view.press({ testId: 'park-button' })
    await view.settled()

    assertClean(view, 'P-07')
    const savedDrafts = view.persisted.storage.drafts as { items: { text: string }[] }
    assert.equal(savedDrafts.items.length, 2)
    assert.equal(savedDrafts.items[0].text, 'x')
    assert.equal(savedDrafts.items[1].text, '旧草稿')

    const savedCompose = view.persisted.storage.compose as { text: string }
    assert.equal(savedCompose.text, '')
    assert.equal(view.valueOf({ testId: 'composer' }), '')
    assert.equal(view.find({ testId: 'top-notice' }), null, 'park must clear top notice')

    await view.unmount()
  })

  test('P-08: whitespace-only composer disables Park and does not write drafts', async () => {
    const host = mockHost({ capabilities: ['storage:own'], storage: {} })
    const view = await mount(panel, { host, locale: 'zh-CN' })

    await view.type({ testId: 'composer' }, '  \n')
    assert.equal(view.find({ testId: 'park-button' })?.disabled, true)

    const writesBefore = host.callsOf('storage.set').filter((p) => (p as { key: string }).key === 'drafts')
    assert.equal(writesBefore.length, 0)
    assert.equal(view.persisted.storage.drafts, undefined)

    await view.unmount()
  })

  test('P-09: Copy sends verbatim text once, keeps draft at index 1 with Copied badge, notice, and count 3', async () => {
    const fullText = '第二条草稿很长用来验证前十四个字的截取逻辑\n带换行和 emoji 😀'
    const copyCalls: { text: string }[] = []

    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([
          makeDraft('d-1', '第一条', NOW - 10 * MIN),
          makeDraft('d-2', fullText, NOW - 20 * MIN),
          makeDraft('d-3', '第三条', NOW - 30 * MIN)
        ])
      },
      requests: {
        copy: (input) => {
          copyCalls.push(input)
          return { ok: true }
        }
      }
    })

    const view = await mount(panel, { host, locale: 'zh-CN' })
    await view.press({ testId: 'copy-button-d-2' })
    await view.settled()

    assertClean(view, 'P-09')
    assert.equal(copyCalls.length, 1)
    assert.equal(copyCalls[0].text, fullText)

    const savedDrafts = view.persisted.storage.drafts as {
      items: { id: string; text: string; copiedAt?: number }[]
    }
    assert.deepEqual(
      savedDrafts.items.map((i) => i.id),
      ['d-1', 'd-2', 'd-3']
    )
    assert.equal(savedDrafts.items[1].text, fullText)
    assert.equal(typeof savedDrafts.items[1].copiedAt, 'number')

    const badge = view.find({ testId: 'copied-badge-d-2' })
    assert.ok(badge)
    assert.equal(badge.text, '已复制 · 刚刚')

    const notice = view.find({ testId: 'top-notice' })
    assert.ok(notice)
    assert.ok(notice.text.includes('第二条草稿很长用来验证前十四…'))
    assert.equal(view.find({ testId: 'parked-count' })?.text, '3')
    assert.ok(view.find({ testId: 'clear-copied-button' }))

    // Re-copying updates copiedAt and keeps text & index intact.
    const firstCopiedAt = savedDrafts.items[1].copiedAt!
    await sleep(5)
    await view.press({ testId: 'copy-button-d-2' })
    await view.settled()
    assertClean(view, 'P-09 repeat copy')
    assert.equal(copyCalls.length, 2)
    const savedAgain = view.persisted.storage.drafts as {
      items: { id: string; text: string; copiedAt?: number }[]
    }
    assert.equal(savedAgain.items[1].id, 'd-2')
    assert.equal(savedAgain.items[1].text, fullText)
    assert.ok((savedAgain.items[1].copiedAt ?? 0) >= firstCopiedAt)

    await view.unmount()
  })

  test('P-10: Copy failed ({ ok: false } and rejected request) expands card with warning + manual copy / cancel', async () => {
    // Subcase A: worker returns { ok: false }, then user presses "I copied it".
    const hostFalse = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([makeDraft('d-1', '需要手动复制的草稿内容', NOW - 5 * MIN)])
      },
      requests: {
        copy: { ok: false }
      }
    })

    const viewA = await mount(panel, { host: hostFalse, locale: 'zh-CN' })
    const msg = getMessages('zh-CN')

    await viewA.press({ testId: 'copy-button-d-1' })
    await viewA.settled()

    assertClean(viewA, 'P-10 { ok: false }')
    const fallbackTextarea = viewA.find({ testId: 'copy-fallback-textarea-d-1' })
    assert.ok(fallbackTextarea, 'fallback textarea should show full text')
    assert.equal(viewA.valueOf({ testId: 'copy-fallback-textarea-d-1' }), '需要手动复制的草稿内容')

    const warningCallout = viewA.find({ testId: 'copy-failed-callout-d-1' })
    assert.ok(warningCallout)
    assert.equal(warningCallout.props.tone, 'warning')
    assert.ok(warningCallout.text.includes(msg.copyFailedMessage))
    assert.equal(viewA.find({ testId: 'copy-button-d-1' }), null, 'normal copy button hidden in fallback')

    await viewA.press({ testId: 'manual-copy-done-d-1' })
    await viewA.settled()

    assertClean(viewA, 'P-10 manual copy done')
    assert.equal(viewA.find({ testId: 'copy-failed-callout-d-1' }), null)
    const savedA = viewA.persisted.storage.drafts as { items: { copiedAt?: number }[] }
    assert.equal(typeof savedA.items[0].copiedAt, 'number')
    assert.ok(viewA.find({ testId: 'copied-badge-d-1' }))
    await viewA.unmount()

    // Subcase B: request rejects, then user presses "Cancel".
    const hostReject = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([makeDraft('d-1', '请求失败的草稿', NOW - 5 * MIN)])
      },
      requests: {
        copy: () => {
          throw hostError('timeout', 'Copy timed out')
        }
      }
    })

    const viewB = await mount(panel, { host: hostReject, locale: 'zh-CN' })
    await viewB.press({ testId: 'copy-button-d-1' })
    await viewB.settled()

    assertClean(viewB, 'P-10 rejected')
    assert.ok(viewB.find({ testId: 'copy-failed-callout-d-1' }))
    assert.equal(nonLocaleSetCalls(hostReject).length, 0)

    await viewB.press({ testId: 'cancel-manual-copy-d-1' })
    await viewB.settled()

    assertClean(viewB, 'P-10 cancel')
    assert.equal(viewB.find({ testId: 'copy-failed-callout-d-1' }), null)
    assert.equal(viewB.find({ testId: 'copied-badge-d-1' }), null)
    assert.equal(nonLocaleSetCalls(hostReject).length, 0)
    const savedB = hostReject.data().storage.drafts as {
      items: { text: string; copiedAt?: number }[]
    }
    assert.equal(savedB.items[0].text, '请求失败的草稿')
    assert.equal(savedB.items[0].copiedAt, undefined)
    await viewB.unmount()
  })

  test('P-11: Delete moves item atomically in 1 storage write, shows notice with Undo, and Undo restores index 1', async () => {
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([
          makeDraft('d-1', '第一条草稿', NOW - 10 * MIN),
          makeDraft('d-2', '第二条要被删除的草稿用来检查前十四个字', NOW - 20 * MIN),
          makeDraft('d-3', '第三条草稿', NOW - 30 * MIN)
        ])
      }
    })

    const view = await mount(panel, { host, locale: 'zh-CN' })
    assert.equal(nonLocaleSetCalls(host).length, 0)

    await view.press({ testId: 'delete-button-d-2' })
    await view.settled()

    assertClean(view, 'P-11 after delete')
    // Must be EXACTLY ONE write for drafts updating items & deleted atomically!
    assert.equal(nonLocaleSetCalls(host).length, 1)
    assert.equal(nonLocaleSetCalls(host)[0].key, 'drafts')

    const afterDelete = view.persisted.storage.drafts as {
      items: { id: string }[]
      deleted: { id: string; deletedAt: number }[]
    }
    assert.deepEqual(
      afterDelete.items.map((i) => i.id),
      ['d-1', 'd-3']
    )
    assert.equal(afterDelete.deleted.length, 1)
    assert.equal(afterDelete.deleted[0].id, 'd-2')

    const notice = view.find({ testId: 'top-notice' })
    assert.ok(notice)
    assert.ok(notice.text.includes('第二条要被删除的草稿用来检查…'))
    assert.ok(view.find({ testId: 'undo-button' }))

    await view.press({ testId: 'undo-button' })
    await view.settled()

    assertClean(view, 'P-11 after undo')
    const afterUndo = view.persisted.storage.drafts as {
      items: { id: string }[]
      deleted: { id: string }[]
    }
    assert.deepEqual(
      afterUndo.items.map((i) => i.id),
      ['d-1', 'd-2', 'd-3']
    )
    assert.deepEqual(afterUndo.deleted, [])
    assert.equal(view.find({ testId: 'top-notice' }), null)

    await view.unmount()
  })

  test('P-12: Clear copied moves all copied items in 1 write, hides button, shows notice, and Undo restores all', async () => {
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([
          makeDraft('d-1', '已复制一', NOW - 10 * MIN, NOW - 2 * MIN),
          makeDraft('d-2', '未复制二', NOW - 20 * MIN),
          makeDraft('d-3', '已复制三', NOW - 30 * MIN, NOW - 3 * MIN)
        ])
      }
    })

    const view = await mount(panel, { host, locale: 'zh-CN' })
    assertClean(view, 'P-12 mount')

    assert.equal(view.find({ testId: 'parked-count' })?.text, '3')
    const clearBtn = view.find({ testId: 'clear-copied-button' })
    assert.ok(clearBtn)
    assert.equal(clearBtn.text, '清除已复制（2）')

    await view.press({ testId: 'clear-copied-button' })
    await view.settled()

    assertClean(view, 'P-12 cleared')
    // Must be EXACTLY ONE write for drafts!
    assert.equal(nonLocaleSetCalls(host).length, 1)
    assert.equal(nonLocaleSetCalls(host)[0].key, 'drafts')

    assert.equal(view.find({ testId: 'clear-copied-button' }), null)
    const notice = view.find({ testId: 'top-notice' })
    assert.ok(notice)
    assert.ok(notice.text.includes('已清除 2 条已复制的草稿。'))

    const afterClear = view.persisted.storage.drafts as {
      items: { id: string }[]
      deleted: { id: string }[]
    }
    assert.deepEqual(
      afterClear.items.map((i) => i.id),
      ['d-2']
    )
    assert.deepEqual(
      afterClear.deleted.map((d) => d.id),
      ['d-1', 'd-3']
    )

    await view.press({ testId: 'undo-button' })
    await view.settled()

    assertClean(view, 'P-12 undo')
    const afterUndo = view.persisted.storage.drafts as {
      items: { id: string; copiedAt?: number }[]
      deleted: { id: string }[]
    }
    assert.deepEqual(
      afterUndo.items.map((i) => i.id),
      ['d-1', 'd-2', 'd-3']
    )
    assert.equal(afterUndo.items[0].copiedAt, NOW - 2 * MIN)
    assert.equal(afterUndo.items[1].copiedAt, undefined)
    assert.equal(afterUndo.items[2].copiedAt, NOW - 3 * MIN)
    assert.deepEqual(afterUndo.deleted, [])
    assert.ok(view.find({ testId: 'clear-copied-button' }))

    await view.unmount()
  })

  test('P-13: Clear copied button does not appear when no drafts are copied', async () => {
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([
          makeDraft('d-1', '未复制一', NOW - 10 * MIN),
          makeDraft('d-2', '未复制二', NOW - 20 * MIN),
          makeDraft('d-3', '未复制三', NOW - 30 * MIN)
        ])
      }
    })

    const view = await mount(panel, { host, locale: 'zh-CN' })
    assertClean(view, 'P-13')
    assert.equal(view.find({ testId: 'clear-copied-button' }), null)

    await view.unmount()
  })

  test('P-14: Recently deleted is collapsed by default, expands to show items/restore/footer, and handles 0 items', async () => {
    // Subcase A: 2 deleted items.
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage(
          [makeDraft('d-1', '停放中草稿', NOW - 10 * MIN)],
          [
            {
              id: 'del-1',
              text: '删除草稿一\n第二行',
              parkedAt: NOW - 50 * MIN,
              deletedAt: NOW - 5 * MIN
            },
            {
              id: 'del-2',
              text: '删除草稿二',
              parkedAt: NOW - 60 * MIN,
              deletedAt: NOW - 15 * MIN
            }
          ]
        )
      }
    })

    const view = await mount(panel, { host, locale: 'zh-CN' })
    const msg = getMessages('zh-CN')

    assertClean(view, 'P-14 collapsed')
    assert.equal(view.find({ testId: 'recently-deleted-list' }), null, 'collapsed by default')

    await view.toggle({ testId: 'recently-deleted' })
    await view.settled()

    assertClean(view, 'P-14 expanded')
    assert.ok(view.find({ testId: 'recently-deleted-list' }))
    const delItem1 = view.find({ testId: 'deleted-item-del-1' })
    assert.ok(delItem1)
    assert.ok(String(delItem1.props.description).startsWith('删除于 '))
    assert.ok(view.find({ testId: 'restore-button-del-1' }))
    assert.ok(view.find({ testId: 'restore-button-del-2' }))
    assert.equal(view.find({ testId: 'recently-deleted-footer' })?.text, msg.recentlyDeletedFooter)

    await view.press({ testId: 'restore-button-del-2' })
    await view.settled()

    assertClean(view, 'P-14 restored')
    const afterRestore = view.persisted.storage.drafts as {
      items: { id: string; text: string; copiedAt?: number }[]
      deleted: { id: string }[]
    }
    assert.equal(afterRestore.items[0].id, 'del-2')
    assert.equal(afterRestore.items[0].text, '删除草稿二')
    assert.equal(afterRestore.items[0].copiedAt, undefined)
    assert.equal(afterRestore.items[1].id, 'd-1')
    assert.deepEqual(
      afterRestore.deleted.map((d) => d.id),
      ['del-1']
    )
    await view.unmount()

    // Subcase B: 0 deleted items.
    const hostEmpty = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([makeDraft('d-1', '停放中草稿', NOW - 10 * MIN)], [])
      }
    })
    const viewEmpty = await mount(panel, { host: hostEmpty, locale: 'zh-CN' })
    await viewEmpty.toggle({ testId: 'recently-deleted' })
    await viewEmpty.settled()

    assertClean(viewEmpty, 'P-14 empty deleted')
    assert.equal(viewEmpty.find({ testId: 'recently-deleted-empty' })?.text, msg.recentlyDeletedEmpty)
    await viewEmpty.unmount()
  })

  test('P-15: Editing preserves order, saves, and opening another card auto-collapses the previous one', async () => {
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([
          makeDraft('d-1', '第一条', NOW - 10 * MIN),
          makeDraft('d-2', '第二条', NOW - 20 * MIN),
          makeDraft('d-3', '第三条', NOW - 30 * MIN)
        ])
      }
    })

    const view = await mount(panel, { host, locale: 'zh-CN' })

    // Press 3rd draft body.
    await view.press({ testId: 'draft-body-d-3' })
    await view.settled()
    assertClean(view, 'P-15 edit d-3')
    assert.ok(view.find({ testId: 'edit-textarea-d-3' }))
    assert.equal(view.findAll({ type: 'Textarea' }).length, 2, 'composer + 1 edit textarea')

    // Type into 3rd draft and wait for auto-save.
    await view.type({ testId: 'edit-textarea-d-3' }, '已补充')
    await sleep(AUTO_SAVE_DEBOUNCE_MS + 100)
    await view.settled()

    const saved = view.persisted.storage.drafts as {
      items: { id: string; text: string; parkedAt: number }[]
    }
    assert.deepEqual(
      saved.items.map((i) => i.id),
      ['d-1', 'd-2', 'd-3']
    )
    assert.equal(saved.items[2].text, '第三条已补充')
    assert.equal(saved.items[2].parkedAt, NOW - 30 * MIN)

    // Press 1st draft body -> 3rd collapses automatically, only 1st is editing.
    await view.press({ testId: 'draft-body-d-1' })
    await view.settled()
    assertClean(view, 'P-15 switch to d-1')
    assert.equal(view.find({ testId: 'edit-textarea-d-3' }), null)
    assert.ok(view.find({ testId: 'edit-textarea-d-1' }))
    assert.equal(view.findAll({ type: 'Textarea' }).length, 2, 'only one edit box open at a time')

    await view.unmount()
  })

  test('P-16: Editing a copied draft clears copiedAt; editing to empty removes item without deleted or notice', async () => {
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([makeDraft('d-1', '原文', NOW - 10 * MIN, NOW - 2 * MIN)])
      }
    })

    const view = await mount(panel, { host, locale: 'zh-CN' })
    assert.ok(view.find({ testId: 'copied-badge-d-1' }))

    // Edit by adding 1 character, then collapse.
    await view.press({ testId: 'draft-body-d-1' })
    await view.type({ testId: 'edit-textarea-d-1' }, '!')
    await view.press({ testId: 'collapse-button-d-1' })
    await view.settled()

    assertClean(view, 'P-16 after edit')
    assert.equal(view.find({ testId: 'copied-badge-d-1' }), null)
    const afterEdit = view.persisted.storage.drafts as {
      items: { text: string; copiedAt?: number }[]
    }
    assert.equal(afterEdit.items[0].text, '原文!')
    assert.equal(afterEdit.items[0].copiedAt, undefined)

    // Edit to empty, then collapse -> removed directly, NOT in deleted, NO delete notice.
    await view.press({ testId: 'draft-body-d-1' })
    await view.type({ testId: 'edit-textarea-d-1' }, '   ', { replace: true })
    await view.press({ testId: 'collapse-button-d-1' })
    await view.settled()

    assertClean(view, 'P-16 after empty collapse')
    const afterEmpty = view.persisted.storage.drafts as {
      items: unknown[]
      deleted: unknown[]
    }
    assert.deepEqual(afterEmpty.items, [])
    assert.deepEqual(afterEmpty.deleted, [])
    assert.equal(view.find({ testId: 'top-notice' }), null)
    assert.ok(view.find({ testId: 'empty-state' }))

    await view.unmount()
  })

  test('P-17: Save failure keeps text, shows danger Callout + Retry save + Unsaved, and recovers on Retry save', async () => {
    let failWrites = true
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {},
      results: {
        'storage.set': (params: { key: string; value: JsonValue }) => {
          if (failWrites) {
            throw hostError('unavailable', 'Disk write error')
          }
          // Fall through to manual storage update by letting mockHost respond?
          // Note: results override intercepts storage.set, so we also verify params!
          savedWrites.push(params)
          return { ok: true }
        }
      }
    })
    const savedWrites: { key: string; value: JsonValue }[] = []

    const view = await mount(panel, { host, locale: 'zh-CN' })
    const msg = getMessages('zh-CN')

    await view.type({ testId: 'composer' }, '不能丢掉的草稿文字')
    await sleep(AUTO_SAVE_DEBOUNCE_MS + 100)
    await view.settled()

    assertClean(view, 'P-17 save failed')
    assert.equal(view.valueOf({ testId: 'composer' }), '不能丢掉的草稿文字')
    assert.equal(view.find({ testId: 'composer-status' })?.text, msg.unsaved)
    const errorCallout = view.find({ testId: 'composer-save-error' })
    assert.ok(errorCallout)
    assert.equal(errorCallout.props.tone, 'danger')
    assert.ok(errorCallout.text.includes(msg.saveFailedText))
    assert.ok(view.find({ testId: 'retry-composer-save' }))

    failWrites = false
    await view.press({ testId: 'retry-composer-save' })
    await view.settled()

    assertClean(view, 'P-17 recovered')
    assert.equal(view.find({ testId: 'composer-save-error' }), null)
    assert.equal(view.find({ testId: 'composer-status' })?.text, msg.saved)
    assert.equal(savedWrites.length, 1)
    assert.equal(savedWrites[0].key, 'compose')
    assert.equal((savedWrites[0].value as { text: string }).text, '不能丢掉的草稿文字')

    await view.unmount()

    // Also verify card edit save failure + Retry save.
    let failEditWrite = true
    const editSavedWrites: { key: string; value: JsonValue }[] = []
    const editHost = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([makeDraft('d-1', '初始内容', NOW - 5 * MIN)])
      },
      results: {
        'storage.set': (params: { key: string; value: JsonValue }) => {
          if (failEditWrite) {
            throw hostError('unavailable', 'Disk write error')
          }
          editSavedWrites.push(params)
          return { ok: true }
        }
      }
    })
    const editView = await mount(panel, { host: editHost, locale: 'zh-CN' })
    await editView.press({ testId: 'draft-body-d-1' })
    await editView.type({ testId: 'edit-textarea-d-1' }, '补充')
    await sleep(AUTO_SAVE_DEBOUNCE_MS + 100)
    await editView.settled()

    assertClean(editView, 'P-17 edit save failed')
    assert.equal(editView.valueOf({ testId: 'edit-textarea-d-1' }), '初始内容补充')
    assert.equal(editView.find({ testId: 'edit-status-d-1' })?.text, msg.unsaved)
    assert.ok(editView.find({ testId: 'edit-save-error-d-1' }))

    failEditWrite = false
    await editView.press({ testId: 'retry-edit-save-d-1' })
    await editView.settled()

    assertClean(editView, 'P-17 edit recovered')
    assert.equal(editView.find({ testId: 'edit-save-error-d-1' }), null)
    assert.equal(editView.find({ testId: 'edit-status-d-1' })?.text, msg.saved)
    assert.equal(editSavedWrites.length, 1)
    assert.equal(editSavedWrites[0].key, 'drafts')
    await editView.unmount()
  })

  test('P-18: Long draft (30 lines, 5,000 chars) + 15 more renders 3-line preview without full text in tree() and enforces maxLength=5000', async () => {
    const lines = Array.from({ length: 30 }, (_, idx) => `L${String(idx + 1).padStart(2, '0')}:${'中'.repeat(170)}`)
    const longText = lines.join('\n').slice(0, MAX_DRAFT_LENGTH)
    assert.equal(longText.length, MAX_DRAFT_LENGTH)

    const items = [
      makeDraft('d-long', longText, NOW - MIN),
      ...Array.from({ length: 15 }, (_, idx) =>
        makeDraft(`d-extra-${idx + 1}`, `第 ${idx + 1} 条普通草稿`, NOW - (idx + 2) * MIN)
      )
    ]

    const host = mockHost({
      capabilities: ['storage:own'],
      storage: { drafts: makeDraftsStorage(items) }
    })

    const view = await mount(panel, { host, locale: 'zh-CN' })
    assertClean(view, 'P-18 preview')

    assert.equal(view.find({ testId: 'parked-count' })?.text, '16')
    assert.ok(view.find({ testId: 'expand-button-d-long' }), 'long draft must show Expand button')

    // Non-editing tree() MUST NOT contain full 5,000-char text or line 30!
    const serializedTree = JSON.stringify(view.tree())
    assert.equal(serializedTree.includes(longText), false, 'tree() must not render full long text')
    assert.equal(serializedTree.includes('L30:'), false, 'tree() must not include line 30 in preview')

    // Press Expand -> edit textarea has maxLength=5000 and blocks the 5,001st char.
    await view.press({ testId: 'expand-button-d-long' })
    await view.settled()
    assertClean(view, 'P-18 expanded')

    const editBox = view.find({ testId: 'edit-textarea-d-long' })
    assert.ok(editBox)
    assert.equal(editBox.props.maxLength, MAX_DRAFT_LENGTH)
    assert.equal(String(view.valueOf({ testId: 'edit-textarea-d-long' })).length, MAX_DRAFT_LENGTH)

    await view.type({ testId: 'edit-textarea-d-long' }, 'X')
    await view.settled()
    const afterExtraChar = String(view.valueOf({ testId: 'edit-textarea-d-long' }))
    assert.equal(afterExtraChar.length, MAX_DRAFT_LENGTH, '5,001st char must not enter')
    assert.equal(afterExtraChar.endsWith('X'), false)

    await view.unmount()
  })

  test('P-19: Theme change, visibility toggle, and rerender do not write storage or trigger copy', async () => {
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {
        compose: { v: 1, text: '未停放文字', updatedAt: NOW - 1000 },
        drafts: makeDraftsStorage([makeDraft('d-1', '已停放文字', NOW - 5 * MIN)])
      },
      requests: { copy: { ok: true } }
    })

    const view = await mount(panel, { host, locale: 'zh-CN', theme: 'light' })
    assertClean(view, 'P-19 mount')

    const callsBefore = host.calls.length
    await view.emit('theme', { colorScheme: 'dark' })
    await view.setVisible(false)
    await view.setVisible(true)
    await view.rerender()
    await view.settled()

    assertClean(view, 'P-19 after events')
    assert.equal(host.calls.length, callsBefore, 'no extra host calls on theme/visibility/rerender')
    assert.deepEqual(nonLocaleSetCalls(host), [])
    const copyRequests = (host.callsOf('plugin.request') as { name: string }[]).filter(
      (req) => req.name === 'copy'
    )
    assert.deepEqual(copyRequests, [])
    const shownRequests = (host.callsOf('plugin.request') as { name: string }[]).filter(
      (req) => req.name === 'shown'
    )
    assert.equal(shownRequests.length, 1, 'shown should only fire once on setup, never on setVisible')

    await view.unmount()
  })

  test('P-20: Two windows sharing one host sync parked drafts and composer via storage.onDidChange', async () => {
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([makeDraft('d-1', '初始草稿', NOW - 10 * MIN)])
      }
    })

    // Part A: Live sync via storage.onDidChange while Window B stays mounted on the shared host.
    let remoteStorage!: OrcaWorkerApi['storage']
    const remotePeer = await mountWorker(
      {
        default: (orca) => {
          remoteStorage = orca.storage
        }
      },
      { host, commands: [] }
    )

    const winB = await mount(panel, { host, locale: 'zh-CN' })
    assertClean(winB, 'P-20 winB init')
    assert.equal(winB.find({ testId: 'parked-count' })?.text, '1')
    assert.equal(winB.valueOf({ testId: 'composer' }), '')

    // Another window writes compose -> Window B refreshes composer live via storage.onDidChange.
    await remoteStorage.set('compose', {
      v: 1,
      text: '来自窗口 A 的新想法',
      updatedAt: NOW - 1000
    })
    await winB.settled()
    assertClean(winB, 'P-20 winB compose synced')
    assert.equal(winB.valueOf({ testId: 'composer' }), '来自窗口 A 的新想法')

    // Another window parks that draft -> Window B refreshes both parked drafts and cleared compose live.
    await remoteStorage.set(
      'drafts',
      makeDraftsStorage([
        makeDraft('d-from-a', '来自窗口 A 的新想法', NOW),
        makeDraft('d-1', '初始草稿', NOW - 10 * MIN)
      ])
    )
    await remoteStorage.set('compose', { v: 1, text: '', updatedAt: NOW })
    await winB.settled()

    assertClean(winB, 'P-20 winB drafts synced')
    assert.equal(winB.find({ testId: 'parked-count' })?.text, '2')
    assert.equal(winB.valueOf({ testId: 'composer' }), '')
    assert.ok(winB.find({ text: '来自窗口 A 的新想法' }))

    await winB.unmount()
    await remotePeer.deactivate()

    // Part B: Two sequential mounts on the same host (Window A parks, Window B loads shared storage).
    const winA = await mount(panel, { host, locale: 'zh-CN' })
    await winA.type({ testId: 'composer' }, '第二条跨窗口草稿')
    await winA.press({ testId: 'park-button' })
    await winA.settled()
    assertClean(winA, 'P-20 winA park')
    await winA.unmount()

    const winB2 = await mount(panel, { host, locale: 'zh-CN' })
    assertClean(winB2, 'P-20 winB2 mount')
    assert.equal(winB2.find({ testId: 'parked-count' })?.text, '3')
    assert.equal(winB2.valueOf({ testId: 'composer' }), '')
    assert.ok(winB2.find({ text: '第二条跨窗口草稿' }))
    await winB2.unmount()
  })

  test('P-21: Locales zh-CN and en render complete translated UI and summary() without missing keys', async () => {
    const storageSeed: Record<string, JsonValue> = {
      compose: { v: 1, text: 'hello', updatedAt: NOW - 1000 },
      drafts: makeDraftsStorage(
        [makeDraft('d-1', 'Sample draft', NOW - 5 * MIN, NOW - MIN)],
        [{ id: 'del-1', text: 'Old draft', parkedAt: NOW - 30 * MIN, deletedAt: NOW - 2 * MIN }]
      )
    }

    // zh-CN
    const zhHost = mockHost({
      capabilities: ['storage:own'],
      storage: storageSeed,
      requests: { copy: { ok: false } }
    })
    const zhView = await mount(panel, { host: zhHost, locale: 'zh-CN' })
    const zhMsg = getMessages('zh-CN')
    assertClean(zhView, 'P-21 zh-CN')
    assert.equal(zhView.find({ testId: 'park-button' })?.text, zhMsg.parkButton)
    assert.equal(zhView.find({ testId: 'clear-copied-button' })?.text, zhMsg.clearCopied(1))
    await zhView.press({ testId: 'copy-button-d-1' })
    await zhView.settled()
    const zhSummary = zhView.summary().join('\n')
    assert.ok(zhSummary.includes('没能自动复制'), `zh summary should be Chinese: ${zhSummary}`)
    await zhView.unmount()

    // en
    const enHost = mockHost({
      capabilities: ['storage:own'],
      storage: storageSeed,
      requests: { copy: { ok: false } }
    })
    const enView = await mount(panel, { host: enHost, locale: 'en' })
    const enMsg = getMessages('en')
    assertClean(enView, 'P-21 en')
    assert.equal(enView.find({ testId: 'park-button' })?.text, enMsg.parkButton)
    assert.equal(enView.find({ testId: 'clear-copied-button' })?.text, enMsg.clearCopied(1))
    await enView.press({ testId: 'copy-button-d-1' })
    await enView.settled()
    const enSummary = enView.summary().join('\n')
    assert.ok(enSummary.includes('Could not copy automatically'), `en summary should be English: ${enSummary}`)
    await enView.unmount()

    // Also check load error summary in both locales.
    for (const locale of ['zh-CN', 'en'] as const) {
      const errHost = mockHost({
        capabilities: ['storage:own'],
        results: {
          'storage.get': () => {
            throw hostError('unavailable', 'err')
          }
        }
      })
      const errView = await mount(panel, { host: errHost, locale })
      assertClean(errView, `P-21 error ${locale}`)
      const summaryText = errView.summary().join('\n')
      if (locale === 'zh-CN') {
        assert.ok(summaryText.includes('读不到草稿'))
      } else {
        assert.ok(summaryText.includes('Could not read drafts'))
      }
      await errView.unmount()
    }
  })

  test('P-22: Dark theme mounts normal state with zero errors, warnings, or refusals', async () => {
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {
        compose: { v: 1, text: '深色主题测试', updatedAt: NOW - 1000 },
        drafts: makeDraftsStorage([
          makeDraft('d-1', '第一条深色模式草稿', NOW - 5 * MIN, NOW - MIN),
          makeDraft('d-2', '第二条深色模式草稿', NOW - 15 * MIN)
        ])
      }
    })

    const view = await mount(panel, { host, locale: 'zh-CN', theme: 'dark' })
    assertClean(view, 'P-22 dark theme')
    assert.equal(view.find({ testId: 'parked-count' })?.text, '2')

    await view.unmount()
  })

  test('R1-01: Editing another draft after delete immediately clears undo snapshot and notice so edit cannot be reverted', async () => {
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([
          makeDraft('d-a', '草稿 A', NOW - 10 * MIN),
          makeDraft('d-b', '草稿 B 原文', NOW - 20 * MIN)
        ])
      }
    })

    const view = await mount(panel, { host, locale: 'zh-CN' })
    assertClean(view, 'R1-01 mount')

    // Delete A -> delete notice & Undo button appear.
    await view.press({ testId: 'delete-button-d-a' })
    await view.settled()
    assert.ok(view.find({ testId: 'top-notice' }), 'delete notice should appear')
    assert.ok(view.find({ testId: 'undo-button' }), 'undo button should appear after delete')

    // Open B for editing -> Undo button & delete notice MUST disappear immediately.
    await view.press({ testId: 'draft-body-d-b' })
    await view.settled()
    assertClean(view, 'R1-01 startEdit B')
    assert.equal(view.find({ testId: 'undo-button' }), null, 'undo button must clear on startEdit')
    assert.equal(view.find({ testId: 'top-notice' }), null, 'delete notice must clear on startEdit')

    // Edit B and save (via collapse).
    await view.type({ testId: 'edit-textarea-d-b' }, '·已修改')
    await view.press({ testId: 'collapse-button-d-b' })
    await view.settled()

    assertClean(view, 'R1-01 after edit B')
    assert.equal(view.find({ testId: 'undo-button' }), null)
    assert.equal(view.find({ testId: 'top-notice' }), null)

    const saved = view.persisted.storage.drafts as {
      items: { id: string; text: string }[]
      deleted: { id: string }[]
    }
    assert.deepEqual(
      saved.items.map((i) => ({ id: i.id, text: i.text })),
      [{ id: 'd-b', text: '草稿 B 原文·已修改' }]
    )
    assert.deepEqual(
      saved.deleted.map((d) => d.id),
      ['d-a']
    )

    await view.unmount()

    // Also verify Clear Copied -> open/edit remaining draft clears undo & notice immediately.
    const hostClear = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([
          makeDraft('d-c1', '已复制项', NOW - 10 * MIN, NOW - 2 * MIN),
          makeDraft('d-c2', '未复制项', NOW - 20 * MIN)
        ])
      }
    })
    const viewClear = await mount(panel, { host: hostClear, locale: 'zh-CN' })
    await viewClear.press({ testId: 'clear-copied-button' })
    await viewClear.settled()
    assert.ok(viewClear.find({ testId: 'undo-button' }))

    await viewClear.press({ testId: 'draft-body-d-c2' })
    await viewClear.settled()
    assertClean(viewClear, 'R1-01 clear then startEdit')
    assert.equal(viewClear.find({ testId: 'undo-button' }), null)
    assert.equal(viewClear.find({ testId: 'top-notice' }), null)
    await viewClear.unmount()
  })

  test('R1-02: Unmounting before composer autosave debounce fires flushes pending composer text once', async () => {
    const host = mockHost({ capabilities: ['storage:own'], storage: {} })
    const view = await mount(panel, { host, locale: 'zh-CN' })

    await view.type({ testId: 'composer' }, '未满一秒就卸载的顶部草稿')
    assert.equal(nonLocaleSetCalls(host).length, 0, 'debounce timer should not have fired yet')

    // Unmount BEFORE AUTO_SAVE_DEBOUNCE_MS elapses.
    await view.unmount()

    const composeWrites = host
      .callsOf('storage.set')
      .filter((p) => (p as { key: string }).key === 'compose')
    assert.equal(composeWrites.length, 1, 'dispose must flush pending composer save exactly once')

    // Remount on the same host and verify text is persisted and shown.
    const remounted = await mount(panel, { host, locale: 'zh-CN' })
    assertClean(remounted, 'R1-02 remount')
    assert.equal(remounted.valueOf({ testId: 'composer' }), '未满一秒就卸载的顶部草稿')
    assert.equal(remounted.find({ testId: 'park-button' })?.disabled, false)

    // Waiting past the original debounce window must NOT trigger any duplicate write.
    await sleep(AUTO_SAVE_DEBOUNCE_MS + 100)
    await remounted.settled()
    const composeWritesAfter = host
      .callsOf('storage.set')
      .filter((p) => (p as { key: string }).key === 'compose')
    assert.equal(composeWritesAfter.length, 1, 'cancelled timer must not cause duplicate write')

    await remounted.unmount()
  })

  test('R1-03: Unmounting before inline draft edit debounce fires flushes pending draft edit once', async () => {
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([makeDraft('d-1', '旧草稿内容', NOW - 5 * MIN)])
      }
    })
    const view = await mount(panel, { host, locale: 'zh-CN' })

    await view.press({ testId: 'draft-body-d-1' })
    await view.type({ testId: 'edit-textarea-d-1' }, '·卸载前新字')
    assert.equal(nonLocaleSetCalls(host).length, 0, 'edit debounce timer should not have fired yet')

    // Unmount BEFORE AUTO_SAVE_DEBOUNCE_MS elapses.
    await view.unmount()

    const draftWrites = host
      .callsOf('storage.set')
      .filter((p) => (p as { key: string }).key === 'drafts')
    assert.equal(draftWrites.length, 1, 'dispose must flush pending draft edit exactly once')

    // Remount on the same host and verify the edited text was persisted.
    const remounted = await mount(panel, { host, locale: 'zh-CN' })
    assertClean(remounted, 'R1-03 remount')
    assert.ok(remounted.find({ text: '旧草稿内容·卸载前新字' }))

    await remounted.unmount()

    // Also verify a rejecting storage.set on unmount causes no unhandled rejection or panel error.
    const failHost = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([makeDraft('d-1', '原文', NOW - 5 * MIN)])
      },
      results: {
        'storage.set': () => {
          throw hostError('unavailable', 'Disk write error on close')
        }
      }
    })
    const failView = await mount(panel, { host: failHost, locale: 'zh-CN' })
    await failView.type({ testId: 'composer' }, '关闭时写入失败')
    await failView.unmount()
    assertClean(failView, 'R1-03 reject on unmount')
  })

  test('R1-04: Copy succeeds while marking copied fails to write shows danger notice naming action without composer Unsaved error', async () => {
    for (const locale of ['zh-CN', 'en'] as const) {
      const msg = getMessages(locale)
      const host = mockHost({
        capabilities: ['storage:own'],
        storage: {
          drafts: makeDraftsStorage([makeDraft('d-1', '需要复制的草稿', NOW - 5 * MIN)])
        },
        requests: { copy: { ok: true } },
        results: {
          'storage.set': (params: { key: string }) => {
            if (params.key === 'drafts') {
              throw hostError('unavailable', 'Drafts write failed')
            }
            return { ok: true }
          }
        }
      })

      const view = await mount(panel, { host, locale })
      await view.press({ testId: 'copy-button-d-1' })
      await view.settled()

      assertClean(view, `R1-04 ${locale}`)
      const notice = view.find({ testId: 'top-notice' })
      assert.ok(notice, 'danger notice should appear in notice area')
      assert.equal(notice.props.tone, 'danger')
      assert.ok(
        notice.text.includes(msg.actionLabels.copyMark),
        `notice should name copy-mark action (${locale}): ${notice.text}`
      )
      assert.equal(notice.text, msg.actionSaveFailed(msg.actionLabels.copyMark))

      // Top composer must NOT show Unsaved or save-failed Callout!
      assert.equal(view.find({ testId: 'composer-save-error' }), null)
      assert.notEqual(view.find({ testId: 'composer-status' })?.text, msg.unsaved)

      // No phantom Copied badge when write rejected.
      assert.equal(view.find({ testId: 'copied-badge-d-1' }), null)

      await view.unmount()
    }

    // Manual copy done ("I copied it") failing to write drafts also shows danger notice without composer error.
    const zhMsg = getMessages('zh-CN')
    const manualHost = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([makeDraft('d-1', '手动复制的草稿', NOW - 5 * MIN)])
      },
      requests: { copy: { ok: false } },
      results: {
        'storage.set': () => {
          throw hostError('unavailable', 'Manual copy mark write failed')
        }
      }
    })
    const manualView = await mount(panel, { host: manualHost, locale: 'zh-CN' })
    await manualView.press({ testId: 'copy-button-d-1' })
    await manualView.settled()
    await manualView.press({ testId: 'manual-copy-done-d-1' })
    await manualView.settled()

    assertClean(manualView, 'R1-04 manual copy fail')
    const manualNotice = manualView.find({ testId: 'top-notice' })
    assert.ok(manualNotice)
    assert.equal(manualNotice.props.tone, 'danger')
    assert.equal(manualNotice.text, zhMsg.actionSaveFailed(zhMsg.actionLabels.copyMark))
    assert.equal(manualView.find({ testId: 'composer-save-error' }), null)
    assert.equal(manualView.find({ testId: 'copied-badge-d-1' }), null)
    await manualView.unmount()
  })

  test('R1-05: Delete, Clear copied, Undo, and Restore write failures show danger notice naming action and preserve local state without composer error', async () => {
    const msg = getMessages('zh-CN')

    // 1. Delete fails to write
    const delHost = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([makeDraft('d-1', '保留不丢', NOW - 5 * MIN)])
      },
      results: {
        'storage.set': () => {
          throw hostError('unavailable', 'Disk error')
        }
      }
    })
    const delView = await mount(panel, { host: delHost, locale: 'zh-CN' })
    await delView.press({ testId: 'delete-button-d-1' })
    await delView.settled()
    assertClean(delView, 'R1-05 delete fail')
    const delNotice = delView.find({ testId: 'top-notice' })
    assert.ok(delNotice)
    assert.equal(delNotice.props.tone, 'danger')
    assert.equal(delNotice.text, msg.actionSaveFailed(msg.actionLabels.delete))
    assert.equal(delView.find({ testId: 'composer-save-error' }), null)
    assert.notEqual(delView.find({ testId: 'composer-status' })?.text, msg.unsaved)
    assert.equal(delView.find({ testId: 'parked-count' })?.text, '1', 'item must remain on write failure')
    await delView.unmount()

    // 2. Clear copied fails to write
    const clearHost = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([makeDraft('d-1', '已复制项', NOW - 5 * MIN, NOW - MIN)])
      },
      results: {
        'storage.set': () => {
          throw hostError('unavailable', 'Disk error')
        }
      }
    })
    const clearView = await mount(panel, { host: clearHost, locale: 'zh-CN' })
    await clearView.press({ testId: 'clear-copied-button' })
    await clearView.settled()
    assertClean(clearView, 'R1-05 clear fail')
    const clearNotice = clearView.find({ testId: 'top-notice' })
    assert.ok(clearNotice)
    assert.equal(clearNotice.props.tone, 'danger')
    assert.equal(clearNotice.text, msg.actionSaveFailed(msg.actionLabels.clearCopied))
    assert.equal(clearView.find({ testId: 'composer-save-error' }), null)
    assert.equal(clearView.find({ testId: 'parked-count' })?.text, '1')
    await clearView.unmount()

    // 3. Undo fails to write (delete succeeds first, then undo write rejects)
    let failUndoWrite = false
    const undoHost = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([makeDraft('d-1', '先删后撤', NOW - 5 * MIN)])
      },
      results: {
        'storage.set': () => {
          if (failUndoWrite) {
            throw hostError('unavailable', 'Undo write error')
          }
          return { ok: true }
        }
      }
    })
    const undoView = await mount(panel, { host: undoHost, locale: 'zh-CN' })
    await undoView.press({ testId: 'delete-button-d-1' })
    await undoView.settled()
    assert.ok(undoView.find({ testId: 'undo-button' }))

    failUndoWrite = true
    await undoView.press({ testId: 'undo-button' })
    await undoView.settled()
    assertClean(undoView, 'R1-05 undo fail')
    const undoNotice = undoView.find({ testId: 'top-notice' })
    assert.ok(undoNotice)
    assert.equal(undoNotice.props.tone, 'danger')
    assert.equal(undoNotice.text, msg.actionSaveFailed(msg.actionLabels.undo))
    assert.equal(undoView.find({ testId: 'composer-save-error' }), null)
    assert.equal(undoView.find({ testId: 'parked-count' })?.text, '0')
    await undoView.unmount()

    // 4. Restore fails to write
    const restoreHost = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage(
          [],
          [{ id: 'del-1', text: '待恢复项', parkedAt: NOW - 20 * MIN, deletedAt: NOW - 2 * MIN }]
        )
      },
      results: {
        'storage.set': () => {
          throw hostError('unavailable', 'Restore write error')
        }
      }
    })
    const restoreView = await mount(panel, { host: restoreHost, locale: 'zh-CN' })
    await restoreView.toggle({ testId: 'recently-deleted' })
    await restoreView.settled()
    await restoreView.press({ testId: 'restore-button-del-1' })
    await restoreView.settled()
    assertClean(restoreView, 'R1-05 restore fail')
    const restoreNotice = restoreView.find({ testId: 'top-notice' })
    assert.ok(restoreNotice)
    assert.equal(restoreNotice.props.tone, 'danger')
    assert.equal(restoreNotice.text, msg.actionSaveFailed(msg.actionLabels.restore))
    assert.equal(restoreView.find({ testId: 'composer-save-error' }), null)
    assert.equal(restoreView.find({ testId: 'parked-count' })?.text, '0')
    assert.ok(restoreView.find({ testId: 'deleted-item-del-1' }), 'deleted item must stay on write failure')
    await restoreView.unmount()
  })

  test('R1-06: Park succeeds on drafts write but fails clearing compose shows clear danger notice and recovers on Retry save', async () => {
    const msg = getMessages('zh-CN')
    let failComposeClear = true
    const writes: { key: string; value: JsonValue }[] = []

    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {
        compose: { v: 1, text: '要停放的草稿', updatedAt: NOW - 1000 },
        drafts: makeDraftsStorage([])
      },
      results: {
        'storage.set': (params: { key: string; value: JsonValue }) => {
          if (params.key === 'compose' && failComposeClear) {
            throw hostError('unavailable', 'Compose clear failed')
          }
          writes.push(params)
          return { ok: true }
        }
      }
    })

    const view = await mount(panel, { host, locale: 'zh-CN' })
    await view.press({ testId: 'park-button' })
    await view.settled()

    assertClean(view, 'R1-06 park partial failure')
    // Draft IS parked in the list, composer is emptied so user cannot duplicate-park.
    assert.equal(view.find({ testId: 'parked-count' })?.text, '1')
    assert.ok(view.find({ text: '要停放的草稿' }))
    assert.equal(view.valueOf({ testId: 'composer' }), '')
    assert.equal(view.find({ testId: 'park-button' })?.disabled, true)

    // Danger notice clarifies the draft is already parked and only clearing composer failed.
    const notice = view.find({ testId: 'top-notice' })
    assert.ok(notice)
    assert.equal(notice.props.tone, 'danger')
    assert.equal(notice.text, msg.parkClearComposeFailedNotice)

    // Composer Retry save is available to complete clearing compose.
    assert.ok(view.find({ testId: 'composer-save-error' }))
    assert.ok(view.find({ testId: 'retry-composer-save' }))

    failComposeClear = false
    await view.press({ testId: 'retry-composer-save' })
    await view.settled()

    assertClean(view, 'R1-06 retry recovered')
    assert.equal(view.find({ testId: 'composer-save-error' }), null)
    assert.equal(view.find({ testId: 'top-notice' }), null)
    const composeWrite = writes.find((w) => w.key === 'compose')
    assert.ok(composeWrite)
    assert.equal((composeWrite.value as { text: string }).text, '')

    await view.unmount()

    // Also verify when Park's first write (drafts) fails: danger notice names Park, composer text stays, no composer-save-error.
    const firstFailHost = mockHost({
      capabilities: ['storage:own'],
      storage: {
        compose: { v: 1, text: '首次写入失败的草稿', updatedAt: NOW - 1000 },
        drafts: makeDraftsStorage([])
      },
      results: {
        'storage.set': () => {
          throw hostError('unavailable', 'Drafts write failed')
        }
      }
    })
    const firstFailView = await mount(panel, { host: firstFailHost, locale: 'zh-CN' })
    await firstFailView.press({ testId: 'park-button' })
    await firstFailView.settled()
    assertClean(firstFailView, 'R1-06 park first write fail')
    const firstFailNotice = firstFailView.find({ testId: 'top-notice' })
    assert.ok(firstFailNotice)
    assert.equal(firstFailNotice.props.tone, 'danger')
    assert.equal(firstFailNotice.text, msg.actionSaveFailed(msg.actionLabels.park))
    assert.equal(firstFailView.valueOf({ testId: 'composer' }), '首次写入失败的草稿')
    assert.equal(firstFailView.find({ testId: 'composer-save-error' }), null)
    assert.equal(firstFailView.find({ testId: 'parked-count' })?.text, '0')
    await firstFailView.unmount()
  })
})

describe('On Deck v0.2 panel (P2-01 ~ P2-05 & inbox merge)', () => {
  test('P2-01: worker-parked inbox draft merges on mount and live, and supports copy, edit, delete, undo, and restore', async () => {
    const copyCalls: { text: string }[] = []
    const workerParkKey = `inbox.${NOW}-w-park-1`
    const liveParkKey = `inbox.${NOW + 1000}-w-park-2`

    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([makeDraft('d-existing', '原有草稿', NOW - 10 * MIN)]),
        [workerParkKey]: {
          v: 1,
          op: 'park',
          id: 'w-park-1',
          text: '来自状态栏停放的第一条草稿\n含中文和 emoji 😀',
          at: NOW
        }
      },
      requests: {
        shown: { ok: true },
        copy: (input) => {
          copyCalls.push(input)
          return { ok: true }
        }
      }
    })

    let peerStorage!: OrcaWorkerApi['storage']
    const peer = await mountWorker(
      {
        default: (orca) => {
          peerStorage = orca.storage
        }
      },
      { host, commands: [] }
    )

    const view = await mount(panel, { host, locale: 'zh-CN' })
    assertClean(view, 'P2-01 mount merge')

    // Pre-existing worker inbox key is merged into drafts and deleted.
    assert.equal(view.find({ testId: 'parked-count' })?.text, '2')
    assert.equal(view.persisted.storage[workerParkKey], undefined, 'merged inbox key must be deleted')
    const afterMount = view.persisted.storage.drafts as {
      items: { id: string; text: string; parkedAt: number; copiedAt?: number }[]
    }
    assert.deepEqual(
      afterMount.items.map((i) => i.id),
      ['w-park-1', 'd-existing']
    )

    // Live worker inbox park arrives via storage.onDidChange while panel is mounted.
    await peerStorage.set(liveParkKey, {
      v: 1,
      op: 'park',
      id: 'w-park-2',
      text: '第二条实时状态栏草稿',
      at: NOW + 1000
    })
    await view.settled()
    assertClean(view, 'P2-01 live merge')
    assert.equal(view.find({ testId: 'parked-count' })?.text, '3')
    assert.equal(view.persisted.storage[liveParkKey], undefined, 'live inbox key must be deleted')

    // Copy worker-parked draft (P-09 assertions).
    await view.press({ testId: 'copy-button-w-park-1' })
    await view.settled()
    assertClean(view, 'P2-01 copy')
    assert.equal(copyCalls.length, 1)
    assert.equal(copyCalls[0].text, '来自状态栏停放的第一条草稿\n含中文和 emoji 😀')
    assert.equal(view.find({ testId: 'copied-badge-w-park-1' })?.text, '已复制 · 刚刚')

    // Edit worker-parked draft (P-15 / P-16 assertions: order kept, copiedAt cleared).
    await view.press({ testId: 'draft-body-w-park-1' })
    await view.type({ testId: 'edit-textarea-w-park-1' }, '·已编辑')
    await view.press({ testId: 'collapse-button-w-park-1' })
    await view.settled()
    assertClean(view, 'P2-01 edit')
    assert.equal(view.find({ testId: 'copied-badge-w-park-1' }), null)
    const afterEdit = view.persisted.storage.drafts as {
      items: { id: string; text: string; parkedAt: number }[]
    }
    assert.deepEqual(
      afterEdit.items.map((i) => i.id),
      ['w-park-2', 'w-park-1', 'd-existing']
    )
    assert.equal(afterEdit.items[1].text, '来自状态栏停放的第一条草稿\n含中文和 emoji 😀·已编辑')
    assert.equal(afterEdit.items[1].parkedAt, NOW)

    // Delete & Undo worker-parked draft (P-11 assertions).
    await view.press({ testId: 'delete-button-w-park-1' })
    await view.settled()
    assertClean(view, 'P2-01 delete')
    assert.equal(view.find({ testId: 'parked-count' })?.text, '2')
    assert.ok(view.find({ testId: 'undo-button' }))

    await view.press({ testId: 'undo-button' })
    await view.settled()
    assertClean(view, 'P2-01 undo')
    const afterUndo = view.persisted.storage.drafts as { items: { id: string }[] }
    assert.deepEqual(
      afterUndo.items.map((i) => i.id),
      ['w-park-2', 'w-park-1', 'd-existing']
    )

    // Delete & Restore from Recently Deleted (P-14 assertions).
    await view.press({ testId: 'delete-button-w-park-1' })
    await view.settled()
    await view.toggle({ testId: 'recently-deleted' })
    await view.settled()
    await view.press({ testId: 'restore-button-w-park-1' })
    await view.settled()
    assertClean(view, 'P2-01 restore')
    const afterRestore = view.persisted.storage.drafts as {
      items: { id: string; copiedAt?: number }[]
      deleted: { id: string }[]
    }
    assert.equal(afterRestore.items[0].id, 'w-park-1')
    assert.equal(afterRestore.items[0].copiedAt, undefined)
    assert.deepEqual(afterRestore.deleted, [])

    await view.unmount()
    await peer.deactivate()
  })

  test('P2-02: worker-marked copied op displays Copied badge, counts in Clear copied, and skips edited/deleted drafts', async () => {
    const copiedKey1 = `inbox.${NOW}-c-1`
    const copiedKeyLive = `inbox.${NOW + 500}-c-2`
    const copiedDeletedKey = `inbox.${NOW + 600}-c-missing`

    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([
          makeDraft('d-1', '第一条待复制草稿', NOW - 5 * MIN),
          makeDraft('d-2', '第二条待复制草稿', NOW - 10 * MIN),
          makeDraft('d-3', '第三条未复制草稿', NOW - 15 * MIN)
        ]),
        [copiedKey1]: {
          v: 1,
          op: 'copied',
          id: 'd-1',
          text: '第一条待复制草稿',
          at: NOW - 2 * MIN
        }
      },
      requests: { shown: { ok: true } }
    })

    let peerStorage!: OrcaWorkerApi['storage']
    const peer = await mountWorker(
      {
        default: (orca) => {
          peerStorage = orca.storage
        }
      },
      { host, commands: [] }
    )

    const view = await mount(panel, { host, locale: 'zh-CN' })
    assertClean(view, 'P2-02 mount')

    // d-1 has Copied badge from inbox op and Clear copied shows (1).
    const badge1 = view.find({ testId: 'copied-badge-d-1' })
    assert.ok(badge1)
    assert.ok(badge1.text.startsWith('已复制 · '))
    assert.equal(view.find({ testId: 'clear-copied-button' })?.text, '清除已复制（1）')
    assert.equal(view.persisted.storage[copiedKey1], undefined)

    // Live copied op marks d-2 as copied -> Clear copied becomes (2).
    await peerStorage.set(copiedKeyLive, {
      v: 1,
      op: 'copied',
      id: 'd-2',
      text: '第二条待复制草稿',
      at: NOW
    })
    await view.settled()
    assertClean(view, 'P2-02 live copied')
    assert.ok(view.find({ testId: 'copied-badge-d-2' }))
    assert.equal(view.find({ testId: 'clear-copied-button' })?.text, '清除已复制（2）')
    assert.equal(view.persisted.storage[copiedKeyLive], undefined)

    // Stale copied op for a non-existent/deleted item is a safe no-op and deletes inbox key.
    const draftsWritesBefore = nonLocaleSetCalls(host).filter((c) => c.key === 'drafts').length
    await peerStorage.set(copiedDeletedKey, {
      v: 1,
      op: 'copied',
      id: 'd-nonexistent',
      text: '不存在的草稿',
      at: NOW + 600
    })
    await view.settled()
    assertClean(view, 'P2-02 noop copied')
    assert.equal(view.persisted.storage[copiedDeletedKey], undefined)
    assert.equal(
      nonLocaleSetCalls(host).filter((c) => c.key === 'drafts').length,
      draftsWritesBefore,
      'no-op inbox entry must not cause redundant drafts write'
    )

    // Clear copied clears both worker-marked drafts cleanly.
    await view.press({ testId: 'clear-copied-button' })
    await view.settled()
    assertClean(view, 'P2-02 clear copied')
    assert.equal(view.find({ testId: 'parked-count' })?.text, '1')
    assert.equal(view.find({ testId: 'clear-copied-button' }), null)
    const afterClear = view.persisted.storage.drafts as {
      items: { id: string }[]
      deleted: { id: string }[]
    }
    assert.deepEqual(
      afterClear.items.map((i) => i.id),
      ['d-3']
    )
    assert.deepEqual(
      afterClear.deleted.map((d) => d.id),
      ['d-1', 'd-2']
    )

    await view.unmount()
    await peer.deactivate()
  })

  test('P2-03: setup sends shown once, responds to ping with current visibility, ignores setVisible changes and shown failures', async () => {
    const shownCalls: { visible: boolean }[] = []
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([makeDraft('d-1', '测试草稿', NOW - 5 * MIN)])
      },
      requests: {
        shown: (input) => {
          shownCalls.push(input)
          return { ok: true }
        }
      }
    })

    // Part A: visible=true on mount, ping responds, setVisible does NOT send shown.
    const view = await mount(panel, { host, locale: 'zh-CN', visible: true })
    assertClean(view, 'P2-03 mount visible=true')
    assert.deepEqual(shownCalls, [{ visible: true }])

    // Visibility changes alone must NOT trigger shown (31 §17 & P2-03).
    await view.setVisible(false)
    await view.setVisible(true)
    await view.setVisible(false)
    await view.settled()
    assert.deepEqual(shownCalls, [{ visible: true }], 'setVisible must NOT send shown')

    // Worker ping triggers shown with current ctx.visible (false).
    await view.post('ping', {})
    await view.settled()
    assertClean(view, 'P2-03 ping while hidden')
    assert.deepEqual(shownCalls, [{ visible: true }, { visible: false }])

    // Switch back to visible=true (still no shown), then ping again -> visible=true.
    await view.setVisible(true)
    await view.settled()
    assert.equal(shownCalls.length, 2)
    await view.post('ping', {})
    await view.settled()
    assertClean(view, 'P2-03 ping while visible')
    assert.deepEqual(shownCalls, [{ visible: true }, { visible: false }, { visible: true }])
    await view.unmount()

    // Part B: mounted with visible=false sends { visible: false } on setup.
    const hiddenCalls: { visible: boolean }[] = []
    const hiddenHost = mockHost({
      capabilities: ['storage:own'],
      storage: {},
      requests: {
        shown: (input) => {
          hiddenCalls.push(input)
          return { ok: true }
        }
      }
    })
    const hiddenView = await mount(panel, { host: hiddenHost, locale: 'zh-CN', visible: false })
    assertClean(hiddenView, 'P2-03 mount visible=false')
    assert.deepEqual(hiddenCalls, [{ visible: false }])
    await hiddenView.unmount()

    // Part C: shown request failure is silently ignored and panel stays clean.
    const failHost = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([makeDraft('d-1', '即使 shown 失败也正常渲染', NOW - MIN)])
      },
      requests: {
        shown: () => {
          throw hostError('timeout', 'Worker unavailable')
        }
      }
    })
    const failView = await mount(panel, { host: failHost, locale: 'zh-CN', visible: true })
    await failView.post('ping', {})
    await failView.settled()
    assertClean(failView, 'P2-03 shown rejected')
    assert.equal(failView.find({ testId: 'parked-count' })?.text, '1')
    assert.equal(failView.find({ testId: 'load-error' }), null)
    assert.equal(failView.find({ testId: 'top-notice' }), null)
    await failView.unmount()
  })

  test('P2-04: worker-parked refresh scenario merges cleanly on mount and panel enforces UTF-16 clamping', async () => {
    // Verify the exact p2_worker_parked_refresh scenario setup renders merged worker draft cleanly.
    const refreshHost = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([makeDraft('d-1', '原有停放草稿', NOW - 14 * MIN)]),
        [`inbox.${NOW}-w-park-1`]: {
          v: 1,
          op: 'park',
          id: 'w-park-1',
          text: '从状态栏停放的剪贴板草稿，打开面板后已自动合并到列表顶部。',
          at: NOW
        }
      },
      requests: { shown: { ok: true } }
    })
    const refreshView = await mount(panel, { host: refreshHost, locale: 'zh-CN' })
    assertClean(refreshView, 'P2-04 worker parked refresh')
    assert.equal(refreshView.find({ testId: 'parked-count' })?.text, '2')
    assert.ok(refreshView.find({ text: /从状态栏停放的剪贴板草稿/ }))
    assert.equal(refreshView.persisted.storage[`inbox.${NOW}-w-park-1`], undefined)
    await refreshView.unmount()

    // UTF-16 clamping in panel composer: 2,500 😀 = 5,000 UTF-16 units; 2,501st 😀 must not split surrogate pair.
    const emoji2500 = '😀'.repeat(2500)
    assert.equal(emoji2500.length, MAX_DRAFT_LENGTH)
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {
        // Legacy v0.1.0 item with 2,600 😀 (5,200 UTF-16 units) must load without read truncation (31 §15).
        drafts: makeDraftsStorage([makeDraft('d-legacy', '😀'.repeat(2600), NOW - 5 * MIN)])
      },
      requests: { shown: { ok: true } }
    })

    const view = await mount(panel, { host, locale: 'zh-CN' })
    assertClean(view, 'P2-04 UTF-16')

    // Composer accepts 2,500 😀 and clamps 2,501st cleanly without dangling surrogate.
    await view.type({ testId: 'composer' }, `${emoji2500}😀`)
    const composerVal = String(view.valueOf({ testId: 'composer' }))
    assert.equal(composerVal.length, MAX_DRAFT_LENGTH)
    assert.equal(composerVal, emoji2500)

    // Legacy v0.1.0 draft stays untruncated on load, and clamps cleanly when edited.
    const storedBeforeEdit = view.persisted.storage.drafts as { items: { text: string }[] }
    assert.equal(storedBeforeEdit.items[0].text.length, 5200)
    await view.press({ testId: 'draft-body-d-legacy' })
    await view.type({ testId: 'edit-textarea-d-legacy' }, 'x')
    const editedVal = String(view.valueOf({ testId: 'edit-textarea-d-legacy' }))
    assert.equal(editedVal.length, MAX_DRAFT_LENGTH)
    assert.equal(editedVal, emoji2500)

    await view.unmount()
  })

  test('P2-05: uiLocale writes on first mount, skips when unchanged, updates on locale change, repairs corrupt value, and ignores write failures', async () => {
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {},
      requests: { shown: { ok: true } }
    })

    // 1. First mount with env.locale = 'en' and no stored uiLocale -> writes once.
    const view1 = await mount(panel, { host, locale: 'en' })
    assertClean(view1, 'P2-05 mount 1')
    assert.deepEqual(view1.persisted.storage.uiLocale, { v: 1, locale: 'en' })
    const localeWrites1 = (host.callsOf('storage.set') as { key: string }[]).filter(
      (c) => c.key === 'uiLocale'
    )
    assert.equal(localeWrites1.length, 1)
    await view1.unmount()

    // 2. Remount with SAME locale 'en' -> MUST NOT write uiLocale again!
    const view2 = await mount(panel, { host, locale: 'en' })
    assertClean(view2, 'P2-05 mount 2 same locale')
    const localeWrites2 = (host.callsOf('storage.set') as { key: string }[]).filter(
      (c) => c.key === 'uiLocale'
    )
    assert.equal(localeWrites2.length, 1, 'must not write uiLocale when unchanged')
    await view2.unmount()

    // 3. Remount with CHANGED locale 'zh-CN' -> writes once more!
    const view3 = await mount(panel, { host, locale: 'zh-CN' })
    assertClean(view3, 'P2-05 mount 3 changed locale')
    assert.deepEqual(view3.persisted.storage.uiLocale, { v: 1, locale: 'zh-CN' })
    const localeWrites3 = (host.callsOf('storage.set') as { key: string }[]).filter(
      (c) => c.key === 'uiLocale'
    )
    assert.equal(localeWrites3.length, 2)
    await view3.unmount()

    // 4. Corrupt stored uiLocale -> overwritten cleanly.
    const corruptHost = mockHost({
      capabilities: ['storage:own'],
      storage: { uiLocale: { v: 9 } as unknown as JsonValue },
      requests: { shown: { ok: true } }
    })
    const viewCorrupt = await mount(panel, { host: corruptHost, locale: 'en' })
    assertClean(viewCorrupt, 'P2-05 corrupt uiLocale')
    assert.deepEqual(viewCorrupt.persisted.storage.uiLocale, { v: 1, locale: 'en' })
    await viewCorrupt.unmount()

    // 5. uiLocale write failure -> silently ignored, panel renders normally with zero errors.
    const failHost = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([makeDraft('d-1', '正常显示草稿', NOW - MIN)])
      },
      requests: { shown: { ok: true } },
      results: {
        'storage.set': (params: { key: string }) => {
          if (params.key === 'uiLocale') {
            throw hostError('unavailable', 'uiLocale write failed')
          }
          return { ok: true }
        }
      }
    })
    const viewFail = await mount(panel, { host: failHost, locale: 'en' })
    assertClean(viewFail, 'P2-05 write failure')
    assert.equal(viewFail.find({ testId: 'parked-count' })?.text, '1')
    assert.equal(viewFail.find({ testId: 'load-error' }), null)
    assert.equal(viewFail.find({ testId: 'top-notice' }), null)
    assert.equal(viewFail.find({ testId: 'composer-save-error' }), null)
    await viewFail.unmount()
  })

  test('Inbox merge (D-01): write failure preserves inbox keys for retry; in-flight inbox change serializes without concurrent drafts writes', async () => {
    const key1 = `inbox.${NOW}-w-1`
    const key2 = `inbox.${NOW + 100}-w-2`

    // Part A: Failed drafts write during merge keeps inbox key intact (ZERO deletes),
    // so the next merge after storage recovers merges both old and new inbox entries.
    const hostFail = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([makeDraft('d-0', '已有草稿', NOW - 10 * MIN)]),
        uiLocale: { v: 1, locale: 'zh-CN' },
        [key1]: { v: 1, op: 'park', id: 'w-1', text: '第一条待重试', at: NOW }
      },
      requests: { shown: { ok: true } },
      results: {
        'storage.set': (params: { key: string }) => {
          if (params.key === 'drafts') {
            throw hostError('unavailable', 'Disk full')
          }
          return { ok: true }
        }
      }
    })

    const viewFail = await mount(panel, { host: hostFail, locale: 'zh-CN' })
    assertClean(viewFail, 'D-01 failed merge')
    const draftAttempts = (hostFail.callsOf('storage.set') as { key: string }[]).filter(
      (c) => c.key === 'drafts'
    )
    assert.equal(draftAttempts.length, 1, 'merge should have attempted one drafts write')
    assert.deepEqual(
      hostFail.callsOf('storage.delete'),
      [],
      'inbox key must NOT be deleted when drafts write fails'
    )
    assert.ok(hostFail.data().storage[key1], 'inbox key must remain in storage after write failure')
    assert.equal(viewFail.find({ testId: 'parked-count' })?.text, '1')
    await viewFail.unmount()

    // Once storage recovers and a second inbox entry exists, next merge merges BOTH and deletes BOTH.
    const hostRecover = mockHost({
      capabilities: ['storage:own'],
      storage: {
        ...(hostFail.data().storage as Record<string, JsonValue>),
        [key2]: { v: 1, op: 'park', id: 'w-2', text: '第二条触发重试', at: NOW + 100 }
      },
      requests: { shown: { ok: true } }
    })
    const viewRecover = await mount(panel, { host: hostRecover, locale: 'zh-CN' })
    assertClean(viewRecover, 'D-01 recovered merge')
    assert.equal(viewRecover.persisted.storage[key1], undefined, 'first inbox key deleted on retry')
    assert.equal(viewRecover.persisted.storage[key2], undefined, 'second inbox key deleted on retry')
    assert.equal(viewRecover.find({ testId: 'parked-count' })?.text, '3')
    const mergedDrafts = viewRecover.persisted.storage.drafts as { items: { id: string }[] }
    assert.deepEqual(
      mergedDrafts.items.map((i) => i.id),
      ['w-2', 'w-1', 'd-0']
    )
    const recoverDraftWrites = nonLocaleSetCalls(hostRecover).filter((c) => c.key === 'drafts')
    assert.equal(recoverDraftWrites.length, 1, 'both inbox entries merge in one drafts write')
    await viewRecover.unmount()

    // Part B: Second inbox change arriving while Pass 1 is in flight queues a follow-up pass
    // instead of running concurrently (single-flight serialization).
    const sKey1 = `inbox.${NOW}-s-1`
    const sKey2 = `inbox.${NOW + 50}-s-2`
    let blockNextKeys = false
    let keysCallsAfterArm = 0
    let releaseFirstKeys: (() => void) | null = null
    let hostSerial!: ReturnType<typeof mockHost>

    hostSerial = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([makeDraft('d-0', '基础草稿', NOW - 10 * MIN)]),
        uiLocale: { v: 1, locale: 'zh-CN' }
      },
      requests: { shown: { ok: true } },
      results: {
        'storage.keys': async () => {
          const snapshotKeys = Object.keys(hostSerial.data().storage)
          if (blockNextKeys) {
            keysCallsAfterArm += 1
            if (keysCallsAfterArm === 1) {
              // Suspend Pass 1 with only sKey1 in its snapshot, before sKey2 exists.
              await new Promise<void>((resolve) => {
                releaseFirstKeys = resolve
              })
            }
          }
          return { keys: snapshotKeys }
        }
      }
    })

    let peerStorageB!: OrcaWorkerApi['storage']
    const peerB = await mountWorker(
      {
        default: (orca) => {
          peerStorageB = orca.storage
        }
      },
      { host: hostSerial, commands: [] }
    )

    const viewB = await mount(panel, { host: hostSerial, locale: 'zh-CN' })
    blockNextKeys = true

    // Trigger Pass 1, which snapshots keys=[..., sKey1] and suspends inside storage.keys().
    await peerStorageB.set(sKey1, { v: 1, op: 'park', id: 's-1', text: '串行第一条', at: NOW })
    await sleep(10)
    assert.ok(releaseFirstKeys, 'Pass 1 should be suspended in flight')
    assert.equal(keysCallsAfterArm, 1)

    // Write sKey2 while Pass 1 is in flight -> onDidChange sets mergeInboxPending without overlapping Pass 1.
    await peerStorageB.set(sKey2, { v: 1, op: 'park', id: 's-2', text: '串行第二条', at: NOW + 50 })
    await sleep(10)
    assert.equal(keysCallsAfterArm, 1, 'Pass 2 must NOT start concurrently while Pass 1 is in flight')
    assert.equal(
      nonLocaleSetCalls(hostSerial).filter((c) => c.key === 'drafts').length,
      0,
      'Pass 2 must NOT write drafts while Pass 1 is still in flight'
    )

    // Release Pass 1 -> Pass 1 merges sKey1, then pending Pass 2 runs sequentially and merges sKey2!
    const release = releaseFirstKeys as (() => void) | null
    assert.ok(release)
    release()
    await sleep(25)
    await viewB.settled()

    assertClean(viewB, 'D-01 serialized')
    assert.equal(viewB.persisted.storage[sKey1], undefined)
    assert.equal(viewB.persisted.storage[sKey2], undefined)
    assert.equal(viewB.find({ testId: 'parked-count' })?.text, '3')
    const serialDraftWrites = nonLocaleSetCalls(hostSerial).filter((c) => c.key === 'drafts')
    assert.equal(serialDraftWrites.length, 2, 'Pass 1 and follow-up Pass 2 each write drafts sequentially')
    assert.deepEqual(
      ((serialDraftWrites[0].value as { items: { id: string }[] }).items).map((i) => i.id),
      ['s-1', 'd-0']
    )
    assert.deepEqual(
      ((serialDraftWrites[1].value as { items: { id: string }[] }).items).map((i) => i.id),
      ['s-2', 's-1', 'd-0']
    )
    const finalB = viewB.persisted.storage.drafts as { items: { id: string }[] }
    assert.deepEqual(
      finalB.items.map((i) => i.id),
      ['s-2', 's-1', 'd-0']
    )

    await viewB.unmount()
    await peerB.deactivate()
  })

  test('Inbox merge (D-02): saves active dirty inline edit together with parked item, keeps edit box open, and skips stale copied op', async () => {
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([
          makeDraft('d-1', '第一条', NOW - 5 * MIN),
          makeDraft('d-2', '第二条原文', NOW - 10 * MIN)
        ]),
        uiLocale: { v: 1, locale: 'zh-CN' }
      },
      requests: { shown: { ok: true } }
    })

    let peerStorage!: OrcaWorkerApi['storage']
    const peer = await mountWorker(
      {
        default: (orca) => {
          peerStorage = orca.storage
        }
      },
      { host, commands: [] }
    )

    const view = await mount(panel, { host, locale: 'zh-CN' })
    const msg = getMessages('zh-CN')

    // Start editing d-2 and type without waiting for the 900ms debounce.
    await view.press({ testId: 'draft-body-d-2' })
    await view.type({ testId: 'edit-textarea-d-2' }, '·正在编辑未保存')
    assert.equal(view.find({ testId: 'edit-status-d-2' })?.text, msg.saving)
    assert.equal(nonLocaleSetCalls(host).length, 0, 'debounce has not fired yet')

    // Worker parks a new draft while d-2 edit is dirty.
    const parkKey = `inbox.${NOW}-w-park`
    await peerStorage.set(parkKey, {
      v: 1,
      op: 'park',
      id: 'w-park',
      text: '状态栏刚停放的草稿',
      at: NOW
    })
    await view.settled()
    assertClean(view, 'D-02 park during edit')

    // Edit box MUST remain open with unsaved text intact, saved in the same write, timer cleared!
    assert.ok(view.find({ testId: 'edit-textarea-d-2' }), 'edit box must stay open')
    assert.equal(view.valueOf({ testId: 'edit-textarea-d-2' }), '第二条原文·正在编辑未保存')
    assert.equal(view.find({ testId: 'edit-status-d-2' })?.text, msg.saved)
    assert.equal(view.persisted.storage[parkKey], undefined)

    const draftsAfterPark = view.persisted.storage.drafts as {
      items: { id: string; text: string }[]
    }
    assert.deepEqual(
      draftsAfterPark.items.map((i) => i.id),
      ['w-park', 'd-1', 'd-2']
    )
    assert.equal(draftsAfterPark.items[2].text, '第二条原文·正在编辑未保存')

    const draftsWritesAfterMerge = nonLocaleSetCalls(host).filter((c) => c.key === 'drafts').length
    assert.equal(draftsWritesAfterMerge, 1, 'merge should save edit + inbox in 1 drafts write')

    // Waiting past debounce must NOT trigger an extra write because timer was cleared.
    await sleep(AUTO_SAVE_DEBOUNCE_MS + 100)
    await view.settled()
    assert.equal(
      nonLocaleSetCalls(host).filter((c) => c.key === 'drafts').length,
      1,
      'cleared edit timer must not fire redundant write'
    )

    // Subcase B: User edits d-2 again (dirty) and worker sends a copied op for the OLD text.
    await view.type({ testId: 'edit-textarea-d-2' }, '·二次修改')
    const copiedOldKey = `inbox.${NOW + 200}-c-old`
    await peerStorage.set(copiedOldKey, {
      v: 1,
      op: 'copied',
      id: 'd-2',
      text: '第二条原文·正在编辑未保存',
      at: NOW + 200
    })
    await view.settled()
    assertClean(view, 'D-02 stale copied during edit')
    assert.ok(view.find({ testId: 'edit-textarea-d-2' }), 'edit box stays open')
    assert.equal(view.find({ testId: 'edit-status-d-2' })?.text, msg.saved)
    assert.equal(view.persisted.storage[copiedOldKey], undefined)
    const draftsAfterStaleCopied = view.persisted.storage.drafts as {
      items: { id: string; text: string; copiedAt?: number }[]
    }
    assert.equal(draftsAfterStaleCopied.items[2].text, '第二条原文·正在编辑未保存·二次修改')
    assert.equal(
      draftsAfterStaleCopied.items[2].copiedAt,
      undefined,
      'stale copied op must be skipped when text changed'
    )

    await view.unmount()
    await peer.deactivate()
  })

  test('Undo with merged inbox ops (D-05 & D-06): Undo restores deleted/cleared items while preserving post-snapshot inbox parks & copied marks', async () => {
    const host = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: makeDraftsStorage([
          makeDraft('d-1', '已复制一', NOW - 10 * MIN, NOW - 2 * MIN),
          makeDraft('d-2', '未复制二', NOW - 20 * MIN),
          makeDraft('d-3', '已复制三', NOW - 30 * MIN, NOW - 3 * MIN)
        ]),
        uiLocale: { v: 1, locale: 'zh-CN' }
      },
      requests: { shown: { ok: true } }
    })

    let peerStorage!: OrcaWorkerApi['storage']
    const peer = await mountWorker(
      {
        default: (orca) => {
          peerStorage = orca.storage
        }
      },
      { host, commands: [] }
    )

    const view = await mount(panel, { host, locale: 'zh-CN' })

    // D-05: Delete d-2 (snapshot active), then worker parks w-1 (merged), then press Undo.
    await view.press({ testId: 'delete-button-d-2' })
    await view.settled()
    assert.ok(view.find({ testId: 'undo-button' }))

    const w1Key = `inbox.${NOW}-w-1`
    await peerStorage.set(w1Key, {
      v: 1,
      op: 'park',
      id: 'w-1',
      text: '删除之后从状态栏停放的新草稿',
      at: NOW
    })
    await view.settled()
    assertClean(view, 'D-05 after inbox park')
    assert.equal(view.persisted.storage[w1Key], undefined)
    assert.ok(view.find({ testId: 'undo-button' }), 'inbox merge must NOT clear undo snapshot')

    await view.press({ testId: 'undo-button' })
    await view.settled()
    assertClean(view, 'D-05 after undo')

    const afterD05 = view.persisted.storage.drafts as {
      items: { id: string }[]
      deleted: { id: string }[]
    }
    assert.deepEqual(
      afterD05.items.map((i) => i.id),
      ['w-1', 'd-1', 'd-2', 'd-3'],
      'deleted d-2 returns to original relative position AND w-1 stays!'
    )
    assert.deepEqual(afterD05.deleted, [])
    // Undo MUST NOT regenerate any inbox.* keys!
    assert.deepEqual(
      Object.keys(view.persisted.storage).filter((k) => k.startsWith('inbox.')),
      []
    )

    // D-06: Clear copied (d-1, d-3), then worker parks w-2 AND copies w-2 (both merged), then press Undo.
    await view.press({ testId: 'clear-copied-button' })
    await view.settled()
    assert.ok(view.find({ testId: 'undo-button' }))

    const w2Key = `inbox.${NOW + 100}-w-2`
    const w2CopiedKey = `inbox.${NOW + 200}-w-2-copied`
    await peerStorage.set(w2Key, {
      v: 1,
      op: 'park',
      id: 'w-2',
      text: '清除后状态栏停放并复制的草稿',
      at: NOW + 100
    })
    await view.settled()
    await peerStorage.set(w2CopiedKey, {
      v: 1,
      op: 'copied',
      id: 'w-2',
      text: '清除后状态栏停放并复制的草稿',
      at: NOW + 200
    })
    await view.settled()
    assertClean(view, 'D-06 after inbox park + copied')
    assert.ok(view.find({ testId: 'undo-button' }))

    await view.press({ testId: 'undo-button' })
    await view.settled()
    assertClean(view, 'D-06 after undo')

    const afterD06 = view.persisted.storage.drafts as {
      items: { id: string; copiedAt?: number }[]
      deleted: { id: string }[]
    }
    assert.deepEqual(
      afterD06.items.map((i) => i.id),
      ['w-2', 'w-1', 'd-1', 'd-2', 'd-3']
    )
    assert.equal(afterD06.items[0].copiedAt, NOW + 200, 'w-2 keeps its copiedAt after undo')
    assert.equal(afterD06.items[2].copiedAt, NOW - 2 * MIN, 'd-1 keeps original copiedAt')
    assert.equal(afterD06.items[4].copiedAt, NOW - 3 * MIN, 'd-3 keeps original copiedAt')
    assert.deepEqual(afterD06.deleted, [])

    // External drafts write from another window drops undo snapshot (D-06).
    await view.press({ testId: 'delete-button-d-2' })
    await view.settled()
    assert.ok(view.find({ testId: 'undo-button' }))
    await peerStorage.set('drafts', makeDraftsStorage([makeDraft('d-remote', '另一窗口写入', NOW + 300)]))
    await view.settled()
    assert.equal(view.find({ testId: 'undo-button' }), null, 'external drafts write drops undo snapshot')

    await view.unmount()
    await peer.deactivate()
  })

  test('Safety with inbox (D-08 & D-09): loadError skips merge with ZERO writes; corrupt drafts backs up first, merges valid inbox, and leaves malformed inbox untouched', async () => {
    // D-08: storage read error -> ZERO writes, inbox key NOT deleted.
    const errHost = mockHost({
      capabilities: ['storage:own'],
      storage: {
        [`inbox.${NOW}-w-stay`]: { v: 1, op: 'park', id: 'w-stay', text: '保持不动', at: NOW }
      },
      requests: { shown: { ok: true } },
      results: {
        'storage.get': () => {
          throw hostError('unavailable', 'Read error')
        }
      }
    })
    const errView = await mount(panel, { host: errHost, locale: 'zh-CN' })
    assertClean(errView, 'D-08 loadError')
    assert.ok(errView.find({ testId: 'load-error' }))
    assert.deepEqual(errHost.callsOf('storage.set'), [], 'ZERO storage writes on loadError')
    assert.deepEqual(errHost.callsOf('storage.delete'), [], 'ZERO storage deletes on loadError')
    assert.ok(errHost.data().storage[`inbox.${NOW}-w-stay`], 'inbox key must stay untouched')
    await errView.unmount()

    // D-09: corrupt drafts ({ v: 9 }) + 1 valid inbox park + 1 malformed inbox entry.
    const validKey = `inbox.${NOW}-w-valid`
    const badKey = `inbox.${NOW + 1}-w-bad`
    const corruptHost = mockHost({
      capabilities: ['storage:own'],
      storage: {
        drafts: { v: 9 } as unknown as JsonValue,
        [validKey]: { v: 1, op: 'park', id: 'w-valid', text: '备份后合并进来的合法条目', at: NOW },
        [badKey]: { v: 99, op: 'unknown' } as unknown as JsonValue
      },
      requests: { shown: { ok: true } }
    })

    const corruptView = await mount(panel, { host: corruptHost, locale: 'zh-CN' })
    assertClean(corruptView, 'D-09 corrupt + inbox')

    // Verify backup happened strictly BEFORE drafts reset and merge.
    const nonLocaleSets = nonLocaleSetCalls(corruptHost)
    assert.equal(nonLocaleSets.length, 3, 'backup -> reset -> merge')
    assert.match(nonLocaleSets[0].key, /^drafts\.backup\.\d+/)
    assert.deepEqual(nonLocaleSets[0].value, { v: 9 })
    assert.equal(nonLocaleSets[1].key, 'drafts')
    assert.deepEqual(nonLocaleSets[1].value, { v: 1, items: [], deleted: [] })
    assert.equal(nonLocaleSets[2].key, 'drafts')

    // Valid inbox key merged & deleted; malformed inbox key skipped & NOT deleted!
    assert.equal(corruptView.persisted.storage[validKey], undefined, 'valid inbox key deleted')
    assert.deepEqual(
      corruptView.persisted.storage[badKey],
      { v: 99, op: 'unknown' },
      'malformed inbox key must NOT be deleted'
    )
    assert.equal(corruptView.find({ testId: 'parked-count' })?.text, '1')
    assert.ok(corruptView.find({ text: '备份后合并进来的合法条目' }))
    assert.equal(corruptView.find({ testId: 'load-error' }), null)

    await corruptView.unmount()
  })
})
