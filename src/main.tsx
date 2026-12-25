import { useCallback, useEffect, useEffectEvent, useRef, useState, type FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import { version } from '../package.json'
import {
  ArrowUp,
  CircleUserRound,
  Check,
  ChevronDown,
  CircleHelp,
  Download,
  Ellipsis,
  FolderClosed,
  FolderOpen,
  Files,
  LoaderCircle,
  MessageSquare,
  Moon,
  Network,
  PanelLeft,
  Paperclip,
  Link2,
  Pencil,
  Plus,
  RefreshCw,
  Search,
  Square,
  Sun,
  Trash2,
  UsersRound,
  X,
} from 'lucide-react'
import {
  defaultAgents,
  accountAgent,
  type Account,
  defaultIntegrator,
  consensusPlans,
  outputTime,
  type ConsensusDepth,
  type Integrator,
  defaultPermissions,
  samePermissions,
  compatibleEffort,
  selectedModel,
  attachmentLimit,
  uploadLimit,
  maxAgents,
  names,
  type Agent,
  type AgentId,
  formatBrief,
  type Brief,
  type ModelCatalog,
  type NetworkConfig,
  type Quotas,
  type Health,
  type Message,
  type Room,
  type RoomInfo,
  type Target,
} from './types'
import { HostAvatar, Dialog, ModelPicker, TargetIcon, Thread, Welcome } from './ui'
import './style.css'
import { Members, ModelAvatar, MemberQuota, EffortPicker, effortLabel } from './agents'
import {
  agentName,
  agentSuffix,
  agentTitle,
  speakerName,
  invitation,
  targetLabel,
  targetBusy,
  targetFor,
} from './identity'
import { api } from './api'
import { AccountGate, AccountSettings, NewProject } from './accounts'
import { OutputDrawer } from './outputs'
import { BriefPanel } from './brief'
import { roomUpdate } from './roomEvents'

import { PathForm, PendingFiles, quotePreview, shortName, type PendingFile } from './attachments'
type Modal =
  | 'path'
  | 'addAgent'
  | 'new'
  | 'edit'
  | 'help'
  | 'network'
  | 'accounts'
  | 'outputs'
  | 'delete'
  | 'members'
  | 'search'
  | null
type State = {
  rooms: RoomInfo[]
  projects: string[]
  network: NetworkConfig
  viaMapping: boolean
  clientAddress: string
  localPort: number
}
type Draft = {
  text: string
  target: Target
  quote?: Message
  depth?: ConsensusDepth
  participants?: AgentId[]
  review?: boolean
  files?: PendingFile[]
  fileError?: string
}
const initial: Draft = { text: '', target: 'everyone' }
const linkedId = () => location.hash.match(/^#\/meeting\/([0-9a-f-]{36})$/)?.[1]
const folder = (path: string) => path.split(/[\\/]/).at(-1)
const labels = { online: '已登录', 'signed-out': '未登录', missing: '未安装', unknown: '未确认' }

function NetworkSettings({
  state,
  close,
  saved,
}: {
  state: State
  close: () => void
  saved: (network: NetworkConfig) => void
}) {
  const [previous] = useState(state.network)
  const [mode, setMode] = useState(previous.mode)
  const [allowlist, setAllowlist] = useState(previous.allowlist)
  const [enabled, setEnabled] = useState(!!previous.mappedHost)
  const [ip, setIP] = useState(previous.mappedHost.split(':')[0])
  const [port, setPort] = useState(previous.mappedHost.split(':')[1] || String(state.localPort))
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [disconnected, setDisconnected] = useState(false)
  const local = mode === 'local'
  const mappedHost = local ? previous.mappedHost : enabled ? ip.trim() + ':' + port : ''
  const list = mode === 'allowlist' ? allowlist.trim() : previous.allowlist
  const changed = previous.mode !== mode || previous.allowlist !== list || previous.mappedHost !== mappedHost
  const changingEntry = state.viaMapping && previous.mappedHost !== mappedHost
  const remote = state.clientAddress !== '127.0.0.1'
  async function submit(e: FormEvent) {
    e.preventDefault()
    if (saving || !changed) return
    setSaving(true)
    setError('')
    try {
      const result = await api<{ network: NetworkConfig; disconnected: boolean }>('network', {
        network: { mode, allowlist: list, mappedHost },
        previous,
      })
      if (result.disconnected) setDisconnected(true)
      else saved(result.network)
    } catch (err) {
      setError((err as Error).message)
    } finally {
      setSaving(false)
    }
  }
  return (
    <Dialog title="网络设置" close={close}>
      {disconnected ? (
        <div role="status">
          <h4>设置已保存，当前连接已断开</h4>
          <p>可在运行圆桌的电脑上打开 http://127.0.0.1:{state.localPort}/ 调整访问范围。</p>
          {changingEntry && mappedHost && (
            <a href={'http://' + mappedHost + '/'} target="_blank" rel="noreferrer">
              打开新地址 http://{mappedHost}/
            </a>
          )}
        </div>
      ) : (
        <form onSubmit={submit} onInput={() => setError('')}>
          <fieldset className="network-scope" disabled={saving}>
            <legend>访问范围</legend>
            <div>
              {(
                [
                  ['local', '仅本机'],
                  ['all', '全部网卡'],
                  ['allowlist', '指定 IP 或网段'],
                ] as const
              ).map(([value, name]) => (
                <button
                  key={value}
                  type="button"
                  aria-pressed={mode === value}
                  onClick={() => {
                    setMode(value)
                    setError('')
                  }}
                >
                  {name}
                </button>
              ))}
            </div>
          </fieldset>
          {local ? (
            <p className="mapping-url">
              仅限服务所在电脑访问
              <br />
              http://127.0.0.1:{state.localPort}/
            </p>
          ) : (
            <>
              {mode === 'allowlist' ? (
                <>
                  <label>
                    允许访问的来源
                    <textarea
                      className="network-list"
                      required
                      maxLength={4096}
                      rows={3}
                      disabled={saving}
                      value={allowlist}
                      onChange={(e) => setAllowlist(e.target.value)}
                      placeholder={'192.0.2.15\n192.0.2.0/24'}
                    />
                  </label>
                  <p>每行填写一个 IPv4 地址或 CIDR 网段，也可用逗号分隔。始终允许本机通过 127.0.0.1 访问。</p>
                </>
              ) : (
                <p>所有能连接到端口 {state.localPort} 的设备均可访问，包括局域网和 VPN。</p>
              )}
              <p>
                当前连接来源　<strong>{state.clientAddress}</strong>
              </p>
              <div className="network-mapping">
                <button
                  type="button"
                  role="switch"
                  className="right-switch"
                  aria-checked={enabled}
                  disabled={saving}
                  onClick={() => {
                    setError('')
                    setEnabled(!enabled)
                  }}
                >
                  允许通过映射地址访问
                  <span />
                </button>
                {enabled && (
                  <>
                    <p>填写路由器对外提供的地址和端口。端口转发需在路由器上单独设置。</p>
                    <div className="mapping-fields">
                      <label>
                        路由器 IPv4 地址
                        <input
                          required
                          disabled={!enabled || saving}
                          value={ip}
                          onChange={(e) => setIP(e.target.value)}
                          placeholder="例如 192.168.1.1"
                        />
                      </label>
                      <label>
                        映射端口
                        <input
                          required
                          disabled={!enabled || saving}
                          value={port}
                          onChange={(e) => setPort(e.target.value)}
                          inputMode="numeric"
                          pattern="[1-9][0-9]{0,4}"
                        />
                      </label>
                    </div>
                    <p className="mapping-url">
                      {ip.trim() && port ? '映射地址　http://' + mappedHost + '/' : '请填写完整的映射地址'}
                    </p>
                  </>
                )}
              </div>
              <p>网络范围和账号登录分别生效。未启用账号时，能访问的设备均有主持人权限。</p>
            </>
          )}
          {local && previous.mappedHost && <p>原映射地址已保留，仅本机模式下不生效。</p>}
          {changed && (changingEntry || (remote && mode !== 'all')) && (
            <p className="failure">保存后当前连接可能断开，请先保留未发送的内容。</p>
          )}
          {error && (
            <p className="failure" role="alert">
              {error}
            </p>
          )}
          <footer>
            <button type="button" className="outline" onClick={close}>
              取消
            </button>
            <button className="primary" disabled={saving || !changed}>
              保存设置
            </button>
          </footer>
        </form>
      )}
    </Dialog>
  )
}

function exportRoom(room: Room, catalog: ModelCatalog) {
  const rounds = Map.groupBy(
    room.messages.filter((m) => m.from !== 'host'),
    (m) => m.round,
  )
  const transcript = room.messages.map((m) => {
    const quote = room.messages.find((x) => x.id === m.quote)
    return [
      '## ' +
        speakerName(m, catalog, room.agents) +
        (m.requestedEffort ? ' · 思考深度 ' + effortLabel(m.requestedEffort) : '') +
        ' · ' +
        new Date(m.time).toLocaleString('zh-CN') +
        (m.target ? ' · ' + invitation(m, rounds.get(m.round) ?? [], catalog, room.agents) : ''),
      quote && '> ' + speakerName(quote, catalog, room.agents) + '　' + quote.text.split('\n').join('\n> '),
      m.attachments?.map((f) => '附件 · ' + f.name + '\n\n    ' + f.path).join('\n\n'),
      m.state === 'done'
        ? m.text
        : m.state === 'waiting'
          ? '回答中'
          : m.state === 'error'
            ? '回答失败'
            : '回答已停止',
    ]
      .filter(Boolean)
      .join('\n\n')
  })
  if (room.brief?.confirmedAt) transcript.unshift('## 会议简报\n\n' + formatBrief(room.brief))
  const blob = new Blob([['# ' + room.title, room.project, ...transcript].join('\n\n')], {
    type: 'text/markdown',
  })
  const a = document.createElement('a')
  a.href = URL.createObjectURL(blob)
  a.download = room.title.replace(/[\\/]/g, '-') + '.md'
  a.click()
  setTimeout(() => URL.revokeObjectURL(a.href), 2000)
}

function ThemeSwitch() {
  const [dark, setDark] = useState(() => document.documentElement.dataset.theme === 'dark')
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key === 'roundtable.theme') setDark(event.newValue === 'dark')
    }
    window.addEventListener('storage', sync)
    return () => window.removeEventListener('storage', sync)
  }, [])
  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light'
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', dark ? '#15171f' : '#ffffff')
  }, [dark])
  return (
    <button
      className="theme-switch"
      role="switch"
      aria-label="深色模式"
      aria-checked={dark}
      title={dark ? '切换到浅色模式' : '切换到深色模式'}
      onClick={() => {
        setDark(!dark)
        localStorage.setItem('roundtable.theme', dark ? 'light' : 'dark')
      }}
    >
      <Sun aria-hidden="true" />
      <Moon aria-hidden="true" />
    </button>
  )
}

function App({ account }: { account: Account }) {
  const storage = (key: string) => (account.owner ? key : account.name + ':' + key)
  const defaults = (agents: Agent[]) => (account.owner ? agents : agents.map(accountAgent))
  const [state, setState] = useState<State>({
    rooms: [],
    projects: [],
    network: { mode: 'local', allowlist: '', mappedHost: '' },
    viaMapping: false,
    clientAddress: '',
    localPort: 0,
  })
  const [room, setRoom] = useState<Room>()
  const [health, setHealth] = useState<Health>({ codex: 'unknown', antigravity: 'unknown' })
  const [catalog, setCatalog] = useState<ModelCatalog>({ codex: [], antigravity: [] })
  const [quotas, setQuotas] = useState<Quotas>()
  const [quotaLoading, setQuotaLoading] = useState(false)
  const [modelsLoading, setModelsLoading] = useState(true)
  const [modelSaving, setModelSaving] = useState(false)
  const [initialAgents, setInitialAgents] = useState<Agent[]>(() =>
    defaults(
      JSON.parse(sessionStorage.getItem(storage('newAgents')) || 'null') ??
        defaultAgents(JSON.parse(sessionStorage.getItem(storage('newModels')) || '{}')),
    ),
  )
  const [initialIntegrator, setInitialIntegrator] = useState<Integrator>(
    () => JSON.parse(sessionStorage.getItem(storage('newIntegrator')) || 'null') ?? defaultIntegrator,
  )
  const integrator = room ? (room.integrator ?? defaultIntegrator) : initialIntegrator
  const agents = room?.agents ?? initialAgents
  const outputs = room?.messages.filter(outputTime) ?? []
  const targets: Target[] = ['note', ...agents.map((a) => a.id)]
  if (agents.length > 1) targets.push('everyone')
  const [checking, setChecking] = useState(false)
  const [offline, setOffline] = useState(false)
  const [loading, setLoading] = useState(true)
  const [collapsed, setCollapsed] = useState(false)
  const [compactAgents, setCompactAgents] = useState(
    () => localStorage.getItem('roundtable.compactAgents') === 'true',
  )
  const [mobile, setMobile] = useState(false)
  const [editMember, setEditMember] = useState<AgentId>()
  const [modal, setModal] = useState<Modal>(null)
  const [deleteTarget, setDeleteTarget] = useState<RoomInfo>()
  const removing = useRef<string | undefined>(undefined)
  const targetChanged =
    deleteTarget && state.rooms.find((r) => r.id === deleteTarget.id)?.updated !== deleteTarget.updated
  const [error, setError] = useState('')
  const [toast, setToast] = useState('')
  const [title, setTitle] = useState('')
  const [path, setPath] = useState('')
  const [query, setQuery] = useState('')
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const [sending, setSending] = useState(false)
  const input = useRef<HTMLTextAreaElement>(null)
  const chooser = useRef<HTMLInputElement>(null)
  const [dragging, setDragging] = useState(false)
  const [pendingBrief, setPendingBrief] = useState<string>()
  // An empty id is the unsaved first composer, null means pick the latest meeting.
  const active = useRef<string | null>(linkedId() ?? (localStorage.getItem(storage('meeting')) || null))
  const revision = useRef(0)
  const id = room?.id ?? ''
  const savedTarget = sessionStorage.getItem(storage('target:') + id) as Target
  const firstQuestion = room?.brief?.confirmedAt && !room.messages.length ? room.brief.opening : ''
  const draft: Draft = {
    ...drafts[id],
    text: drafts[id]?.text ?? firstQuestion,
    target: targetFor(drafts[id]?.target ?? savedTarget, agents),
  }
  const files = draft.files ?? []
  const withFiles = files.length > 0
  const targetAgent = agents.find((a) => a.id === draft.target)
  const policy = (draft.target === 'everyone' ? agents[0] : targetAgent)?.permissions ?? defaultPermissions
  const mixed =
    draft.target === 'everyone' && agents.some((a) => !samePermissions(a.permissions, agents[0]?.permissions))
  const permissionHint = mixed
    ? '按各成员权限执行'
    : [
        policy.write ? '项目可写' : '项目只读',
        policy.shell ? 'Shell' : '',
        policy.web ? '联网' : '',
        policy.obsidian === 'off' ? '' : policy.obsidian === 'read' ? '笔记只读' : '笔记读写',
      ]
        .filter(Boolean)
        .join(' · ')
  if (withFiles) draft.target = 'note'
  const project = room?.project ?? state.projects[0] ?? ''
  const displayName = room?.title ?? '新会议'
  const draftPatch = (next: Partial<Draft>) => {
    if (withFiles && next.target && next.target !== 'note') next.target = 'note'
    if (next.review === undefined && ('quote' in next || (next.target && next.target !== draft.target)))
      next.review = false
    if (next.target)
      sessionStorage.setItem(storage('target:') + id, next.target === 'consensus' ? 'note' : next.target)
    setDrafts((current) => ({ ...current, [id]: { ...(current[id] ?? draft), ...next } }))
  }
  function enqueue(added: PendingFile[]) {
    if (!added.length || sending) return false
    const message =
      files.length + added.length > attachmentLimit
        ? '每次最多添加 ' + attachmentLimit + ' 个文件。'
        : added.some((f) => typeof f !== 'string' && f.size > uploadLimit)
          ? '单个文件不能超过 1 GiB。'
          : ''
    if (message) {
      setError(message)
      draftPatch({ target: 'note', fileError: message })
      return false
    }
    draftPatch({ files: [...files, ...added], target: 'note', fileError: undefined })
    return true
  }
  function moveDraft(next: string) {
    sessionStorage.setItem(storage('target:') + next, draft.target === 'consensus' ? 'note' : draft.target)
    sessionStorage.removeItem(storage('target:'))
    sessionStorage.removeItem(storage('newModels'))
    sessionStorage.removeItem(storage('newAgents'))
    sessionStorage.removeItem(storage('newIntegrator'))
    setInitialIntegrator(defaultIntegrator)
    setInitialAgents(defaults(defaultAgents()))
    setDrafts((d) => ({ ...d, '': initial, [next]: draft }))
  }
  const status = { codex: labels[health.codex], antigravity: labels[health.antigravity] }
  const pending = room?.busy ? room.messages.filter((m) => m.state === 'waiting') : []
  const consensus = draft.target === 'consensus'
  const depth = draft.depth ?? 'standard'
  const plan = consensusPlans[depth]
  const available = agents.filter((a) => !targetBusy(a.id, pending)).map((a) => a.id)
  const participants = draft.participants?.filter((id) => agents.some((a) => a.id === id)) ?? available
  const busy =
    targetBusy(draft.target, pending) ||
    (consensus && (participants.length < 2 || participants.some((a) => !available.includes(a))))
  const running = pending.find((m) => m.consensus)?.consensus
  const consensusBlocked = loading || offline || modelSaving || sending || withFiles || available.length < 2
  function selectConsensus(nextDepth: ConsensusDepth) {
    draftPatch({
      target: 'consensus',
      depth: nextDepth,
      participants: consensus ? participants : available,
      review: false,
    })
    input.current?.focus()
  }
  const canSend =
    !room?.draft &&
    !modelSaving &&
    !loading &&
    !sending &&
    !offline &&
    (!!draft.text.trim() || withFiles) &&
    !busy
  const refresh = useCallback(async (current?: Room) => {
    const version = ++revision.current
    try {
      const data = await api<State>('state')
      const match = data.rooms.find((x) => x.id === active.current)
      const missing = !!linkedId() && linkedId() === active.current && !match
      const keepComposer = active.current === ''
      const next = match ?? (missing || keepComposer ? undefined : data.rooms[0])
      if (version !== revision.current) return
      const detail =
        next &&
        (current?.id === next.id && current.updated === next.updated && current.busy === next.busy
          ? current
          : await api<Room>('rooms/' + next.id))
      if (version !== revision.current) return
      if (missing && removing.current !== active.current) setToast('链接中的会议已删除或不存在。')
      active.current = next?.id ?? (keepComposer ? '' : null)
      history.replaceState(null, '', next ? '#/meeting/' + next.id : '/')
      localStorage.setItem(storage('meeting'), next?.id ?? '')
      setRoom(detail)
      setState(data)
      setLoading(false)
      setOffline(false)
      return detail
    } catch {
      if (version === revision.current) setOffline(true)
    }
  }, [])
  // An SSE connection can stay open while the final notification is lost.
  const waiting = offline || room?.busy || state.rooms.some((r) => r.busy)
  useEffect(() => {
    if (!waiting) return
    let cancelled = false
    const poll = async () => {
      await refresh(room)
      if (!cancelled) timer = window.setTimeout(poll, 3000)
    }
    let timer = window.setTimeout(poll, 3000)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [waiting, room, refresh])
  const loadModels = useCallback(async (force = false) => {
    setModelsLoading(true)
    try {
      setCatalog(await api<ModelCatalog>('models' + (force ? '?refresh=1' : '')))
    } catch {
      setToast('未能更新模型列表，请稍后重试。')
    } finally {
      setModelsLoading(false)
    }
  }, [])
  const loadQuotas = useCallback(async (force = false) => {
    setQuotaLoading(true)
    try {
      setQuotas(await api<Quotas>('quotas' + (force ? '?refresh=1' : '')))
    } catch {
      setQuotas({})
    } finally {
      setQuotaLoading(false)
    }
  }, [])
  const previousCount = useRef(0)
  useEffect(() => {
    if (pending.length < previousCount.current) void loadQuotas(true)
    previousCount.current = pending.length
  }, [pending.length, loadQuotas])
  const memberBlocked = loading || offline || sending || modelSaving || !!room?.busy
  async function saveAgents(next: Agent[], editor?: Integrator) {
    setError('')
    if (memberBlocked) return false
    if (!room) {
      if (editor) {
        setInitialIntegrator(editor)
        sessionStorage.setItem(storage('newIntegrator'), JSON.stringify(editor))
      }
      sessionStorage.setItem(storage('newAgents'), JSON.stringify(next))
      setInitialAgents(next)
    } else {
      setModelSaving(true)
      try {
        await api('agents', { id, updated: room.updated, agents: next, integrator: editor })
        await refresh()
      } catch (e) {
        const text = (e as Error).message
        if (modal === 'members' || modal === 'addAgent') setError(text)
        else setToast(text)
        return false
      } finally {
        setModelSaving(false)
      }
    }
    const target = targetFor(draft.target, next)
    if (target !== draft.target) draftPatch({ target })
    return true
  }
  function picker(agent: Agent) {
    const options = catalog[agent.harness]
    const label = agentTitle(agent, agents, catalog)
    const update = (model: string, effort?: string) =>
      void saveAgents(agents.map((a) => (a.id === agent.id ? { ...a, model, effort } : a)))
    return (
      <>
        <ModelPicker
          allowDefault={agent.id === agent.harness}
          label={label}
          value={agent.model}
          options={options}
          loading={modelsLoading}
          disabled={memberBlocked}
          onChange={(model) => update(model, compatibleEffort(options, model, agent.effort))}
        />
        <EffortPicker
          label={label}
          option={selectedModel(options, agent.model)}
          value={agent.effort}
          disabled={memberBlocked || modelsLoading}
          onChange={(effort) => update(agent.model, effort)}
        />
      </>
    )
  }
  const check = useCallback(async () => {
    setChecking(true)
    try {
      setHealth(await api<Health>('health'))
    } catch {
      setHealth({ codex: 'unknown', antigravity: 'unknown' })
    } finally {
      setChecking(false)
    }
  }, [])
  const handleEvent = useEffectEvent((data: string) => {
    const occupied = Boolean(
      withFiles ||
      drafts[id]?.text ||
      draft.quote ||
      room?.busy ||
      sending ||
      modelSaving ||
      modal ||
      document.querySelector('dialog[open]'),
    )
    const update = roomUpdate(data, id, occupied)
    if (update.action === 'select') {
      setPendingBrief(undefined)
      void select(update.id)
      return
    }
    if (update.action === 'offer') {
      if (!id && !active.current) active.current = ''
      setPendingBrief(update.id)
    }
    void refresh()
  })
  useEffect(() => {
    void check()
    void loadModels()
    void loadQuotas()
    const quotaTimer = window.setInterval(() => {
      if (!document.hidden) void loadQuotas()
    }, 60000)
    const stream = new EventSource('/api/events?follow=1')
    stream.addEventListener('signed-out', () => location.reload())
    stream.onmessage = (event) => handleEvent(event.data)
    stream.onerror = () => setOffline(true)
    void refresh()
    const handle = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (!document.querySelector('.menu:popover-open')) setMobile(false)
      }
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setQuery('')
        setModal('search')
      }
    }
    const navigate = () => {
      active.current = linkedId() ?? null
      setModal(null)
      void refresh()
    }
    const onVisible = () => {
      if (!document.hidden) {
        void refresh()
        void loadQuotas()
      }
    }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('hashchange', navigate)
    window.addEventListener('keydown', handle)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('hashchange', navigate)
      window.clearInterval(quotaTimer)
      stream.close()
      window.removeEventListener('keydown', handle)
    }
  }, [refresh, check, loadModels, loadQuotas])
  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(''), 3200)
    return () => clearTimeout(t)
  }, [toast])
  useEffect(() => {
    const el = input.current
    if (el) {
      el.style.height = 'auto'
      el.style.height = Math.min(160, el.scrollHeight) + 'px'
    }
  }, [draft.text, id])
  function show(value: Modal, memberId?: AgentId) {
    setEditMember(memberId)
    if (value !== 'delete') setDeleteTarget(undefined)
    setError('')
    setMobile(false)
    setQuery('')
    setTitle(value === 'edit' ? displayName : '')
    setPath(project)
    setModal(value)
  }
  function askDelete(target: RoomInfo) {
    setDeleteTarget(target)
    show('delete')
  }
  async function select(next: string) {
    active.current = next
    if (next === pendingBrief) setPendingBrief(undefined)
    show(null)
    return refresh()
  }
  async function roomAction(target: RoomInfo, action: 'edit' | 'members' | 'export') {
    if (action === 'export') {
      try {
        exportRoom(room?.id === target.id ? room : await api<Room>('rooms/' + target.id), catalog)
      } catch {
        setToast('无法导出该会议，请刷新后重试。')
      }
      return
    }
    const detail = room?.id === target.id ? room : await select(target.id)
    if (!detail || detail.id !== target.id || active.current !== target.id) return
    show(action)
    setTitle(detail.title)
    setPath(detail.project)
  }
  async function save(e: FormEvent) {
    e.preventDefault()
    if (sending) return
    setSending(true)
    try {
      if (modal === 'delete') {
        if (!deleteTarget || targetChanged) throw Error('会议记录已变更，请重新选择。')
        const target = deleteTarget.id
        removing.current = target
        await api('delete', { id: target, updated: deleteTarget.updated })
        sessionStorage.removeItem(storage('target:') + target)
        setDrafts((d) => {
          const { [target]: removed, ...rest } = d
          return rest
        })
        if (pendingBrief === target) setPendingBrief(undefined)
        const next = id === target ? (state.rooms.find((r) => r.id !== target)?.id ?? '') : id
        await select(next)
        setToast(deleteTarget.draft ? '已删除会议草稿' : '已删除会议')
      } else {
        const data = { title: title.trim() || '新会议', project: path.trim() }
        if (modal === 'edit' && id) {
          await api('edit', { ...data, id })
          await select(id)
        } else {
          const next = await api<{ id: string }>('create', {
            ...data,
            agents: !id ? initialAgents : undefined,
            integrator: !id ? initialIntegrator : undefined,
          })
          if (!id) moveDraft(next.id)
          await select(next.id)
        }
      }
    } catch (err) {
      setError(String((err as Error).message))
    } finally {
      removing.current = undefined
      setSending(false)
    }
  }
  async function saveBrief(value: Brief, confirm: boolean) {
    const { version, sections, opening } = value
    await api('brief', { id, version, sections, opening, confirm })
    await refresh()
    setToast(confirm ? (value.confirmedAt ? '简报已更新' : '简报已确认，开场问题待发送') : '草稿已保存')
  }
  async function send() {
    if (!canSend) return
    setSending(true)
    let next = id
    try {
      if (!next) {
        const result = await api<{ id: string }>('create', {
          title: (draft.text.trim().split('\n')[0] || shortName(files[0])).slice(0, 24),
          project,
          agents: initialAgents,
          integrator: initialIntegrator,
        })
        next = result.id
        active.current = next
        moveDraft(next)
      }
      if (withFiles) {
        const form = new FormData()
        form.set('text', draft.text)
        if (draft.quote) form.set('quote', draft.quote.id)
        for (const item of files) {
          if (typeof item === 'string') form.append('path', item)
          else form.append('file', item, item.name)
        }
        const response = await fetch('/api/rooms/' + next + '/attachments', { method: 'POST', body: form })
        if (!response.ok) throw Error((await response.json()).error || '附件发送失败')
        setToast('已记录附件，未邀请任何成员')
      } else
        await api('send', {
          id: next,
          text: draft.text,
          target: draft.target,
          ...(consensus && { participants, depth }),
          quote: draft.quote?.id,
          review: draft.review || undefined,
          updated: room?.updated,
        })
      setDrafts((d) => ({ ...d, [next]: { text: '', target: consensus ? 'note' : draft.target, depth } }))
      await refresh()
      requestAnimationFrame(() => {
        if (active.current !== next) return
        const scroller = document.querySelector('.scroll')
        if (scroller) scroller.scrollTop = scroller.scrollHeight
        input.current?.focus()
      })
    } catch (err) {
      if (withFiles)
        setDrafts((prev) => ({ ...prev, [next]: { ...draft, fileError: (err as Error).message } }))
      else setToast((err as Error).message)
      await refresh()
    } finally {
      setSending(false)
    }
  }
  async function stop(message?: string) {
    try {
      await api('stop', { id, message })
      await refresh()
    } catch (err) {
      setToast((err as Error).message)
    }
  }
  async function saveOutput(reply: Message, action: 'output' | 'adopt') {
    try {
      await api(action, { id, message: reply.id })
      await refresh()
      if (active.current === id)
        setToast(action === 'adopt' ? '共识报告已采纳并保存至「产出物」' : '已保存至「产出物」')
    } catch (e) {
      setToast((e as Error).message)
    }
  }
  function discuss(report: Message) {
    if (sending || withFiles || draft.text.trim() || draft.quote) {
      setToast('请先处理输入框中的内容。')
      return
    }
    if (available.length < 2) {
      setToast('需要至少两位空闲的讨论成员。')
      return
    }
    const c = report.consensus!
    const question = room?.messages.find((m) => m.id === report.round)
    const follow = report.state === 'done'
    draftPatch({
      target: 'consensus',
      review: false,
      depth: c.depth,
      participants: c.participants.filter((member) => available.includes(member)),
      quote: follow ? report : room?.messages.find((m) => m.id === question?.quote),
      text: follow ? '请围绕上次报告中的分歧和待确认事项继续讨论。' : (question?.text ?? ''),
    })
    input.current?.focus()
  }
  function quote(msg: Message, next?: AgentId) {
    if (next && msg.from === 'host') {
      draftPatch({ target: next, text: msg.text, quote: room?.messages.find((m) => m.id === msg.quote) })
    } else {
      draftPatch({
        quote: msg,
        review: !!next && !withFiles,
        ...(next && { target: next, text: draft.text || '请结合原问题，评价这条回答。' }),
      })
    }
    input.current?.focus()
  }
  const arrival = state.rooms.find((r) => r.id === pendingBrief && r.draft && r.id !== id)
  const group = Map.groupBy(state.rooms, (r) => r.project)
  const roomOptions = (target?: RoomInfo) => {
    const menuId = 'options-' + (target?.id ?? 'new')
    const act = (action: 'edit' | 'members' | 'export') => {
      if (target) void roomAction(target, action)
      else if (action !== 'export') show(action)
    }
    return (
      <>
        <button
          className="icon room-options"
          title="会议选项"
          aria-label={'会议选项「' + (target?.title ?? '新会议') + '」'}
          popoverTarget={menuId}
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect()
            const panel = document.getElementById(menuId)!
            panel.style.left = Math.max(8, Math.min(rect.right - 182, window.innerWidth - 190)) + 'px'
            const below = rect.bottom + 4
            const above = window.innerHeight - rect.top + 4
            const flip = below + 182 > window.innerHeight && rect.top > window.innerHeight - rect.bottom
            panel.style.top = flip ? 'auto' : below + 'px'
            panel.style.bottom = flip ? above + 'px' : 'auto'
            panel.style.maxHeight = window.innerHeight - (flip ? above : below) - 8 + 'px'
          }}
        >
          <Ellipsis />
        </button>
        <div className="menu" id={menuId} popover="auto" onClick={(e) => e.currentTarget.hidePopover()}>
          <button onClick={() => act('edit')}>
            <Pencil />
            会议设置
          </button>
          <button onClick={() => act('members')}>
            <UsersRound />
            参会成员
          </button>
          <button disabled={!target?.count} onClick={() => act('export')}>
            <Download />
            导出 Markdown
          </button>
          <button
            disabled={!target || target.busy || sending || offline}
            className="danger"
            onClick={() => target && askDelete(target)}
          >
            <Trash2 />
            删除会议
          </button>
        </div>
      </>
    )
  }
  const roomLink = (r: RoomInfo, showProject = false) => (
    <div key={r.id} className={'room-row ' + (id === r.id ? 'selected' : '')}>
      <button
        title={r.title}
        className="room-link"
        aria-current={id === r.id ? 'page' : undefined}
        onClick={() => select(r.id)}
      >
        {r.busy ? <LoaderCircle className="spin" /> : <MessageSquare />}
        <span>{r.title}</span>
        {r.draft && <small className="draft-badge">草稿</small>}
        {showProject && <small className="room-project">{folder(r.project)}</small>}
      </button>
      {showProject ? (
        <button
          className="room-delete"
          title={r.busy ? '请先停止正在进行的回答' : '删除会议'}
          aria-label={'删除会议「' + r.title + '」'}
          disabled={r.busy || sending || offline}
          onClick={() => askDelete(r)}
        >
          <Trash2 />
        </button>
      ) : (
        roomOptions(r)
      )}
    </div>
  )
  return (
    <div className={'app' + (collapsed ? ' collapsed' : '') + (mobile ? ' mobile' : '')}>
      {mobile && <button className="overlay" aria-label="关闭侧栏" onClick={() => setMobile(false)} />}
      <aside>
        <div className="brand">
          <img src="/mark.svg" width="31" height="31" alt="" />
          <span className="brand-name">
            Roundtable <small>v{version}</small>
          </span>
          <button
            className="icon"
            title="收起侧栏"
            onClick={() => {
              setCollapsed(true)
              setMobile(false)
            }}
          >
            <PanelLeft />
          </button>
        </div>
        <div className="nav">
          <button className="primary new" onClick={() => show('new')}>
            <Plus size={19} />
            新建会议
          </button>
          <button className="lookup" onClick={() => show('search')}>
            <Search />
            搜索会议 <kbd>⌘ K</kbd>
          </button>
        </div>
        <div
          className="history"
          onScroll={(e) => e.currentTarget.querySelector<HTMLElement>('.menu:popover-open')?.hidePopover()}
        >
          <h3>项目与会议</h3>
          {room && (drafts['']?.text || drafts['']?.files?.length) && (
            <button className="room-link" onClick={() => select('')}>
              <MessageSquare />
              未发送的内容
            </button>
          )}
          {!room && project && (
            <>
              <div className="project">
                <FolderOpen />
                {folder(project)}
              </div>
              <div className="room-row selected">
                <div className="room-link">
                  <MessageSquare />
                  新会议
                </div>
                {roomOptions()}
              </div>
            </>
          )}
          {Array.from(group, ([key, items]) => (
            <div key={key}>
              <div className="project" title={key}>
                <FolderOpen />
                <span>{folder(key)}</span>
                <button
                  title="在这个项目新建会议"
                  onClick={() => {
                    show('new')
                    setPath(key)
                  }}
                >
                  <Plus size={15} />
                </button>
              </div>
              {items.map((r) => roomLink(r))}
            </div>
          ))}
        </div>
        <div className={'connections' + (compactAgents ? ' compact' : '')}>
          <h3>
            Agent 成员 · {agents.length} / {maxAgents}
            <span className="roster-tools">
              {!compactAgents && (
                <>
                  <button
                    className="icon"
                    title="刷新登录状态、模型和额度"
                    onClick={() => {
                      void check()
                      void loadModels(true)
                      void loadQuotas(true)
                    }}
                    disabled={checking || modelsLoading || quotaLoading}
                  >
                    <RefreshCw className={checking || modelsLoading || quotaLoading ? 'spin' : ''} />
                  </button>
                  <button className="icon" title="管理成员" onClick={() => show('members')}>
                    <UsersRound />
                  </button>
                </>
              )}
              <button
                className="icon agent-toggle"
                aria-expanded={!compactAgents}
                aria-controls="agent-details"
                title={compactAgents ? '展开成员详情' : '收起成员详情'}
                onClick={() => {
                  localStorage.setItem('roundtable.compactAgents', String(!compactAgents))
                  setCompactAgents(!compactAgents)
                }}
              >
                <ChevronDown />
              </button>
            </span>
          </h3>
          <div className="agent-summary" inert={!compactAgents}>
            <div>
              {agents.map((agent) => {
                const name = agentTitle(agent, agents, catalog)
                const label =
                  agentName(agent, catalog) === '默认模型'
                    ? names[agent.harness] + ' · 默认' + agentSuffix(agent, agents, catalog)
                    : name.replace(' (Medium)', ' (Med)')
                return (
                  <div className="agent-line" key={agent.id} title={names[agent.harness] + ' · ' + name}>
                    <span
                      className={'summary-avatar ' + (checking ? 'checking' : health[agent.harness])}
                      role="img"
                      aria-label={checking ? '检查中' : status[agent.harness]}
                      title={checking ? '检查中' : status[agent.harness]}
                    >
                      <ModelAvatar name={label} />
                    </span>
                    <span className="agent-label">{label}</span>
                    <MemberQuota agent={agent} catalog={catalog} quotas={quotas} compact />
                  </div>
                )
              })}
              {!agents.length && (
                <button className="join" onClick={() => show('addAgent')}>
                  <Plus />
                  添加成员
                </button>
              )}
            </div>
          </div>
          <div className="agent-details" id="agent-details" inert={compactAgents}>
            <div>
              {agents.map((agent) => (
                <div key={agent.id} className="client-info">
                  <div className="client-heading">
                    <ModelAvatar name={agentTitle(agent, agents, catalog)} />
                    {names[agent.harness]}
                    {agentSuffix(agent, agents, catalog)}
                    <button
                      className="edit-rights"
                      title={samePermissions(agent.permissions) ? '设置成员权限' : '部分权限已关闭'}
                      aria-label={'设置 ' + agentTitle(agent, agents, catalog) + ' 的权限'}
                      onClick={() => show('members', agent.id)}
                    >
                      权限
                    </button>
                    <span className={'login ' + health[agent.harness]}>
                      {checking ? '检查中' : status[agent.harness]}
                    </span>
                  </div>
                  {picker(agent)}
                  <MemberQuota agent={agent} catalog={catalog} quotas={quotas} />
                </div>
              ))}
              {agents.length < maxAgents && (
                <button className="join" onClick={() => show('addAgent')}>
                  <Plus />
                  添加成员
                </button>
              )}
            </div>
          </div>
        </div>
        <button className="help account-link" onClick={() => show('accounts')}>
          <CircleUserRound size={17} />
          <span>{account.enabled ? account.name : '账号设置'}</span>
          <small>{account.enabled ? (account.owner ? '主账号' : '我的账号') : '未启用'}</small>
        </button>
        <div className="sidebar-links">
          <button className="help" onClick={() => show('help')}>
            <CircleHelp size={17} />
            使用说明
          </button>
          {account.owner && (
            <button className="help" onClick={() => show('network')} disabled={loading || offline}>
              <Network size={17} />
              网络设置
            </button>
          )}
        </div>
      </aside>
      <main>
        <header className="bar">
          <button
            className="icon expand"
            title="展开侧栏"
            onClick={() => {
              setCollapsed(false)
              setMobile(window.matchMedia('(max-width: 800px)').matches)
            }}
          >
            <PanelLeft />
          </button>
          <button className="room-name" onClick={() => show('edit')}>
            <span>{displayName}</span>
            <ChevronDown size={15} />
          </button>
          <button className="path" onClick={() => show('edit')} title={project}>
            <FolderClosed size={15} />
            <span>{folder(project)}</span>
          </button>
          <button className="attendees" onClick={() => show('members')} title="参会成员">
            <HostAvatar />
            {agents.map((a) => (
              <ModelAvatar key={a.id} name={agentTitle(a, agents, catalog)} />
            ))}
            <span>{1 + agents.length} 位成员</span>
          </button>
          <button
            className="outputs-toggle"
            aria-label="产出物"
            title="产出物"
            aria-haspopup="dialog"
            onClick={() => show('outputs')}
          >
            <Files size={16} />
            <span>产出物</span>
            {outputs.length > 0 && <b>{outputs.length}</b>}
          </button>
          <ThemeSwitch />
        </header>
        {offline && (
          <div className="warning" role="alert">
            本地服务已断开，正在重新连接… <button onClick={() => void refresh()}>重试</button>
          </div>
        )}
        {arrival && (
          <div className="brief-arrival" role="status">
            <span>收到新简报 · {arrival.title}</span>
            <button onClick={() => select(arrival.id)}>查看简报</button>
            <button aria-label="忽略本次提示" onClick={() => setPendingBrief(undefined)}>
              <X size={15} />
            </button>
          </div>
        )}
        {room?.brief && (
          <BriefPanel
            key={id}
            brief={room.brief}
            project={room.project}
            busy={room.busy || offline}
            save={saveBrief}
          />
        )}
        {!room?.draft && (
          <>
            {loading ? (
              <div className="welcome">
                <LoaderCircle className="spin" />
              </div>
            ) : room?.messages.length ? (
              <Thread
                key={id}
                room={room}
                pending={pending}
                discuss={discuss}
                saveOutput={saveOutput}
                catalog={catalog}
                quote={quote}
                stop={stop}
                toast={setToast}
              />
            ) : room?.brief ? (
              <div className="ready">
                <Check />
                <h2>简报已确认</h2>
                <p>确认下方的开场问题和发言人，发送后开始讨论。</p>
              </div>
            ) : (
              <Welcome
                fill={(text) => {
                  draftPatch({ text })
                  input.current?.focus()
                }}
              />
            )}
            <div className="bottom">
              {pending.length > 0 && (
                <div className="turn">
                  <span className="pulse" />
                  {running
                    ? pending.length === 1
                      ? '共识讨论中'
                      : '共识讨论及单独回答中'
                    : pending.length + ' 位成员回答中'}
                  {available.length > 0 && ' · 可点名其他成员'}
                  <button onClick={() => stop(pending.length === 1 ? pending[0].id : undefined)}>
                    <Square size={11} />
                    {pending.length === 1 ? (running ? '停止共识' : '停止回答') : '停止全部'}
                  </button>
                </div>
              )}
              <div
                className={'composer' + (dragging ? ' file-drop' : '')}
                onDragOver={(e) => {
                  if (e.dataTransfer.types.includes('Files')) {
                    e.preventDefault()
                    setDragging(true)
                  }
                }}
                onDragLeave={(e) => {
                  if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget))
                    setDragging(false)
                }}
                onDrop={(e) => {
                  e.preventDefault()
                  setDragging(false)
                  enqueue(Array.from(e.dataTransfer.files))
                }}
                onPaste={(e) => {
                  if (e.clipboardData.files.length) {
                    e.preventDefault()
                    enqueue(Array.from(e.clipboardData.files))
                  }
                }}
              >
                {draft.fileError && (
                  <div role="alert" className="upload-error">
                    {draft.fileError}
                  </div>
                )}
                {withFiles && (
                  <PendingFiles
                    files={files}
                    sending={sending}
                    remove={(i) =>
                      draftPatch({ files: files.filter((_, j) => i !== j), fileError: undefined })
                    }
                  />
                )}
                {draft.quote && (
                  <div className="citation">
                    <span>
                      {draft.review && '待评价 · '}
                      {speakerName(draft.quote, catalog, agents)}　{quotePreview(draft.quote)}
                    </span>
                    <button aria-label="取消引用" onClick={() => draftPatch({ quote: undefined })}>
                      <X size={15} />
                    </button>
                  </div>
                )}
                <div className="compose-text">
                  <textarea
                    ref={input}
                    aria-label="会议发言"
                    rows={2}
                    maxLength={12000}
                    readOnly={sending}
                    value={draft.text}
                    placeholder={
                      withFiles
                        ? '可附加说明，发送只记录文件…'
                        : draft.target === 'note'
                          ? '补充背景，不邀请 AI 回答…'
                          : '输入你的问题或观点…'
                    }
                    onChange={(e) => draftPatch({ text: e.target.value })}
                    onKeyDown={(e) => {
                      if (
                        e.key === 'Enter' &&
                        !e.shiftKey &&
                        !e.nativeEvent.isComposing &&
                        e.keyCode !== 229
                      ) {
                        e.preventDefault()
                        void send()
                      }
                    }}
                  />
                  <input
                    type="file"
                    multiple
                    hidden
                    ref={chooser}
                    onChange={(e) => {
                      enqueue(Array.from(e.target.files ?? []))
                      e.target.value = ''
                    }}
                  />
                  <button
                    className="attach-button"
                    title="上传文件"
                    aria-label="上传文件"
                    disabled={loading || sending || offline}
                    onClick={() => chooser.current?.click()}
                  >
                    <Paperclip />
                    <span>上传文件</span>
                  </button>
                  <button
                    className="attach-button"
                    title="添加本地路径"
                    aria-label="添加本地路径"
                    disabled={loading || sending || offline}
                    onClick={() => show('path')}
                  >
                    <Link2 />
                    <span>本地路径</span>
                  </button>
                </div>
                {consensus && (
                  <div className="consensus-options">
                    <span>参与</span>
                    {agents.map((a) => {
                      const checked = participants.includes(a.id)
                      const name = agentTitle(a, agents, catalog)
                      return (
                        <button
                          key={a.id}
                          type="button"
                          aria-label={'参与讨论 · ' + name}
                          title={name}
                          aria-pressed={checked}
                          disabled={sending || (!checked && !available.includes(a.id))}
                          onClick={() =>
                            draftPatch({
                              participants: checked
                                ? participants.filter((x) => x !== a.id)
                                : [...participants, a.id],
                            })
                          }
                        >
                          {checked && <Check size={13} />}
                          <span>{name}</span>
                        </button>
                      )
                    })}
                    <button className="editor-link" onClick={() => show('members')}>
                      整合 · {agentName(integrator, catalog)}
                    </button>
                  </div>
                )}
                <div className="toolbar" role="group" aria-label="选择发言人">
                  {targets.map((t) => {
                    const member = agents.find((a) => a.id === t)
                    const label = targetLabel(t, agents, catalog)
                    const blocked = targetBusy(t, pending)
                    return (
                      <button
                        className={t === 'note' || t === 'everyone' ? 'target short' : 'target'}
                        title={blocked ? (member ? label + ' 正在回答' : '所有成员空闲后可邀请全员') : label}
                        aria-label={label}
                        key={t}
                        aria-pressed={draft.target === t}
                        onClick={() => {
                          draftPatch({ target: t })
                          input.current?.focus()
                        }}
                        disabled={sending || blocked || (withFiles && t !== 'note')}
                      >
                        {blocked && member ? (
                          <LoaderCircle className="spin" />
                        ) : (
                          <TargetIcon target={t} name={label} />
                        )}
                        <span className="target-text">{member ? agentName(member, catalog) : label}</span>
                        {member && agentSuffix(member, agents, catalog)}
                      </button>
                    )
                  })}
                  <div className="consensus-control">
                    <button
                      className="target short"
                      aria-label="达成共识"
                      aria-pressed={consensus}
                      disabled={consensusBlocked}
                      title={consensusBlocked ? '至少需要两位空闲成员' : '发起只读共识讨论'}
                      onClick={() => selectConsensus(depth)}
                    >
                      <TargetIcon target="consensus" name="达成共识" />
                      达成共识
                    </button>
                    <select
                      aria-label="共识深度"
                      disabled={consensusBlocked}
                      value={depth}
                      onChange={(e) => selectConsensus(e.target.value as ConsensusDepth)}
                    >
                      {Object.entries(consensusPlans).map(([value, p]) => (
                        <option value={value} key={value}>
                          {p.name}
                        </option>
                      ))}
                    </select>
                  </div>
                  {!agents.length && (
                    <button className="join" onClick={() => show('addAgent')}>
                      <Plus />
                      添加成员
                    </button>
                  )}
                  <button className="send" aria-label="发送" disabled={!canSend} onClick={send}>
                    {sending ? <LoaderCircle className="spin" /> : <ArrowUp size={20} strokeWidth={2.4} />}
                  </button>
                </div>
              </div>
              <div className="hint">
                <span>
                  <Check size={13} />
                  {consensus ? '只读讨论' : draft.target === 'note' ? '主持模式' : permissionHint}
                </span>
                {consensus
                  ? busy
                    ? '请选择至少两位空闲成员'
                    : plan.stages.length +
                      ' 个阶段 · ' +
                      participants.length +
                      ' 人表态 · 最多调用 ' +
                      (participants.length * (plan.stages.length - 1) + 1) +
                      ' 次'
                  : busy
                    ? draft.target === 'everyone'
                      ? '所有成员空闲后可邀请全员'
                      : '该成员正在回答'
                    : withFiles
                      ? sending
                        ? '正在保存到圆桌…'
                        : '附件仅发言 · 点名时共享本地路径'
                      : draft.target === 'note'
                        ? '仅记录，不唤起 AI'
                        : draft.target === 'everyone'
                          ? agents.length + ' 位成员将独立回答'
                          : '仅 ' + targetLabel(draft.target, agents, catalog) + ' 回答'}
                <span>Enter 发送　 Shift + Enter 换行</span>
              </div>
            </div>
          </>
        )}
        {toast && (
          <div role="status" className="toast">
            {toast}
          </div>
        )}
      </main>
      {modal === 'outputs' && (
        <OutputDrawer
          key={id}
          outputs={outputs}
          catalog={catalog}
          messages={room?.messages ?? []}
          remove={async (message) => {
            await api('output/remove', { id, message: message.id, savedAt: outputTime(message) })
            await refresh()
          }}
          close={() => show(null)}
          quote={(report) => {
            show(null)
            quote(report)
            requestAnimationFrame(() => input.current?.focus())
          }}
        />
      )}
      {modal === 'path' && (
        <Dialog title="添加本地路径" close={() => show(null)}>
          <PathForm limited={!account.owner} add={enqueue} close={() => show(null)} />
          {error && <p className="failure">{error}</p>}
        </Dialog>
      )}
      {(modal === 'new' || modal === 'edit' || modal === 'delete') && (
        <Dialog
          title={modal === 'new' ? '新建会议' : modal === 'edit' ? '会议设置' : '删除会议'}
          close={() => show(null)}
        >
          <form onSubmit={save}>
            {modal === 'delete' ? (
              <div className="delete-info">
                <strong>「{deleteTarget?.title}」</strong>
                <p>{deleteTarget?.project}</p>
                <p>
                  {deleteTarget?.draft ? '待确认草稿' : (deleteTarget?.count ?? 0) + ' 条消息'} ·{' '}
                  {deleteTarget && new Date(deleteTarget.updated).toLocaleString('zh-CN')}
                </p>
                <p>
                  删除后无法恢复。圆桌会删除本地记录、简报和上传副本。通过路径引用的原文件、项目文件和客户端会话会保留。
                </p>
                {deleteTarget &&
                  (drafts[deleteTarget.id]?.text ||
                    drafts[deleteTarget.id]?.files?.length ||
                    drafts[deleteTarget.id]?.quote) && (
                    <p className="failure">此会议中未发送的内容也会被删除。</p>
                  )}
                {targetChanged && !sending && (
                  <p className="failure">会议已被修改或删除，请关闭后重新选择。</p>
                )}
              </div>
            ) : (
              <>
                <label>
                  会议名称
                  <input
                    value={title}
                    autoFocus
                    placeholder="新会议"
                    onChange={(e) => setTitle(e.target.value)}
                    maxLength={60}
                  />
                </label>
                <label>
                  项目目录
                  <input
                    readOnly={!account.owner}
                    value={account.owner ? path : folder(path)}
                    title={path}
                    placeholder="输入运行圆桌的 Mac 上的项目绝对路径"
                    disabled={modal === 'edit' && (!!room?.messages.length || !!room?.brief?.confirmedAt)}
                    onChange={(e) => setPath(e.target.value)}
                  />
                </label>
                {modal === 'edit' && (!!room?.messages.length || !!room?.brief?.confirmedAt) ? (
                  <p>成员按各自权限访问项目。开始讨论后不能更换项目。</p>
                ) : (
                  <>
                    <div className="project-options">
                      {state.projects.map((s) => (
                        <button
                          type="button"
                          key={s}
                          title={s}
                          aria-pressed={path === s}
                          onClick={() => setPath(s)}
                        >
                          <FolderClosed size={14} />
                          {folder(s)}
                        </button>
                      ))}
                    </div>
                    <NewProject
                      home={account.home}
                      select={(path) => {
                        setPath(path)
                        void refresh()
                      }}
                    />
                  </>
                )}
              </>
            )}
            {error && <p className="failure">{error}</p>}
            <footer>
              <button type="button" className="outline" onClick={() => show(null)}>
                取消
              </button>
              <button
                className={modal === 'delete' ? 'remove' : 'primary'}
                disabled={sending || (modal === 'delete' && (!deleteTarget || targetChanged || offline))}
              >
                {modal === 'new' ? '创建会议' : modal === 'edit' ? '保存' : '确认删除'}
              </button>
            </footer>
          </form>
        </Dialog>
      )}
      {(modal === 'members' || modal === 'addAgent') && (
        <Dialog title={editMember ? '权限设置' : '成员管理'} close={() => show(null)}>
          <Members
            limited={!account.owner}
            adding={modal === 'addAgent'}
            initialAgent={agents.find((a) => a.id === editMember)}
            close={() => show(null)}
            key={id}
            agents={agents}
            catalog={catalog}
            blocked={memberBlocked}
            loading={modelsLoading}
            status={status}
            save={saveAgents}
            integrator={integrator}
            refresh={() => loadModels(true)}
            error={error}
          />
        </Dialog>
      )}
      {modal === 'search' && (
        <Dialog title="搜索会议" close={() => show(null)}>
          <input
            autoFocus
            aria-label="搜索"
            placeholder="搜索会议名称或项目"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
          <div className="results">
            {state.rooms
              .filter((r) =>
                (r.title + ' ' + folder(r.project)).toLowerCase().includes(query.trim().toLowerCase()),
              )
              .map((r) => roomLink(r, true))}
          </div>
        </Dialog>
      )}
      {modal === 'accounts' && <AccountSettings account={account} close={() => show(null)} />}
      {modal === 'network' && account.owner && (
        <NetworkSettings
          state={state}
          close={() => show(null)}
          saved={(network) => {
            setState((current) => ({ ...current, network }))
            show(null)
            setToast('网络设置已生效')
          }}
        />
      )}
      {modal === 'help' && (
        <Dialog title="如何主持会议" close={() => show(null)}>
          <h4>01　选择项目</h4>
          <p>新建会议或点击顶部会议名，绑定可信项目目录。会议记录保存在运行圆桌的 Mac 上，可从右上角导出。</p>
          <p>
            成员可编辑项目文件，使用 Shell
            搜索项目内容，也可联网搜索。普通讨论无需改文件。禁止删除是对成员的指令，客户端写权限仍可能允许删除。重要改动前请保留备份。
          </p>
          <p>
            主账号可从左下角管理同事账号和网络设置。启用账号后，每个人只能看到自己的会议。同事账号不能使用
            Shell 和 Obsidian。所有人共用本机客户端和额度，请只在可信网络使用。
          </p>
          <h4>02　控制发言</h4>
          <p>
            「仅发言」只记下你的补充。成员回答时可继续点名其他空闲成员。所有成员空闲时可选「全员回答」，让大家同时独立作答。多人共同修改时请分配不同文件。全员回答没有明确分工时，由首位具备对应权限的成员写入。
          </p>
          <p>
            「达成共识」可选 2 至 3 位空闲成员。快速、标准、深度共识分别进行 0、1、2
            轮交叉评审。整合人使用独立会话提出方案，不投票。发送前请核对调用次数。
          </p>
          <p>
            共识讨论期间禁止写入项目和笔记。采纳后报告保存到右上角「产出物」，不发送消息。成员回复和共识报告也可点击「保存为产出物」，供查看、下载或引用。单独保存报告不代表采纳。继续讨论只填入草稿。可在成员管理中单独设置方案整合
            Agent。
          </p>
          <h4>03　管理成员和模型</h4>
          <p>
            点击右上角成员头像管理最多 3 位 Agent。添加时先选
            Harness，再选模型。侧栏可快速切换下次发言模型。默认项显示 CLI 的推荐或已配置模型。GPT
            成员可各自选择思考深度，下次点名生效。切换到不支持该档位的模型时恢复默认。聊天记录保留当时指定的深度。
          </p>
          <p>
            点击侧栏「权限」或成员旁的铅笔，单独开关项目写入、Shell 搜索、联网搜索、Obsidian
            读取和写入。关闭笔记读取会一并关闭写入。修改权限后，仅该成员下次根据近期会议记录重开会话。
          </p>
          <h4>04　从 Codex 转入</h4>
          <p>
            在 Codex 里输入「$roundtable
            把刚才的讨论转入圆桌」。检查草稿后点「确认简报」，再发送开场问题。会话 ID
            仅用于本机追溯。会议中点击顶部简报可查看和修订。
          </p>
          <h4>05　使用已有账号</h4>
          <p>
            每次点名使用本机客户端额度。新会议有独立上下文，不导入桌面私聊。需要重新登录时，在终端运行 codex
            login 或 agy login，然后刷新侧栏状态。
          </p>
          <p>
            模型下方列出各周期剩余额度和本地恢复时间。Codex 显示账号共享额度，Antigravity 按 Gemini
            和第三方模型分组共享。同组成员的剩余额度不能相加。
          </p>
          <h4>06　搜索项目与笔记</h4>
          <p>
            点名时可让成员用 rg、grep 或 ls 检索项目，或调用 Obsidian MCP
            搜索和读取笔记。需要写入时请说明操作和笔记路径，例如「把本次决议追加到 Obsidian 的
            项目/周会.md」。
          </p>
          <p>
            成员会收到先读取再按版本修改的指令。删除工具已禁用，写入工具仍可覆盖正文。重要笔记请保留备份。
          </p>
          <h4>07　分享文件</h4>
          <p>
            上传或拖入文件会保存本地副本。「本地路径」直接引用原件，每行一个。可附加文字，发送后只记录一条「仅发言」。再点名提问，成员就能按需读取附件。文件内容可能随客户端请求发送给模型服务。
          </p>
        </Dialog>
      )}
    </div>
  )
}

createRoot(document.getElementById('root')!).render(
  <AccountGate>{(account) => <App account={account} />}</AccountGate>,
)
