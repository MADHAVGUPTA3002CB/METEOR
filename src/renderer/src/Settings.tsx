import { useCallback, useEffect, useRef, useState } from 'react'
import type { Account, AppState, Settings as SettingsT, SystemStatus } from '../../preload'
import { cleanError } from './lib'
import ModelsCard from './ModelsCard'

export type SettingsSection = 'account' | 'models' | 'agents' | 'data'
const SECTIONS: [SettingsSection, string][] = [['account', 'Account'], ['models', 'Your AI models'], ['agents', 'How agents work'], ['data', 'Data']]

export default function Settings({ state, status, section, onSection, onAccountChanged, onReplaySetup }: {
  state: AppState
  status: SystemStatus | null
  section: SettingsSection
  onSection: (s: SettingsSection) => void
  onAccountChanged: () => void
  onReplaySetup: () => void
}) {
  const [settings, setSettings] = useState<SettingsT | null>(null)
  useEffect(() => { window.cc.getSettings().then(setSettings) }, [])
  const update = async (next: Partial<SettingsT>) => {
    setSettings(await window.cc.setSettings(next))
    onAccountChanged()
  }

  return (
    <div className="page">
      <h1 className="h1">Settings</h1>
      <div className="settings">
        <nav aria-label="Settings sections">
          {SECTIONS.map(([k, label]) => (
            <button key={k} className={`nav ${section === k ? 'on' : ''}`} aria-current={section === k ? 'page' : undefined} onClick={() => onSection(k)}>{label}</button>
          ))}
        </nav>
        <div>
          {section === 'account' && <AccountSection settings={settings} update={update} onAccountChanged={onAccountChanged} />}
          {section === 'models' && (
            <>
              <h2 className="h2">Your AI models</h2>
              <p className="muted" style={{ margin: 0 }}>
                Models you host yourself or your company provides: vLLM, Ollama, LM Studio, or any server with an OpenAI-compatible
                API. Claude stays in charge: it hands them focused jobs, such as tests, docs and summaries, then checks their work. A
                server is used only while it can be reached, so an office-only server is simply skipped elsewhere.
              </p>
              <ModelsCard />
            </>
          )}
          {section === 'agents' && (
            <>
              <h2 className="h2">How agents work</h2>
              <p className="muted" style={{ margin: 0 }}>Every task follows the same routine: plan, build, checks, review, ship. You choose how often plans come to you.</p>
              <h3 style={{ margin: '8px 0 0', fontSize: 15 }}>Plans</h3>
              <div className="options" role="group" aria-label="Plans">
                {([
                  ['risky', 'Ask me only for risky or large plans', 'Recommended. Small, low-risk plans that touch no payments, databases or security go ahead on their own.'],
                  ['all', 'Ask me for every plan', 'Nothing is built until you approve its plan.']
                ] as const).map(([k, label, detail]) => (
                  <button key={k} className="option" aria-pressed={settings?.planApproval === k} onClick={() => update({ planApproval: k })}>
                    <span className="ring" />
                    <span><span className="l">{label}</span><span className="t">{detail}</span></span>
                  </button>
                ))}
              </div>
              <h3 style={{ margin: '12px 0 0', fontSize: 15 }}>Always on</h3>
              <ul className="muted" style={{ margin: 0, paddingLeft: 20, display: 'grid', gap: 4 }}>
                <li>Command Center runs your project's type checks, lint and tests itself after every task, and sends failures back once.</li>
                <li>A second engineer reviews medium and high-risk changes, and anything touching payments, databases or security.</li>
                <li>Agents work on their own branches. They never push or touch your main branch.</li>
              </ul>
            </>
          )}
          {section === 'data' && <DataSection state={state} status={status} onReplaySetup={onReplaySetup} />}
        </div>
      </div>
    </div>
  )
}

function AccountSection({ settings, update, onAccountChanged }: {
  settings: SettingsT | null
  update: (next: Partial<SettingsT>) => Promise<void>
  onAccountChanged: () => void
}) {
  const [account, setAccount] = useState<Account | null>(null)
  const [waiting, setWaiting] = useState(false)
  const [key, setKey] = useState('')
  const [msg, setMsg] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const poll = useRef<ReturnType<typeof setInterval> | null>(null)

  const refresh = useCallback(async () => {
    const a = await window.cc.account()
    setAccount(a)
    onAccountChanged()
    return a
  }, [onAccountChanged])

  useEffect(() => {
    refresh()
    return () => { if (poll.current) clearInterval(poll.current) }
  }, [])

  const signIn = async () => {
    setError(null)
    try {
      await window.cc.signIn()
      setWaiting(true)
      let tries = 0
      if (poll.current) clearInterval(poll.current)
      poll.current = setInterval(async () => {
        tries++
        const a = await refresh()
        if (a.loggedIn || tries > 60) {
          clearInterval(poll.current!)
          setWaiting(false)
        }
      }, 3000)
    } catch (e) {
      setError(cleanError(e))
    }
  }

  const saveKey = async () => {
    setError(null)
    setMsg(null)
    try {
      await window.cc.setApiKey(key)
      setKey('')
      setMsg('Key saved. It is encrypted on this Mac and only passed to Claude Code.')
      refresh()
    } catch (e) {
      setError(cleanError(e))
    }
  }

  const plan = account?.subscriptionType ? `Claude ${account.subscriptionType[0].toUpperCase()}${account.subscriptionType.slice(1)}` : null
  const initials = (account?.email ?? '?').slice(0, 2).toUpperCase()

  return (
    <>
      <h2 className="h2">Account</h2>
      <div className="card" style={{ display: 'flex', alignItems: 'center', gap: 14, padding: '18px 20px' }}>
        {!account ? (
          <span className="muted">Checking…</span>
        ) : account.loggedIn ? (
          <>
            <span className="avatar" style={{ width: 40, height: 40 }}>{initials}</span>
            <span style={{ flex: 1, minWidth: 0 }}>
              <span className="label" style={{ display: 'block' }}>Signed in to Claude{plan ? ` · ${plan}` : ''}</span>
              <span className="detail" style={{ display: 'block' }}>
                {[account.email, account.orgName].filter(Boolean).join(' · ')}.{' '}
                {account.agentsAtOnce === 1
                  ? 'One agent works at a time on your plan; the rest wait their turn.'
                  : `Up to ${account.agentsAtOnce} agents work side by side.`}
              </span>
            </span>
            <button className="btn" onClick={signIn}>Switch account</button>
          </>
        ) : (
          <>
            <span style={{ flex: 1 }}>
              <span className="label" style={{ display: 'block' }}>Not signed in</span>
              <span className="detail" style={{ display: 'block' }}>
                {waiting ? 'Finish signing in in the browser window. This updates by itself.'
                  : 'Sign in with your Claude account. Claude Code handles the sign-in; Command Center never sees your password.'}
              </span>
            </span>
            <button className="btn pri" onClick={signIn} disabled={waiting}>{waiting ? 'Waiting…' : 'Sign in to Claude'}</button>
          </>
        )}
      </div>

      <h3 style={{ margin: '8px 0 0', fontSize: 15 }}>How Command Center reaches Claude</h3>
      <div className="options" role="group" aria-label="Connection">
        <button className="option" aria-pressed={settings?.connection === 'claude-login'} onClick={() => update({ connection: 'claude-login' })}>
          <span className="ring" />
          <span><span className="l">Your Claude login</span><span className="t">For your own use, on any of your Macs. Uses your Claude plan and its limits.</span></span>
        </button>
        <button className="option" aria-pressed={settings?.connection === 'api-key'} disabled={!account?.hasApiKey} onClick={() => update({ connection: 'api-key' })}>
          <span className="ring" />
          <span>
            <span className="l">An API key</span>
            <span className="t">For anyone else using this app. Billed per use through the Claude Console.{!account?.hasApiKey ? ' Add a key below first.' : ''}</span>
          </span>
        </button>
      </div>
      <div className="form">
        {account?.hasApiKey ? (
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <span className="small muted">An API key is saved on this Mac.</span>
            <button className="link" onClick={async () => { await window.cc.clearApiKey(); refresh(); update({}) }}>Remove key</button>
          </div>
        ) : (
          <label>
            API key (from platform.claude.com)
            <span style={{ display: 'flex', gap: 8 }}>
              <input type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder="sk-ant-…" style={{ flex: 1 }} autoComplete="off" />
              <button className="btn" onClick={saveKey} disabled={!key.trim()}>Save key</button>
            </span>
          </label>
        )}
        {msg && <p className="small" style={{ color: 'var(--accent)', margin: 0 }}>{msg}</p>}
        {error && <p className="err">{error}</p>}
      </div>
    </>
  )
}

function DataSection({ state, status, onReplaySetup }: { state: AppState; status: SystemStatus | null; onReplaySetup: () => void }) {
  const hasSample = state.projects.some((p) => p.isSample)
  return (
    <>
      <h2 className="h2">Data</h2>
      <p className="muted" style={{ margin: 0 }}>
        Everything stays on this Mac{status ? <>, in <span className="mono">{status.db.file.replace(/^\/Users\/[^/]+/, '~').replace(/\/[^/]+$/, '')}</span></> : ''}.
        Agents work in copies of your repos (git worktrees) on their own branches.
      </p>
      <div className="actions">
        <button className="btn" onClick={onReplaySetup}>Show the first-run setup again</button>
        {hasSample
          ? <button className="btn" onClick={() => window.cc.clearSample()}>Remove sample data</button>
          : <button className="btn" onClick={() => window.cc.loadSample()}>Load sample data</button>}
      </div>
      {status && (
        <p className="small muted" style={{ margin: 0 }}>
          Command Center {status.app.version} · {status.engine.ok ? `Claude Code ${status.engine.version}` : 'Claude Code not found'}
        </p>
      )}
    </>
  )
}
