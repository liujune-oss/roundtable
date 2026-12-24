import { mkdirSync, symlinkSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
const dir = join(process.env.CODEX_HOME || join(homedir(), '.codex'), 'skills')
mkdirSync(dir, { recursive: true })
const source = realpathSync(resolve(import.meta.dirname, 'roundtable'))
const target = join(dir, 'roundtable')
try {
  symlinkSync(source, target, 'dir')
} catch (error) {
  if (error.code !== 'EEXIST') throw error
  if (realpathSync(target) !== source) throw Error('已有同名技能，已保留原有文件。')
}
console.log('Roundtable Skill 已连接到 ' + target)
