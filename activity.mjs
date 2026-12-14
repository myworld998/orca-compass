import { collectFiles, digest } from './files.mjs'
import { shorten } from './goal.mjs'

const trim = s => s.replace(/\s+/gu,' ').trim()
const clean = input => input
  .replace(/<oai-mem-citation>[\s\S]*?(?:<\/oai-mem-citation>|$)/gi, '')
  .replace(/(?:\x60{3}|~~~)[\s\S]*?(?:\x60{3}|~~~|$)/g, '')
  .replace(/^\s*(?:[>|]|::orca-|::browser-|!\[|\[Payload:|──── From:).*$/gm,'')
  .replace(/!?\[([^\]\n]{1,120})\]\([^\n)]{1,700}\)/g,'$1')
  .replace(/^(\s{0,5})(?:[#+\-•]+\s+|\d{1,2}[.)、]\s*)/gm,'')
  .replace(/(?:https?:\/\/\S+|(?:[A-Za-z]:[\\/])[^，。；、\n\x60"」”！？?!;)）]+)/g,'[路径]')
  .replace(/[*\x60]/g,'')
  .replace(/^.*(?:bearer\s+[A-Za-z0-9._-]+|sk-[\w-]{8,}|(?:api[_-]?key|password|secret|token|口令|密码|密钥|验证码)\s*[:=：]\s*\S+).*$/gim,'')
  .replace(/^(?:你好|您好)[，,。！! ]*/u,'').trim()

function excerpt(text) {
  const sentences = clean(text).split(/[\n]+|(?<=[。！？!?])\s*/u)
    .map(trim).filter(s => s.length >= 4 && !/^[【（[(][^】）\])]{0,18}[】）\])]$/.test(s))
  let best = '', weight = -Infinity
  for (const s of sentences.slice(0, 28)) {
    let score = /已|完成|解决|修复|失败|通过|发现|测到|查到|报错|仍|阻塞|需要|确认|等待|未能|进展|验证|更新|生成|成功|结论|done|fixed|failed|verified|blocked/i.test(s) ? 5 : 0
    if (/^我(先|会|将|打算|准备)|^接下来|^下一步|^计划|^预计|^I(?:'ll| will)/i.test(s)) score -= 3
    if (s.length < 10 || /^第.{1,3}[步项章]/.test(s)) score -= 2
    if (s.length > 16 && s.length < 90) score += 1
    if (score > weight) { best = s; weight = score }
  }
  return shorten(best, 86)
}

// The personal message boundary is deliberately conservative. Never treat a bot
// status, a tool result, or a quoted question as an answer from the user.
function questions(row) {
  const text = clean(row.text).replace(/[ \t]+/g,' ')
  const result = []
  for (const line of text.split(/\n+|(?<=[。！？!?])\s*/u)) {
    const s = trim(line)
    if (!s || s.length > 600) continue
    const asks = /[？?]$/.test(s) && (
      /你|您|选哪|选[一二三AB]|挑哪|保留哪|哪[个种项条一版套]|要不要|是否|能否|可以吗|可以么|怎么选|如何选|要我|继续吗|好吗|行吗|对吗|还是|同意吗|可不可以|确认吗|需要我|想先|先做|shall (?:I|we)|would you|which |do you|should I|can I|could you/i.test(s) ||
      /[A-Z]\s*[、/或]\s*[A-Z]/.test(s))
    const directs = /(?:请(?:你|您)?|需要(?:你|您)|等(?:你|您)|由(?:你|您))(?:来|先|再|最后|手动|明确)?(?:确认|决定|选择|拍板|批准|授权|回复|选一个|定一下|定夺)/.test(s) &&
      !/无需|不需要|不用|不必|已经|已确认|不用再/.test(s)
    if (row.type !== 'ask' && !asks && !directs) continue
    if (/^(?:为什么|如果|假设|举例|例如|示例|比如|比如说|你可能会问|我想知道|有些人|[“「『])/.test(s) && row.type !== 'ask') continue
    const short = shorten(s, 140)
    let start = text.indexOf(s)
    if (start < 0) start = 0
    result.push({id:digest(row.id + '\n' + s),text:short,at:row.at,
      context:shorten(text.slice(Math.max(0,start-140),start+s.length+230),380)})
    if (result.length >= 5) break
  }
  return result
}

export function analyze(entries, cursor, workspace = '', overflow = false) {
  const replies = [], decisions = [], seen = new Set()
  for (let i = entries.length - 1; i >= 0; i--) {
    const row = entries[i]
    if (row.type === 'user') break
    if (!['reply','ask'].includes(row.type)) continue
    for (const d of questions(row)) {
      if (!seen.has(d.text)) decisions.push(d)
      seen.add(d.text)
    }
    if (decisions.length >= 6) break
  }
  for (const row of entries) {
    if (!['reply','ask'].includes(row.type)) continue
    const text = excerpt(row.text)
    if (text) replies.push({ at:row.at, seq:row.seq, id:row.id, text })
  }
  const files = collectFiles(entries, workspace)
  return {cursor,overflow,replies,decisions:decisions.slice(0,6),files}
}

export function summarize(activity, visit) {
  if (visit?.manual) return {mode:'away',manual:true,leftAt:visit.leftAt,returnedAt:0,
    count:0,items:[],overflow:false}
  const away = !!visit?.returnedAt && visit.end >= visit.start
  const visible = activity.replies.filter(r => !away || (r.seq > visit.start && r.seq <= visit.end))
  const items = [], seen = new Set()
  // Show at most three distinct excerpts in the order they happened.
  for (let i=visible.length-1; i>=0 && items.length<3; i--) {
    const {text,at} = visible[i]
    if (!seen.has(text)) items.unshift({text,at})
    seen.add(text)
  }
  return {mode:away?'away':'recent', leftAt:away?visit.leftAt:0, returnedAt:away?visit.returnedAt:0,
    count:visible.length,items,overflow:activity.overflow && (!away || (activity.replies[0]?.seq ?? 0) > visit.start)}
}
