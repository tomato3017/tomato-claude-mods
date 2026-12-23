import { atom, read, update } from 'claude-code'
import type { EngineInterface, Register, SessionMessage } from 'claude-code'

import { addLine, firstLeft, merge, newSession, parentsIn, plan } from './tree'
import type { Session } from './tree'
import { drawTree, openView, press } from './view'

// Left in the band for other plugins' rows and its `n more` line; past it the band scrolls.
const OTHER_ROWS = 2
const CHUNK = 4 * 1024 * 1024

const rows = atom({ plugin: 'session-tree', key: 'rows' } as const, [], { shape: 'rows-1' })
const view = atom({ plugin: 'session-tree', key: 'view' } as const, null, { shape: 'view-1' })

async function readSession($: EngineInterface, dir: string, id: string): Promise<Session> {
  const session = newSession(id)
  const path = `${dir}/${id}.jsonl`
  const { size } = await $.fs.stat(path)
  const decoder = new TextDecoder()
  let rest = new Uint8Array()
  for (let offset = 0; offset < size; offset += CHUNK) {
    const { base64 } = await $.fs.read(path, { as: 'bytes', offset, length: CHUNK })
    // The engine has fromBase64; the es2023 lib its tsconfig names does not declare it.
    const added = (Uint8Array as unknown as { fromBase64(text: string): Uint8Array }).fromBase64(base64)
    const bytes = new Uint8Array(rest.length + added.length)
    bytes.set(rest)
    bytes.set(added, rest.length)
    const end = bytes.lastIndexOf(10) + 1
    for (const line of decoder.decode(bytes.subarray(0, end)).split('\n')) addLine(session, line)
    rest = bytes.slice(end)
  }
  addLine(session, decoder.decode(rest))
  return session
}

/** The current session and every one tied to it by a branch, the current one first. */
async function readFamily($: EngineInterface): Promise<{ sessions: Session[]; currentId: string }> {
  const { transcriptPath } = await $.session.info()
  const currentId = await $.session.id()
  const dir = transcriptPath.slice(0, transcriptPath.lastIndexOf('/'))
  const ids = (await $.fs.list(dir)).flatMap(f =>
    f.kind === 'file' && f.name.endsWith('.jsonl') ? [f.name.slice(0, -6)] : [],
  )
  // shortcut: a branch is known by its first rows, within 64 KB; read further if one is ever missed.
  const links = await Promise.all(
    ids.map(async id => {
      const head = await $.fs.read(`${dir}/${id}.jsonl`, { length: 65_536 })
      return parentsIn(head).map(parent => [id, parent] as const)
    }),
  )
  const family = new Set([currentId])
  for (let size = 0; size !== family.size; ) {
    size = family.size
    for (const [id, parent] of links.flat()) {
      if (family.has(id) || family.has(parent)) family.add(id).add(parent)
    }
  }
  const members = [currentId, ...ids.filter(id => id !== currentId && family.has(id))]
  const sessions: Session[] = []
  for (const id of members) if (ids.includes(id)) sessions.push(await readSession($, dir, id))
  return { sessions, currentId }
}

async function go($: EngineInterface, key: string, isSummarized: boolean) {
  const { sessions, currentId } = await readFamily($)
  const to = plan(sessions, currentId, key)
  if ('deny' in to) return $.ui.toast(to.deny)
  if (to.session === currentId && !to.before) return $.ui.toast('You are already there.')

  const note: SessionMessage[] = []
  const left = firstLeft(sessions, currentId, key)
  if (isSummarized && left) {
    $.ui.toast('Summarizing the branch you are leaving…')
    const reply = await $.model.fork({
      prompt:
        'I am leaving this branch of the conversation for another one. Summarize only the work from my message ' +
        `that begins ${JSON.stringify(left.slice(0, 200))} to the end, for someone continuing without it: goal, ` +
        'what was done, decisions and why, files read or changed, and next steps. Answer with the summary alone.',
    })
    // Stay put on a failure: the person asked to leave with a summary, not without one.
    if (!reply.isAnswered) return $.ui.toast(`No summary (${reply.reason}), so nothing changed.`)
    note.push({ role: 'user', text: `Summary of a branch of this conversation I left:\n\n${reply.text}`, toolUses: [] })
  }

  if (to.session !== currentId) {
    const { skip } = await $.session.load({ id: to.session })
    if (skip) return $.ui.toast(`Not moved: ${skip}`)
  }
  if (to.before) {
    const held = await $.session.messages({ id: to.session })
    if ('deny' in held) throw new Error(held.deny)
    // shortcut: a handle is the row's uuid today though documented as opaque; a change there ends in this error.
    const cut = held.findIndex(m => m.handle === to.before)
    if (cut < 0) throw new Error('that message was not found in the loaded session')
    const { skip } = await $.session.load({ messages: [...held.slice(0, cut), ...note] })
    if (skip) return $.ui.toast(`Not moved: ${skip}`)
  } else if (note[0]) {
    await $.session.append({ message: { type: 'user', content: [{ type: 'text', text: note[0].text }] } })
  }
  if (to.draft) await $.prompt.fill({ text: to.draft })
}

export const register: Register = on => {
  // The rows the tree has on screen, none while it is not: keys are the prompt's own then.
  let height = 0

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: 'tree',
      description: 'Show this session and its forks as a tree, and jump to any point in it',
    })

    return next(e)
  })

  on('command.run', { command: 'tree' }, async $ => {
    // Only the terminal can swap conversations.
    if (!(await $.session.surfaces()).includes('terminal')) return { text: '/tree works in the terminal only.' }
    try {
      const { sessions, currentId } = await readFamily($)
      const list = merge(sessions, currentId)
      if (!list.length) return { text: 'Nothing to show yet: this session has no messages.' }
      await update($, rows, () => list)
      await update($, view, () => openView(list))
    } catch (error) {
      return { text: `Could not read the session tree: ${error instanceof Error ? error.message : error}` }
    }

    return {}
  })

  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    if (e.surface !== 'terminal') return next(e)
    const open = await read($, view)
    height = open && !e.props.hasSurvey && !e.props.isCollapsed ? Math.min(e.props.maxRows - OTHER_ROWS, Math.floor((e.viewport?.rows ?? 24) / 2)) : 0
    if (!open || height <= 0) return next(e)

    return drawTree($.ui.resolve(e), await read($, rows), open, height, e.props.bodyColumns)
  })

  // The prompt keeps the keyboard; while the tree is up its keys come here first.
  on('ui.key', { component: 'Prompt' }, async ($, e, next) => {
    if (height <= 0) return next(e)
    const open = await read($, view)
    const done = open && press(await read($, rows), open, e, height)
    if (!done) return next(e)
    await update($, view, () => done.view)
    // Not awaited: a summary outlasts this hook's time.
    if (done.go) {
      void go($, done.go.key, done.go.isSummarized).catch(error =>
        $.ui.toast(`Could not go there: ${error instanceof Error ? error.message : error}`),
      )
    }

    return {}
  })
}
