import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type { ActivityItem } from '../main/activity'
import type { AppState, CheckResult, Decision, Handover, Project, ReviewResult, Risk, Shipped, Task, TaskPlan } from '../main/store'
import type { ShipPreview, ShipResult } from '../main/ship'
import type { Extension } from '../main/extensions'

export type { ActivityItem, AppState, CheckResult, Decision, Handover, Project, ReviewResult, Risk, Shipped, ShipPreview, ShipResult, Task, TaskPlan }

export type ExtensionInfo = Extension & { installed: boolean; onForAll: boolean; missing: boolean }

export interface SystemStatus {
  app: { version: string; electron: string }
  db: { file: string; counts: Record<string, number> }
  engine: { ok: boolean; binary?: string; version?: string; error?: string }
}

export interface Settings {
  connection: 'claude-login' | 'api-key'
  planApproval: 'risky' | 'all'
  extensions: string[]
}

export interface Account {
  loggedIn: boolean
  authMethod?: string
  subscriptionType?: string
  email?: string
  orgName?: string
  error?: string
  connection: Settings['connection']
  hasApiKey: boolean
  agentsAtOnce: number
}

export interface ExistingSession {
  sessionId: string
  title: string
  firstPrompt: string | null
  cwd: string | null
  gitBranch: string | null
  lastModified: number
  imported: boolean
}

export interface ModelServer {
  id: string
  name: string
  baseUrl: string
  hasKey: boolean
  hidden: string[]
  status: 'unknown' | 'ok' | 'unreachable'
  models: string[]
  error?: string
  checkedAt?: number
}

export interface ContextSummary {
  status: 'none' | 'building' | 'ready' | 'failed'
  builtAt?: number
  files?: number
  languages?: string[]
  frameworks?: string[]
  commands?: Record<string, string>
  agentDocs?: string[]
  error?: string
}

export interface TaskDiff {
  base: string
  stat: string
  diff: string
  untracked: string[]
  truncated: boolean
}

const api = {
  status: (): Promise<SystemStatus> => ipcRenderer.invoke('system:status'),
  getState: (): Promise<AppState> => ipcRenderer.invoke('state:get'),
  onState: (cb: (s: AppState) => void): (() => void) => {
    const fn = (_e: IpcRendererEvent, s: AppState) => cb(s)
    ipcRenderer.on('state:changed', fn)
    return () => ipcRenderer.removeListener('state:changed', fn)
  },
  getSettings: (): Promise<Settings> => ipcRenderer.invoke('settings:get'),
  setSettings: (s: Partial<Settings>): Promise<Settings> => ipcRenderer.invoke('settings:set', s),
  loadSample: (): Promise<void> => ipcRenderer.invoke('sample:load'),
  clearSample: (): Promise<void> => ipcRenderer.invoke('sample:clear'),
  pickFolder: (): Promise<string | null> => ipcRenderer.invoke('project:pickFolder'),
  createProject: (input: { name?: string; repoPath: string | null; goal?: string }): Promise<Project> =>
    ipcRenderer.invoke('project:create', input),
  createTask: (input: { projectId: string; text: string }): Promise<Task> => ipcRenderer.invoke('task:create', input),
  stopTask: (id: string): Promise<void> => ipcRenderer.invoke('task:stop', id),
  resumeTask: (id: string, note?: string): Promise<void> => ipcRenderer.invoke('task:resume', id, note),
  activity: (id: string): Promise<ActivityItem[]> => ipcRenderer.invoke('task:activity', id),
  openFolder: (id: string): Promise<void> => ipcRenderer.invoke('task:openFolder', id),
  decide: (id: string, choice: number, note?: string): Promise<Decision> => ipcRenderer.invoke('decision:decide', id, choice, note),
  diff: (taskId: string): Promise<TaskDiff | null> => ipcRenderer.invoke('task:diff', taskId),
  shipPreview: (taskId: string): Promise<ShipPreview> => ipcRenderer.invoke('task:shipPreview', taskId),
  ship: (taskId: string): Promise<ShipResult> => ipcRenderer.invoke('task:ship', taskId),
  keepLocal: (taskId: string): Promise<void> => ipcRenderer.invoke('task:keepLocal', taskId),
  openPr: (taskId: string): Promise<void> => ipcRenderer.invoke('task:openPr', taskId),
  listHosts: (): Promise<{ host: string; username?: string }[]> => ipcRenderer.invoke('hosts:list'),
  setHost: (t: { host: string; username?: string; token: string }): Promise<void> => ipcRenderer.invoke('hosts:set', t),
  removeHost: (host: string): Promise<void> => ipcRenderer.invoke('hosts:remove', host),
  listExtensions: (): Promise<ExtensionInfo[]> => ipcRenderer.invoke('extensions:list'),
  setExtensionAll: (id: string, on: boolean): Promise<void> => ipcRenderer.invoke('extensions:setAll', id, on),
  setExtensionProject: (projectId: string, id: string, on: boolean): Promise<void> => ipcRenderer.invoke('extensions:setProject', projectId, id, on),
  account: (): Promise<Account> => ipcRenderer.invoke('account:status'),
  signIn: (): Promise<void> => ipcRenderer.invoke('account:signIn'),
  setApiKey: (key: string): Promise<void> => ipcRenderer.invoke('apiKey:set', key),
  clearApiKey: (): Promise<void> => ipcRenderer.invoke('apiKey:clear'),
  listSessions: (): Promise<ExistingSession[]> => ipcRenderer.invoke('sessions:list'),
  importSession: (id: string): Promise<Task> => ipcRenderer.invoke('sessions:import', id),
  listModels: (): Promise<ModelServer[]> => ipcRenderer.invoke('models:list'),
  addModelServer: (input: { name?: string; url: string; key?: string }): Promise<ModelServer> => ipcRenderer.invoke('models:add', input),
  removeModelServer: (id: string): Promise<void> => ipcRenderer.invoke('models:remove', id),
  checkModels: (): Promise<ModelServer[]> => ipcRenderer.invoke('models:check'),
  setModelHidden: (id: string, model: string, hidden: boolean): Promise<void> => ipcRenderer.invoke('models:setHidden', id, model, hidden),
  projectContext: (projectId: string): Promise<ContextSummary> => ipcRenderer.invoke('project:context', projectId),
  refreshContext: (projectId: string): Promise<ContextSummary> => ipcRenderer.invoke('project:refreshContext', projectId),
  onContextChanged: (cb: () => void): (() => void) => {
    const fn = () => cb()
    ipcRenderer.on('context:changed', fn)
    return () => ipcRenderer.removeListener('context:changed', fn)
  },
  onModelsChanged: (cb: () => void): (() => void) => {
    const fn = () => cb()
    ipcRenderer.on('models:changed', fn)
    return () => ipcRenderer.removeListener('models:changed', fn)
  }
}

contextBridge.exposeInMainWorld('cc', api)

export type CommandCenterApi = typeof api
