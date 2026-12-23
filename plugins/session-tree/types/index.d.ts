export type Kind = 'prompt' | 'reply' | 'tool' | 'compaction' | 'branch'

/** One line of the tree, in drawing order; `parent` indexes the same list, -1 for a root. */
export type Row = {
  key: string
  parent: number
  kind: Kind
  text: string
  /** On the path from the root to where the session stands. */
  isActive: boolean
  isCurrent: boolean
  /** No saved session can be loaded at this point. */
  isLocked: boolean
}

/** The open tree: `selected` indexes the rows; null while it is closed. */
export type View = { selected: number; query: string; filter: number; isAsking: boolean; note: string }

declare module 'claude-code' {
  interface PluginState {
    'session-tree': { rows: Shaped<Row[]>; view: Shaped<View | null> }
  }
}
