import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFile } from 'node:child_process'
import { createController } from './controller.mjs'
import { openSource } from './source.mjs'
import { revealFile } from './files.mjs'
import { navigateChat } from './navigate.mjs'

const pollMs = 550
let stop

// Orca puts each package in plugins/<publisher.id>/<content hash>/.
// Directory installs have a different publisher than GitHub installs.
export function installedKey(entry) {
  const path = entry.replaceAll('\\', '/')
  const match = /\/plugins\/([a-z0-9][a-z0-9._-]*\.compass)\/(?:[0-9a-f]{64}\/)?worker\.mjs$/i.exec(path)
  return match?.[1] || 'local.compass'
}

function showCompass() {
  const local = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
  const cli = join(local, 'Programs', 'orca', 'resources', 'bin', 'orca.exe')
  if (!existsSync(cli)) throw new Error('Orca CLI unavailable')
  const key = installedKey(fileURLToPath(import.meta.url))
  const args = ['plugin', 'open', key, '--panel', 'compass', '--environment', 'local', '--json']
  const env = { ...process.env, APPDATA: process.env.APPDATA || join(homedir(), 'AppData', 'Roaming') }
  return new Promise((resolve, reject) => {
    execFile(cli, args, { env, windowsHide: true, shell: false, timeout: 8000, maxBuffer: 128 * 1024 },
      (error, stdout) => {
        try { if (!error && JSON.parse(stdout).ok === true) return resolve() } catch {}
        reject(new Error('无法打开会话指南针，请点击右侧四芒星图标。'))
      })
  })
}

export default function activate(orca) {
  stop?.()
  const lifetime = new AbortController()
  let db, timer, ended = false, lastError
  const source = {
    activity: key => db?.activity(key),
    target: (key,jumpId) => db?.target(key,jumpId),
    read(force) {
      if (ended) throw new Error('stopped')
      try {
        db ??= openSource()
        const result = db.read(force)
        lastError = undefined
        return result
      } catch (error) {
        const code = /^[A-Z_]+$/.test(error.code || '') ? error.code :
          error.message === 'ambiguous_profile' ? 'PROFILE' : 'READ'
        if (lastError !== code) orca.log('Compass: ' + code)
        lastError = code
        db?.close()
        db = undefined
        throw error
      }
    }
  }
  const controller = createController({
    source,
    reveal: revealFile,
    navigate: (target,check) => navigateChat(target,check,lifetime.signal),
    storage: {
      get: async key => (await orca.host.call('storage.get', { key }))?.value,
      set: (key, value) => orca.host.call('storage.set', { key, value }),
      delete: key => orca.host.call('storage.delete', { key })
    },
    publish: state => orca.panels.post('change', state),
    updateBar: item => orca.host.call('statusBar.update', { id: 'focus', ...item })
  })
  for (const name of ['snapshot','save','reset','memo','decision','away','seen','reveal','jump'])
    orca.panels.handle(name, controller[name])
  orca.commands.register('compass.open', showCompass)
  async function poll() {
    try { await controller.tick() }
    catch { orca.log('Compass: REFRESH') }
    if (!ended) timer = setTimeout(poll, lastError ? 3000 : pollMs)
  }
  timer = setTimeout(poll, 80)
  stop = () => {
    ended = true
    lifetime.abort()
    clearTimeout(timer)
    db?.close()
    db = undefined
  }
}

export function deactivate() {
  stop?.()
  stop = undefined
}
