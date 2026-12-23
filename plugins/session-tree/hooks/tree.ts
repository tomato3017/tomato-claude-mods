import type { Kind, Row } from '../types'

export type Rec = {
  uuid: string
  parent?: string
  from?: { sessionId: string; messageUuid: string }
  kind?: Kind
  text: string
  isBoundary: boolean
  /** The API message the row is a part of, and the row of its next part. */
  message?: string
  next?: string
}
export type Session = { id: string; name?: string; recs: Map<string, Rec>; leaf?: string }
export type Plan =
  | { deny: string }
  // `before`: the prompt, by its uuid in `session`, to cut ahead of; absent, the session's end.
  | { session: string; before?: string; draft?: string }

const CHAIN = new Set(['user', 'assistant', 'attachment', 'system'])
// Rows Claude Code stores as user messages though nobody typed them.
const NOT_TYPED = /^\s*<(local-command|bash-|task-notification|system-reminder|command-message>(?![\s\S]*<command-name>))/

type Block = { type?: string; text?: string; name?: string; input?: Record<string, unknown> }

function describe(r: any): { kind?: Kind; text: string } {
  const content = r.message?.content
  const blocks: Block[] =
    typeof content === 'string' ? [{ type: 'text', text: content }] : Array.isArray(content) ? content : []
  const text = blocks.flatMap(b => (b.type === 'text' && b.text ? [b.text] : [])).join('\n')
  if (r.type === 'assistant') {
    if (text.trim()) return { kind: 'reply', text }
    const tools = blocks.filter(b => b.type === 'tool_use')
    if (!tools.length) return { text: '' }
    const label = (b: Block) => {
      const i = b.input ?? {}
      const arg = i.command ?? i.file_path ?? i.pattern ?? i.description ?? i.query ?? i.skill ?? ''
      return `[${b.name}${arg ? `: ${arg}` : ''}]`
    }
    return { kind: 'tool', text: tools.map(label).join(' ') }
  }
  if (r.type !== 'user' || r.isMeta || blocks.some(b => b.type === 'tool_result')) return { text: '' }
  if (r.isCompactSummary) return { kind: 'compaction', text: '[compaction]' }
  if (NOT_TYPED.test(text)) return { text: '' }
  const command = /<command-name>([^<]*)<\/command-name>/.exec(text)
  if (command) {
    const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(text)?.[1] ?? ''
    return { kind: 'prompt', text: `${command[1]} ${args}`.trim() }
  }
  return { kind: 'prompt', text: text || '[image]' }
}

export function newSession(id: string): Session {
  return { id, recs: new Map() }
}

/** Adds one transcript line; anything that is not a conversation row is skipped. */
export function addLine(s: Session, line: string) {
  if (!line.includes('"uuid"') && !line.includes('-title"')) return
  let r: any
  try {
    r = JSON.parse(line)
  } catch {
    return // a line still being written
  }
  if (r?.type === 'custom-title') s.name = r.customTitle
  if (r?.type === 'ai-title') s.name ??= r.aiTitle
  if (typeof r?.uuid !== 'string' || !CHAIN.has(r.type) || r.isSidechain) return
  const message = r.type === 'assistant' ? r.message?.id : undefined
  const above = s.recs.get(r.parentUuid)
  if (message && above?.message === message) above!.next = r.uuid
  s.recs.set(r.uuid, {
    uuid: r.uuid,
    message,
    // A compaction restarts the chain and keeps the real parent beside it.
    parent: r.parentUuid ?? r.logicalParentUuid ?? undefined,
    from: r.forkedFrom,
    ...describe(r),
    isBoundary: r.subtype === 'compact_boundary',
  })
  s.leaf = r.uuid
}

/** A row's identity across sessions: a fork's copy answers with the original's. */
function keyOf(all: Map<string, Session>, s: Session, uuid: string): string {
  let sid = s.id
  let id = uuid
  for (let hops = 0; hops <= all.size; hops++) {
    const from = all.get(sid)?.recs.get(id)?.from
    if (!from) break
    sid = from.sessionId
    id = from.messageUuid
  }
  return `${sid}:${id}`
}

/** A row's parent; one hung on a part of a reply (a parallel tool's result) follows the whole reply. */
function parentOf(s: Session, rec: Rec): string | undefined {
  let above = rec.parent === undefined ? undefined : s.recs.get(rec.parent)
  if (!above || above.message === rec.message) return rec.parent
  while (above.next && s.recs.has(above.next)) above = s.recs.get(above.next)!
  return above.uuid
}

function pathOf(s: Session): Rec[] {
  const path: Rec[] = []
  const seen = new Set<string>()
  for (let id = s.leaf; id !== undefined && !seen.has(id); ) {
    seen.add(id)
    const rec = s.recs.get(id)
    if (!rec) break
    path.push(rec)
    id = parentOf(s, rec)
  }
  return path.reverse()
}

/** The part of a path the engine can still cut: what follows the last compaction. */
function loadable(s: Session): Rec[] {
  const path = pathOf(s)
  return path.slice(path.findLastIndex(r => r.isBoundary) + 1).filter(r => r.kind !== 'compaction')
}

/** The sessions the head of a transcript says it came from: a fork's, or one left for a fresh start by /tree. */
export function parentsIn(head: string): string[] {
  const fork = /"forkedFrom":\{"sessionId":"([^"]+)"/.exec(head)?.[1]
  // An ordinary /clear is a new subject and stays out; the engine names this mod on the row of its own.
  const cleared = head.includes('"content":"session-tree: cleared the conversation"')
    ? /"id":"([^"]+)","via":"clear"/.exec(head)?.[1]
    : undefined
  return [fork, cleared].filter(id => id !== undefined)
}

const BRANCH = 'branch:'

export function merge(sessions: Session[], currentId: string): Row[] {
  const all = new Map(sessions.map(s => [s.id, s]))
  type Node = { key: string; rec: Rec; parent?: string; kids: Node[] }
  const nodes = new Map<string, Node>()
  const live = new Set<string>()
  for (const s of sessions) {
    for (const rec of s.recs.values()) {
      const key = keyOf(all, s, rec.uuid)
      if (nodes.has(key)) continue
      const parent = parentOf(s, rec)
      nodes.set(key, { key, rec, parent: parent && keyOf(all, s, parent), kids: [] })
    }
    for (const rec of loadable(s)) live.add(keyOf(all, s, rec.uuid))
  }
  // Each branch ends in a row of its own, so one with no message yet is there to see and pick.
  if (sessions.length > 1) {
    const names = sessions.map(
      s => s.name ?? pathOf(s).find(r => r.kind === 'prompt')?.text.slice(0, 60) ?? 'unnamed',
    )
    sessions.forEach((s, i) => {
      const isShared = names.indexOf(names[i]!) !== names.lastIndexOf(names[i]!)
      const text = isShared ? `${names[i]} (${s.id.slice(0, 8)})` : names[i]!
      const key = BRANCH + s.id
      const rec: Rec = { uuid: key, kind: 'branch', text, isBoundary: false }
      nodes.set(key, { key, rec, parent: s.leaf && keyOf(all, s, s.leaf), kids: [] })
      live.add(key)
    })
  }
  const current = all.get(currentId)
  const activeList = current ? pathOf(current) : []
  const active = new Set(activeList.map(r => keyOf(all, current!, r.uuid)))
  const tip = activeList.findLast(r => r.kind)
  const tipKey = sessions.length > 1 ? BRANCH + currentId : tip && keyOf(all, current!, tip.uuid)
  if (sessions.length > 1) active.add(BRANCH + currentId)

  const roots: Node[] = []
  for (const n of nodes.values()) {
    const parent = n.parent === undefined ? undefined : nodes.get(n.parent)
    ;(parent ? parent.kids : roots).push(n)
  }
  const activeLast = (list: Node[]) => list.reverse().sort((a, b) => +active.has(a.key) - +active.has(b.key))
  const rows: Row[] = []
  const stack = activeLast(roots).map(n => ({ n, parent: -1 }))
  while (stack.length) {
    const { n, parent } = stack.pop()!
    let at = parent
    if (n.rec.kind) {
      at = rows.length
      rows.push({
        key: n.key,
        parent,
        kind: n.rec.kind,
        text: n.rec.text.slice(0, 200).replace(/[\s\p{Cc}]+/gu, ' ').trim(),
        isActive: active.has(n.key),
        isCurrent: n.key === tipKey,
        isLocked: !live.has(n.key),
      })
    }
    for (const kid of activeLast(n.kids)) stack.push({ n: kid, parent: at })
  }
  return rows
}

/** The rows that pass, each under its nearest ancestor that does; `at` is its index in `rows`. */
export function keep<T extends { parent: number }>(
  rows: readonly T[],
  passes: (row: T, at: number) => boolean,
): (T & { at: number })[] {
  const out: (T & { at: number })[] = []
  const place: number[] = [] // for each row, itself or its nearest kept ancestor, in `out`
  rows.forEach((row, at) => {
    const parent = row.parent < 0 ? -1 : place[row.parent]!
    place.push(passes(row, at) ? out.push({ ...row, parent, at }) - 1 : parent)
  })
  return out
}

/** The connector drawn ahead of each row; a chain with no branch stays flat. */
export function connectors(rows: readonly { parent: number }[]): string[] {
  const kids = new Map<number, number[]>()
  rows.forEach((r, i) => kids.set(r.parent, [...(kids.get(r.parent) ?? []), i]))
  const lead: string[] = []
  return rows.map((r, i) => {
    const above = r.parent < 0 ? '' : lead[r.parent]!
    const siblings = kids.get(r.parent)!
    if (siblings.length === 1) {
      lead.push(above)
      return above
    }
    const isLast = siblings.at(-1) === i
    lead.push(above + (isLast ? '   ' : '│  '))
    return above + (isLast ? '└─ ' : '├─ ')
  })
}

/** Whether going to `target` leaves anything behind that a summary could carry. */
export function leavesWork(
  rows: readonly { parent: number; kind: Kind; isCurrent: boolean }[],
  target: number,
): boolean {
  const current = rows.findIndex(r => r.isCurrent)
  if (current < 0) return false
  const kept = new Set<number>()
  const start = rows[target]!.kind === 'prompt' ? rows[target]!.parent : target
  for (let i = start; i >= 0; i = rows[i]!.parent) kept.add(i)
  const left: Kind[] = []
  let i = current
  for (; i >= 0 && !kept.has(i); i = rows[i]!.parent) left.push(rows[i]!.kind)
  // The rest of the target's own turn comes along, so it is not left behind.
  return i === target ? left.includes('prompt') : left.some(kind => kind !== 'branch')
}

/** Which session to load, and where to cut it, to stand at the row `key`. */
export function plan(sessions: Session[], currentId: string, key: string): Plan {
  const all = new Map(sessions.map(s => [s.id, s]))
  if (key.startsWith(BRANCH) && all.has(key.slice(BRANCH.length))) return { session: key.slice(BRANCH.length) }
  const ordered = [...sessions].sort((a, b) => +(b.id === currentId) - +(a.id === currentId))
  let found: Plan | undefined
  for (const s of ordered) {
    const path = loadable(s)
    const at = path.findIndex(r => keyOf(all, s, r.uuid) === key)
    if (at < 0) continue
    const rec = path[at]!
    if (rec.kind === 'prompt') return { session: s.id, before: rec.uuid, draft: rec.text }
    const next = path.slice(at + 1).find(r => r.kind === 'prompt')
    if (!next) return { session: s.id } // a branch's end: resume it, make no copy
    found ??= { session: s.id, before: next.uuid }
  }
  return found ?? { deny: 'That point is no longer in a session that can be loaded.' }
}

/** The first prompt of the work being left behind, to tell the summary where to start. */
export function firstLeft(sessions: Session[], currentId: string, key: string): string | undefined {
  const rows = merge(sessions, currentId)
  const target = rows.findIndex(r => r.key === key)
  const kept = new Set<number>()
  for (let i = rows[target]?.kind === 'prompt' ? rows[target]!.parent : target; i >= 0; i = rows[i]!.parent) kept.add(i)
  return rows.find((r, i) => r.isActive && r.kind === 'prompt' && !kept.has(i))?.text
}
