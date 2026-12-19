import { useCallback, useEffect, useRef, useState } from 'react'
import type { Account, AppState, Settings as SettingsT, SystemStatus } from '../../preload'
import { cleanError } from './lib'

export default function Settings({ state, status }: { state: AppState; status: SystemStatus | null }) {
  const [account, setAccount] = useState<Account | null>(null)
  const [settings, setSettings] = useState<SettingsT | null>(null)
  const [waitingForSignIn, setWaitingForSignIn] = useState(false)
  const [key, setKey] = useState('')
  const [msg, setMsg] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const poll = useRef<ReturnType<typeof setInterval> | null>(null)

  const refresh = useCallback(async () => {
    const a = await window.cc.account()
    setAccount(a)
    return a
  }, [])

  useEffect(() => {
    refresh()
    window.cc.getSettings().then(setSettings)
    return () => {
      if (poll.current) clearInterval(poll.current)
    }
  }, [refresh])

  const signIn = async () => {
    setError(null)
    try {
      await window.cc.signIn()
      setWaitingForSignIn(true)
      let tries = 0
      if (poll.current) clearInterval(poll.current)
      poll.current = setInterval(async () => {
        tries++
        const a = await refresh()
        if (a.loggedIn || tries > 60) {
          clearInterval(poll.current!)
          setWaitingForSignIn(false)
        }
      }, 3000)
    } catch (e) {
      setError(cleanError(e))
    }
  }

  const update = async (next: Partial<SettingsT>) => {
    setSettings(await window.cc.setSettings(next))
    refresh()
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
  const hasSample = state.projects.some((p) => p.isSample)

  return (
    <section aria-label="Settings" style={{ display: 'flex', flexDirection: 'column', gap: 20, maxWidth: 760 }}>
      <h1 className="serif" style={{ margin: 0, fontSize: 40 }}>Settings</h1>

      <div className="card">
        <h2>Claude account</h2>
        {!account ? (
          <p className="muted">Checking…</p>
        ) : account.loggedIn ? (
          <div className="row" style={{ alignItems: 'center' }}>
            <div>
              <div className="label">Signed in{plan ? ` · ${plan}` : ''}</div>
              <div className="detail">
                {[account.email, account.orgName, account.authMethod === 'claude.ai' ? 'claude.ai account' : account.authMethod].filter(Boolean).join(' · ')}
              </div>
            </div>
            <span className="state ok"><span className="dot" aria-hidden="true" />Ready</span>
          </div>
        ) : (
          <div className="row" style={{ alignItems: 'center' }}>
            <div>
              <div className="label">Not signed in</div>
              <div className="detail">
                {waitingForSignIn
                  ? 'Finish signing in in the browser window. This updates by itself.'
                  : 'Sign in with your Claude account. Claude Code handles the sign-in; Command Center never sees your password.'}
              </div>
            </div>
            <button className="primary" onClick={signIn} disabled={waitingForSignIn}>
              {waitingForSignIn ? 'Waiting…' : 'Sign in to Claude'}
            </button>
          </div>
        )}
        <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
          <button className="link" onClick={refresh}>Check again</button>
          {account?.loggedIn && <button className="link" onClick={signIn}>Switch account</button>}
        </div>
      </div>

      <div className="card">
        <h2>How Command Center connects to Claude</h2>
        <fieldset style={{ border: 0, padding: 0, margin: 0, display: 'grid', gap: 10 }}>
          <legend className="sr-only" style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden', clip: 'rect(0 0 0 0)' }}>Connection</legend>
          <label className="option" style={{ cursor: 'pointer' }} aria-pressed={settings?.connection === 'claude-login'}>
            <input type="radio" name="conn" checked={settings?.connection === 'claude-login'} onChange={() => update({ connection: 'claude-login' })} style={{ marginTop: 4 }} />
            <span>
              <span className="l">Your Claude sign-in</span>
              <span className="t">Uses your claude.ai plan and its limits. For your own use on your own Mac.</span>
            </span>
          </label>
          <label className="option" style={{ cursor: 'pointer' }} aria-pressed={settings?.connection === 'api-key'}>
            <input type="radio" name="conn" checked={settings?.connection === 'api-key'} disabled={!account?.hasApiKey} onChange={() => update({ connection: 'api-key' })} style={{ marginTop: 4 }} />
            <span>
              <span className="l">Anthropic API key</span>
              <span className="t">
                Billed per use through the Claude Console, separate from claude.ai plans. This is the way to use
                Command Center when you share it with other people.
              </span>
            </span>
          </label>
        </fieldset>
        <div className="form" style={{ marginTop: 12, border: 0, padding: 0 }}>
          {account?.hasApiKey ? (
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <span className="small muted">An API key is saved on this Mac.</span>
              <button className="link" onClick={async () => { await window.cc.clearApiKey(); refresh(); window.cc.getSettings().then(setSettings) }}>Remove key</button>
            </div>
          ) : (
            <label>
              API key (from platform.claude.com)
              <span style={{ display: 'flex', gap: 8 }}>
                <input type="password" value={key} onChange={(e) => setKey(e.target.value)} placeholder="sk-ant-…" style={{ flex: 1 }} autoComplete="off" />
                <button className="link" onClick={saveKey} disabled={!key.trim()}>Save key</button>
              </span>
            </label>
          )}
          {msg && <p className="small" style={{ color: 'var(--accent)', margin: 0 }}>{msg}</p>}
          {error && <p className="err">{error}</p>}
        </div>
      </div>

      <div className="card">
        <h2>Agents</h2>
        <div className="row" style={{ alignItems: 'center' }}>
          <div>
            <div className="label">Agents working at once</div>
            <div className="detail">On the Pro plan, 1 is the safe choice. More agents use your limits faster.</div>
          </div>
          <select
            aria-label="Agents working at once"
            value={settings?.maxAgents ?? 1}
            onChange={(e) => update({ maxAgents: Number(e.target.value) })}
            style={{ minHeight: 36, borderRadius: 10, border: '1px solid var(--line)', background: 'var(--surface)', font: 'inherit', padding: '0 8px' }}
          >
            {[1, 2, 3, 4].map((n) => <option key={n} value={n}>{n}</option>)}
          </select>
        </div>
        <div className="row" style={{ alignItems: 'center' }}>
          <div>
            <div className="label">Sample data</div>
            <div className="detail">Example projects and decisions, to try the screens. Clearly marked "(sample)".</div>
          </div>
          {hasSample ? (
            <button className="link" onClick={() => window.cc.clearSample()}>Remove sample data</button>
          ) : (
            <button className="link" onClick={() => window.cc.loadSample()}>Load sample data</button>
          )}
        </div>
      </div>

      {status && (
        <p className="small muted" style={{ margin: 0 }}>
          Command Center {status.app.version} · {status.engine.ok ? status.engine.version : 'Claude Code not found'}
        </p>
      )}
    </section>
  )
}
