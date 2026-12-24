import { execFile, spawn } from 'node:child_process'
import manifest from '../package.json' with { type: 'json' }
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import type { ModelCatalog, ModelOption, Quotas, QuotaWindow } from '../src/types.ts'

const exec = promisify(execFile)
export function modelId(value: unknown): string | undefined {
  return typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:/+-]{0,126}$/.test(value) ? value : undefined
}

// One local protocol connection for a metadata request. No prompts or tool approvals.
type Rpc = (method: string, params: object) => Promise<any>
async function metadata<T>(cwd: string, request: (call: Rpc) => Promise<T>): Promise<T> {
  const proc = spawn('codex', ['app-server'], { cwd })
  proc.stderr.resume()
  const lines = createInterface({ input: proc.stdout })
  const timeout = setTimeout(() => {
    failed()
    proc.kill('SIGKILL')
  }, 12000)
  let seq = 0
  let current: ReturnType<typeof Promise.withResolvers<unknown>> | undefined
  function failed() {
    current?.reject(Error('无法获取客户端模型信息。'))
  }
  proc.on('error', failed)
  proc.on('close', failed)
  proc.stdin.on('error', failed)
  lines.on('line', (line) => {
    let msg
    try {
      msg = JSON.parse(line)
    } catch {
      return
    }
    if (msg?.id !== seq || msg.method) return
    if (msg.error) failed()
    else current?.resolve(msg.result)
  })
  function write(method: string, params: object, id?: number) {
    proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  }
  const call: Rpc = (method, params) => {
    current = Promise.withResolvers()
    write(method, params, ++seq)
    return current.promise
  }
  try {
    await call('initialize', {
      clientInfo: { name: manifest.name, version: manifest.version },
    })
    write('initialized', {})
    return await request(call)
  } finally {
    clearTimeout(timeout)
    lines.close()
    proc.stdin.end()
    proc.kill()
  }
}

export function codexOption(m: {
  model?: string
  id?: string
  hidden?: boolean
  displayName?: string
  isDefault?: boolean
  supportedReasoningEfforts?: { reasoningEffort: string }[]
  defaultReasoningEffort?: string
}): ModelOption | undefined {
  const id = modelId(m.model ?? m.id)
  if (!id || m.hidden) return
  const option: ModelOption = { id, name: m.displayName || id, default: !!m.isDefault }
  if (Array.isArray(m.supportedReasoningEfforts)) {
    option.efforts = m.supportedReasoningEfforts
      .map((e) => e?.reasoningEffort)
      .filter((e) => typeof e === 'string' && /^[a-z][a-z0-9_-]{0,31}$/.test(e))
    if (m.defaultReasoningEffort && option.efforts.includes(m.defaultReasoningEffort))
      option.defaultEffort = m.defaultReasoningEffort
  }
  return option
}

async function codexModels(): Promise<ModelOption[]> {
  return metadata(process.cwd(), async (call) => {
    const options: ModelOption[] = []
    let cursor: string | undefined
    do {
      const page = await call('model/list', { limit: 100, includeHidden: false, cursor })
      for (const m of page.data) {
        const option = codexOption(m)
        if (option) options.push(option)
      }
      cursor = page.nextCursor
    } while (cursor && options.length < 500)
    return options
  })
}

export function agyList(output: string, setting?: string): ModelOption[] {
  const result = new Map<string, ModelOption>()
  const key = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '')
  for (const line of output.split(/\r?\n/)) {
    const [slug, display] = line.split('\t')
    const id = modelId(slug)
    if (id && display?.trim()) {
      const name = display.trim()
      result.set(id, { id, name, default: !!setting && [id, name].some((v) => key(v) === key(setting)) })
    }
  }
  return [...result.values()]
}

async function agyModels() {
  const { stdout } = await exec('agy', ['models'], { timeout: 15000, encoding: 'utf8' })
  let setting: string | undefined
  try {
    const path = join(homedir(), '.gemini/antigravity-cli/settings.json')
    const { model } = JSON.parse(await readFile(path, 'utf8'))
    if (typeof model === 'string') setting = model
  } catch {
    /* An unset preference leaves the CLI in charge of selection. */
  }
  return agyList(stdout, setting)
}

let current: ModelCatalog = { codex: [], antigravity: [] }
export function knownModels() {
  return current
}
let cached: Promise<ModelCatalog> | undefined
let expires = 0
export function catalog(refresh = false) {
  if (!cached || Date.now() >= expires || refresh) {
    expires = Date.now() + 300000
    cached = Promise.all([codexModels().catch(() => []), agyModels().catch(() => [])]).then(
      ([codex, antigravity]) => (current = { codex, antigravity }),
    )
  }
  return cached
}

export async function codexSessionModel(cwd: string, session: string) {
  return metadata(cwd, async (call) => {
    const result = await call('thread/read', { threadId: session, includeTurns: false })
    return modelId(result.thread?.model)
  }).catch(() => undefined)
}

// Only publish quota windows. Both CLIs may return private account details alongside them.
type CodexWindow = { usedPercent: number; windowDurationMins: number; resetsAt?: number }
export function codexQuota(limits?: {
  primary?: CodexWindow | null
  secondary?: CodexWindow | null
}): QuotaWindow[] {
  const windows: QuotaWindow[] = []
  for (const w of [limits?.primary, limits?.secondary]) {
    if (
      !w ||
      !Number.isFinite(w.usedPercent) ||
      w.usedPercent < 0 ||
      w.usedPercent > 100 ||
      !Number.isSafeInteger(w.windowDurationMins) ||
      w.windowDurationMins <= 0
    )
      continue
    const entry: QuotaWindow = { minutes: w.windowDurationMins, remaining: 100 - w.usedPercent }
    if (
      typeof w.resetsAt === 'number' &&
      w.resetsAt > 0 &&
      Number.isFinite(new Date(w.resetsAt * 1000).getTime())
    )
      entry.resetsAt = w.resetsAt * 1000
    windows.push(entry)
  }
  return windows.sort((a, b) => a.minutes - b.minutes)
}

export function agyQuota(output: string): Quotas {
  const groups = JSON.parse(output)?.command?.data?.groups
  const result: Quotas = {}
  if (!Array.isArray(groups)) return result
  for (const group of groups) {
    if (!Array.isArray(group?.buckets)) continue
    for (const b of group.buckets) {
      if (
        !b ||
        b.disabled ||
        !Number.isFinite(b.remaining_fraction) ||
        b.remaining_fraction < 0 ||
        b.remaining_fraction > 1
      )
        continue
      const key = typeof b.id === 'string' && /^(gemini|3p)-/.exec(b.id)?.[1]
      const minutes =
        b.window === 'weekly' ? 10080 : b.window === '5h' ? 300 : b.window === 'daily' ? 1440 : 0
      if (!key || !minutes) continue
      const windows = (result[key === 'gemini' ? 'gemini' : 'thirdParty'] ??= [])
      const entry: QuotaWindow = { minutes, remaining: 100 * b.remaining_fraction }
      const reset = typeof b.reset_time === 'string' ? Date.parse(b.reset_time) : NaN
      if (Number.isFinite(reset)) entry.resetsAt = reset
      windows.push(entry)
    }
  }
  for (const windows of Object.values(result)) windows.sort((a, b) => a.minutes - b.minutes)
  return result
}

let cachedQuotas: Promise<Quotas> | undefined
let quotaExpiry = 0
let querying = false
export function quotas(refresh = false) {
  if (!cachedQuotas || (!querying && (refresh || Date.now() >= quotaExpiry))) {
    querying = true
    cachedQuotas = Promise.all([
      metadata(process.cwd(), async (call) =>
        codexQuota((await call('account/rateLimits/read', {})).rateLimits),
      ).catch(() => []),
      exec('agy', ['usage', '--json'], { timeout: 15000, encoding: 'utf8' })
        .then(({ stdout }) => agyQuota(stdout))
        .catch(() => ({})),
    ])
      .then(([codex, agy]) => ({ codex, ...agy }))
      .finally(() => {
        querying = false
        quotaExpiry = Date.now() + 45000
      })
  }
  return cachedQuotas
}
