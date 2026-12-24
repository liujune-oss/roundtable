import test from 'node:test'
import assert from 'node:assert/strict'
import { invocation, events, obsidianConfig } from '../server/clients.ts'
import { members } from '../src/types.ts'

test('消息只走标准输入，独立会话，不绕过沙箱和审批', () => {
  for (const member of members) {
    const req = {
      member,
      session: 'fixed-session',
      project: '/test',
      prompt: '--示例 参数\n$HOME',
      signal: new AbortController().signal,
    }
    const { args, input } = invocation(req)
    assert.ok(args.includes(req.session))
    assert.ok(!args.join(' ').includes('示例'))
    assert.ok(input.includes('示例'))
    assert.doesNotMatch(args.join(' '), /dangerously|--last|--continue/)
  }
})

test('新会议和续聊均启用项目写入和联网检索，保留客户端隔离', () => {
  for (const member of members) {
    for (const session of [undefined, 'fixed-session']) {
      const { args } = invocation({
        member,
        session,
        project: '/test',
        prompt: '测试',
        signal: new AbortController().signal,
      })
      assert.ok(args.includes('--sandbox'))
      assert.doesNotMatch(args.join(' '), /dangerously|danger-full-access|--add-dir/)
      if (member === 'codex') {
        assert.equal(args[args.indexOf('--sandbox') + 1], 'workspace-write')
        for (const setting of [
          'web_search="live"',
          'sandbox_workspace_write.network_access=false',
          'sandbox_workspace_write.exclude_slash_tmp=true',
          'sandbox_workspace_write.exclude_tmpdir_env_var=true',
          'approval_policy="never"',
        ])
          assert.ok(args.includes(setting))
        assert.ok(args.includes('--ignore-user-config'))
      } else {
        assert.equal(args[args.indexOf('--mode') + 1], 'accept-edits')
        const { permissions, allowNonWorkspaceAccess } = JSON.parse(args[args.indexOf('--settings') + 1])
        assert.equal(allowNonWorkspaceAccess, false)
        for (const rule of [
          'read_url(*)',
          'command(rg)',
          'command(grep)',
          'command(ls)',
          'mcp(obsidian/search_simple)',
          'mcp(obsidian/vault_read)',
          'mcp(obsidian/vault_write)',
          'mcp(obsidian/vault_append)',
        ])
          assert.ok(permissions.allow.includes(rule))
        for (const rule of [
          'execute_url(*)',
          'download_url(*)',
          'mcp(obsidian/vault_delete)',
          'mcp(obsidian/command_execute)',
          'mcp(obsidian/vault_patch)',
        ])
          assert.ok(permissions.deny.includes(rule))
        for (const rule of ['read_url(*)', 'write_file(*)', 'mcp(*)', 'command(*)'])
          assert.ok(!permissions.deny.includes(rule))
        for (const rule of [
          'command(*)',
          'command(sh)',
          'command(find)',
          'mcp(*)',
          'mcp(obsidian/*)',
          'mcp(obsidian/vault_delete)',
        ])
          assert.ok(!permissions.allow.includes(rule))
      }
    }
  }
})

test('Codex 忽略工具和中间内容，必须收到完成事件', () => {
  const log = events('codex')
  log.read('非 JSON')
  log.read('{"type":"thread.started","thread_id":"test-12345"}')
  log.read('{"type":"item.completed","item":{"type":"agent_message","text":"草稿"}}')
  log.read('{"type":"item.completed","item":{"type":"command_execution","text":"内部结果"}}')
  assert.throws(() => log.finish(0, ''))
  log.read('{"type":"item.completed","item":{"type":"agent_message","text":"最终回答"}}')
  log.read('{"type":"turn.completed"}')
  assert.deepEqual(log.finish(0, ''), { text: '最终回答', session: 'test-12345' })
})
test('Antigravity 只发布终态回答，错误不回显原始日志', () => {
  const log = events('antigravity')
  log.read('{"event":"step_update","step_update":{"text_delta":"中间内容"}}')
  assert.throws(() => log.finish(0, 'quota exhausted SECRET'), /额度/)
  assert.throws(
    () => log.finish(1, 'SECRET'),
    (err) => !String(err).includes('SECRET'),
  )
  log.read(
    '{"event":"result","result":{"status":"SUCCESS","response":"公开内容","conversation_id":"test-12345"}}',
  )
  assert.deepEqual(log.finish(0, ''), { text: '公开内容', session: 'test-12345' })
})

test('首次调用和续聊均显式传递模型，默认不带 --model', () => {
  for (const member of members) {
    for (const session of [undefined, 'session-id']) {
      const request = {
        member,
        project: '/test',
        prompt: '示例',
        session,
        signal: new AbortController().signal,
      }
      const { args } = invocation({ ...request, model: 'selected-model' })
      assert.ok(args.includes('--model'))
      assert.equal(args[args.indexOf('--model') + 1], 'selected-model')
      assert.equal(args.filter((x) => x === '--model').length, 1)
      assert.equal(invocation(request).args.includes('--model'), false)
      if (session) assert.ok(args.includes(session))
    }
  }
})

test('仅采纳客户端回报的合法模型字段，忽略回复正文及工具中的模型声明', () => {
  const agy = events('antigravity')
  agy.read(JSON.stringify({ event: 'init', init: { model: 'from-init' } }))
  agy.read(JSON.stringify({ event: 'step_update', step_update: { model: 'not-a-source' } }))
  agy.read(
    JSON.stringify({
      event: 'result',
      result: { response: 'other', status: 'SUCCESS', conversation_id: 'valid-session' },
    }),
  )
  assert.deepEqual(agy.finish(0, '').reportedModel, { source: 'cli', id: 'from-init' })
  const cx = events('codex')
  cx.read(JSON.stringify({ type: 'thread.started', thread_id: 'test-12345', model: 'test-initial' }))
  cx.read(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'other' } }))
  cx.read(JSON.stringify({ type: 'turn.completed', model: 'test-final' }))
  assert.deepEqual(cx.finish(0, '').reportedModel, { source: 'cli', id: 'test-final' })
})

test('仅 Codex 在新会话和续聊传递指定深度，默认不覆盖 CLI', () => {
  for (const session of [undefined, 'valid-session']) {
    const req = {
      member: 'codex' as const,
      project: '/test',
      prompt: 'hello',
      session,
      signal: new AbortController().signal,
    }
    const { args, input } = invocation({ ...req, effort: 'xhigh' })
    const i = args.indexOf('model_reasoning_effort="xhigh"')
    assert.ok(i > 0)
    assert.equal(args[i - 1], '-c')
    assert.equal(input, 'hello')
    if (session) assert.ok(i < args.indexOf('resume'))
    assert.doesNotMatch(invocation(req).args.join(' '), /reasoning_effort/)
    assert.doesNotMatch(
      invocation({ ...req, member: 'antigravity', effort: 'xhigh' }).args.join(' '),
      /reasoning_effort|xhigh/,
    )
  }
})

test('Codex 按本机配置开放 Obsidian 工具，保留已有禁用项，凭据不出现在参数和提示中', () => {
  const config = {
    name: 'obsidian',
    enabled: true,
    transport: {
      type: 'streamable_http',
      url: 'http://127.0.0.1:27123/mcp/',
      http_headers: { Authorization: 'Bearer fake-private' },
    },
  }
  const local = obsidianConfig(JSON.stringify(config))!
  assert.ok(local.tools.includes('search_simple'))
  assert.ok(local.tools.includes('vault_read'))
  assert.ok(local.tools.includes('vault_append'))
  assert.ok(local.tools.includes('vault_write'))
  for (const name of ['vault_delete', 'vault_patch', 'vault_move', 'command_execute', 'vault_get_upload_url'])
    assert.ok(!local.tools.includes(name))
  const limited = obsidianConfig(
    JSON.stringify({
      ...config,
      enabled_tools: ['vault_read', 'search_simple', 'command_execute'],
      disabled_tools: ['vault_read'],
    }),
  )!
  assert.deepEqual(limited.tools, ['search_simple'])
  assert.equal(obsidianConfig(JSON.stringify({ ...config, enabled: false })), undefined)
  for (const url of [
    'https://example.com/mcp',
    'http://user:pass@localhost:27123',
    'http://127.0.0.1/mcp?key=secret',
  ])
    assert.equal(
      obsidianConfig(JSON.stringify({ ...config, transport: { ...config.transport, url } })),
      undefined,
    )
  for (const session of [undefined, 'some-session']) {
    const request = {
      member: 'codex' as const,
      session,
      project: '/test',
      prompt: '搜索',
      signal: new AbortController().signal,
    }
    const command = invocation(request, local)
    assert.doesNotMatch(JSON.stringify(command), /fake-private/)
    assert.ok(command.args.includes('mcp_servers.obsidian.enabled_tools=' + JSON.stringify(local.tools)))
    assert.ok(command.args.includes('shell_environment_policy.exclude=["ROUNDTABLE_OBSIDIAN_TOKEN"]'))
    assert.ok(command.args.includes('--ignore-user-config'))
    assert.doesNotMatch(invocation(request).args.join(' '), /mcp_servers/)
  }
})

test('所有权限组合对首次点名和续聊的 CLI 授权一致，禁用笔记时不传连接', () => {
  const connection = {
    url: 'http://127.0.0.1:27123/mcp',
    auth: 'test',
    tools: ['vault_read', 'vault_write', 'vault_append'],
  }
  for (const session of [undefined, 'existing-session']) {
    for (const obsidian of ['off', 'read', 'write'] as const) {
      for (let mask = 0; mask < 8; mask++) {
        const permissions = { write: !!(mask & 1), web: !!(mask & 2), shell: !!(mask & 4), obsidian }
        const req = {
          permissions,
          project: '/test',
          prompt: 'hi',
          session,
          signal: new AbortController().signal,
        }
        const cx = invocation({ ...req, member: 'codex' }, connection)
        assert.equal(
          cx.args[cx.args.indexOf('--sandbox') + 1],
          permissions.write ? 'workspace-write' : 'read-only',
        )
        assert.equal(cx.args.includes('shell_tool'), !permissions.shell)
        assert.ok(cx.args.includes(permissions.web ? 'web_search="live"' : 'web_search="disabled"'))
        assert.equal(cx.usesObsidian, obsidian !== 'off')
        const flags = cx.args.join(' ')
        assert.equal(flags.includes('mcp_servers.obsidian'), obsidian !== 'off')
        assert.equal(flags.includes('vault_read'), obsidian !== 'off')
        assert.equal(flags.includes('vault_append'), obsidian === 'write')
        assert.equal(flags.includes('vault_write'), obsidian === 'write')
        const agy = invocation({ ...req, member: 'antigravity' })
        const { allow, deny } = JSON.parse(agy.args[agy.args.indexOf('--settings') + 1]).permissions
        assert.equal(agy.args[agy.args.indexOf('--mode') + 1], permissions.write ? 'accept-edits' : 'plan')
        assert.equal(deny.includes('write_file(*)'), !permissions.write)
        assert.equal(allow.includes('command(rg)'), permissions.shell)
        assert.equal(deny.includes('command(*)'), !permissions.shell)
        assert.equal(allow.includes('read_url(*)'), permissions.web)
        assert.equal(deny.includes('read_url(*)'), !permissions.web)
        assert.equal(deny.includes('mcp(*)'), obsidian === 'off')
        assert.equal(allow.includes('mcp(obsidian/vault_read)'), obsidian !== 'off')
        for (const tool of ['vault_write', 'vault_append']) {
          assert.equal(allow.includes('mcp(obsidian/' + tool + ')'), obsidian === 'write')
          assert.equal(deny.includes('mcp(obsidian/' + tool + ')'), obsidian === 'read')
        }
      }
    }
  }
})

test('Antigravity 的权限拒绝可以是成功退出和空回答，不能回显命令、路径或工具日志', () => {
  const parser = events('antigravity')
  parser.read(JSON.stringify({ event: 'init', init: { model: 'gemini-test' } }))
  parser.read(
    JSON.stringify({
      event: 'step_update',
      step_update: {
        state: 'ERROR',
        tool_name: 'run_command',
        tool_info: { error: 'permission check failed for command "head -c 10 /private/SECRET"' },
      },
    }),
  )
  parser.read(
    JSON.stringify({
      event: 'result',
      result: {
        status: 'SUCCESS',
        response: '',
        conversation_id: 'session-42',
        denied_actions: [{ command: 'head -c 10 /private/SECRET' }],
      },
    }),
  )
  assert.throws(
    () => parser.finish(0, ''),
    (err: Error) => {
      assert.match(err.message, /命令.*权限|权限.*命令/)
      assert.doesNotMatch(err.message, /SECRET|private|连接和版本/)
      return true
    },
  )
  const denied = events('antigravity')
  denied.read(JSON.stringify({ event: 'result', result: { status: 'SUCCESS', denied_actions: ['private'] } }))
  assert.throws(() => denied.finish(0, ''), /权限/)
  assert.throws(
    () => events('antigravity').finish(1, 'user denied permission to run command: python3 SECRET'),
    /命令/,
  )
  parser.read(
    JSON.stringify({
      event: 'result',
      result: {
        status: 'SUCCESS',
        response: '最终回答',
        conversation_id: 'session-42',
        denied_actions: ['private'],
      },
    }),
  )
  assert.equal(parser.finish(0, '').text, '最终回答')
})
test('长结果只读命令遵守 Shell 开关，不放开解释器', () => {
  for (const shell of [true, false]) {
    const { args } = invocation({
      member: 'antigravity',
      project: '/test',
      prompt: 'test',
      signal: new AbortController().signal,
      permissions: { shell, web: false, write: false, obsidian: 'read' },
    })
    const { allow, deny } = JSON.parse(args[args.indexOf('--settings') + 1]).permissions
    for (const name of ['head', 'tail', 'jq']) assert.equal(allow.includes('command(' + name + ')'), shell)
    for (const name of ['python3', 'sh', 'node', '*']) assert.ok(!allow.includes('command(' + name + ')'))
    assert.equal(deny.includes('command(*)'), !shell)
  }
})
