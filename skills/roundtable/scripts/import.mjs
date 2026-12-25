#!/usr/bin/env node
import { parseArgs } from 'node:util'
import { execFileSync } from 'node:child_process'
import { realpathSync, readFileSync, existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { resolve } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'

async function main() {
  const { values } = parseArgs({
    options: { project: { type: 'string' }, thread: { type: 'string' }, 'no-open': { type: 'boolean' } },
  })
  const threadId = process.env.CODEX_THREAD_ID || values.thread
  const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
  if (!threadId || !uuid.test(threadId)) throw Error('缺少当前 Codex 会话 ID，请在原会话中使用。')
  const project = realpathSync(values.project || process.cwd())
  const port = Number(process.env.ROUNDTABLE_PORT || 4317)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('端口无效。')
  const origin = 'http://127.0.0.1:' + port
  let input
  try {
    input = JSON.parse(readFileSync(0, 'utf8'))
  } catch {
    throw Error('请通过标准输入提供一份 JSON 简报。')
  }
  if (
    !input ||
    !Object.keys(input).every((k) => ['title', 'sections', 'opening'].includes(k)) ||
    typeof input.title !== 'string' ||
    typeof input.opening !== 'string' ||
    !input.sections ||
    !Object.keys(input.sections).every(
      (k) =>
        [
          'goal',
          'background',
          'requirements',
          'facts',
          'decisions',
          'proposals',
          'assumptions',
          'questions',
          'references',
        ].includes(k) && typeof input.sections[k] === 'string',
    )
  )
    throw Error('仅接受 title、sections 和 opening 字段，请勿传入完整对话。')
  let requiresKey = false
  async function ready() {
    let res
    try {
      res = await fetch(origin + '/api/import-info', { redirect: 'error', signal: AbortSignal.timeout(2000) })
    } catch (err) {
      if (err.cause?.code === 'ECONNREFUSED') return false
      throw Error('本地圆桌服务连接失败。')
    }
    const info = res.ok && (await res.json())
    requiresKey = !!info.requiresKey
    if (info.protocol !== 'roundtable-brief-v1')
      throw Error('本地端口未运行支持简报导入的 Roundtable，未发送简报。')
    return true
  }
  if (!(await ready())) {
    const launcher = resolve(import.meta.dirname, '../../../启动圆桌.command')
    if (port === 4317 && process.platform === 'darwin' && existsSync(launcher)) {
      execFileSync('/bin/zsh', [launcher, '--no-open'])
      for (let i = 0; i < 60; i++) {
        await wait(500)
        if (await ready()) break
      }
    }
    if (!(await ready())) throw Error('圆桌尚未启动，请先打开圆桌会议.app 或手动启动服务。')
  }
  const headers = { Origin: origin, 'Content-Type': 'application/json', 'X-Roundtable-Import': 'codex-v1' }
  if (requiresKey) {
    const dir =
      process.env.ROUNDTABLE_DATA ??
      (process.platform === 'win32'
        ? resolve(process.env.LOCALAPPDATA, 'Roundtable/meetings')
        : resolve(homedir(), 'Library/Application Support/Roundtable/meetings'))
    headers['X-Roundtable-Key'] = JSON.parse(readFileSync(resolve(dir, 'accounts.json'), 'utf8')).importKey
  }
  const res = await fetch(origin + '/api/import', {
    method: 'POST',
    headers,
    body: JSON.stringify({ ...input, project, threadId }),
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  })
  const result = await res.json()
  if (!res.ok || !uuid.test(result.id)) throw Error(result.error || '本地导入失败。')
  const url = origin + '/#/meeting/' + result.id
  const receipt = {
    url,
    reused: result.reused,
    confirmed: result.confirmed,
    notified: !!result.notified,
    opened: false,
  }
  if (!receipt.notified && !values['no-open'] && process.platform === 'darwin') {
    try {
      execFileSync('/usr/bin/open', ['-a', 'Google Chrome', url])
      receipt.opened = true
    } catch {
      console.error('简报已保存，请通过回执中的链接打开。')
    }
  }
  console.log(JSON.stringify(receipt))
}
main().catch((e) => {
  console.error(e.message)
  process.exitCode = 1
})
