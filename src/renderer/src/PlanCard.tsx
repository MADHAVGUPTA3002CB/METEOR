import { useState } from 'react'
import type { Decision, Task } from '../../preload'
import { Icon, RiskBadge } from './Bits'
import { cleanError } from './lib'

export { RiskBadge }

// The body and actions of a plan-approval card in the Inbox. Long plans fold into sections.
export default function PlanCard({ decision, task, onDone }: { decision: Decision; task: Task | undefined; onDone: () => void }) {
  const [changing, setChanging] = useState(false)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [open, setOpen] = useState<Record<string, boolean>>({ approach: true })
  const plan = task?.plan

  const send = async (choice: number) => {
    setBusy(true)
    setError(null)
    try {
      await window.cc.decide(decision.id, choice, note)
      onDone()
    } catch (e) {
      setError(cleanError(e))
    } finally {
      setBusy(false)
    }
  }

  const areas = plan?.areas.filter((a) => a !== 'other') ?? []
  const sections = plan
    ? [
        { key: 'approach', title: 'Approach', count: plan.steps.length, body: <ol className="sec-body">{plan.steps.map((s, i) => <li key={i}>{s}</li>)}</ol> },
        { key: 'risks', title: "Risks and how they're handled", count: plan.risks.length, body: <ul className="sec-body">{plan.risks.map((s, i) => <li key={i}>{s}</li>)}</ul> },
        { key: 'tests', title: 'How it will be tested', count: plan.testPlan ? 1 : 0, body: <p className="sec-body" style={{ marginTop: 0 }}>{plan.testPlan}</p> },
        { key: 'files', title: 'Files it expects to change', count: plan.files.length, body: <div className="sec-body files">{plan.files.map((f) => <code key={f}>{f}</code>)}</div> }
      ].filter((s) => s.count > 0)
    : []

  return (
    <>
      <div>
        <h2 className="question">Approve the plan for “{task?.title ?? 'this task'}”?</h2>
        <p className="context">{plan?.summary ?? decision.context}</p>
      </div>
      {plan && (
        <>
          <div className="chips" style={{ marginTop: 0 }}>
            <RiskBadge risk={plan.risk} />
            <span className="chip">{plan.size[0].toUpperCase() + plan.size.slice(1)} change</span>
            {areas.length > 0 && <span className="chip">Touches {areas.join(', ')}</span>}
          </div>
          <div className="sections">
            {sections.map((s) => (
              <div key={s.key}>
                <button className="sec-head" aria-expanded={!!open[s.key]} onClick={() => setOpen((o) => ({ ...o, [s.key]: !o[s.key] }))}>
                  <Icon.chevron />
                  <span style={{ flex: 1 }}>{s.title}</span>
                  {s.key !== 'tests' && <span className="small muted">{s.count} {s.count === 1 ? 'item' : 'items'}</span>}
                </button>
                {open[s.key] && s.body}
              </div>
            ))}
          </div>
        </>
      )}
      {changing && (
        <label className="small" style={{ display: 'grid', gap: 6, fontWeight: 500 }}>
          What should change?
          <textarea
            className="field"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={3}
            autoFocus
            placeholder="For example: keep the old endpoint working, and skip the UI part for now."
          />
        </label>
      )}
      <div className="actions">
        {changing ? (
          <>
            <button className="btn pri" onClick={() => send(1)} disabled={busy || !note.trim()}>{busy ? 'Sending…' : 'Send to the agent'}</button>
            <button className="btn ghost" onClick={() => setChanging(false)} disabled={busy}>Cancel</button>
          </>
        ) : (
          <>
            <button className="btn pri" onClick={() => send(0)} disabled={busy}>{busy ? 'Sending…' : 'Approve plan'}</button>
            <button className="btn" onClick={() => setChanging(true)} disabled={busy}>Ask for changes</button>
          </>
        )}
      </div>
      {error && <p className="err">{error}</p>}
    </>
  )
}
