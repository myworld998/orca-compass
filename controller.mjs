import { extractGoal, barText } from './goal.mjs'
import { summarize } from './activity.mjs'

const empty = { key:'',title:'',original:'',goal:'',pinned:false,note:'',
  memo:'',decisions:[],recap:null,files:[],activityNote:'' }
const str = value => typeof value === 'string' ? value.trim() : ''
const changing = {status:'inactive',note:'正在切换会话…'}
const failed = {status:'error',note:'暂时无法读取本机会话。请稍后刷新，或检查 Orca 版本与本机配置。'}

function checkVisit(v, cursor) {
  if (!Number.isSafeInteger(v?.start) || v.start < 0 || v.start > cursor ||
      !Number.isSafeInteger(v.leftAt) || v.leftAt <= 0) return null
  if (v.returnedAt !== undefined && (v.manual || !Number.isSafeInteger(v.returnedAt) ||
      v.returnedAt <= 0 || !Number.isSafeInteger(v.end) || v.end < v.start || v.end > cursor)) return null
  if (v.manual !== undefined && v.manual !== true) return null
  return v
}

// The controller owns the active chat only. Cursor records never contain chat prose.
export function createController({ source, storage, publish, updateBar, reveal, navigate, now = Date.now }) {
  let seq = Date.now(), current, previousBar, chain = Promise.resolve(), signature = ''
  let active
  function serialize(fn) {
    const result = chain.then(fn)
    chain = result.catch(() => {})
    return result
  }
  async function send(data) {
    const next = { ...empty, ...data }
    let json = JSON.stringify(next)
    if (Buffer.byteLength(json) > 245000) {
      next.original = next.original.slice(0,14000)
      next.note = '消息较长，原文已截短。'
      json = JSON.stringify(next)
    }
    if (signature !== json) {
      current = { ...next, seq: ++seq }
      signature = json
      try { await publish(current) } catch { /* snapshot retries on panel load */ }
    }
    const bar = barText(current)
    if (bar.text !== previousBar?.text || bar.tooltip !== previousBar?.tooltip) {
      try { await updateBar(bar); previousBar = bar } catch { previousBar = undefined }
    }
    return current
  }
  async function depart() {
    const previous = active
    active = undefined
    if (!Number.isSafeInteger(previous?.activity?.cursor)) return
    // A tab switch while manually away should not erase the earlier starting point.
    const mark = previous.visit?.manual
      ? {start:previous.visit.start,leftAt:previous.visit.leftAt}
      : {start:previous.activity.cursor,leftAt:now()}
    try { await storage.set('visit.' + previous.key,mark) }
    catch {
      // Avoid using a stale checkpoint if this write failed.
      try { await storage.delete('visit.' + previous.key) } catch {}
    }
  }

  async function refresh(force = false) {
    try {
      let row = source.read(force)
      if (active && row.status !== 'error' && active.key !== row.key) await depart()
      if (row.status !== 'ready') return send(row)
      const key = row.key
      let activity = source.activity?.(key)
      if (!force && active?.key === key && current?.key === key && previousBar &&
          row.original === current.original && row.title === current.title && row.note === current.note &&
          active.activity === activity) return current

      if (force || active?.key !== key) {
        const [goal,memo,marked,stored] = await Promise.all(
          ['goal.','memo.','done.','visit.'].map(prefix=>storage.get(prefix+key)))
        const live = source.read()
        if (live.status !== 'ready' || live.key !== key) return send(changing)
        row = live
        activity = source.activity?.(key)
        let visit = activity ? checkVisit(stored,activity.cursor) : null
        let warning = ''
        if (visit && !visit.returnedAt && !visit.manual) {
          visit = { ...visit,returnedAt:now(),end:activity.cursor }
          try { await storage.set('visit.'+key,visit) }
          catch { warning = '本次返回时间未能保存。' }
          if (source.read().key !== key) {
            // Focus left before we could show this return. Keep the original interval open.
            try { await storage.set('visit.'+key, {start:visit.start,leftAt:visit.leftAt}) } catch {}
            return send(changing)
          }
        }
        active = {key,goal:str(goal),memo:str(memo),done:Array.isArray(marked) ? marked.filter(v=>typeof v==='string') : [],visit,warning}
      }
      active.activity = activity
      const goal = active.goal || extractGoal(row.original)
      const extras = {memo:active.memo,activityNote:active.warning}
      if (activity) {
        const recap = summarize(activity,active.visit)
        // A zero-update notice must not obscure new progress after the user returns.
        extras.recap = recap.mode==='away' && !recap.manual && !recap.count && activity.replies.some(x=>x.seq>active.visit.end)
          ? summarize(activity,null) : recap
        extras.decisions = activity.decisions.map(q=>({...q,done:active.done.includes(q.id)}))
        extras.files = activity.files.map(({ordinal,...file})=>file)
        if (activity.overflow || activity.files.length >= 32)
          extras.activityNote += '仅摘取最近的聊天记录，成果最多展示 32 项。'
      } else if (source.activity) {
        extras.activityNote += '暂时无法读取进展，仍可使用目标和便签。'
      }
      return send({ ...row, ...extras,goal,pinned:!!active.goal })
    } catch {
      active = undefined
      return send(failed)
    }
  }

  async function mutate(input, action) {
    const state = await refresh(true)
    const refuse = error => ({ ok:false,state,error })
    if (state.status !== 'ready' || input?.key !== state.key || !active)
      return refuse('会话已切换，未修改内容。')
    const key = state.key
    try {
      // Read focus once more immediately before any write or Explorer invocation.
      if (source.read().key !== key)
        return {ok:false,state:await refresh(),error:'会话已切换，未修改内容。'}
      if (action==='save') {
        const goal = str(input.goal)
        if (!goal || goal.length>400) return refuse('请输入 1 到 400 个字符。')
        await storage.set('goal.'+key,goal)
      } else if (action==='reset') {
        await storage.delete('goal.'+key)
      } else if (action==='memo') {
        const memo = str(input.memo)
        if (typeof input.memo !== 'string' || memo.length>1000) return refuse('请输入不超过 1000 个字符的便签。')
        if (memo) await storage.set('memo.'+key,memo)
        else await storage.delete('memo.'+key)
      } else if (action==='decision') {
        const q = state.decisions.find(x=>x.id===input.id)
        if (!q || typeof input.done!=='boolean') return refuse('这条问题已不在当前列表。')
        const done = state.decisions.filter(d=>d.id===q.id ? input.done : d.done).map(d=>d.id)
        if (done.length) await storage.set('done.'+key,done)
        else await storage.delete('done.'+key)
      } else if (action==='away') {
        if (!active.activity || (input.away === true ? state.recap?.mode!=='recent' :
          input.away !== false || !active.visit?.manual)) return refuse('暂离状态已经变化，请刷新。')
        const mark = input.away
          ? {manual:true,start:active.activity.cursor,leftAt:now()}
          : {start:active.visit.start,leftAt:active.visit.leftAt,end:active.activity.cursor,returnedAt:now()}
        await storage.set('visit.'+key,mark)
      } else if (action==='seen') {
        if (state.recap?.mode!=='away' || state.recap.manual) return refuse('当前没有待确认的离开记录。')
        await storage.delete('visit.'+key)
      } else if (action==='reveal') {
        const file = state.files.find(x=>x.id===input.id)
        if (!file?.canReveal || !reveal) return refuse('只能定位当前会话中允许的本地文件。')
        await reveal(file)
        return {ok:true,state:await refresh()}
      } else return refuse('不支持此操作。')
      const live = await refresh(true)
      if (live.key === key) {
        const correct = action==='reset' ? !live.pinned :
          action==='save' ? live.pinned && live.goal===str(input.goal) :
          action==='memo' ? live.memo===str(input.memo) :
          action==='away' ? !!live.recap && !!live.recap.manual===input.away :
          action==='seen' ? live.recap?.mode==='recent' :
          live.decisions.some(d=>d.id===input.id && d.done===input.done)
        if (!correct) return {ok:false,state:live,error:'保存后未能核对，请刷新。'}
      }
      return {ok:live.status!=='error',state:live}
    } catch {
      return {ok:false,state:await refresh(true),error:action==='reveal'?'文件无法定位，可能已移动。':'写入本地存储失败，请重试。'}
    }
  }

  // Keep the poller responsive during a scroll. The helper asks for a fresh
  // focus check before each move, and the panel discards results on a tab switch.
  let jumping = false
  async function jump(input) {
    if (jumping || !navigate || !input?.jumpId) return {ok:false}
    const {key,id,jumpId} = input
    const matches = files => files?.some(f=>f.id===id && f.jumpId===jumpId)
    const currentSource = () => source.read().key===key && matches(source.activity(key)?.files)
    jumping = true
    try {
      const target = await serialize(async () => {
        const state = await refresh(true)
        if (state.status==='ready' && state.key===key && matches(state.files) && currentSource())
          return source.target(key,jumpId)
      })
      if (!target) return {ok:false}
      const landed = await navigate(target,currentSource)
      return currentSource() && ['message','turn'].includes(landed) ? {ok:true,landed} : {ok:false}
    } catch { return {ok:false} }
    finally { jumping = false }
  }

  const controller = {jump,snapshot:()=>serialize(()=>refresh(true)),tick:()=>serialize(()=>refresh(false))}
  for (const action of ['save','reset','memo','decision','away','seen','reveal'])
    controller[action] = input => serialize(()=>mutate(input,action))
  return controller
}
