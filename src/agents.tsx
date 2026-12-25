import { useState } from 'react'
import { Check, ChevronDown, ChevronLeft, Pencil, Plus, UserMinus, RefreshCw } from 'lucide-react'
import {
  members,
  defaultPermissions,
  samePermissions,
  type Permissions,
  type Integrator,
  maxAgents,
  names,
  compatibleEffort,
  selectedModel,
  type ModelOption,
  type Quotas,
  type Agent,
  type Member,
  type ModelCatalog,
} from './types'
import { agentTitle, compactQuota, quotaGroup } from './identity'
import './agents.css'

// HTTP LAN pages lack crypto.randomUUID, but getRandomValues is available.
function memberId() {
  const bytes = crypto.getRandomValues(new Uint8Array(16))
  bytes[6] = (bytes[6] & 15) | 64
  bytes[8] = (bytes[8] & 63) | 128
  const hex = Array.from(bytes, (n) => n.toString(16).padStart(2, '0')).join('')
  return `agent-${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}` as const
}

export function ModelAvatar({ name }: { name: string }) {
  const family = /^gpt/i.test(name)
    ? 'gpt'
    : /^claude/i.test(name)
      ? 'claude'
      : /^gemini|orchestrator/i.test(name)
        ? 'gemini'
        : 'unknown'
  return (
    <span className={'avatar model-avatar ' + family} aria-hidden="true" title={name}>
      {family === 'gemini' ? (
        <svg viewBox="0 0 32 32">
          <path fill="white" d="M16 2Q17.5 14.5 30 16Q17.5 17.5 16 30Q14.5 17.5 2 16Q14.5 14.5 16 2" />
        </svg>
      ) : family === 'claude' ? (
        <svg viewBox="0 0 32 32" stroke="white" strokeLinecap="round">
          {Array.from({ length: 12 }, (_, i) => (
            <path
              key={i}
              transform={'rotate(' + 30 * i + ' 16 16)'}
              d={'M16 16V' + (3 + ((i * 7) % 4))}
              strokeWidth="2.8"
            />
          ))}
        </svg>
      ) : (
        <svg viewBox="0 0 32 32">
          <text
            x="16"
            y="21"
            textAnchor="middle"
            fontWeight="700"
            fontSize={family === 'gpt' ? 13 : 16}
            fill="white"
          >
            {family === 'gpt' ? 'GPT' : name.slice(0, 1)}
          </text>
        </svg>
      )}
    </span>
  )
}

export function effortLabel(value: string) {
  return value === 'xhigh' ? 'XHigh' : value[0].toUpperCase() + value.slice(1)
}

export function EffortPicker({
  option,
  value,
  label,
  disabled,
  onChange,
}: {
  option?: ModelOption
  value?: string
  label?: string
  disabled: boolean
  onChange: (effort?: string) => void
}) {
  const levels = option?.efforts ?? []
  if (!levels.length && !value) return null
  return (
    <label className="effort-picker">
      思考深度
      <span className={label ? 'model-picker' : 'model-field'}>
        <select
          aria-label={label ? label + ' 思考深度' : '思考深度'}
          value={value ?? ''}
          disabled={disabled}
          onChange={(e) => onChange(e.target.value || undefined)}
        >
          <option value="">默认{option?.defaultEffort && ' · ' + effortLabel(option.defaultEffort)}</option>
          {value && !levels.includes(value) && (
            <option disabled value={value}>
              {effortLabel(value)}（未列出）
            </option>
          )}
          {levels.map((level) => (
            <option key={level} value={level}>
              {effortLabel(level)}
            </option>
          ))}
        </select>
        <ChevronDown />
      </span>
    </label>
  )
}

const resetFormat = new Intl.DateTimeFormat('zh-CN', {
  month: 'numeric',
  day: 'numeric',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
})
const groupNames = {
  codex: 'Codex 账号共享',
  gemini: 'Gemini 模型共享',
  thirdParty: 'Antigravity 第三方模型共享',
}

function QuotaPercent({ remaining }: { remaining: number }) {
  const percent = remaining > 0 && remaining < 1 ? '<1%' : Math.round(remaining) + '%'
  return <b className={remaining === 0 ? 'empty' : remaining < 10 ? 'low' : ''}>{percent}</b>
}

export function MemberQuota({
  agent,
  catalog,
  quotas,
  compact = false,
}: {
  agent: Agent
  catalog: ModelCatalog
  quotas?: Quotas
  compact?: boolean
}) {
  if (compact) {
    const { period, window } = compactQuota(agent, catalog, quotas)
    const reset = window?.resetsAt ? ' · ' + resetFormat.format(window.resetsAt) + ' 恢复' : ''
    const status = window ? '剩余' : quotas ? '额度暂不可用' : '正在查询额度'
    return (
      <span className="quota compact-quota" title={period + status + reset}>
        {period}
        {window ? <QuotaPercent remaining={window.remaining} /> : quotas ? '—' : '…'}
      </span>
    )
  }
  const group = quotaGroup(agent, catalog)
  const windows = group && quotas?.[group]
  if (!group || !windows?.length)
    return <div className="quota">{quotas ? '额度暂不可用' : '正在查询额度…'}</div>
  return (
    <div className="quota" title={groupNames[group] + ' · 恢复时间按本地时区显示'}>
      {windows.map(({ minutes, remaining, resetsAt }) => {
        const period =
          minutes === 10080
            ? '每周'
            : minutes === 1440
              ? '每天'
              : minutes % 60 === 0
                ? minutes / 60 + '小时'
                : minutes + '分钟'
        return (
          <div key={minutes}>
            <span>
              {period}剩余 <QuotaPercent remaining={remaining} />
            </span>
            {resetsAt ? (
              <time dateTime={new Date(resetsAt).toISOString()}>{resetFormat.format(resetsAt)} 恢复</time>
            ) : (
              <span>{remaining === 100 ? '已满' : '恢复时间未知'}</span>
            )}
          </div>
        )
      })}
    </div>
  )
}

function PermissionFields({
  limited,
  value,
  change,
  blocked,
}: {
  limited: boolean
  value: Permissions
  change: (next: Permissions) => void
  blocked: boolean
}) {
  const items: [string, boolean, Partial<Permissions>][] = [
    ['项目写入', value.write, { write: !value.write }],
    ['Shell 搜索', value.shell, { shell: !value.shell }],
    ['联网搜索', value.web, { web: !value.web }],
    ['Obsidian 读取', value.obsidian !== 'off', { obsidian: value.obsidian === 'off' ? 'read' : 'off' }],
    [
      'Obsidian 写入',
      value.obsidian === 'write',
      { obsidian: value.obsidian === 'write' ? 'read' : 'write' },
    ],
  ]
  return (
    <fieldset className="rights" disabled={blocked}>
      <legend>成员权限</legend>
      {items.map(([label, active, patch]) => (
        <button
          key={label}
          type="button"
          className="right-switch"
          role="switch"
          aria-checked={active}
          disabled={
            (limited && ('shell' in patch || 'obsidian' in patch)) ||
            (patch.obsidian === 'write' && value.obsidian === 'off')
          }
          onClick={() => change({ ...value, ...patch })}
        >
          {label}
          <span aria-hidden="true" />
        </button>
      ))}
    </fieldset>
  )
}

type Props = {
  limited: boolean
  adding: boolean
  initialAgent?: Agent
  close: () => void
  agents: Agent[]
  catalog: ModelCatalog
  blocked: boolean
  loading: boolean
  status: Record<Member, string>
  integrator: Integrator
  save: (value: Agent[], integrator?: Integrator) => Promise<boolean>
  refresh: () => void
  error: string
}
export function Members({
  limited,
  adding,
  initialAgent,
  close,
  agents,
  catalog,
  blocked,
  loading,
  status,
  save,
  integrator,
  refresh,
  error,
}: Props) {
  const [form, setForm] = useState<'new' | Agent | undefined>(adding ? 'new' : initialAgent)
  const [remove, setRemove] = useState<Agent>()
  const [harness, setHarness] = useState<Member | undefined>(initialAgent?.harness)
  const [model, setModel] = useState(initialAgent?.model ?? '')
  const [effort, setEffort] = useState(initialAgent?.effort)
  const defaults: Permissions = limited
    ? { ...defaultPermissions, shell: false, obsidian: 'off' }
    : defaultPermissions
  const [permissions, setPermissions] = useState<Permissions>(initialAgent?.permissions ?? defaults)
  const [fault, setFault] = useState('')
  const options = harness ? catalog[harness] : []
  const editor: Agent = { ...integrator, id: 'agent-integrator' }
  const integrating = form && form !== 'new' && form.id === editor.id
  const allowDefault = integrating || (form && form !== 'new' && form.id === harness)
  const option = model || allowDefault ? selectedModel(options, model) : undefined
  const editing = form && form !== 'new' ? form : undefined
  const sameModel =
    editing && editing.harness === harness && editing.model === model && editing.effort === effort
  const changedPermissions = editing && !samePermissions(editing.permissions, permissions)
  const latest = integrating ? editor : agents.find((a) => a.id === editing?.id)
  const stale =
    editing &&
    (!latest ||
      latest.harness !== editing.harness ||
      latest.model !== editing.model ||
      latest.effort !== editing.effort ||
      !samePermissions(latest.permissions, editing.permissions))
  const canSubmit =
    !stale && !!harness && !blocked && (sameModel ? changedPermissions : !!option || (integrating && !model))
  function start(agent: 'new' | Agent) {
    setForm(agent)
    setHarness(agent === 'new' ? undefined : agent.harness)
    setModel(agent === 'new' ? '' : agent.model)
    setEffort(agent === 'new' ? undefined : agent.effort)
    setPermissions(agent === 'new' ? defaults : (agent.permissions ?? defaults))
    setFault('')
  }
  async function submit() {
    if (!harness || !form || !canSubmit) return
    if (integrating) {
      if (await save(agents, { harness, model, effort })) setForm(undefined)
      return
    }
    const agent: Agent = {
      id: form === 'new' || form.harness !== harness ? memberId() : form.id,
      model,
      effort,
      harness,
      permissions,
    }
    const next = form === 'new' ? [...agents, agent] : agents.map((a) => (a.id === form.id ? agent : a))
    if (await save(next)) {
      if (initialAgent) close()
      else setForm(undefined)
    } else setFault('未保存，请检查模型列表或重新打开成员管理。')
  }
  const failure = (error || fault) && (
    <p className="failure" role="alert">
      {error || fault}
    </p>
  )
  if (remove)
    return (
      <div className="roster">
        <div className="person">
          <ModelAvatar name={agentTitle(remove, agents, catalog)} />
          <strong>{agentTitle(remove, agents, catalog)}</strong>
        </div>
        <p>从本场会议移除这位成员？过去的消息和引用都会保留。重新添加时会开启独立会话。</p>
        {failure}
        <footer>
          <button className="outline" onClick={() => setRemove(undefined)}>
            取消
          </button>
          <button
            className="remove"
            disabled={blocked}
            onClick={async () => {
              if (await save(agents.filter((a) => a.id !== remove.id))) setRemove(undefined)
            }}
          >
            确认移除
          </button>
        </footer>
      </div>
    )
  if (form)
    return (
      <div className="roster agent-form">
        {initialAgent ? (
          <div className="person moderator">
            <ModelAvatar name={agentTitle(initialAgent, agents, catalog)} />
            <strong>{agentTitle(initialAgent, agents, catalog)}</strong>
          </div>
        ) : (
          <>
            <button
              className="back"
              onClick={() => {
                setForm(undefined)
                setFault('')
              }}
            >
              <ChevronLeft />
              返回成员列表
            </button>
            {integrating && (
              <>
                <h3>方案整合 Agent</h3>
                <p>每次新开独立 CLI 会话，仅根据讨论材料整理候选方案，不参与表态。</p>
              </>
            )}
            <h3>Harness</h3>
            <div className="harnesses">
              {members.map((h) => (
                <button
                  key={h}
                  aria-pressed={harness === h}
                  disabled={blocked}
                  onClick={() => {
                    if (harness !== h) {
                      setHarness(h)
                      setModel('')
                      setEffort(undefined)
                    }
                  }}
                >
                  <span>
                    {names[h]}
                    <small>{status[h]}</small>
                  </span>
                  {harness === h && <Check />}
                </button>
              ))}
            </div>
            <div className="catalog-title">
              <label htmlFor="agent-model">模型</label>
              <button className="icon" title="刷新模型列表" onClick={refresh} disabled={loading}>
                <RefreshCw className={loading ? 'spin' : ''} />
              </button>
            </div>
            <div className="model-field">
              {option && <ModelAvatar name={option.name} />}
              <select
                id="agent-model"
                disabled={!harness || blocked || !options.length}
                value={model}
                onChange={(e) => {
                  setModel(e.target.value)
                  setEffort(compatibleEffort(options, e.target.value, effort))
                }}
              >
                <option disabled={!allowDefault} value="">
                  {allowDefault
                    ? '默认 · ' + (options.find((o) => o.default)?.name ?? 'CLI')
                    : !harness
                      ? '请先选择 Harness'
                      : loading
                        ? '正在获取模型…'
                        : !options.length
                          ? '没有可用模型，请刷新'
                          : '请选择模型'}
                </option>
                {options.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.name}
                  </option>
                ))}
              </select>
              <ChevronDown />
            </div>
            <EffortPicker option={option} value={effort} disabled={blocked || loading} onChange={setEffort} />
          </>
        )}
        {!integrating && (
          <>
            <PermissionFields
              limited={limited}
              value={permissions}
              blocked={blocked}
              change={setPermissions}
            />
            {limited && <p>同事账号不可使用 Shell 和 Obsidian。</p>}
            {harness === 'antigravity' && !permissions.web && (
              <p>网页读取已禁用。内置搜索由成员遵守禁用指令。</p>
            )}
            <p>
              {changedPermissions || initialAgent
                ? '修改权限后，下次点名将用近期公开记录重开这位成员的会话。'
                : form === 'new'
                  ? '新成员只在被点名时收到已确认简报和近期公开讨论。'
                  : '更换 Harness 将开启独立会话，历史发言保留原来的模型名。'}
            </p>
          </>
        )}
        {stale && (
          <p role="alert" className="failure">
            成员已变更，请关闭后重新打开。
          </p>
        )}
        {failure}
        <footer>
          <button
            className="outline"
            onClick={() => {
              if (initialAgent) return close()
              setForm(undefined)
              setFault('')
            }}
          >
            取消
          </button>
          <button className="primary" disabled={!canSubmit} onClick={submit}>
            {form === 'new' ? '确认添加' : '保存修改'}
          </button>
        </footer>
      </div>
    )
  return (
    <div className="roster">
      <div className="person moderator">
        <span className="avatar host">我</span>
        <strong>我</strong>
        <small>主持人</small>
      </div>
      <div className="agent-count">
        <h3>Agent 成员</h3>
        <span>
          {agents.length} / {maxAgents}
        </span>
      </div>
      {agents.map((a) => {
        const label = agentTitle(a, agents, catalog)
        return (
          <div key={a.id} className="person">
            <ModelAvatar name={label} />
            <div>
              <strong>{label}</strong>
              <small>
                {names[a.harness]} · {status[a.harness]}
                {!a.model ? ' · 跟随默认' : ''}
                {a.effort && ' · 思考深度 ' + effortLabel(a.effort)}
                {!samePermissions(a.permissions) && ' · 已限制权限'}
              </small>
            </div>
            <button
              className="icon"
              title="编辑成员"
              aria-label={'编辑 ' + label}
              disabled={blocked}
              onClick={() => start(a)}
            >
              <Pencil />
            </button>
            <button
              className="icon"
              title="移除成员"
              aria-label={'移除 ' + label}
              disabled={blocked}
              onClick={() => setRemove(a)}
            >
              <UserMinus />
            </button>
          </div>
        )
      })}
      <button
        className="add-agent"
        disabled={blocked || agents.length >= maxAgents}
        onClick={() => start('new')}
      >
        <Plus />
        {agents.length >= maxAgents ? '已达 3 位成员上限' : '添加 Agent'}
      </button>
      <div className="agent-count">
        <h3>方案整合 Agent</h3>
        <span>独立会话 · 不占席位</span>
      </div>
      <div className="person">
        <ModelAvatar name={agentTitle(editor, [editor], catalog)} />
        <div>
          <strong>{agentTitle(editor, [editor], catalog)}</strong>
          <small>
            {names[editor.harness]} · {status[editor.harness]}
            {!editor.model ? ' · 跟随默认' : ''}
            {editor.effort && ' · ' + effortLabel(editor.effort)}
          </small>
        </div>
        <button
          className="icon"
          aria-label="编辑方案整合 Agent"
          title="编辑方案整合 Agent"
          disabled={blocked}
          onClick={() => start(editor)}
        >
          <Pencil />
        </button>
      </div>
      {failure}
      <p>
        {blocked
          ? '当前正在处理请求，请稍后修改成员。'
          : '点铅笔可调整模型和权限。每位成员的设置只在本场会议生效。'}
      </p>
    </div>
  )
}
