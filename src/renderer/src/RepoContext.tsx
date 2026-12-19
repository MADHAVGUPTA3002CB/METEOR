import { useEffect, useState } from 'react'
import type { ContextSummary } from '../../preload'

// One quiet line: what agents know about this repo, and a way to refresh it.
export default function RepoContext({ projectId }: { projectId: string }) {
  const [c, setC] = useState<ContextSummary | null>(null)
  const load = () => window.cc.projectContext(projectId).then(setC)
  useEffect(() => {
    load()
    return window.cc.onContextChanged(load)
  }, [projectId])

  if (!c) return null
  const refresh = async () => {
    setC({ status: 'building' })
    setC(await window.cc.refreshContext(projectId))
  }

  let text: string
  if (c.status === 'building') text = 'Reading the repo…'
  else if (c.status === 'failed') text = `Could not read the repo: ${c.error}`
  else if (c.status === 'none') text = 'Agents will read the repo when the first task starts.'
  else {
    const what = [...(c.languages ?? []).slice(0, 3), ...(c.frameworks ?? []).slice(0, 3)].join(', ')
    const cmds = Object.keys(c.commands ?? {}).filter((k) => ['build', 'test', 'lint', 'typecheck'].includes(k))
    text =
      `Agents know this repo: ${c.files?.toLocaleString()} files${what ? ` · ${what}` : ''}` +
      (cmds.length ? ` · can ${cmds.join(', ')}` : ' · no test command found') +
      (c.agentDocs?.length ? ` · follows ${c.agentDocs.join(', ')}` : '')
  }

  return (
    <div className="small muted" style={{ display: 'flex', gap: 12, alignItems: 'baseline', justifyContent: 'space-between', margin: '0 0 8px' }}>
      <span>{text}</span>
      {c.status !== 'building' && (
        <button className="plain small" onClick={refresh} style={{ color: 'var(--accent)', whiteSpace: 'nowrap' }}>
          {c.status === 'ready' ? 'Read again' : 'Read now'}
        </button>
      )}
    </div>
  )
}
