import { createHash } from 'node:crypto'
import { win32 as path } from 'node:path'
import { homedir } from 'node:os'
import { lstatSync, realpathSync } from 'node:fs'
import { spawn } from 'node:child_process'

const kinds = new Map()
for (const [kind, ext] of [
  ['图片', 'jpg jpeg png gif webp avif svg tif tiff heic bmp exr psd'],
  ['视频', 'mp4 mov mkv webm avi m4v'],
  ['音频', 'wav mp3 m4a flac aac ogg'],
  ['文档', 'pdf md txt doc docx ppt pptx rtf html htm'],
  ['数据', 'csv tsv xls xlsx parquet json yaml yml'],
  ['项目', 'blend glb gltf obj fbx stl prproj aep drp fig'],
  ['压缩包', 'zip 7z rar tar gz'],
  ['代码', 'py js jsx mjs cjs ts tsx css vue svelte rs go c cpp h java swift kt sql']
]) for (const e of ext.split(' ')) kinds.set('.' + e, kind)

export const digest = value => createHash('sha256').update(value).digest('hex').slice(0, 24)
const sensitive = /(?:^|[\\/])(?:\.[^\\/]*|node_modules|AppData|Windows|Program Files(?: \(x86\))?|ProgramData|WXWork|WeChat Files|WeChatDataAnalysis|wechat-offline-viewer|decrypted-data|xwechat_files|微信文件|[^\\/]*(?:secret|credentials?|private|password|token|account[ _-]*keys|api[ _-]*key|私钥|密钥|密码|口令)[^\\/]*)(?:[\\/]|$)/i
const reserved = /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i

// Syntax only. Do not touch a file or follow paths from model output while collecting.
export function cleanPath(raw, base = '') {
  if (typeof raw !== 'string' || raw.length > 700) return ''
  let value = raw.trim().replace(/^file:\/\/\/(?=[a-z]:)/i, '').replace(/^\/(?=[a-z]:[\\/])/i, '')
  if (value.includes('%')) {
    try { value = decodeURIComponent(value) } catch { return '' }
  }
  value = value.replace(/:\d+(?::\d+)?$/, '').replace(/#L\d+(?:-L?\d+)?$/i, '').replaceAll('/', '\\')
  if (!/^[a-z]:\\/i.test(value)) {
    if (!/^[a-z]:[\\/]/i.test(base) || !value || /^[\\:~]/.test(value) || value.includes(':')) return ''
    value = base.replaceAll('/', '\\').replace(/\\+$/, '') + '\\' + value
  }
  if (value.length > 400 || /[<>:"|?*\x00-\x1f\u202a-\u202e\u2066-\u2069]/.test(value.slice(2)) ||
      sensitive.test(value) || /[\\]{2}/.test(value) || value.includes('%')) return ''
  const parts = value.slice(3).split('\\')
  if (parts.some(p => !p || p === '.' || p === '..' || /[. ]$/.test(p) || reserved.test(p))) return ''
  return value[0].toUpperCase() + value.slice(1)
}

function allowedRoot(file, home = homedir()) {
  const roots = ['Documents','Pictures','Downloads','Desktop','Music','Videos']
    .map(sub => path.join(home, sub))
  return roots.find(r => file.toLowerCase().startsWith(r.toLowerCase() + '\\'))
}

// Host-side lookup only. A panel submits an opaque item ID, never a path.
export function revealFile(entry) {
  const file = cleanPath(entry?.path)
  const base = allowedRoot(file)
  if (process.platform !== 'win32' || !entry?.canReveal || !base || file !== entry.path ||
      digest(file.toLowerCase()) !== entry.id || !/^[CD]:\\/i.test(file)) throw new Error('unsupported')
  // Reject links/junctions one component at a time, before entering them.
  let cur = file.slice(0, 3)
  for (const piece of file.slice(3).split('\\')) {
    cur = path.join(cur, piece)
    if (lstatSync(cur).isSymbolicLink()) throw new Error('link')
  }
  const info = lstatSync(file)
  if (!info.isFile() && !info.isDirectory()) throw new Error('not a file')
  if (realpathSync.native(file).toLowerCase() !== file.toLowerCase()) throw new Error('redirect')
  if (info.isFile() && !kinds.has(path.extname(file).toLowerCase())) throw new Error('unknown type')
  const exe = path.join(process.env.SystemRoot || 'C:\\Windows', 'explorer.exe')
  return new Promise((resolve, reject) => {
    // Explorer can forward to the current shell or own a window. Never time out a user's window.
    // Use Explorer's quoted /select syntax even when a comma is the only separator.
    // cleanPath rejects embedded quotes, ADS, trailing backslashes and control characters.
    const child = spawn(exe, ['/select,"' + file + '"'], {
      // Only the explicit Folder action opens Explorer. SW_HIDE can leave it invisible.
      shell:false, windowsHide:false, windowsVerbatimArguments:true, stdio:'ignore'
    })
    child.once('error', reject)
    child.once('spawn', () => { child.unref(); resolve() })
  })
}

export function collectFiles(entries, workspace = '') {
  const found = new Map()
  const put = (raw, label, row, dir = false, relative = false) => {
    const file = cleanPath(dir ? raw.replace(/[\\/]$/, '') : raw, relative ? workspace : '')
    if (!file) return
    const ext = path.extname(file).toLowerCase()
    const kind = kinds.get(ext) || (!ext && dir ? '目录' : '')
    if (!kind) return
    const id = digest(file.toLowerCase())
    if (found.has(id)) return
    // File identity survives a second mention. The source identity must not.
    const jumpId = row.id && row.at ? digest(JSON.stringify([id,row.id,row.seq,row.at])) : ''
    found.set(id, { id, jumpId, ordinal:row.ordinal, name: path.basename(file), path: file, kind, source: label,
      at: row.at, canReveal: !!allowedRoot(file) && /^[CD]:\\/i.test(file) })
  }
  // Replies and explicit deliverables have priority over numerous source edits.
  const newest = [...entries].reverse()
  for (const row of newest) {
    if (row.type !== 'reply') continue
    const text = row.text.replace(/(?:\x60{3}|~~~)[\s\S]*?(?:\x60{3}|~~~|$)/g,'')
    for (const m of text.matchAll(/\[([^\]\n]{0,128})\]\((?:<([^>\n]{1,600})>|((?:[^\n()]|\([^()\n]{0,140}\)){1,600}))\)/g)) {
      const raw = m[2] || m[3]
      put(raw,'回复链接',row, /目录|文件夹|项目路径|folder/i.test(m[1]) || /[\\/]$/.test(raw))
    }
    for (const m of text.matchAll(/(?:\x60|「|“)((?:[a-z]:[\\/])[^"\n\x60」”]{2,420})(?:\x60|」|”)/gi)) {
      const before = text.slice(Math.max(0, m.index - 16), m.index)
      put(m[1], '回复提及', row, /目录|项目路径|文件夹|folder/i.test(before) || /[\\/]$/.test(m[1]))
    }
    for (const m of text.matchAll(/(?:^|[\s：:，。「(（])([a-z]:[\\/][^\s\[\]\x60<>"，。；、)）】」]{2,400})/gim))
      put(m[1].replace(/[.,;!]+$/, ''), '回复提及', row, /[\\/]$/.test(m[1]))
    if (found.size >= 32) break
  }
  for (const row of newest) {
    if (found.size >= 32) break
    if (row.type === 'diff') put(row.path, '改动记录', row, false, true)
  }
  return [...found.values()].slice(0, 32)
}
