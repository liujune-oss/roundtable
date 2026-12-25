export const members = ['codex', 'antigravity'] as const
export type Member = (typeof members)[number]
export const maxAgents = 3
export type AgentId = Member | `agent-${string}`
export type Permissions = { write: boolean; shell: boolean; web: boolean; obsidian: 'off' | 'read' | 'write' }
export const defaultPermissions: Permissions = { write: true, shell: true, web: true, obsidian: 'write' }
export type Account = {
  name: string
  owner: boolean
  enabled: boolean
  local: boolean
  home?: string
  members?: string[]
}
export function accountAgent(agent: Agent): Agent {
  return {
    ...agent,
    permissions: { ...(agent.permissions ?? defaultPermissions), shell: false, obsidian: 'off' },
  }
}
export function samePermissions(a: Permissions = defaultPermissions, b: Permissions = defaultPermissions) {
  return a.write === b.write && a.shell === b.shell && a.web === b.web && a.obsidian === b.obsidian
}
export type Agent = {
  id: AgentId
  harness: Member
  model: string
  effort?: string
  permissions?: Permissions
}
export type Integrator = Pick<Agent, 'harness' | 'model' | 'effort'>
export const defaultIntegrator: Integrator = { harness: 'codex', model: '' }
export type Target = AgentId | 'note' | 'both' | 'everyone' | 'consensus'
export const consensusPlans = {
  quick: { name: '快速共识', stages: ['独立思考', '方案整合', '最终表态'] },
  standard: { name: '标准共识', stages: ['独立思考', '交叉评审', '方案整合', '最终表态'] },
  deep: {
    name: '深度共识',
    stages: ['独立思考', '第一轮交叉评审', '第二轮交叉评审', '方案整合', '最终表态'],
  },
} as const
export type ConsensusDepth = keyof typeof consensusPlans
export const stances = ['同意', '保留意见', '反对', '无法判断'] as const
export type Stance = (typeof stances)[number]
export type Contribution = {
  agentId?: AgentId
  name: string
  state: Message['state']
  text: string
  stance?: Stance
}
export type Consensus = {
  adoptedAt?: number
  depth: ConsensusDepth
  started: number
  participants: AgentId[]
  integrator: string
  stages: Contribution[][]
  outcome?: string
}
export function defaultAgents(models: ModelChoices = {}): Agent[] {
  return members.map((harness) => ({ id: harness, harness, model: models[harness] || '' }))
}
export const names = {
  codex: 'Codex',
  antigravity: 'Antigravity',
  host: '我',
  note: '仅发言',
  both: '两位都回答',
}
export const attachmentLimit = 32
export const uploadLimit = 1024 * 1024 * 1024
export type Attachment = { name: string; path: string; size: number; source: 'upload' | 'local' }
export type Message = {
  // 旧版只记录采纳时间。显式的 0 表示已移出产出物，仍保留采纳记录。
  savedAt?: number
  attachments?: Attachment[]
  id: string
  from: Member | 'host' | 'consensus'
  consensus?: Consensus
  text: string
  time: number
  state: 'done' | 'waiting' | 'stopped' | 'error'
  target?: Target
  quote?: string
  review?: true
  round: string
  agentId?: AgentId
  ordinal?: number
  modelName?: string
  requestedModel?: string
  requestedEffort?: string
  reportedModel?: ModelReport
}
export function outputTime(message: Message) {
  if (message.savedAt === 0) return 0
  return Math.max(message.savedAt ?? 0, message.consensus?.adoptedAt ?? 0)
}
export function consensusFilename(question: string, time: number) {
  const date = new Date(time)
  const pad = (n: number) => String(n).padStart(2, '0')
  const day = [date.getFullYear(), pad(date.getMonth() + 1), pad(date.getDate())].join('-')
  const stamp = day + '_' + pad(date.getHours()) + pad(date.getMinutes())
  const clean = question
    .normalize('NFC')
    .replace(/[<>:"/\\|?*\p{Cc}\p{Bidi_Control}\s]+/gu, ' ')
    .trim()
  const title = Array.from(clean)
    .slice(0, 48)
    .join('')
    .replace(/[ .。？！!]+$/u, '')
  return ['共识报告', title, stamp].filter(Boolean).join('-') + '.md'
}
export function canAdopt(message: Message): message is Message & { consensus: Consensus } {
  return (
    message.from === 'consensus' &&
    message.state === 'done' &&
    !!message.consensus &&
    ['完全共识', '基本共识', '有条件共识'].includes(message.consensus.outcome ?? '')
  )
}
export type RoomInfo = {
  id: string
  title: string
  project: string
  updated: number
  busy: boolean
  count: number
  draft?: boolean
}
export type Room = RoomInfo & {
  agents: Agent[]
  integrator?: Integrator
  brief?: Brief
  messages: Message[]
  models?: ModelChoices
}
export type Health = Record<Member, 'online' | 'signed-out' | 'missing' | 'unknown'>

export type QuotaWindow = { minutes: number; remaining: number; resetsAt?: number }
export type Quotas = Partial<Record<'codex' | 'gemini' | 'thirdParty', QuotaWindow[]>>

export type ModelOption = {
  id: string
  name: string
  default: boolean
  efforts?: string[]
  defaultEffort?: string
}
export function selectedModel(options: ModelOption[], model: string) {
  return options.find((option) => (model ? option.id === model : option.default))
}
export function compatibleEffort(options: ModelOption[], model: string, effort?: string) {
  return effort && selectedModel(options, model)?.efforts?.includes(effort) ? effort : undefined
}
export type ModelCatalog = Record<Member, ModelOption[]>
export type ModelChoices = Partial<Record<Member, string>>
export type ModelReport = { id: string; source: 'cli' | 'session' | 'turn' }
export function modelLabel(m: Message, options: ModelOption[] = []) {
  const label = (id: string) => options.find((o) => o.id === id)?.name ?? id
  const report = m.reportedModel
  if (m.from === 'antigravity' && report?.source === 'session') {
    return m.requestedModel ? '指定 ' + label(m.requestedModel) : '本轮模型未核实'
  }
  if (report) {
    const prefix = report.source === 'session' ? '会话 ' : ''
    const changed = m.requestedModel !== report.id && m.requestedModel
    return prefix + label(report.id) + (changed ? '（指定 ' + label(changed) + '）' : '')
  }
  if (m.requestedModel) return '指定 ' + label(m.requestedModel)
  return m.requestedModel === '' ? (m.state === 'done' ? 'CLI 默认 · 未回报' : 'CLI 默认') : ''
}

export function modelHint(m: Message) {
  const report = m.reportedModel
  if (!report) return m.requestedModel ? '请求指定 · ' + m.requestedModel : '由 CLI 决定，未收到模型 ID'
  if (report.source === 'session' && m.from === 'antigravity') return '旧会话设置无法证明本轮使用的模型'
  const source = {
    turn: m.state === 'error' ? '本轮执行记录' : '本轮最终响应',
    cli: '客户端回报',
    session: '回答结束后的会话设置',
  }
  return source[report.source] + ' · ' + report.id
}

export const briefFields = {
  goal: '会议目标',
  background: '讨论背景',
  requirements: '用户需求',
  facts: '已确认事实',
  decisions: '已达成共识',
  proposals: 'Codex 建议',
  assumptions: '待验证假设',
  questions: '待解决问题',
  references: '相关资料',
} as const
export const briefKeys = Object.keys(briefFields) as (keyof typeof briefFields)[]
export type Sections = Record<keyof typeof briefFields, string>
export type Brief = {
  sections: Sections
  opening: string
  threadId: string
  importedAt: number
  version: number
  confirmedAt?: number
}

export function formatBrief(brief: Brief) {
  return briefKeys
    .filter((k) => brief.sections[k])
    .map((k) => '### ' + briefFields[k] + '\n\n' + brief.sections[k])
    .join('\n\n')
}

export type NetworkConfig = {
  mode: 'local' | 'all' | 'allowlist'
  allowlist: string
  mappedHost: string
}
