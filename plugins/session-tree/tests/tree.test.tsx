import { expect, test } from 'claude-code/testing'

import { addLine, connectors, firstLeft, keep, leavesWork, merge, newSession, parentsIn, plan } from '../hooks/tree'
import { openView, press } from '../hooks/view'
import type { Outcome } from '../hooks/view'

type Extra = Record<string, unknown>
const row = (type: string, uuid: string, parentUuid: string | null, content: unknown, extra: Extra = {}) =>
  JSON.stringify({ type, uuid, parentUuid, message: { content }, ...extra })
const ask = (id: string, parent: string | null, text = id, extra?: Extra) => row('user', id, parent, text, extra)
const answer = (id: string, parent: string, extra?: Extra) => row('assistant', id, parent, [{ type: 'text', text: id }], extra)
const session = (id: string, lines: string[]) => {
  const s = newSession(id)
  for (const line of lines) addLine(s, line)
  return s
}
const from = (sessionId: string, messageUuid: string) => ({ forkedFrom: { sessionId, messageUuid } })

// main: p1 a1 p2 a2. fork: copies p1 a1 under new ids, then goes its own way.
const main = session('main', [ask('p1', null), answer('a1', 'p1'), ask('p2', 'a1'), answer('a2', 'p2')])
const fork = session('fork', [
  ask('x1', null, 'p1', from('main', 'p1')),
  answer('y1', 'x1', from('main', 'a1')),
  ask('p3', 'y1'),
  answer('a3', 'p3'),
])
const family = [main, fork]

test('a fork joins its parent at the last copied row, the current branch first', async () => {
  expect(merge(family, 'main').map(r => [r.text, r.parent, r.isCurrent])).toEqual([
    ['p1', -1, false], ['a1', 0, false], ['p2', 1, false], ['a2', 2, false], ['p1 (main)', 3, true],
    ['p3', 1, false], ['a3', 5, false], ['p1 (fork)', 6, false],
  ])
  expect(merge(family, 'fork').filter(r => r.kind !== 'branch').map(r => r.text)).toEqual(['p1', 'a1', 'p3', 'a3', 'p2', 'a2'])
  expect(connectors(merge(family, 'main'))).toEqual(['', '', '├─ ', '│  ', '│  ', '└─ ', '   ', '   '])
})

test('a hidden row hands its children to its nearest shown ancestor', async () => {
  const prompts = keep(merge(family, 'main'), r => r.kind === 'prompt')
  expect(prompts.map(r => [r.text, r.parent, r.at])).toEqual([['p1', -1, 0], ['p2', 0, 2], ['p3', 0, 5]])
})

test('a prompt is cut before, a reply after its turn, and a branch end is resumed', async () => {
  expect(plan(family, 'main', 'main:p2')).toEqual({ session: 'main', before: 'p2', draft: 'p2' })
  expect(plan(family, 'main', 'main:a1')).toEqual({ session: 'main', before: 'p2' })
  expect(plan(family, 'main', 'fork:a3')).toEqual({ session: 'fork' })
  // Cut by the id the row has in the session loaded, not by its original's.
  expect(plan([fork], 'fork', 'main:p1')).toMatchObject({ session: 'fork' })
  expect('deny' in plan(family, 'main', 'main:gone')).toBe(true)
})

test('what /rewind left behind, or a compaction covers, is shown and locked', async () => {
  const rewound = session('s', [ask('p1', null), answer('a1', 'p1'), ask('p2', 'a1'), ask('p3', 'a1')])
  expect(merge([rewound], 's').filter(r => r.isLocked).map(r => r.text)).toEqual(['p2'])

  const compacted = session('s', [
    ask('p1', null),
    row('system', 'b', null, '', { subtype: 'compact_boundary', logicalParentUuid: 'p1' }),
    ask('sum', 'b', 'sum', { isCompactSummary: true }),
    ask('p2', 'sum'),
  ])
  expect(merge([compacted], 's').map(r => [r.text, r.isLocked])).toEqual([
    ['p1', true], ['[compaction]', true], ['p2', false],
  ])
})

test('a branch with no message yet is shown by name and can be picked', async () => {
  const title = (customTitle: string) => JSON.stringify({ type: 'custom-title', customTitle })
  const empty = session('new', [ask('z1', null, 'p1', from('main', 'p1')), row('assistant', 'z2', 'z1', [{ type: 'text', text: 'a1' }], from('main', 'a1')), title('other options')])
  const rows = merge([empty, session('main', [ask('p1', null), answer('a1', 'p1'), title('first')])], 'new')
  expect(rows.map(r => [r.text, r.parent, r.isCurrent])).toEqual([
    ['p1', -1, false], ['a1', 0, false], ['other options', 1, true], ['first', 1, false],
  ])
  expect(leavesWork(rows, 3)).toBe(false)
  expect(plan([empty, main], 'new', rows[3]!.key)).toEqual({ session: 'main' })
})

test('a fresh start made by /tree stays in the family, a plain /clear does not', async () => {
  const derived = '{"type":"derived-from","sessions":[{"type":"claude_code_session","id":"old","via":"clear"},{"id":"older","via":"clear"}]}'
  expect(parentsIn(`${derived}\n{"type":"system","content":"session-tree: cleared the conversation"}`)).toEqual(['old'])
  expect(parentsIn(derived)).toEqual([])
  expect(parentsIn('{"uuid":"u","forkedFrom":{"sessionId":"main","messageUuid":"p1"}}')).toEqual(['main'])
})

test('parallel tool calls stay one chain', async () => {
  const tool = (id: string, parent: string) =>
    row('assistant', id, parent, undefined, { message: { id: 'm', content: [{ type: 'tool_use', name: id }] } })
  const result = (id: string, parent: string) => ask(id, parent, [{ type: 'tool_result' }] as never)
  const s = session('s', [ask('p1', null), tool('t1', 'p1'), tool('t2', 't1'), result('r2', 't2'), result('r1', 't1'), answer('a1', 'r1')])
  expect(merge([s], 's').map(r => [r.text, r.parent, r.isLocked])).toEqual([
    ['p1', -1, false], ['[t1]', 0, false], ['[t2]', 1, false], ['a1', 2, false],
  ])
})

test('a summary is offered only where work is left behind', async () => {
  const rows = merge(family, 'main')
  const at = (text: string) => rows.findIndex(r => r.text === text)
  expect(leavesWork(rows, at('a3'))).toBe(true)
  expect(leavesWork(rows, at('p2'))).toBe(true)
  expect(leavesWork(rows, at('a1'))).toBe(true)
  expect(leavesWork(rows, at('a2'))).toBe(false)
  expect(firstLeft(family, 'main', 'fork:a3')).toBe('p2')
})

test('rows nobody typed stay out, a slash command reads as typed', async () => {
  const s = session('s', [
    ask('m', null, 'hidden', { isMeta: true }),
    ask('n', 'm', '<task-notification>x</task-notification>'),
    ask('c', 'n', '<command-name>/review</command-name>\n<command-args>the diff</command-args>'),
    '{"uuid": "torn',
  ])
  expect(merge([s], 's').map(r => r.text)).toEqual(['/review the diff'])
})

test('keys move, filter, search, and ask before leaving work', async () => {
  const rows = merge(family, 'main')
  const type = (...keys: string[]) =>
    keys.reduce<Outcome>((o, key) => press(rows, o.view!, { key }, 20)!, { view: openView(rows) })
  expect(rows[type('up').view!.selected]!.text).toBe('a2')
  expect(rows[type('home').view!.selected]!.text).toBe('p1')
  expect(type('p', '3', 'backspace').view!.query).toBe('p')
  expect(type('right', 'right', 'right').view!.filter).toBe(0)
  expect(type('home', 'return').view!.isAsking).toBe(true)
  expect(type('home', 'return', 'x').view!.isAsking).toBe(false)
  expect(type('end', 'return', 's')).toEqual({ view: null, go: { key: 'branch:fork', isSummarized: true } })
  expect(type('escape')).toEqual({ view: null })
  expect(press(rows, openView(rows), { key: 'o', ctrl: true }, 20)).toBe(undefined)
})

test('the tree draws above the prompt within the rows it is given', async ($, on) => {
  const rows = merge(family, 'main')
  on('state.get', (_, e) => ({
    value: { value: e.key === 'rows' ? { shape: 'rows-1', value: rows } : { shape: 'view-1', value: openView(rows) }, version: 1 },
  }))
  const ui = await $.ui.mount({
    plugin: 'session-tree', component: 'AbovePrompt', requestId: 'above', surface: 'terminal',
    props: { hasSurvey: false, isCollapsed: false, isWorking: false, maxRows: 8, bodyColumns: 80, scroll: { offset: 0, bodyRows: 6 }, view: {} },
  } as never)
  expect(await ui.find({ type: 'Text', text: /p1 \(main\).*you are here/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /enter go/ })).toBeDefined()
  expect(await ui.find({ type: 'Text', text: /user: p1/ })).toBe(undefined)
  await ui.unmount()
})
