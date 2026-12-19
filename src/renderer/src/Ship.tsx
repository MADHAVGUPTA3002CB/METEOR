import { useEffect, useState } from 'react'
import type { ShipPreview, Task } from '../../preload'
import { Icon } from './Bits'
import { cleanError } from './lib'

// What shipping will do, and the buttons to do it. Used on Inbox cards and the task page.
export default function ShipPanel({ task, onShipped, extra }: { task: Task; onShipped?: (message: string) => void; extra?: React.ReactNode }) {
  const [p, setP] = useState<ShipPreview | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    setP(null)
    window.cc.shipPreview(task.id).then(setP)
  }, [task.id, task.updatedAt])

  const go = async () => {
    setBusy(true)
    setError(null)
    try {
      const r = await window.cc.ship(task.id)
      onShipped?.(r.message)
    } catch (e) {
      setError(cleanError(e))
    } finally {
      setBusy(false)
    }
  }

  const checks = task.checks ?? []
  const failed = checks.filter((c) => !c.ok).length
  const facts = [
    checks.length ? (failed ? `${failed} of ${checks.length} checks failed` : `Command Center ran ${checks.map((c) => c.name.toLowerCase()).join(', ')}: all passed`) : 'No checks were found for this project',
    task.review ? (task.review.verdict === 'approve' ? `A second engineer approved it${task.review.findings.length ? `, with ${task.review.findings.length} note${task.review.findings.length > 1 ? 's' : ''}` : ''}` : 'The second review asked for changes') : 'No second review was needed (low risk)',
    task.handover?.changes.length ? `${task.handover.changes.length} file${task.handover.changes.length > 1 ? 's' : ''} changed` : null
  ].filter(Boolean) as string[]

  return (
    <>
      <div style={{ padding: '14px 18px', borderRadius: 12, background: 'var(--soft)', display: 'grid', gap: 8 }}>
        {facts.map((f, i) => (
          <div key={i} style={{ display: 'flex', gap: 10 }}>
            <span style={{ flex: 'none', marginTop: 2 }}>{(i === 0 && failed) || (i === 1 && task.review?.verdict === 'changes') ? <Icon.cross /> : <Icon.check />}</span>
            <span>{f}</span>
          </div>
        ))}
      </div>
      <p className="small muted" style={{ margin: 0 }}>
        {!p ? 'Checking the repo…'
          : !p.ok ? p.reason
          : <>Pushes <code>{p.branch}</code> to {p.remote} and {p.viaApi ? 'opens' : 'starts'} a pull request into <code>{p.target}</code> on {p.providerName}
            {p.viaApi ? ' with the description already written.' : `. ${p.providerName}'s new pull request page opens with the description on your clipboard.`}
            {' '}Nothing is merged without you.{p.hasUncommitted ? ' The folder has changes that are not committed; those are not shipped.' : ''}</>}
      </p>
      <div className="actions">
        <button className="btn pri" onClick={go} disabled={busy || !p?.ok}>{busy ? 'Shipping…' : 'Ship it'}</button>
        {extra}
        <button className="btn ghost" onClick={() => window.cc.keepLocal(task.id)} disabled={busy}>Keep it local</button>
      </div>
      {error && <p className="err">{error}</p>}
    </>
  )
}
