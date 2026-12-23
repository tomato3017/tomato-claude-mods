# session-tree

A [Claude Code](https://claude.com/claude-code) mod, after the `/tree` of the Pi coding agent. `/tree` shows the current session and all its forks as one tree, and takes you to any point in it.

## Install

```
/plugin install session-tree --marketplace tomato3017/tomato-claude-mods
```

Answer `y` to add the marketplace, then choose a scope.

## Usage

Run `/tree` between turns. The tree comes up above the prompt, with the conversation still in view.

| Key | Action |
| --- | --- |
| Up/Down, PgUp/PgDn, Home/End | Move |
| Type | Search (Backspace deletes) |
| Left/Right | Switch filter: default, no tools, prompts only |
| Enter | Go to the selected row |
| Esc | Close |

- **Enter on a prompt** branches just ahead of it and puts its text in the prompt box to edit.
- **Enter on a reply or tool call** continues from the end of that turn. At the end of a branch it resumes that session and makes no copy.
- **Enter on a `⎇` row** resumes that branch. Every branch ends in one with its title, or its first prompt if it has none, so a branch you just made with `/branch` shows before you send anything in it.
- **When you leave work behind**, Enter again goes without a summary, and `s` has the model summarize that work and adds the summary to the branch you enter. The summary is one model call over the conversation.

## Limits

- Dimmed prompts and replies are view only: paths `/rewind` left inside a session, and everything ahead of a compaction.
- Only the conversation moves. Your files stay as they are.
- Each new branch is a session of its own, so it is listed in `/resume`.
- Going to the very first prompt starts over in a new branch from the top of the tree. A plain `/clear` starts a separate tree.
- Search looks at the first 200 characters of each message.
- Terminal only.

## Development

```
claude plugin validate .
claude plugin test .
claude --plugin-dir .      # then /tree
```

## License

MIT
