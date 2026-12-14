import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { createInterface } from 'node:readline'

// The accessible <time> label includes seconds and the date even when Orca
// displays only HH:mm. Generate the local labels just once per user click.
export function navigationRequest(target) {
  const formats = ['zh-CN','en-US','en-GB',undefined].map(lang =>
    new Intl.DateTimeFormat(lang, { dateStyle:'full', timeStyle:'long' }))
  const times = at => at ? [...new Set(formats.map(f=>f.format(new Date(at))))] : []
  const {button,path,workspace,index,count,diff,at,start,end,reply} = target
  return {button,path,workspace,index,count,diff,
    source:times(at),start:times(start),end:times(end),reply:times(reply)}
}

export function navigateChat(target,check,signal) {
  if (process.platform!=='win32' || signal?.aborted || !check()) return
  const exe = join(process.env.ProgramFiles || 'C:\\Program Files','PowerShell','7','pwsh.exe')
  const script = fileURLToPath(new URL('./navigate.ps1',import.meta.url))
  const input = JSON.stringify(navigationRequest(target))
  return new Promise(resolve => {
    // Never put a path from a message or a user's text on the command line.
    const child = spawn(exe,['-NoLogo','-NoProfile','-NonInteractive','-File',script],
      {shell:false,windowsHide:true,signal,timeout:8000,stdio:['pipe','pipe','ignore']})
    const lines = createInterface({input:child.stdout})
    let result, checks = 0
    child.once('error',()=>resolve())
    child.stdin.on('error',()=>child.kill())
    child.once('close',code=>resolve(code===0 ? result : undefined))
    lines.on('line',line=>{
      if (line==='check') {
        try {
          if (++checks<=32 && !signal?.aborted && check()) { child.stdin.write('ok\n'); return }
        } catch { /* a changed, closed or unreadable chat stops navigation */ }
        child.kill()
      } else if (line==='message' || line==='turn') result=line
    })
    child.stdin.write(input+'\n')
  })
}
