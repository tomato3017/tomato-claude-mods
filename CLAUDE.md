# tomato-claude-mods

A Claude Code plugin marketplace. Each plugin is a mod (hooks module) in `plugins/<name>/`.

## Layout

- `.claude-plugin/marketplace.json`: the marketplace; one entry per plugin, `source: "./plugins/<name>"`.
- `plugins/<name>/`: one plugin: `.claude-plugin/plugin.json`, `hooks/`, `types/`, README, CHANGELOG.
- `LICENSE`: MIT, covers every plugin.

Adding a plugin: create `plugins/<name>/`, add an entry to `marketplace.json`, add a row to the root README.

## radio-multi (`plugins/radio-multi`)

`/radio-multi` opens a pane of radio stations; the chosen one opens in the default browser via an opener chain (`xdg-open`, `open`, `rundll32`). Stations can be added and deleted from the pane and persist in `$.store`.

- `hooks/register.tsx`: the whole mod: command registration, `command.run`, and the `ui.render` hook for the `Pane`.
- `types/index.d.ts`: `PluginState` contract for every `$.state` key the module uses.

## session-tree (`plugins/session-tree`)

`/tree` draws the current session and its forks as one tree, and Enter goes to a point in it. Every branch is a session file of its own: files are tied by the `forkedFrom` on a fork's copied rows (or, after a jump to the first prompt, by `derived-from` beside this mod's "cleared" row), and a jump is `$.session.load` (resume, then branch ahead of a prompt).

- `hooks/tree.ts`: pure logic, no `$`: parses transcripts, merges sessions, filters, plans a jump.
- `hooks/view.tsx`: what each key does and the drawing; pure too.
- `hooks/register.tsx`: the command, reading the files, the jump itself, and the `AbovePrompt` band. The prompt keeps the keyboard; a `ui.key` hook takes its keys while the band shows the tree (50 ms a key at most).
- `tests/tree.test.tsx`: run with `claude plugin test plugins/session-tree`.

## zed (`plugins/zed`)

`/zed` opens the session's project root (`$.session.root()`) with `zeditor`, falling back to `open -a Zed` (macOS).

- `hooks/register.tsx`: the whole mod. It keeps no state, so there is no `types/`.

## Rules of this API

- Helpers that receive `$` must be top-level function declarations, not closures inside `register`; `claude plugin validate` rejects `$` passed anywhere else.
- State a drawing reads lives in `$.state` (via `atom`/`read`/`update`), never in module variables. Persist across sessions with `$.store`.
- `Input` and `Select` don't exist on the `mobile` surface: narrow before using them.

## Checking changes

- `claude plugin validate .` (the marketplace) and `claude plugin validate plugins/<name>` (a plugin)
- `tsc -p plugins/<name>` (needs the engine-generated `.claude-plugin/types/` and `tsconfig.json`, present once the plugin has loaded; both gitignored)
- To try one live: `claude --plugin-dir plugins/<name>`, then `/radio-multi`.
