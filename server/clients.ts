import { execFile, spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { homedir } from 'node:os'
import { promisify } from 'node:util'
import {
  defaultPermissions,
  type Permissions,
  type Health,
  type Member,
  type ModelReport,
} from '../src/types.ts'

import { modelId, codexSessionModel } from './models.ts'
import { readTurns, turnModel } from './agy-model.ts'

export type Request = {
  model?: string
  effort?: string
  member: Member
  permissions?: Permissions
  project: string
  files?: string[]
  prompt: string
  session?: string
  signal: AbortSignal
}
export type Reply = { text: string; session: string; reportedModel?: ModelReport }
export type Runner = (req: Request) => Promise<Reply>

function check(bin: string, args: string[]): Promise<Health[Member]> {
  return new Promise((resolve) => {
    execFile(bin, args, { timeout: 10000 }, (error) => {
      if (!error) return resolve('online')
      if (error.code === 'ENOENT') return resolve('missing')
      resolve(error.code === 1 ? 'signed-out' : 'unknown')
    })
  })
}

export async function health(): Promise<Health> {
  const [codex, antigravity] = await Promise.all([
    check('codex', ['login', 'status']),
    check('agy', ['login', '--status']),
  ])
  return { codex, antigravity }
}

const noteTools = [
  'search_simple',
  'search_query',
  'vault_list',
  'vault_read',
  'vault_get_document_map',
  'tag_list',
]
const noteWrites = ['vault_write', 'vault_append']
// vault_patch also accepts delete. Use versioned vault_write for edits instead.
const blockedNoteTools = [
  'vault_patch',
  'vault_delete',
  'vault_move',
  'vault_copy',
  'command_execute',
  'vault_get_upload_url',
  'vault_get_download_url',
  'events_get_listener_url',
  'open_file',
  'active_file_get_path',
  'vault_read_binary',
  'command_list',
]

// Keep --ignore-user-config. Import only the local Obsidian connection, never a project's MCP settings.
export function obsidianConfig(raw: string) {
  const config = JSON.parse(raw)
  if (config.name !== 'obsidian') return
  const t = config.transport
  if (!config.enabled || t?.type !== 'streamable_http') return
  const url = new URL(t.url)
  if (
    !['http:', 'https:'].includes(url.protocol) ||
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    return
  const auth = t.http_headers?.Authorization
  if (typeof auth !== 'string' || !auth) return
  const tools = [...noteTools, ...noteWrites].filter(
    (name) =>
      (!config.enabled_tools || config.enabled_tools.includes(name)) &&
      !config.disabled_tools?.includes(name),
  )
  if (tools.length) return { url: url.href, tools, auth }
}

async function localObsidian(signal: AbortSignal) {
  try {
    const { stdout } = await promisify(execFile)('codex', ['mcp', 'get', 'obsidian', '--json'], {
      cwd: homedir(),
      timeout: 4000,
      signal,
    })
    return obsidianConfig(stdout)
  } catch {
    // Obsidian is optional. Missing configuration must not prevent ordinary discussion.
    return undefined
  }
}

export function invocation(req: Request, obsidian?: ReturnType<typeof obsidianConfig>) {
  const { member, session, prompt, permissions: policy = defaultPermissions } = req
  const allowedNotes =
    policy.obsidian === 'off' ? [] : policy.obsidian === 'read' ? noteTools : [...noteTools, ...noteWrites]
  const modelArgs = req.model ? ['--model', req.model] : []
  if (member === 'codex') {
    const tools = obsidian?.tools.filter((name) => allowedNotes.includes(name))
    return {
      bin: 'codex',
      usesObsidian: Boolean(tools?.length),
      args: [
        'exec',
        '--json',
        '--skip-git-repo-check',
        '--ignore-user-config',
        '--sandbox',
        policy.write ? 'workspace-write' : 'read-only',
        ...(policy.shell ? [] : ['--disable', 'shell_tool']),
        '--disable',
        'hooks',
        '--disable',
        'multi_agent',
        '-c',
        'approval_policy="never"',
        '-c',
        policy.web ? 'web_search="live"' : 'web_search="disabled"',
        '-c',
        'sandbox_workspace_write.network_access=false',
        '-c',
        'sandbox_workspace_write.exclude_slash_tmp=true',
        '-c',
        'sandbox_workspace_write.exclude_tmpdir_env_var=true',
        ...(obsidian && tools?.length
          ? [
              '-c',
              'mcp_servers.obsidian.url=' + JSON.stringify(obsidian.url),
              '-c',
              'mcp_servers.obsidian.env_http_headers.Authorization="ROUNDTABLE_OBSIDIAN_TOKEN"',
              '-c',
              'mcp_servers.obsidian.enabled_tools=' + JSON.stringify(tools),
              '-c',
              'mcp_servers.obsidian.default_tools_approval_mode="approve"',
              '-c',
              'shell_environment_policy.exclude=["ROUNDTABLE_OBSIDIAN_TOKEN"]',
            ]
          : []),
        ...(req.effort ? ['-c', 'model_reasoning_effort=' + JSON.stringify(req.effort)] : []),
        ...(session ? ['resume'] : []),
        ...modelArgs,
        ...(session ? [session] : []),
        '-',
      ],
      input: prompt,
    }
  }
  const settings = {
    permissions: {
      // accept-edits covers the workspace. External attachments receive read grants only.
      allow: [
        ...(policy.web ? ['read_url(*)'] : []),
        ...(policy.shell
          ? ['command(rg)', 'command(grep)', 'command(ls)', 'command(head)', 'command(tail)', 'command(jq)']
          : []),
        ...allowedNotes.map((name) => 'mcp(obsidian/' + name + ')'),
        ...(req.files ?? []).map((path) => 'read_file(' + path + ')'),
      ],
      deny: [
        ...(policy.web ? [] : ['read_url(*)']),
        ...(policy.write ? [] : ['write_file(*)']),
        policy.shell ? 'command(regex:rg .*--pre.*)' : 'command(*)',
        'execute_url(*)',
        'download_url(*)',
        ...(policy.obsidian === 'off'
          ? ['mcp(*)']
          : [...blockedNoteTools, ...(policy.obsidian === 'read' ? noteWrites : [])].map(
              (name) => 'mcp(obsidian/' + name + ')',
            )),
      ],
    },
    allowNonWorkspaceAccess: false,
    useG1Credits: false,
  }
  return {
    bin: 'agy',
    usesObsidian: false,
    args: [
      '--no-server',
      ...modelArgs,
      '--mode',
      policy.write ? 'accept-edits' : 'plan',
      '--sandbox',
      '--disable-slash-commands',
      '--settings',
      JSON.stringify(settings),
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      ...(session ? ['--conversation', session] : []),
    ],
    input: JSON.stringify({ event: 'user', message: { content: prompt } }) + '\n',
  }
}

export class ClientFailure extends Error {
  reportedModel?: ModelReport
}

// Only publish the final reply. Never forward reasoning, commands, stderr or tool output.
export function events(member: Member) {
  let reported: string | undefined
  let denied = false,
    commandFailed = false
  let session = '',
    text = '',
    error = '',
    done = false
  return {
    read(line: string) {
      let data
      try {
        data = JSON.parse(line)
      } catch {
        return
      }
      if (!data || typeof data !== 'object') return
      if (member === 'codex') {
        if (['thread.started', 'turn.started', 'turn.completed'].includes(data.type))
          reported = modelId(data.model) ?? reported
        if (data.type === 'thread.started') session = data.thread_id
        if (data.type === 'item.completed' && data.item?.type === 'agent_message') text = data.item.text
        if (data.type === 'turn.completed') done = true
        if (data.type === 'turn.failed') error = data.error?.message
        if (data.type === 'error') error = data.message
      } else if (data.event === 'init') {
        reported = modelId(data.init?.model)
      } else if (data.event === 'step_update' && data.step_update?.state === 'ERROR') {
        commandFailed = data.step_update.tool_name === 'run_command'
        denied ||= /permission check failed|denied permission/i.test(data.step_update.tool_info?.error ?? '')
      } else if (data.event === 'result') {
        reported = modelId(data.result?.model) ?? reported
        const result = data.result
        session = result?.conversation_id
        done = result?.status === 'SUCCESS'
        text = result?.response
        error = result?.error
        denied ||= !!result?.denied_actions && Object.keys(result.denied_actions).length > 0
      }
    },
    finish(code: number | null, diagnostic: string, started?: number): Reply {
      const turn =
        member === 'antigravity' && started !== undefined && typeof session === 'string'
          ? turnModel(readTurns(session), started, Date.now())
          : undefined
      const reportedModel: ModelReport | undefined =
        turn ?? (reported ? { id: reported, source: 'cli' } : undefined)
      if (
        code === 0 &&
        done &&
        typeof text === 'string' &&
        text.trim() &&
        typeof session === 'string' &&
        /^[a-zA-Z0-9_-]{8,128}$/.test(session)
      ) {
        return {
          session,
          text: text.trim(),
          ...(reportedModel && { reportedModel }),
        }
      }
      const failure = (message: string) => Object.assign(new ClientFailure(message), { reportedModel })
      const info = String(error) + ' ' + diagnostic
      // agy may exit 0 with SUCCESS, denied_actions and no final response.
      if (
        member === 'antigravity' &&
        (denied || /permission check failed|denied permission|permission denied/i.test(info))
      ) {
        const action =
          commandFailed || /permission check failed for command|denied permission to run command/i.test(info)
            ? '终端命令'
            : '工具调用'
        throw failure(action + '被客户端权限拦截，未生成最终回答。请先核对已完成的操作，再重新点名。')
      }
      if (/reasoning[_ ]effort/i.test(info)) throw failure('思考深度不可用，请刷新模型列表或切换为默认深度。')
      if (
        /invalid model|model.*(not found|not supported|not recognized|not available|unavailable)/i.test(info)
      )
        throw failure('所选模型不可用，请刷新列表或切换模型后重新点名。')
      if (/quota|rate.limit|usage.limit|resource.exhausted|credits/i.test(info))
        throw failure('额度已用完或请求受限，请稍后再试。')
      if (/not logged|sign.in|login|unauthorized|authenticate|401/i.test(info))
        throw failure('登录已失效，请在本机客户端重新登录。')
      if (
        /not found.*session|session.*not found|conversation.*not found|no rollout|thread.*not found/i.test(
          info,
        )
      )
        throw failure('原会话已不可用。下次点名将用会议记录恢复上下文。')
      throw failure('客户端没有返回完整回答，请检查本机客户端的连接和版本。')
    },
  }
}

export const runClient: Runner = async (req) => {
  req.signal.throwIfAborted()
  const obsidian =
    req.member === 'codex' && req.permissions?.obsidian !== 'off'
      ? await localObsidian(req.signal)
      : undefined
  req.signal.throwIfAborted()
  const { bin, args, input, usesObsidian } = invocation(req, obsidian)
  const env = { ...process.env }
  for (const key of [
    'ROUNDTABLE_OBSIDIAN_TOKEN',
    'CODEX_THREAD_ID',
    'CODEX_INTERNAL_ORIGINATOR_OVERRIDE',
    'OPENAI_API_KEY',
    'GEMINI_API_KEY',
    'GOOGLE_API_KEY',
  ])
    delete env[key]
  if (obsidian && usesObsidian) env.ROUNDTABLE_OBSIDIAN_TOKEN = obsidian.auth
  const started = Date.now()
  const child = spawn(bin, args, { cwd: req.project, env, detached: process.platform !== 'win32', windowsHide: true, stdio: 'pipe' })
  const parser = events(req.member)
  let diagnostic = ''
  child.stderr.setEncoding('utf8').on('data', (data) => {
    diagnostic = (diagnostic + data).slice(-4096)
  })
  const lines = createInterface({ input: child.stdout })
  lines.on('line', parser.read)
  child.stdin.on('error', () => {})
  let timedOut = false
  let force: NodeJS.Timeout | undefined
  const kill = (signal: NodeJS.Signals) => {
    if (child.pid)
      try {
        if (process.platform === 'win32') child.kill(signal)
        else process.kill(-child.pid, signal)
      } catch {
        /* exited */
      }
  }
  function stop() {
    kill('SIGTERM')
    force ??= setTimeout(() => kill('SIGKILL'), 1500)
  }
  const timeout = setTimeout(() => {
    timedOut = true
    stop()
  }, 300_000)
  req.signal.addEventListener('abort', stop, { once: true })
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      child.once('error', () => reject(Error('无法启动 ' + bin + '，请检查客户端安装路径和项目目录。')))
      child.once('close', resolve)
      child.stdin.end(input)
    })
    clearTimeout(timeout)
    req.signal.removeEventListener('abort', stop)
    req.signal.throwIfAborted()
    if (timedOut) throw Error('等待超过 5 分钟，已停止本轮回答。')
    const reply = parser.finish(code, diagnostic, started)
    if (req.member === 'codex' && !reply.reportedModel) {
      const id = await codexSessionModel(req.project, reply.session)
      if (id) reply.reportedModel = { id, source: 'session' }
    }
    return reply
  } finally {
    lines.close()
    clearTimeout(timeout)
    clearTimeout(force)
    req.signal.removeEventListener('abort', stop)
  }
}
