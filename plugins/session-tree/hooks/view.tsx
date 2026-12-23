import type { Elements } from 'claude-code'

import type { Kind, Row, View } from '../types'
import { connectors, keep, leavesWork } from './tree'

const FILTERS: { name: string; kinds: Kind[] }[] = [
  { name: 'default', kinds: ['prompt', 'reply', 'tool', 'compaction', 'branch'] },
  { name: 'no tools', kinds: ['prompt', 'reply', 'compaction', 'branch'] },
  { name: 'prompts only', kinds: ['prompt', 'branch'] },
]
const COLORS = { prompt: 'suggestion', reply: 'success', tool: undefined, compaction: undefined, branch: 'warning' } as const
const NAMES = { prompt: 'user: ', reply: 'claude: ', tool: '', compaction: '', branch: '⎇ ' }
const FRAME = 3 // the rule, the help and the search line

export function openView(rows: readonly Row[]): View {
  return { selected: Math.max(0, rows.findIndex(r => r.isCurrent)), query: '', filter: 0, isAsking: false, note: '' }
}

function visible(rows: readonly Row[], view: View) {
  const words = view.query.toLowerCase().split(/\s+/).filter(Boolean)
  return keep(rows, r => {
    const text = r.text.toLowerCase()
    return FILTERS[view.filter]!.kinds.includes(r.kind) && words.every(w => text.includes(w))
  })
}

/** Where the selected row is in `list`, or when it is hidden its nearest ancestor on show. */
function cursor(rows: readonly Row[], view: View, list: { at: number }[]): number {
  for (let i = view.selected; i >= 0; i = rows[i]!.parent) {
    const found = list.findIndex(r => r.at === i)
    if (found >= 0) return found
  }
  return 0
}

export type Press = { key: string; ctrl?: true; meta?: true }
/** What a key does: the next view (null closes), and the row to go to if it picked one. */
export type Outcome = { view: View | null; go?: { key: string; isSummarized: boolean } }

/** Answers undefined for a key the tree has no use for. */
export function press(rows: readonly Row[], view: View, { key, ctrl, meta }: Press, height: number): Outcome | undefined {
  if (key === 'escape') return { view: null }
  const list = visible(rows, view)
  const at = cursor(rows, view, list)
  const target = list[at]
  const page = Math.max(1, height - FRAME)
  const next = { ...view, isAsking: false, note: '' }
  const move = (by: number): Outcome => {
    const to = list[Math.min(list.length - 1, Math.max(0, at + by))]
    return { view: { ...next, selected: to?.at ?? view.selected } }
  }
  if (view.isAsking) {
    const isAnswer = target && !ctrl && !meta && (key === 'return' || key === 's')
    return isAnswer ? { view: null, go: { key: target.key, isSummarized: key === 's' } } : { view: next }
  }
  switch (key) {
    case 'up': return move(-1)
    case 'down': return move(1)
    case 'pageup': return move(-page)
    case 'pagedown': return move(page)
    case 'home': return move(-list.length)
    case 'end': return move(list.length)
    case 'left': return { view: { ...next, filter: (view.filter + FILTERS.length - 1) % FILTERS.length } }
    case 'right': return { view: { ...next, filter: (view.filter + 1) % FILTERS.length } }
    case 'backspace': return { view: { ...next, query: view.query.slice(0, -1) } }
    case 'return':
      if (!target) return { view: next }
      if (target.isLocked) return { view: { ...next, note: 'View only: this point was rewound away or compacted.' } }
      if (leavesWork(rows, target.at)) return { view: { ...next, isAsking: true } }
      return { view: null, go: { key: target.key, isSummarized: false } }
  }
  const typed = key === 'space' ? ' ' : key
  if (ctrl || meta || [...typed].length !== 1) return undefined
  return { view: { ...next, query: view.query + typed } }
}

export function drawTree(
  { Box, Text }: Pick<Elements['terminal'], 'Box' | 'Text'>,
  rows: readonly Row[],
  view: View,
  height: number,
  columns: number,
) {
  const page = Math.max(1, height - FRAME)
  const list = visible(rows, view)
  const at = cursor(rows, view, list)
  const lines = connectors(list)
  const top = Math.max(0, Math.min(at - Math.floor(page / 2), list.length - page))
  const widest = Math.max(6, Math.floor(columns / 2))
  const alert = view.isAsking
    ? 'Leaving this branch: enter no summary · s summarize it into the new one · esc close · any other key back'
    : view.note

  return (
    <Box flexDirection="column" width={columns}>
      <Text color="suggestion" wrap="truncate-end">{'── Session tree '.padEnd(columns, '─')}</Text>
      <Text wrap="truncate-end" color={alert ? 'warning' : undefined} dimColor={!alert}>
        {alert ||
          `${list.length ? at + 1 : 0}/${list.length} · ${FILTERS[view.filter]!.name} · ↑↓ move · ←→ filter · enter go · esc close`}
      </Text>
      <Text wrap="truncate-end">
        Search: {view.query || <Text dimColor>type to search</Text>}
      </Text>
      {list.length === 0 && <Text dimColor>Nothing matches.</Text>}
      {list.slice(top, top + page).map((r, i) => {
        const isSelected = top + i === at
        return (
          <Text
            wrap="truncate-end"
            backgroundColor={isSelected ? 'userMessageBackground' : undefined}
            bold={isSelected}
            dimColor={r.isLocked || r.kind === 'tool' || r.kind === 'compaction'}
          >
            {isSelected ? '❯ ' : r.isActive ? '• ' : '  '}
            <Text dimColor>{lines[top + i]!.slice(-widest)}</Text>
            <Text color={r.isLocked ? undefined : COLORS[r.kind]}>{NAMES[r.kind]}</Text>
            {r.text}
            {r.isCurrent ? <Text color="warning"> ← you are here</Text> : ''}
          </Text>
        )
      })}
    </Box>
  )
}
