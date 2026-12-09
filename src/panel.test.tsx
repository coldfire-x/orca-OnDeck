import { assert, mockHost, mount, test } from 'orca/testing'
import * as panel from './panel'

test('renders On Deck placeholder without errors or refusals', async () => {
  const host = mockHost({ capabilities: ['storage:own'] })
  const view = await mount(panel, { host })

  assert.equal(view.find({ type: 'Heading' })?.text, 'On Deck')
  assert.deepEqual(view.errors, [])
  assert.deepEqual(view.warnings, [])
  assert.deepEqual(view.refusals, [])

  await view.unmount()
})
