import { useState } from 'react'
import type { Decision, Task } from '../../preload'
import { cleanError } from './lib'

export const RISK_LABEL = { low: 'Low risk', medium: 'Medium risk', high: 'High risk' } as const
export const RISK_COLOR = { low: '#2F8A5E', medium: '#B7791F', high: '#B5473A' } as const

export function RiskBadge({ risk }: { risk: 'low' | 'medium' | 'high' }) {
  return (
    <span className="state" style={{ color: RISK_COLOR[risk] }}>
      <span className="dot" aria-hidden="true" style={{ background: RISK_COLOR[risk] }} />
      {RISK_LABEL[risk]}
    </span>
  )
}

// The body and actions of a plan-approval card on Today.
export default function PlanCard({ decision, task, onDone }: { decision: Decision; task: Task | undefined; onDone: () => void }) {
  const [changing, setChanging] = useState(false)
  const [note, setNote] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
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

  return (
    <>
      <div>
        <h2 className="question">Approve the plan for “{task?.title ?? 'this task'}”?</h2>
        <p className="context">{plan?.summary ?? decision.context}</p>
      </div>
      {plan && (
        <div className="plan">
          <div style={{ display: 'flex', gap: 16, flexWrap: 'wrap' }}>
            <RiskBadge risk={plan.risk} />
            <span className="state muted">{plan.size[0].toUpperCase() + plan.size.slice(1)} change</span>
            {plan.areas.filter((a) => a !== 'other').length > 0 && <span className="state muted">Touches {plan.areas.filter((a) => a !== 'other').join(', ')}</span>}
          </div>
          <div>
            <h3 className="eyebrow">Approach</h3>
            <ol className="plan-steps">{plan.steps.map((s, i) => <li key={i}>{s}</li>)}</ol>
          </div>
          {plan.risks.length > 0 && (
            <div>
              <h3 className="eyebrow">Risks and how they're handled</h3>
              <ul className="plan-steps">{plan.risks.map((s, i) => <li key={i}>{s}</li>)}</ul>
            </div>
          )}
          <div>
            <h3 className="eyebrow">How it will be tested</h3>
            <p style={{ margin: 0 }}>{plan.testPlan}</p>
          </div>
          {plan.files.length > 0 && (
            <div>
              <h3 className="eyebrow">Files</h3>
              <div className="files">{plan.files.map((f) => <code key={f}>{f}</code>)}</div>
            </div>
          )}
        </div>
      )}
      {changing && (
        <label className="small" style={{ display: 'grid', gap: 6 }}>
          What should change?
          <textarea
            value={note}
            onChange={(e) => setNote(e.target.value)}
            rows={3}
            autoFocus
            placeholder="For example: keep the old endpoint working, and skip the UI part for now."
            style={{ font: 'inherit', padding: 10, borderRadius: 10, border: '1px solid var(--line)', resize: 'vertical' }}
          />
        </label>
      )}
      <div className="focus-foot" style={{ justifyContent: 'flex-end', gap: 8 }}>
        {changing ? (
          <>
            <button className="link" onClick={() => setChanging(false)} disabled={busy}>Cancel</button>
            <button className="primary" onClick={() => send(1)} disabled={busy || !note.trim()}>{busy ? 'Sending…' : 'Send changes'}</button>
          </>
        ) : (
          <>
            <button className="link" onClick={() => setChanging(true)} disabled={busy}>Ask for changes</button>
            <button className="primary" onClick={() => send(0)} disabled={busy}>{busy ? 'Sending…' : 'Approve plan'}</button>
          </>
        )}
      </div>
      {error && <p className="err">{error}</p>}
    </>
  )
}
