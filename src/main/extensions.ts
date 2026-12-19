import { execFile } from 'node:child_process'

// Phase 9: official Claude Code plugins a person can switch on for Command Center's agents.
// They are installed into Claude Code but kept off there; each agent run switches on only the ones
// chosen, with --settings '{"enabledPlugins": {...}}'. So the person's own Claude Code is unchanged.

export interface Extension {
  id: string // plugin@marketplace
  name: string
  group: 'Code intelligence' | 'Engineering' | 'Security' | 'Testing and docs' | 'Learning'
  description: string
  needs?: { command: string; install: string } // a program the plugin runs
  outside?: string // the outside service it sends data to
}

const OFFICIAL = 'claude-plugins-official'
const ext = (name: string, rest: Omit<Extension, 'id' | 'name'> & { title: string }): Extension => ({
  id: `${name}@${OFFICIAL}`,
  name: rest.title,
  group: rest.group,
  description: rest.description,
  needs: rest.needs,
  outside: rest.outside
})

export const CATALOG: Extension[] = [
  ext('typescript-lsp', { title: 'TypeScript and JavaScript', group: 'Code intelligence', description: 'A language server, so agents see type errors as they edit and find exact definitions and usages.', needs: { command: 'typescript-language-server', install: 'npm install -g typescript-language-server typescript' } }),
  ext('pyright-lsp', { title: 'Python', group: 'Code intelligence', description: 'Pyright type checking and code navigation while agents edit Python.', needs: { command: 'pyright-langserver', install: 'npm install -g pyright' } }),
  ext('rust-analyzer-lsp', { title: 'Rust', group: 'Code intelligence', description: 'rust-analyzer, so agents see compile errors and navigate Rust code exactly.', needs: { command: 'rust-analyzer', install: 'rustup component add rust-analyzer' } }),
  ext('gopls-lsp', { title: 'Go', group: 'Code intelligence', description: 'gopls for Go: errors, definitions and refactoring.', needs: { command: 'gopls', install: 'go install golang.org/x/tools/gopls@latest' } }),
  ext('jdtls-lsp', { title: 'Java', group: 'Code intelligence', description: 'Eclipse JDT language server for Java projects.', needs: { command: 'jdtls', install: 'brew install jdtls' } }),
  ext('feature-dev', { title: 'Feature development', group: 'Engineering', description: 'Explores the codebase, designs the architecture and reviews, with specialist agents for each step.' }),
  ext('pr-review-toolkit', { title: 'Pull request review', group: 'Engineering', description: 'Specialist reviewers for tests, error handling, comments, types and code quality.' }),
  ext('code-simplifier', { title: 'Code simplifier', group: 'Engineering', description: 'Tidies recently changed code for clarity and consistency without changing what it does.' }),
  ext('security-guidance', { title: 'Security guidance', group: 'Security', description: 'Warns about risky patterns as agents edit, and reviews the change for injection, XSS, secrets and more.' }),
  ext('playwright', { title: 'Browser testing', group: 'Testing and docs', description: 'Lets agents open the app in a browser, click through it and take screenshots to test their work.', needs: { command: 'npx', install: 'Install Node.js' } }),
  ext('context7', { title: 'Current library docs', group: 'Testing and docs', description: 'Looks up up-to-date documentation for the libraries a project uses.', outside: 'Context7 (library names and questions, not your code)' }),
  ext('explanatory-output-style', { title: 'Explain the choices', group: 'Learning', description: 'Agents add short notes on why they made each implementation choice. Good for learning a codebase.' })
]

function run(binary: string, args: string[], path: string, timeout = 180000): Promise<{ ok: boolean; out: string; err: string }> {
  return new Promise((resolve) => {
    execFile(binary, args, { timeout, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, PATH: path } }, (e, out, err) =>
      resolve({ ok: !e, out: String(out), err: String(err) }))
  })
}

export class Extensions {
  private installed: Map<string, boolean> | null = null // id -> enabled in the person's own Claude Code

  constructor(private binary: string, private path: string) {}

  async refresh(): Promise<Map<string, boolean>> {
    const r = await run(this.binary, ['plugin', 'list', '--json'], this.path, 30000)
    const map = new Map<string, boolean>()
    try {
      for (const p of JSON.parse(r.out) as { id: string; enabled: boolean }[]) map.set(p.id, p.enabled)
    } catch {
      /* leave empty */
    }
    this.installed = map
    return map
  }

  async hasCommand(command: string): Promise<boolean> {
    return (await run('/bin/zsh', ['-c', `command -v ${command}`], this.path, 10000)).ok
  }

  // Installs the plugin if needed. If Command Center installed it, it is switched off in the person's
  // own Claude Code; one they already had is left exactly as it was.
  async ensureInstalled(id: string): Promise<void> {
    const map = this.installed ?? (await this.refresh())
    if (map.has(id)) return
    const r = await run(this.binary, ['plugin', 'install', id, '--json'], this.path)
    const line = r.out.trim().split('\n').pop() ?? ''
    let res: { outcome?: string; message?: string } = {}
    try { res = JSON.parse(line) } catch { /* not JSON */ }
    if (res.outcome !== 'ok') throw new Error(`Could not install ${id}: ${res.message ?? (r.err.trim() || r.out.trim()).slice(-300)}`)
    await run(this.binary, ['plugin', 'disable', id, '--scope', 'user', '--json'], this.path, 30000)
    await this.refresh()
  }

  // --settings for one agent run: the chosen plugins switched on, for this run only.
  settingsJson(ids: string[]): string | null {
    const known = new Set(CATALOG.map((e) => e.id))
    const on = ids.filter((id) => known.has(id))
    if (!on.length) return null
    return JSON.stringify({ enabledPlugins: Object.fromEntries(on.map((id) => [id, true])) })
  }
}
