import { execFile } from 'node:child_process'
import { chmodSync, existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { safeStorage, shell } from 'electron'

const run = promisify(execFile)

export interface AccountStatus {
  loggedIn: boolean
  authMethod?: string // e.g. "claude.ai", "console"
  subscriptionType?: string // e.g. "pro", "max"
  email?: string
  orgName?: string
  error?: string
}

// Claude Code's own sign-in state (`claude auth status --json`). No model call, no usage.
export async function accountStatus(binary: string | undefined): Promise<AccountStatus> {
  if (!binary) return { loggedIn: false, error: 'Claude Code is not installed.' }
  try {
    const { stdout } = await run(binary, ['auth', 'status', '--json'], { timeout: 15000 })
    const s = JSON.parse(stdout)
    return {
      loggedIn: Boolean(s.loggedIn),
      authMethod: s.authMethod,
      subscriptionType: s.subscriptionType,
      email: s.email,
      orgName: s.orgName
    }
  } catch (err) {
    return { loggedIn: false, error: String(err).slice(0, 300) }
  }
}

// Sign-in happens in Claude Code itself: open Terminal running `claude auth login`,
// which opens the browser. Command Center never sees the password or token.
export function openSignIn(binary: string, tmpDir: string): void {
  const script = join(tmpDir, 'claude-sign-in.command')
  writeFileSync(
    script,
    `#!/bin/zsh\nclear\necho "Signing in to Claude for Command Center…"\necho\n"${binary}" auth login --claudeai\necho\necho "Done. You can close this window and go back to Command Center."\n`
  )
  chmodSync(script, 0o755)
  shell.openPath(script)
}

// ---- Optional Anthropic API key (for sharing the app with others) ----
// Stored encrypted with the macOS Keychain-backed safeStorage; only ever passed to
// the claude process as ANTHROPIC_API_KEY.
export class ApiKeyStore {
  constructor(private file: string) {}

  has(): boolean {
    return existsSync(this.file)
  }

  get(): string | null {
    if (!this.has() || !safeStorage.isEncryptionAvailable()) return null
    try {
      return safeStorage.decryptString(readFileSync(this.file))
    } catch {
      return null
    }
  }

  set(key: string): void {
    const k = key.trim()
    if (!/^sk-ant-[A-Za-z0-9_-]{20,}$/.test(k)) throw new Error('That does not look like an Anthropic API key (it starts with sk-ant-).')
    if (!safeStorage.isEncryptionAvailable()) throw new Error('Secure storage is not available on this Mac.')
    writeFileSync(this.file, safeStorage.encryptString(k), { mode: 0o600 })
  }

  clear(): void {
    if (this.has()) unlinkSync(this.file)
  }
}
