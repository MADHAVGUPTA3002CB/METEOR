import { useEffect, useState } from 'react'
import type { ActivityItem, Task, TaskDiff } from '../../preload'
import { RiskBadge } from './PlanCard'

type Tab = 'handover' | 'changes' | 'activity'

export default function TaskDetails({ task }: { task: Task }) {
  const hasHandover = Boolean(task.handover || task.checks?.length || task.review || task.plan)
  const [tab, setTab] = useState<Tab>(hasHandover ? 'handover' : 'activity')
  return (
    <div className="details">
      <nav className="seg seg-small" aria-label="Task details">
        {hasHandover && <button aria-current={tab === 'handover' ? 'page' : undefined} onClick={() => setTab('handover')}>Handover</button>}
        {task.worktree && <button aria-current={tab === 'changes' ? 'page' : undefined} onClick={() => setTab('changes')}>Changes</button>}
        <button aria-current={tab === 'activity' ? 'page' : undefined} onClick={() => setTab('activity')}>Activity</button>
      </nav>
      {tab === 'handover' && <Handover task={task} />}
      {tab === 'changes' && <Changes task={task} />}
      {tab === 'activity' && <Activity task={task} />}
    </div>
  )
}

function Handover({ task }: { task: Task }) {
  const h = task.handover
  const [copied, setCopied] = useState(false)
  return (
    <div className="handover">
      {h ? (
        <>
          <div style={{ display: 'flex', justifyContent: 'space-between', gap: 16, alignItems: 'baseline', flexWrap: 'wrap' }}>
            <p style={{ margin: 0, flex: '1 1 320px' }}>{h.summary}</p>
            <RiskBadge risk={task.risk ?? h.risk} />
          </div>
        </>
      ) : (
        task.status !== 'done' && <p className="muted" style={{ margin: 0 }}>The handover appears here when the agent finishes.</p>
      )}

      {task.checks && task.checks.length > 0 && (
        <section>
          <h3 className="eyebrow">Checked by Command Center</h3>
          {task.checks.map((c, i) => (
            <details key={i} className="check" open={!c.ok}>
              <summary>
                <span aria-hidden="true" style={{ color: c.ok ? '#2F8A5E' : '#B5473A', fontWeight: 700 }}>{c.ok ? '✓' : '✕'}</span>
                <span style={{ fontWeight: 500 }}>{c.name}</span>
                <code>{c.command}</code>
                <span className="muted small">{c.ok ? 'passed' : 'failed'} · {Math.max(1, Math.round(c.ms / 1000))}s</span>
              </summary>
              {c.output && <pre className="output">{c.output}</pre>}
            </details>
          ))}
        </section>
      )}
      {task.stage === 'checking' && <p className="small muted" style={{ margin: 0 }}>Running the project's checks…</p>}

      {(task.review || task.stage === 'reviewing') && (
        <section>
          <h3 className="eyebrow">Second review</h3>
          {task.review ? (
            <>
              <p style={{ margin: '0 0 6px' }}>
                <span style={{ fontWeight: 600, color: task.review.verdict === 'approve' ? '#2F8A5E' : '#B5473A' }}>
                  {task.review.verdict === 'approve' ? 'Approved. ' : 'Changes requested. '}
                </span>
                {task.review.summary}
              </p>
              {task.review.findings.length > 0 && (
                <ul className="findings">
                  {task.review.findings.map((f, i) => (
                    <li key={i}>
                      <span className={`sev sev-${f.severity}`}>{f.severity === 'must-fix' ? 'Must fix' : f.severity === 'should-fix' ? 'Should fix' : 'Nit'}</span>
                      <span>
                        {f.file && <code>{f.file}</code>} {f.issue}
                        {f.suggestion && <span className="muted"> {f.suggestion}</span>}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              {task.fixRounds > 0 && task.status === 'done' && <p className="small muted" style={{ margin: 0 }}>The agent made {task.fixRounds} round{task.fixRounds > 1 ? 's' : ''} of fixes after checks or review.</p>}
            </>
          ) : (
            <p className="small muted" style={{ margin: 0 }}>A second engineer is reviewing the change…</p>
          )}
        </section>
      )}

      {h && (
        <>
          <section>
            <h3 className="eyebrow">How to check it yourself</h3>
            <p style={{ margin: 0, whiteSpace: 'pre-wrap' }}>{h.howToTest}</p>
          </section>
          {h.risksRemaining.length > 0 && (
            <section>
              <h3 className="eyebrow">Worth knowing</h3>
              <ul className="plan-steps">{h.risksRemaining.map((r, i) => <li key={i}>{r}</li>)}</ul>
            </section>
          )}
          {h.changes.length > 0 && (
            <section>
              <h3 className="eyebrow">What changed</h3>
              <ul className="changes">
                {h.changes.map((c, i) => (
                  <li key={i}><code>{c.file}</code><span>{c.why}</span></li>
                ))}
              </ul>
            </section>
          )}
          <details>
            <summary className="eyebrow" style={{ cursor: 'pointer' }}>Pull request description</summary>
            <div style={{ display: 'grid', gap: 8, marginTop: 8 }}>
              <strong>{h.prTitle}</strong>
              <pre className="output" style={{ whiteSpace: 'pre-wrap' }}>{h.prDescription}</pre>
              <span>
                <button
                  className="link"
                  onClick={async () => {
                    await navigator.clipboard.writeText(`${h.prTitle}\n\n${h.prDescription}`)
                    setCopied(true)
                    setTimeout(() => setCopied(false), 1500)
                  }}
                >
                  {copied ? 'Copied' : 'Copy'}
                </button>
              </span>
            </div>
          </details>
        </>
      )}

      {task.plan && (
        <details>
          <summary className="eyebrow" style={{ cursor: 'pointer' }}>The plan{task.plan.autoApproved ? ' (small and low-risk, went ahead on its own)' : ''}</summary>
          <div style={{ marginTop: 8 }}>
            <p style={{ margin: '0 0 6px' }}>{task.plan.summary}</p>
            <ol className="plan-steps">{task.plan.steps.map((s, i) => <li key={i}>{s}</li>)}</ol>
            <p className="small muted" style={{ margin: '6px 0 0' }}>Testing: {task.plan.testPlan}</p>
          </div>
        </details>
      )}
    </div>
  )
}

function Changes({ task }: { task: Task }) {
  const [d, setD] = useState<TaskDiff | null | undefined>(undefined)
  useEffect(() => {
    window.cc.diff(task.id).then(setD)
  }, [task.id, task.updatedAt])
  if (d === undefined) return <p className="small muted">Loading…</p>
  if (!d || (!d.diff && !d.untracked.length)) return <p className="small muted">No changes yet.</p>
  return (
    <div style={{ display: 'grid', gap: 8 }}>
      <pre className="output stat">{d.stat}</pre>
      {d.untracked.length > 0 && <p className="small muted" style={{ margin: 0 }}>New files not yet committed: {d.untracked.join(', ')}</p>}
      <pre className="diff" aria-label="Code changes">
        {d.diff.split('\n').map((l, i) => {
          const cls = l.startsWith('diff --git') ? 'dh' : l.startsWith('@@') ? 'dm' : l.startsWith('+') && !l.startsWith('+++') ? 'da' : l.startsWith('-') && !l.startsWith('---') ? 'dd' : ''
          if (l.startsWith('index ') || l.startsWith('+++') || l.startsWith('---')) return null
          return (
            <span key={i} className={cls}>
              {cls === 'dh' ? l.replace(/^diff --git a\/(.*) b\/.*$/, '$1') : l}
              {'\n'}
            </span>
          )
        })}
      </pre>
      {d.truncated && <p className="small muted" style={{ margin: 0 }}>The change is too large to show in full here. Open the folder to see everything.</p>}
    </div>
  )
}

const KIND_LABEL: Record<ActivityItem['kind'], string> = {
  say: 'Claude',
  tool: 'Action',
  decision: 'Asked',
  progress: 'Progress',
  result: 'Summary',
  error: 'Problem',
  info: 'Info'
}

function Activity({ task }: { task: Task }) {
  const [items, setItems] = useState<ActivityItem[] | null>(null)
  useEffect(() => {
    window.cc.activity(task.id).then(setItems)
  }, [task.id, task.updatedAt, task.status])
  if (!items) return <div className="activity muted">Loading…</div>
  if (!items.length) return <div className="activity muted">No activity yet.</div>
  return (
    <div className="activity">
      <ul>
        {items.map((a, i) => (
          <li key={i}>
            <span className="kind" style={{ color: a.kind === 'error' ? '#9B3A33' : undefined }}>{KIND_LABEL[a.kind]}</span>
            <span style={{ overflowWrap: 'anywhere' }}>{a.text}</span>
          </li>
        ))}
      </ul>
    </div>
  )
}
