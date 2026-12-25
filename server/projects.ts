import { lstatSync, mkdirSync, realpathSync, readdirSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { InputError } from './briefs.ts'

const base = resolve(process.env.ROUNDTABLE_PROJECTS ?? join(homedir(), 'project'))
const root = resolve(import.meta.dirname, '..')
export function validName(name: unknown): name is string {
  return (
    typeof name === 'string' &&
    name.length > 0 &&
    name.length <= 80 &&
    name === name.trim() &&
    !/^[.]|[.]$|[<>:"/\\|?*\p{Cc}]|^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(name)
  )
}
function child(parent: string, name: string, create = false) {
  if (realpathSync(parent) !== parent) throw new InputError('账号目录已变化。')
  if (!validName(name)) throw new InputError('请填写单个有效的文件夹名称，不能包含路径。')
  const path = join(parent, name)
  if (create) {
    try {
      mkdirSync(path, { mode: 0o700 })
    } catch {
      throw new InputError('目录已存在或无法创建，请换一个名称。')
    }
  }
  const real = realpathSync(path)
  if (lstatSync(path).isSymbolicLink() || dirname(real) !== parent || !statSync(real).isDirectory())
    throw new InputError('账号目录无效。')
  return real
}
export function createHome(name: string) {
  mkdirSync(base, { recursive: true })
  const dir = realpathSync(base)
  mkdirSync(join(dir, 'roundtable-users'), { recursive: true, mode: 0o700 })
  const home = child(child(dir, 'roundtable-users'), name, true)
  child(home, '默认项目', true)
}
export function homeFor(name: string) {
  return child(child(realpathSync(base), 'roundtable-users'), name)
}
export function createProject(home: string | undefined, name: string) {
  if (!home && typeof name === 'string' && isAbsolute(name))
    return child(realpathSync(dirname(name)), basename(name), true)
  if (!home) mkdirSync(base, { recursive: true })
  return child(home ?? realpathSync(base), name, true)
}
export function projects(home?: string) {
  const paths = new Set<string>(home ? [] : [root])
  const dir = home ?? base
  if (home && realpathSync(home) !== home) throw new InputError('账号目录已变化。')
  if (statSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
    for (const file of readdirSync(dir, { withFileTypes: true })) {
      if (file.isDirectory() && !file.name.startsWith('.') && (home || file.name !== 'roundtable-users'))
        paths.add(join(dir, file.name))
    }
  }
  return [...paths]
}
export function inside(home: string, path: string) {
  const rel = relative(home, path)
  return !!rel && rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel)
}
export function checkProject(home: string, value: unknown) {
  if (typeof value === 'string' && isAbsolute(value) && dirname(value) === home) {
    try {
      if (realpathSync(home) === home && realpathSync(value) === value && statSync(value).isDirectory())
        return
    } catch {
      /* reject unavailable folders */
    }
  }
  throw new InputError('只能选择自己账号目录下的项目文件夹。')
}
