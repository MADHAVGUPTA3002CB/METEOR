import { execFile } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { safeStorage } from 'electron'

// Phase 8: push a finished task's branch and open a pull request with the description the agent wrote.
// Only the person starts this (a button); agents are never allowed to push.

export type Provider = 'bitbucket-cloud' | 'bitbucket-server' | 'github' | 'gitlab' | 'other'

export interface Remote {
  provider: Provider
  host: string
  // Bitbucket Cloud: workspace; GitHub: owner; GitLab: group path; Bitbucket Server: project key (or ~user)
  owner: string
  repo: string
  webBase: string // https://host[/context]
}

export const PROVIDER_NAME: Record<Provider, string> = {
  'bitbucket-cloud': 'Bitbucket',
  'bitbucket-server': 'Bitbucket',
  github: 'GitHub',
  gitlab: 'GitLab',
  other: 'your git server'
}

// git@host:owner/repo.git · ssh://git@host:7999/proj/repo.git · https://user@host/scm/proj/repo.git · https://host/owner/repo
export function parseRemote(url: string): Remote | null {
  let host = ''
  let port = ''
  let path = ''
  let scheme = 'https'
  const scp = url.match(/^[^@/]+@([^:/]+):(?!\d+\/)(.+)$/)
  if (scp) {
    host = scp[1]
    path = scp[2]
  } else {
    try {
      const u = new URL(url)
      host = u.hostname
      port = u.port
      path = u.pathname.replace(/^\/+/, '')
      scheme = u.protocol === 'http:' ? 'http' : 'https'
      if (u.protocol === 'ssh:' || u.protocol === 'git:') scheme = 'https'
    } catch {
      return null
    }
  }
  path = path.replace(/\.git$/, '').replace(/\/+$/, '')
  if (!host || !path) return null
  const lower = host.toLowerCase()
  const webPort = scheme === 'http' && port ? `:${port}` : ''

  if (lower === 'bitbucket.org') {
    const [owner, repo] = path.split('/')
    return { provider: 'bitbucket-cloud', host, owner, repo, webBase: 'https://bitbucket.org' }
  }
  if (lower === 'github.com' || lower.startsWith('github.')) {
    const [owner, repo] = path.split('/')
    return { provider: 'github', host, owner, repo, webBase: `https://${host}` }
  }
  if (lower.includes('gitlab')) {
    const parts = path.split('/')
    return { provider: 'gitlab', host, owner: parts.slice(0, -1).join('/'), repo: parts[parts.length - 1], webBase: `${scheme}://${host}${webPort}` }
  }
  // Bitbucket Server / Data Center: http(s)://host[/context]/scm/PROJ/repo or ssh on port 7999.
  const scm = path.match(/^(.*?)\/?scm\/([^/]+)\/([^/]+)$/)
  if (scm || port === '7999' || lower.includes('bitbucket')) {
    const context = scm ? (scm[1] ? `/${scm[1]}` : '') : ''
    const [owner, repo] = scm ? [scm[2], scm[3]] : path.split('/').slice(-2)
    const webScheme = url.startsWith('http') ? scheme : 'https'
    return { provider: 'bitbucket-server', host, owner, repo, webBase: `${webScheme}://${host}${url.startsWith('http') ? webPort : ''}${context}` }
  }
  const parts = path.split('/')
  return { provider: 'other', host, owner: parts.slice(0, -1).join('/'), repo: parts[parts.length - 1], webBase: `${scheme}://${host}` }
}

// The "new pull request" page with as much filled in as the host allows.
export function newPullRequestUrl(r: Remote, branch: string, target: string, title: string, body: string): string | null {
  const q = encodeURIComponent
  const short = body.length > 6000 ? body.slice(0, 6000) + '\n…' : body
  switch (r.provider) {
    case 'bitbucket-cloud':
      return `${r.webBase}/${r.owner}/${r.repo}/pull-requests/new?source=${q(branch)}&dest=${q(target)}`
    case 'bitbucket-server': {
      const where = r.owner.startsWith('~') ? `users/${r.owner.slice(1)}` : `projects/${r.owner}`
      return `${r.webBase}/${where}/repos/${r.repo}/pull-requests?create&sourceBranch=${q(`refs/heads/${branch}`)}&targetBranch=${q(`refs/heads/${target}`)}`
    }
    case 'github':
      return `${r.webBase}/${r.owner}/${r.repo}/compare/${q(target)}...${q(branch)}?expand=1&title=${q(title)}&body=${q(short)}`
    case 'gitlab':
      return `${r.webBase}/${r.owner}/${r.repo}/-/merge_requests/new?merge_request[source_branch]=${q(branch)}&merge_request[target_branch]=${q(target)}&merge_request[title]=${q(title)}&merge_request[description]=${q(short)}`
    default:
      return null
  }
}

// ---- tokens for creating pull requests through the host's API ----

export interface HostToken { host: string; username?: string; token: string }

// Encrypted with the Keychain-backed safeStorage. Only hosts and usernames are ever shown back.
export class HostTokens {
  constructor(private file: string) {}
  private read(): HostToken[] {
    if (!existsSync(this.file) || !safeStorage.isEncryptionAvailable()) return []
    try {
      return JSON.parse(safeStorage.decryptString(readFileSync(this.file)))
    } catch {
      return []
    }
  }
  private write(list: HostToken[]): void {
    if (!safeStorage.isEncryptionAvailable()) throw new Error('This Mac cannot encrypt the token right now.')
    writeFileSync(this.file, safeStorage.encryptString(JSON.stringify(list)), { mode: 0o600 })
  }
  list(): { host: string; username?: string }[] {
    return this.read().map(({ host, username }) => ({ host, username }))
  }
  get(host: string): HostToken | undefined {
    return this.read().find((t) => t.host.toLowerCase() === host.toLowerCase())
  }
  set(t: HostToken): void {
    const host = t.host.trim().replace(/^https?:\/\//, '').replace(/\/.*$/, '')
    if (!host || !t.token.trim()) throw new Error('Give the host and the token.')
    this.write([...this.read().filter((x) => x.host.toLowerCase() !== host.toLowerCase()), { host, username: t.username?.trim() || undefined, token: t.token.trim() }])
  }
  remove(host: string): void {
    this.write(this.read().filter((x) => x.host.toLowerCase() !== host.toLowerCase()))
  }
}

// ---- git ----

function git(cwd: string, args: string[], path: string, timeout = 30000): Promise<{ ok: boolean; out: string; err: string }> {
  return new Promise((resolve) => {
    execFile('git', args, {
      cwd,
      timeout,
      maxBuffer: 4 * 1024 * 1024,
      env: { ...process.env, PATH: path, GIT_TERMINAL_PROMPT: '0', GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? 'ssh -o BatchMode=yes' }
    }, (e, out, err) => resolve({ ok: !e, out: String(out).trim(), err: String(err).trim() }))
  })
}

export interface ShipPreview {
  ok: boolean
  reason?: string // why it can't be shipped
  provider?: Provider
  providerName?: string
  remote?: string // owner/repo
  branch?: string
  target?: string
  commits?: number
  viaApi?: boolean // a token or gh is set up, so the pull request is created directly
  hasUncommitted?: boolean
}

interface ShipInput { worktree: string; branch: string; repoPath: string; path: string }

async function targetBranch(i: ShipInput): Promise<string> {
  const head = await git(i.worktree, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'], i.path)
  if (head.ok && head.out.startsWith('origin/')) return head.out.slice('origin/'.length)
  for (const b of ['main', 'master', 'develop']) {
    if ((await git(i.worktree, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${b}`], i.path)).ok) return b
  }
  const cur = await git(i.repoPath, ['rev-parse', '--abbrev-ref', 'HEAD'], i.path)
  return cur.ok && cur.out !== 'HEAD' ? cur.out : 'main'
}

async function ghReady(path: string, cwd: string): Promise<boolean> {
  return new Promise((resolve) => execFile('gh', ['auth', 'status'], { cwd, timeout: 10000, env: { ...process.env, PATH: path } }, (e) => resolve(!e)))
}

export async function previewShip(i: ShipInput, tokens: HostTokens): Promise<ShipPreview> {
  if (!i.branch.startsWith('cc/')) return { ok: false, reason: 'Only branches Command Center created (cc/…) can be shipped from here. Push this one yourself.' }
  if (!existsSync(i.worktree)) return { ok: false, reason: "The task's folder is gone." }
  const url = await git(i.worktree, ['remote', 'get-url', 'origin'], i.path)
  if (!url.ok || !url.out) return { ok: false, reason: 'This repo has no remote called origin, so there is nowhere to push.' }
  const r = parseRemote(url.out)
  const target = await targetBranch(i)
  const ahead = await git(i.worktree, ['rev-list', '--count', `${target}..HEAD`], i.path)
  const aheadRemote = await git(i.worktree, ['rev-list', '--count', `origin/${target}..HEAD`], i.path)
  const commits = Number((aheadRemote.ok ? aheadRemote.out : ahead.out) || 0)
  const status = await git(i.worktree, ['status', '--porcelain', '--untracked-files=no'], i.path)
  const viaApi = !!r && ((r.provider !== 'github' && r.provider !== 'other' && !!tokens.get(r.host)) || (r.provider === 'github' && (await ghReady(i.path, i.worktree))))
  return {
    ok: commits > 0,
    reason: commits > 0 ? undefined : `There are no commits on ${i.branch} that ${target} doesn't already have.`,
    provider: r?.provider ?? 'other',
    providerName: PROVIDER_NAME[r?.provider ?? 'other'],
    remote: r ? `${r.owner}/${r.repo}` : url.out,
    branch: i.branch,
    target,
    commits,
    viaApi,
    hasUncommitted: !!status.out
  }
}

export interface ShipResult { prUrl: string | null; openUrl: string | null; provider: Provider; target: string; message: string }

export async function ship(i: ShipInput, pr: { title: string; body: string }, tokens: HostTokens): Promise<ShipResult> {
  const p = await previewShip(i, tokens)
  if (!p.ok) throw new Error(p.reason)
  if (p.hasUncommitted) throw new Error('The agent left changes that are not committed. Ask for changes, or commit them in the folder, then ship.')
  const target = p.target!
  const push = await git(i.worktree, ['push', '-u', 'origin', i.branch], i.path, 180000)
  if (!push.ok) {
    const why = push.err.split('\n').filter((l) => /denied|error|fatal|reject|could not|unable|permission|authentication/i.test(l)).slice(-3).join(' ') || push.err.slice(-300)
    throw new Error(`Pushing failed: ${why}`)
  }
  const url = (await git(i.worktree, ['remote', 'get-url', 'origin'], i.path)).out
  const r = parseRemote(url)
  if (!r) return { prUrl: null, openUrl: null, provider: 'other', target, message: `Pushed ${i.branch}.` }

  // The push already happened: a failed API call falls back to the host's own page, never to an error.
  let problem = ''
  try {
    const created = await createPullRequest(r, i, target, pr, tokens)
    if (created) return { prUrl: created, openUrl: created, provider: r.provider, target, message: `Pushed ${i.branch} and opened a pull request into ${target}.` }
  } catch (e) {
    problem = ` ${e instanceof Error ? e.message : String(e)}`
  }
  const page = newPullRequestUrl(r, i.branch, target, pr.title, pr.body)
  return {
    prUrl: null,
    openUrl: page,
    provider: r.provider,
    target,
    message: (page
      ? `Pushed ${i.branch}. ${PROVIDER_NAME[r.provider]}'s new pull request page is open, and the description is on your clipboard.`
      : `Pushed ${i.branch}.`) + problem
  }
}

async function createPullRequest(r: Remote, i: ShipInput, target: string, pr: { title: string; body: string }, tokens: HostTokens): Promise<string | null> {
  if (r.provider === 'github') {
    if (!(await ghReady(i.path, i.worktree))) return null
    return new Promise((resolve, reject) => {
      const child = execFile('gh', ['pr', 'create', '--head', i.branch, '--base', target, '--title', pr.title, '--body-file', '-'],
        { cwd: i.worktree, timeout: 60000, env: { ...process.env, PATH: i.path } },
        (e, out, err) => {
          const link = String(out).match(/https:\/\/\S+/)?.[0]
          if (link) resolve(link)
          else if (/already exists/.test(String(err))) resolve(String(err).match(/https:\/\/\S+/)?.[0] ?? null)
          else reject(new Error(`GitHub did not open the pull request: ${String(err).trim().slice(-300)}`))
        })
      child.stdin?.end(pr.body)
    })
  }
  const t = tokens.get(r.host)
  if (!t) return null
  let endpoint: string
  let headers: Record<string, string>
  let body: unknown
  let linkOf: (j: any) => string | undefined
  if (r.provider === 'bitbucket-cloud') {
    endpoint = `https://api.bitbucket.org/2.0/repositories/${r.owner}/${r.repo}/pullrequests`
    headers = { Authorization: `Basic ${Buffer.from(`${t.username ?? ''}:${t.token}`).toString('base64')}` }
    body = { title: pr.title, description: pr.body, source: { branch: { name: i.branch } }, destination: { branch: { name: target } }, close_source_branch: true }
    linkOf = (j) => j?.links?.html?.href
  } else if (r.provider === 'bitbucket-server') {
    const where = r.owner.startsWith('~') ? `users/${r.owner.slice(1)}` : `projects/${r.owner}`
    endpoint = `${r.webBase}/rest/api/1.0/${where}/repos/${r.repo}/pull-requests`
    headers = { Authorization: `Bearer ${t.token}` }
    body = { title: pr.title, description: pr.body, fromRef: { id: `refs/heads/${i.branch}` }, toRef: { id: `refs/heads/${target}` } }
    linkOf = (j) => j?.links?.self?.[0]?.href
  } else if (r.provider === 'gitlab') {
    endpoint = `${r.webBase}/api/v4/projects/${encodeURIComponent(`${r.owner}/${r.repo}`)}/merge_requests`
    headers = { 'PRIVATE-TOKEN': t.token }
    body = { source_branch: i.branch, target_branch: target, title: pr.title, description: pr.body, remove_source_branch: true }
    linkOf = (j) => j?.web_url
  } else {
    return null
  }
  const res = await fetch(endpoint, { method: 'POST', headers: { ...headers, 'Content-Type': 'application/json', Accept: 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(30000) })
  const text = await res.text()
  let j: any = null
  try { j = JSON.parse(text) } catch { /* not JSON */ }
  if (res.ok && linkOf(j)) return linkOf(j)!
  const detail = j?.error?.message ?? j?.errors?.[0]?.message ?? j?.message ?? text.slice(0, 200)
  throw new Error(`${PROVIDER_NAME[r.provider]} did not create it (${res.status}: ${detail}). Check the token in Settings → Shipping.`)
}
