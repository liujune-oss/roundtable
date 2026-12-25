import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { once } from 'node:events'
import { isDeepStrictEqual } from 'node:util'
import { networkPolicy, readNetwork } from './network.ts'
import { existsSync, readFileSync, renameSync, writeFileSync, rmSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { basename, extname, join, resolve } from 'node:path'
import { Accounts } from './accounts.ts'
import { createProject, homeFor, projects } from './projects.ts'
import { Meetings, InputError } from './meetings.ts'
import { health, runClient } from './clients.ts'
import { catalog, modelId, quotas } from './models.ts'
import { validateAgents, validateIntegrator } from './agents.ts'
import { members, defaultAgents, type Member, type ModelChoices } from '../src/types.ts'

async function validateOption(member: Member, model: string) {
  if (!members.includes(member)) throw new InputError('未知客户端。')
  if (model === '') return
  if (!modelId(model) || !(await catalog())[member].some((m) => m.id === model))
    throw new InputError('模型不在当前客户端列表中，请刷新后重选。')
}
async function initialModels(input?: ModelChoices) {
  const values: ModelChoices = {}
  for (const member of members) {
    const value = input?.[member]
    if (value !== undefined) {
      await validateOption(member, value)
      if (value) values[member] = value
    }
  }
  return values
}

const port = Number(process.env.PORT ?? 4317)
const root = resolve(import.meta.dirname, '..')
const data = process.env.ROUNDTABLE_DATA ?? join(homedir(), 'Library/Application Support/Roundtable/meetings')
const accounts = new Accounts(data)
let network = readNetwork(data)
let updatingNetwork = false
const subscribers = new Map<
  ServerResponse,
  { store: Meetings; token: string; follow: boolean; viaMapping: boolean; address?: string; endpoint: string }
>()
function allowed(address: string | undefined, viaMapping: boolean, endpoint: string) {
  return (
    network.allows(address) &&
    (!viaMapping || (network.config.mode !== 'local' && endpoint === network.config.mappedHost))
  )
}

const stores = new Map<string, Meetings>()
function storeFor(user: string) {
  const existing = stores.get(user)
  if (existing) return existing
  const store = user
    ? new Meetings(join(data, 'users', user), runClient, homeFor(user))
    : new Meetings(data, runClient)
  stores.set(user, store)
  store.onChange = (importedId) => {
    for (const [sub, connection] of subscribers) {
      if (connection.store !== store) continue
      const event = connection.follow && importedId ? 'imported:' + importedId : 'changed'
      sub.write('data: ' + event + '\n\n')
    }
  }
  return store
}
function closeExpired() {
  for (const [sub, connection] of subscribers)
    if (accounts.identify(connection.token) === undefined) {
      subscribers.delete(sub)
      sub.end('event: signed-out\ndata: logout\n\n')
    }
}
setInterval(closeExpired, 60000).unref()
storeFor('')

async function body(req: IncomingMessage) {
  if (req.headers['content-type'] !== 'application/json') throw new InputError('请求格式错误。')
  let raw = ''
  req.setEncoding('utf8')
  for await (const chunk of req) {
    raw += chunk
    if (raw.length > 100000) throw new InputError('请求太大。')
  }
  try {
    const value = JSON.parse(raw)
    if (value && typeof value === 'object') return value
  } catch {
    /* invalid */
  }
  throw new InputError('请求格式错误。')
}

const mime: Record<string, string> = {
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.html': 'text/html',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
}
const server = createServer(async (req, res) => {
  const url = req.url || '/'
  const { localAddress, localPort, remoteAddress } = req.socket
  const host = req.headers.host
  const localName = localAddress === '127.0.0.1' && host === 'localhost:' + localPort
  const viaMapping = !localName && host !== localAddress + ':' + localPort
  const endpoint = host && !host.includes(':') ? host + ':80' : host || ''
  const origin = 'http://' + host
  res.setHeader('Cache-Control', 'no-store')
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader(
    'Content-Security-Policy',
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'",
  )
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin')
  const landing = req.method === 'GET' && url === '/'
  if (
    !host ||
    !allowed(remoteAddress, viaMapping, endpoint) ||
    (!landing && req.headers.origin && req.headers.origin !== origin) ||
    (req.method !== 'GET' && req.headers.origin !== origin) ||
    (!landing &&
      req.headers['sec-fetch-site'] &&
      !['none', 'same-origin'].includes(req.headers['sec-fetch-site']))
  ) {
    res.writeHead(403).end()
    return
  }
  const json = (value: unknown, code = 200) => {
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' }).end(JSON.stringify(value))
  }
  try {
    const local = remoteAddress === '127.0.0.1' && localAddress === '127.0.0.1' && !viaMapping
    const token =
      req.headers.cookie
        ?.split(/; */)
        .find((c) => c.startsWith('roundtable_' + localPort + '='))
        ?.split('=')[1] ?? ''
    const name = accounts.identify(token)
    const owner = name === accounts.owner
    const skill =
      local &&
      req.method === 'POST' &&
      url === '/api/import' &&
      accounts.acceptsImport(req.headers['x-roundtable-key'])
    const unauthorized = () => json({ error: '请登录圆桌。' }, 401)
    const forbidden = () => json({ error: '当前账号没有操作权限。' }, 403)
    if (req.method === 'GET' && url === '/api/import-info')
      return json({ protocol: 'roundtable-brief-v1', ...(accounts.enabled && { requiresKey: true }) })
    if (req.method === 'GET' && url === '/api/session') {
      if (name === undefined) return json(null)
      return json({
        name,
        owner,
        enabled: accounts.enabled,
        local,
        ...(owner ? { members: accounts.list() } : { home: homeFor(name) }),
      })
    }
    if (req.method === 'POST' && (url === '/api/setup' || url === '/api/login')) {
      const payload = await body(req)
      const setup = url === '/api/setup'
      if ((setup && (!local || accounts.enabled)) || (!setup && !accounts.enabled)) return forbidden()
      if (setup) await accounts.setup(payload.name, payload.password)
      const user = setup
        ? accounts.owner
        : await accounts.login(payload.name, payload.password, remoteAddress!)
      res.setHeader('Set-Cookie', accounts.cookie(localPort!, token, user))
      closeExpired()
      return json({ ok: true })
    }
    if (name === undefined && !skill && (req.method !== 'GET' || url.startsWith('/api/')))
      return unauthorized()
    const meetings = storeFor(owner || skill || name === undefined ? '' : name)
    if (req.method === 'GET') {
      if (url === '/api/state')
        return json({
          rooms: meetings.list(),
          projects: projects(meetings.home),
          ...(owner && {
            mappedHost: network.config.mappedHost,
            network: network.config,
            viaMapping,
            clientAddress: remoteAddress,
            localPort,
          }),
        })
      if (url === '/api/models' || url === '/api/models?refresh=1')
        return json(await catalog(url.endsWith('?refresh=1')))
      if (url === '/api/quotas' || url === '/api/quotas?refresh=1')
        return json(await quotas(url.endsWith('?refresh=1')))
      if (url === '/api/health') return json(await health())
      if (url === '/api/events' || url === '/api/events?follow=1') {
        // End the socket with the stream so reconnects cannot reattach to a retired server.
        res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'close' })
        res.write('data: connected\n\n')
        subscribers.set(res, {
          store: meetings,
          token,
          follow: url.endsWith('?follow=1'),
          viaMapping,
          address: remoteAddress,
          endpoint,
        })
        res.on('close', () => subscribers.delete(res))
        return
      }
      if (url.startsWith('/api/rooms/')) return json(meetings.view(basename(url)))
      const path = url === '/' ? 'index.html' : url.slice(1)
      if (/^(assets\/)?[\w.-]+\.(svg|js|css|html|png)$/.test(path) && existsSync(join(root, 'dist', path))) {
        res.setHeader('Content-Type', mime[extname(path)])
        return res.end(readFileSync(join(root, 'dist', path)))
      }
    }
    if (req.method === 'POST') {
      const upload = url.match(/^\/api\/rooms\/([0-9a-f-]{36})\/attachments$/)
      if (upload) return json({ round: await meetings.attach(upload[1], req) })
      const payload = await body(req)
      if (!allowed(remoteAddress, viaMapping, endpoint)) {
        res.writeHead(403).end()
        return
      }
      if (!skill && accounts.identify(token) !== name) return unauthorized()
      if (!owner && !skill && ['/api/network', '/api/mapping', '/api/accounts', '/api/import'].includes(url))
        return forbidden()
      const { id, title, project, text, target, quote, message, member, model, models } = payload
      switch (url) {
        case '/api/logout':
          res.setHeader('Set-Cookie', accounts.cookie(localPort!, token))
          closeExpired()
          return json({ ok: true })
        case '/api/accounts':
          if (!accounts.enabled || !owner) return forbidden()
          await accounts.member(payload.name, payload.password, payload.reset === true)
          closeExpired()
          return json({ members: accounts.list() })
        case '/api/projects': {
          const path = createProject(meetings.home, payload.name)
          meetings.onChange()
          return json({ path })
        }
        case '/api/mapping':
        case '/api/network': {
          const legacy = url === '/api/mapping'
          const previous = legacy ? network.config.mappedHost : network.config
          if (updatingNetwork || !isDeepStrictEqual(previous, payload.previous))
            throw new InputError('网络设置已变更，请重新打开网络设置。')
          const next = networkPolicy(
            legacy ? { ...network.config, mappedHost: payload.mappedHost } : payload.network,
          )
          if (!isDeepStrictEqual(network.config, next.config)) await applyNetwork(next)
          return json({
            ok: true,
            network: network.config,
            disconnected: !allowed(remoteAddress, viaMapping, endpoint),
          })
        }
        case '/api/import': {
          if (req.headers['x-roundtable-import'] !== 'codex-v1') return json({ error: '缺少导入标识。' }, 403)
          const result = meetings.importDraft(payload)
          const notified =
            !result.confirmed && [...subscribers.values()].some((s) => s.store === meetings && s.follow)
          return json({ ...result, notified })
        }
        case '/api/brief':
          meetings.updateBrief(id, payload.version, payload.sections, payload.opening, payload.confirm)
          break
        case '/api/create': {
          const choices = await initialModels(models)
          const roster =
            payload.agents !== undefined ? await validateAgents(payload.agents, defaultAgents()) : undefined
          return json({
            id: meetings.create(
              title,
              project,
              choices,
              roster,
              await validateIntegrator(payload.integrator),
            ),
          })
        }
        case '/api/agents': {
          const existing = meetings.view(id)
          const agents = await validateAgents(payload.agents, existing.agents)
          meetings.setAgents(
            id,
            agents,
            payload.updated,
            await validateIntegrator(payload.integrator, existing.integrator),
          )
          break
        }
        case '/api/model':
          await validateOption(member, model)
          meetings.selectModel(id, member, model)
          break
        case '/api/edit':
          meetings.edit(id, title, project)
          break
        case '/api/delete':
          meetings.remove(id, payload.updated)
          break
        case '/api/send':
          if ('attachments' in payload || 'files' in payload)
            throw new InputError('请使用附件入口以仅发言模式发送。')
          return json({
            round: meetings.send(
              id,
              text,
              target,
              quote,
              payload.updated,
              undefined,
              payload.review,
              payload.participants,
              payload.depth,
            ),
          })
        case '/api/output':
          meetings.saveOutput(id, message)
          break
        case '/api/output/remove':
          meetings.removeOutput(id, message, payload.savedAt)
          break
        case '/api/adopt':
          meetings.adopt(id, message)
          break
        case '/api/stop':
          meetings.stop(id, message)
          break
        default:
          return json({ error: '未知操作。' }, 404)
      }
      return json({ ok: true })
    }
    json({ error: '页面不存在。' }, 404)
  } catch (error) {
    if (error instanceof InputError) return json({ error: error.message }, 400)
    console.error('本地请求失败', (error as NodeJS.ErrnoException).code)
    json({ error: '本地请求失败，请检查文件权限和磁盘空间。' }, 500)
  }
})

async function listen(bind: string, requestedPort: number) {
  server.listen(requestedPort, bind)
  await once(server, 'listening')
}

async function applyNetwork(next: typeof network) {
  const file = join(data, 'network.json')
  const tmp = file + '.' + randomUUID()
  let listenerClosed = false
  updatingNetwork = true
  try {
    writeFileSync(tmp, JSON.stringify(next.config) + '\n', { mode: 0o600, flag: 'wx', flush: true })
    if (next.bind !== network.bind) {
      // Keep the original port and meeting state, including running CLI sessions.
      server.close()
      listenerClosed = true
      await listen(next.bind, boundPort)
    }
    renameSync(tmp, file)
    network = next
  } catch (error) {
    if (listenerClosed) {
      if (server.listening) server.close()
      await listen(network.bind, boundPort)
    }
    rmSync(tmp, { force: true })
    console.error('网络设置未保存', (error as NodeJS.ErrnoException).code)
    throw new InputError('网络设置未保存，请检查端口占用和数据目录权限。')
  } finally {
    updatingNetwork = false
  }
  for (const [sub, connection] of subscribers) {
    if (!allowed(connection.address, connection.viaMapping, connection.endpoint)) sub.end()
    else sub.write('data: changed\n\n')
  }
}

await listen(network.bind, port)
const bound = server.address()
if (!bound || typeof bound === 'string') throw Error('没有可用的本地端口')
const boundPort = bound.port
console.log('Roundtable  http://127.0.0.1:' + boundPort)
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.once(signal, () => {
    server.close()
    for (const sub of subscribers.keys()) sub.end()
    for (const store of stores.values()) store.shutdown()
  })
