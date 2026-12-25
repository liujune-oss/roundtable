import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { networkPolicy, readNetwork } from '../server/network.ts'
import { InputError } from '../server/briefs.ts'

const config = {
  mode: 'allowlist',
  allowlist: '192.0.2.12，198.51.100.128/25,192.0.2.12\n203.0.113.5/32',
  mappedHost: '192.0.2.10:8080',
} as const

test('保留系统默认和旧映射，重启优先读取新配置，配置损坏时仅限本机', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'roundtable-network-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  assert.equal(readNetwork(dir, 'win32').bind, '127.0.0.1')
  assert.equal(readNetwork(dir, 'darwin').bind, '0.0.0.0')
  writeFileSync(join(dir, 'mapped-host.txt'), config.mappedHost + '\n')
  assert.equal(readNetwork(dir, 'darwin').config.mappedHost, config.mappedHost)
  writeFileSync(join(dir, 'network.json'), JSON.stringify({ ...config, mappedHost: '' }))
  const saved = readNetwork(dir, 'win32')
  assert.equal(saved.bind, '0.0.0.0')
  assert.equal(saved.config.mappedHost, '')
  assert.equal(saved.allows('192.0.2.1'), false)
  writeFileSync(join(dir, 'network.json'), '{')
  assert.equal(readNetwork(dir, 'darwin').bind, '127.0.0.1')
})

test('来源按 IPv4 和 CIDR 匹配，映射地址不会自动获得访问权限', () => {
  const policy = networkPolicy(config)
  assert.equal(policy.config.allowlist, '192.0.2.12\n198.51.100.128/25\n203.0.113.5/32')
  for (const ip of ['127.0.0.1', '192.0.2.12', '198.51.100.128', '198.51.100.254', '203.0.113.5'])
    assert.ok(policy.allows(ip), ip)
  for (const ip of [undefined, '192.0.2.10', '198.51.100.127', '203.0.113.4', 'invalid'])
    assert.equal(policy.allows(ip), false, ip)
  assert.equal(networkPolicy({ ...config, mode: 'local' }).allows('192.0.2.12'), false)
})
test('拒绝空白名单、无效 IP、无效网段和未知访问范围', () => {
  for (const allowlist of [
    '',
    ' , ，',
    '192.0.2.999',
    '192.0.2.1/',
    '192.0.2.1/33',
    '192.0.2.1/24/8',
    '192.0.2.1/0',
    '192.0.2.1,wrong',
    'x'.repeat(4097),
  ])
    assert.throws(() => networkPolicy({ ...config, allowlist }), InputError)
  // @ts-expect-error 未经校验的客户端请求
  assert.throws(() => networkPolicy({ ...config, mode: 'bad' }), InputError)
})
