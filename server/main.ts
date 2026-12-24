import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { isIPv4 } from 'node:net'
import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import { basename, extname, join, resolve } from 'node:path'
import { Meetings, InputError } from './meetings.ts'
import { health, runClient } from './clients.ts'
import { catalog, modelId, quotas } from './models.ts'
import { validateAgents } from './agents.ts'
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
// Port forwarding preserves the router's Host header. Accept only the configured endpoint.
const mapping = join(data, 'mapped-host.txt')
function validMapping(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const [ip, port, extra] = value.split(':')
  return extra === undefined && isIPv4(ip) && /^[1-9]\d{0,4}$/.test(port) && Number(port) <= 65535
}
const savedHost = existsSync(mapping) ? readFileSync(mapping, 'utf8').trim() : ''
let mappedHost = validMapping(savedHost) ? savedHost : ''
const subscribers = new Map<ServerResponse, { follow: boolean; viaMapping: boolean }>()
let meetings: Meetings

function projects() {
  const dir = process.env.ROUNDTABLE_PROJECTS ?? join(homedir(), 'project')
  const paths = new Set([root])
  if (existsSync(dir)) {
    for (const file of readdirSync(dir, { withFileTypes: true })) {
      if (file.isDirectory() && !file.name.startsWith('.')) paths.add(join(dir, file.name))
    }
  }
  return [...paths]
}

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
  const { localAddress, localPort } = req.socket
  const host = req.headers.host
  const localName = localAddress === '127.0.0.1' && host === 'localhost:' + localPort
  const viaMapping = !localName && host !== localAddress + ':' + localPort
  const endpoint = host?.includes(':') ? host : host + ':80'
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
    (viaMapping && endpoint !== mappedHost) ||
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
    if (req.method === 'GET') {
      if (url === '/api/import-info') return json({ protocol: 'roundtable-brief-v1' })
      if (url === '/api/state')
        return json({ rooms: meetings.list(), projects: projects(), mappedHost, viaMapping })
      if (url === '/api/models' || url === '/api/models?refresh=1')
        return json(await catalog(url.endsWith('?refresh=1')))
      if (url === '/api/quotas' || url === '/api/quotas?refresh=1')
        return json(await quotas(url.endsWith('?refresh=1')))
      if (url === '/api/health') return json(await health())
      if (url === '/api/events' || url === '/api/events?follow=1') {
        // End the socket with the stream so reconnects cannot reattach to a retired server.
        res.writeHead(200, { 'Content-Type': 'text/event-stream', Connection: 'close' })
        res.write('data: connected\n\n')
        subscribers.set(res, { follow: url.endsWith('?follow=1'), viaMapping })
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
      const { id, title, project, text, target, quote, message, member, model, models } = payload
      switch (url) {
        case '/api/mapping': {
          const next = payload.mappedHost
          if (payload.previous !== mappedHost) throw new InputError('映射地址已变更，请重新打开网络设置。')
          if (next !== '' && !validMapping(next))
            throw new InputError('请输入有效的 IPv4 地址和 1 至 65535 的端口。')
          if (next === mappedHost) break
          const tmp = mapping + '.' + randomUUID()
          writeFileSync(tmp, next + '\n', { mode: 0o600, flag: 'wx', flush: true })
          renameSync(tmp, mapping)
          mappedHost = next
          for (const [sub, connection] of subscribers) {
            if (connection.viaMapping) sub.end()
            else sub.write('data: changed\n\n')
          }
          break
        }
        case '/api/import': {
          if (req.headers['x-roundtable-import'] !== 'codex-v1') return json({ error: '缺少导入标识。' }, 403)
          const result = meetings.importDraft(payload)
          const notified = !result.confirmed && [...subscribers.values()].some((s) => s.follow)
          return json({ ...result, notified })
        }
        case '/api/brief':
          meetings.updateBrief(id, payload.version, payload.sections, payload.opening, payload.confirm)
          break
        case '/api/create': {
          const choices = await initialModels(models)
          const roster =
            payload.agents !== undefined ? await validateAgents(payload.agents, defaultAgents()) : undefined
          return json({ id: meetings.create(title, project, choices, roster) })
        }
        case '/api/agents': {
          const existing = meetings.view(id)
          const agents = await validateAgents(payload.agents, existing.agents)
          meetings.setAgents(id, agents, payload.updated)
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
          return json({ round: meetings.send(id, text, target, quote, payload.updated, undefined, payload.review) })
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

server.on('error', (err) => {
  console.error(err.message)
  process.exitCode = 1
})
server.listen(port, process.platform === 'win32' ? '127.0.0.1' : '0.0.0.0', () => {
  const bound = server.address()
  if (!bound || typeof bound === 'string') throw Error('没有可用的本地端口')
  meetings = new Meetings(data, runClient)
  meetings.onChange = (importedId) => {
    for (const [sub, { follow }] of subscribers) {
      const event = follow && importedId ? 'imported:' + importedId : 'changed'
      sub.write('data: ' + event + '\n\n')
    }
  }
  console.log('Roundtable  http://127.0.0.1:' + bound.port)
})
for (const signal of ['SIGINT', 'SIGTERM'] as const)
  process.once(signal, () => {
    server.close()
    for (const sub of subscribers.keys()) sub.end()
    meetings?.shutdown()
  })
