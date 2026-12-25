import { BlockList, isIPv4 } from 'node:net'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { NetworkConfig } from '../src/types.ts'
import { InputError } from './briefs.ts'

function validMapping(value: unknown): value is string {
  if (typeof value !== 'string') return false
  const [ip, port, extra] = value.split(':')
  return extra === undefined && isIPv4(ip) && /^[1-9]\d{0,4}$/.test(port) && Number(port) <= 65535
}

export function networkPolicy(config: NetworkConfig) {
  const { mode, allowlist, mappedHost } = config ?? {}
  if (mode !== 'local' && mode !== 'all' && mode !== 'allowlist') throw new InputError('请选择访问范围。')
  if (mappedHost !== '' && !validMapping(mappedHost))
    throw new InputError('请输入有效的 IPv4 地址和 1 至 65535 的映射端口。')
  if (typeof allowlist !== 'string' || allowlist.length > 4096)
    throw new InputError('允许列表最多 4096 个字符。')
  const entries = [
    ...new Set(
      allowlist
        .split(/[\n,，]/)
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ]
  if (mode === 'allowlist' && !entries.length) throw new InputError('请至少填写一个允许访问的 IP 或网段。')
  const sources = new BlockList()
  for (const entry of entries) {
    const [ip, prefix = '32', extra] = entry.split('/')
    if (!isIPv4(ip) || extra !== undefined || !/^([1-9]|[12]\d|3[0-2])$/.test(prefix))
      throw new InputError('无效的 IPv4 地址或网段「' + entry.slice(0, 40) + '」。网段前缀应为 1 至 32。')
    sources.addSubnet(ip, Number(prefix))
  }
  return {
    config: { mode, allowlist: entries.join('\n'), mappedHost },
    bind: mode === 'local' ? '127.0.0.1' : '0.0.0.0',
    allows(address: string | undefined) {
      if (!address || !isIPv4(address)) return false
      return address === '127.0.0.1' || mode === 'all' || (mode === 'allowlist' && sources.check(address))
    },
  }
}

export function readNetwork(dir: string, platform = process.platform) {
  const file = join(dir, 'network.json')
  if (existsSync(file)) {
    try {
      return networkPolicy(JSON.parse(readFileSync(file, 'utf8')))
    } catch {
      console.error('网络配置无法读取，仅允许本机访问。请在网络设置中重新保存。')
      return networkPolicy({ mode: 'local', allowlist: '', mappedHost: '' })
    }
  }
  const legacy = join(dir, 'mapped-host.txt')
  const host = existsSync(legacy) ? readFileSync(legacy, 'utf8').trim() : ''
  return networkPolicy({
    mode: platform === 'win32' ? 'local' : 'all',
    allowlist: '',
    mappedHost: validMapping(host) ? host : '',
  })
}
