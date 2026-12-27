import type { Register } from 'claude-code'

// zeditor is Zed's CLI on Arch-based Linux; `open -a` is macOS and needs no CLI installed.
const OPENERS = [['zeditor'], ['open', '-a', 'Zed']]

export const register: Register = on => {
  on('session.start', async ($, e, next) => {
    await $.command.register({ name: 'zed', description: 'Open the current project in Zed' })
    return next(e)
  })

  on('command.run', { command: 'zed' }, async $ => {
    const dir = await $.session.root()
    const failures: string[] = []
    for (const argv of OPENERS) {
      try {
        const { exitCode, stderr } = await $.process.run([...argv, dir])
        if (exitCode === 0) return { text: `Opened ${dir} in Zed.` }
        failures.push(`${argv[0]} exited ${exitCode}: ${stderr.trim()}`)
      } catch (err) {
        failures.push(`${argv[0]}: ${err instanceof Error ? err.message : String(err)}`)
      }
    }
    return { text: `Could not open Zed. ${failures.join('; ')}` }
  })
}
