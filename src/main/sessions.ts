// "Pick up existing work": past Claude Code sessions on this Mac, through the Agent SDK's
// supported listSessions() / getSessionInfo(). Reads local transcripts; no model calls.

export interface ExistingSession {
  sessionId: string
  title: string
  firstPrompt: string | null
  cwd: string | null
  gitBranch: string | null
  lastModified: number
}

type Sdk = typeof import('@anthropic-ai/claude-agent-sdk')
let sdk: Promise<Sdk> | null = null
const loadSdk = () => (sdk ??= import('@anthropic-ai/claude-agent-sdk'))

const toSession = (s: {
  sessionId: string
  summary: string
  customTitle?: string
  firstPrompt?: string
  cwd?: string
  gitBranch?: string
  lastModified: number
}): ExistingSession => ({
  sessionId: s.sessionId,
  title: (s.customTitle || s.summary || s.firstPrompt || 'Untitled session').replace(/\s+/g, ' ').trim().slice(0, 140),
  firstPrompt: s.firstPrompt ?? null,
  cwd: s.cwd ?? null,
  gitBranch: s.gitBranch ?? null,
  lastModified: s.lastModified
})

export async function listExistingSessions(limit = 40): Promise<ExistingSession[]> {
  const { listSessions } = await loadSdk()
  // includeProgrammatic: false hides headless runs, including Command Center's own agents.
  const all = await listSessions({ limit, includeProgrammatic: false })
  return all.filter((s) => !s.archived).map(toSession)
}

export async function getExistingSession(sessionId: string): Promise<ExistingSession | undefined> {
  const { getSessionInfo } = await loadSdk()
  const s = await getSessionInfo(sessionId)
  return s ? toSession(s) : undefined
}
