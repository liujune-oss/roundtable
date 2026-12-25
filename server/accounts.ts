import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { InputError } from './briefs.ts'
import { createHome, validName } from './projects.ts'

type Login = { name: string; salt: string; hash: string }
type Config = { owner: Login; members: Login[]; importKey: string }
const token = () => randomBytes(32).toString('hex')
const lifetime = 7 * 24 * 3600

function derive(password: string, salt: string) {
  return new Promise<Buffer>((resolve, reject) =>
    scrypt(password, salt, 32, { N: 32768, r: 8, p: 3, maxmem: 64 << 20 }, (err, key) =>
      err ? reject(err) : resolve(key),
    ),
  )
}

async function credentials(name: string, password: string): Promise<Login> {
  if (
    typeof name !== 'string' ||
    !/^[a-z0-9\p{Script=Han}][a-z0-9_\p{Script=Han}-]{0,31}$/u.test(name) ||
    !validName(name)
  )
    throw new InputError('账号用 1 至 32 位汉字、小写字母、数字、下划线或短横线，以汉字、字母或数字开头。')
  if (typeof password !== 'string' || password.trim().length < 8 || password.length > 128)
    throw new InputError('密码请使用 8 至 128 个字符。')
  const salt = token()
  return { name, salt, hash: (await derive(password, salt)).toString('hex') }
}

export class Accounts {
  private file: string
  private config?: Config
  private sessions = new Map<string, { name: string; expires: number }>()
  private attempts = new Map<string, { count: number; until: number }>()
  constructor(data: string) {
    mkdirSync(data, { recursive: true, mode: 0o700 })
    this.file = join(data, 'accounts.json')
    if (existsSync(this.file)) {
      const config = JSON.parse(readFileSync(this.file, 'utf8'))
      if (!config?.owner?.hash || !Array.isArray(config.members) || !config.importKey)
        throw Error('账号配置损坏')
      this.config = config
    }
  }
  get enabled() {
    return !!this.config
  }
  get owner() {
    return this.config?.owner.name ?? ''
  }
  list() {
    return this.config?.members.map((m) => m.name) ?? []
  }
  acceptsImport(key: unknown) {
    return !!this.config && key === this.config.importKey
  }
  private persist(config: Config) {
    const tmp = this.file + '.' + token()
    writeFileSync(tmp, JSON.stringify(config), { flag: 'wx', mode: 0o600, flush: true })
    renameSync(tmp, this.file)
    this.config = config
  }
  async setup(name: string, password: string) {
    const owner = await credentials(name, password)
    if (this.enabled) throw new InputError('主账号已设置。')
    this.persist({ owner, members: [], importKey: token() })
  }
  async member(name: string, password: string, reset: boolean) {
    const next = await credentials(name, password)
    const config = this.config!
    const current = config.members.find((m) => m.name === name)
    if (name === this.owner || !!current !== reset) throw new InputError('账号已存在或已变更，请检查账号。')
    if (!current) createHome(name)
    this.persist({ ...config, members: [...config.members.filter((m) => m !== current), next] })
    for (const [id, session] of this.sessions) if (session.name === name) this.sessions.delete(id)
  }
  async login(name: unknown, password: unknown, address: string) {
    const now = Date.now()
    for (const [ip, a] of this.attempts) if (a.until < now) this.attempts.delete(ip)
    const limit = this.attempts.get(address) ?? { count: 0, until: now + 60_000 }
    this.attempts.set(address, limit)
    if (++limit.count > 10) throw new InputError('登录尝试过多，请一分钟后再试。')
    const config = this.config!
    const account = [config.owner, ...config.members].find((m) => m.name === name)
    const key = await derive(
      typeof password === 'string' && password.length <= 128 ? password : '',
      account?.salt ?? config.owner.salt,
    )
    if (!account || this.config !== config || !timingSafeEqual(key, Buffer.from(account.hash, 'hex')))
      throw new InputError('账号或密码错误。')
    this.attempts.delete(address)
    return account.name
  }
  identify(id: string) {
    if (!this.enabled) return ''
    const session = this.sessions.get(id)
    if (session && session.expires > Date.now()) return session.name
    this.sessions.delete(id)
  }
  cookie(port: number, previous: string, name?: string) {
    for (const [id, session] of this.sessions) if (session.expires <= Date.now()) this.sessions.delete(id)
    this.sessions.delete(previous)
    const id = name ? token() : ''
    if (name) this.sessions.set(id, { name, expires: Date.now() + lifetime * 1000 })
    return (
      'roundtable_' +
      port +
      '=' +
      id +
      '; Path=/api; HttpOnly; SameSite=Strict; Max-Age=' +
      (name ? lifetime : 0)
    )
  }
}
