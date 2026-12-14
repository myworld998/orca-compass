import { analyze } from './activity.mjs'

const LIMIT = 192, FILE_LIMIT = 96
const time = v => Number.isSafeInteger(v) && v > 0 && v < 8640000000000000 ? v : 0
const lengthLimit = 12000

// Resolve a click against the complete prompt rail, even if the first messages
// have fallen outside our bounded recap. Never load prompt bodies for navigation.
export function prepareTurn(db) {
  const visible = `i.session_id=? AND i.epoch=? AND i.sequence>? AND i.hidden=0
    AND i.root=1 AND i.subagent_row=0 AND i.command_entry=0 AND i.kind='message'
    AND json_valid(i.payload_json)`
  const prompts = db.prepare(`SELECT i.ordinal, json_extract(i.payload_json,'$.observedAt') AS atTime
    FROM journal_items i LEFT JOIN journal_submission_attempts a ON a.session_id=i.session_id
    AND a.epoch=i.epoch AND a.item_id=i.item_id AND a.current=1 WHERE ${visible}
    AND i.message_role='user' AND (a.item_id IS NULL OR a.admitted_personal=1)
    AND json_extract(i.payload_json,'$.body.from') IS NULL
    AND json_extract(i.payload_json,'$.body.orcaNotice') IS NULL
    AND COALESCE(json_extract(i.payload_json,'$.body.stoppedBeforeStart'),0)=0
    ORDER BY i.ordinal`)
  const final = db.prepare(`SELECT json_extract(i.payload_json,'$.observedAt') AS atTime
    FROM journal_items i WHERE ${visible} AND i.ordinal>? AND i.ordinal<?
    AND i.message_role='assistant' AND i.assistant_prose=1 ORDER BY i.ordinal DESC LIMIT 1`)
  return ({id,epoch,floor}, file) => {
    const args = [id,epoch,floor]
    let index = 0, count = 0, start, end
    for (const p of prompts.iterate(...args)) {
      count++
      if (p.ordinal < file.ordinal) { index=count; start=p }
      else end ??= p
    }
    // Diffs are rendered in a group beneath the final reply of their turn.
    const reply = file.source==='改动记录' && start ?
      final.get(...args,start.ordinal,end?.ordinal ?? Number.MAX_SAFE_INTEGER) : null
    return { index, count, start:time(start?.atTime), end:time(end?.atTime), reply:time(reply?.atTime) }
  }
}

function entry(row) {
  const common = { id:row.item_id, seq:row.sequence, ordinal:row.ordinal, at:time(row.observed) }
  if (row.kind === 'diff')
    return { ...common, type:'diff', path:typeof row.file === 'string' ? row.file : '' }
  if (row.message_role === 'user') return { ...common, type:'user' }
  let list
  try { list = JSON.parse(row.blocks) } catch { return null }
  if (!Array.isArray(list)) return null
  if (row.kind === 'tool-call') {
    const text = list.slice(0,5).map(q=>typeof q?.title === 'string' ? q.title : '').filter(Boolean).join('\n')
    return text ? { ...common, type:'ask',text:text.slice(0,2000) } : null
  }
  const text = list.filter(b=>b?.type === 'text' && b.presentation !== 'image-operation' && typeof b.text === 'string')
    .map(b=>b.text).join('\n').trim()
  if (!text) return null
  return { ...common, type:'reply',text:text.length > lengthLimit ?
    text.slice(0,6000)+'\n…\n'+text.slice(-6000) : text }
}

export function prepareJournal(db) {
  // Only root visible prose, the presence (never the content) of a user's reply,
  // and file paths. Do not return patch bodies, tool outputs or private reasoning.
  const fields = `i.item_id,i.sequence,i.ordinal,i.kind,i.message_role,
    CASE WHEN json_valid(i.payload_json) THEN json_extract(i.payload_json,'$.observedAt') END AS observed`
  const where = `i.session_id=? AND i.epoch=? AND i.sequence>? AND i.hidden=0
    AND i.root=1 AND i.subagent_row=0 AND i.command_entry=0`
  const messages = db.prepare(`SELECT ${fields},
      CASE WHEN i.message_role='assistant' AND json_valid(i.payload_json) THEN
        json_extract(i.payload_json,'$.body.blocks') END AS blocks
    FROM journal_items i LEFT JOIN journal_submission_attempts a
      ON i.message_role='user' AND a.session_id=i.session_id AND a.epoch=i.epoch
      AND a.item_id=i.item_id AND a.current=1
    WHERE ${where} AND i.kind='message' AND (
      (i.message_role='assistant' AND i.assistant_prose=1) OR
      (i.message_role='user' AND (a.item_id IS NULL OR a.admitted_personal=1)
      AND CASE WHEN json_valid(i.payload_json) THEN json_extract(i.payload_json,'$.body.from') END IS NULL))
    ORDER BY i.ordinal DESC LIMIT ${LIMIT+1}`)
  const changes = db.prepare(`SELECT ${fields},
    CASE WHEN json_valid(i.payload_json) THEN json_extract(i.payload_json,'$.body.path') END AS file
    FROM journal_items i WHERE ${where} AND i.kind='diff' ORDER BY i.ordinal DESC LIMIT ${FILE_LIMIT+1}`)
  const native = db.prepare(`SELECT ${fields},
    CASE WHEN COALESCE(json_extract(i.payload_json,'$.body.state'),'') NOT IN ('failed','cancelled','canceled')
      THEN json_extract(i.payload_json,'$.body.input.questions') END AS blocks
    FROM journal_items i WHERE ${where} AND i.kind='tool-call' AND i.message_role='assistant'
    AND instr(i.payload_json,'request_user_input_async')>0 AND json_valid(i.payload_json)
    AND json_extract(i.payload_json,'$.body.name') IN ('request_user_input_async','functions.request_user_input_async')
    ORDER BY i.ordinal DESC LIMIT 8`)
  // Hidden changes are absent from the visible queries. Invalidate without reading their payloads.
  const hidden = db.prepare(`SELECT 1 FROM journal_items
    WHERE session_id=? AND epoch=? AND sequence>? AND hidden=1 AND kind IN ('message','diff','tool-call') LIMIT 1`)
  let cache
  return function collect({id,key,epoch,floor,sequence,workspace,force}) {
    if (!force && cache?.key === key && sequence === cache.sequence) return cache.result
    const incremental = !force && cache?.key === key && sequence > cache.sequence &&
      !hidden.get(id,epoch,cache.sequence)
    const cutoff = incremental ? cache.sequence : floor
    const args = [id,epoch,cutoff]
    const m = messages.all(...args), d = changes.all(...args), q = native.all(...args)
    if (incremental && !m.length && !d.length && !q.length) {
      cache.sequence = sequence
      cache.result = { ...cache.result, cursor:sequence }
      return cache.result
    }
    const records = new Map(incremental ? cache.rows.map(item => [item.id,item]) : [])
    for (const row of [...m,...d,...q]) {
      const value = entry(row)
      if (value) records.set(value.id,value)
      else records.delete(row.item_id)
    }
    let n = 0, files = 0
    const rows = [...records.values()].sort((a,b)=>b.ordinal-a.ordinal)
      .filter(r => r.type==='diff' ? ++files<=FILE_LIMIT : ++n<=LIMIT).reverse()
    const overflow = !!(incremental && cache.result.overflow) || n>LIMIT || files>FILE_LIMIT || m.length>LIMIT || d.length>FILE_LIMIT
    const result = analyze(rows, sequence, workspace, overflow)
    cache = { key, rows, sequence, result }
    return result
  }
}
