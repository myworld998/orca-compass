// Local extractive summary: keep the user's action and explicit purpose.
const compact = s => s.replace(/\s+/g, ' ').trim()
export function shorten(text, budget) {
  let used = 0, result = ''
  for (const c of compact(text)) {
    used += /[\x00-\x7f]/.test(c) ? 0.57 : 1
    if (used > budget) return result.trimEnd() + '…'
    result += c
  }
  return result
}

export function extractGoal(original) {
  const cleaned = original.slice(0, 6000)
    .replace(/^\s*(?:你好[，,！! ]*|麻烦你|麻烦帮我|请你|请帮我|帮我|劳驾)[，, ]*/u, '')
    .replace(/^[ \t]*(?:#{1,6}\s*|[-*]\s+)/gm, '')
    .replace(/[*]{2}/g, '')
    .replace(/\borca\b/gi, 'Orca')
    .trim()
  if (!cleaned) return ''
  const explicit = cleaned.match(/(?:^|[\n。；;，,])\s*(?:我的|本次|核心|主要|最终)?(?:目标|目的|需求|任务|想要的效果)\s*(?:是|为|[：:])\s*[：:]?\s*([^\n。；;！？!?]+)/u)
  const opening = compact(cleaned.split(/(?:\x60{3}|~~~)/)[0] || cleaned)
  const ask = opening.match(/(?:^|[。！？，；,]\s*)(?:我在想|我想问一下|我想知道|想问下|我想|我希望|我需要|请你|请)?(?:能不能|可不可以|是否可以|能否|可以帮我|帮我|给我)(?:帮我|给我)?\s*([^。；！？!?]+)/u)
  const action = ask?.[1]?.split(/[，,]/)[0].replace(/[呢啊吗吧]$/u, '').trim()
  let result = ''
  if (explicit) {
    const purpose = compact(explicit[1].split(/[，,]\s*(?:这样|以便|从而|然后我|方便我)/u)[0])
    const addAction = action && action.length >= 3 && action.length < 45 &&
      !action.includes(purpose) && !purpose.includes(action) && (ask.index ?? 0) < explicit.index
    result = addAction ? action + '，' + purpose : purpose
  } else if (ask && ask[1].length >= 4 && (ask.index ?? 0) > 4) {
    result = ask[1].replace(/[呢吗]$/u, '').trim()
  } else {
    const sentences = opening.match(/[^。！？!?]+[。！？!?]?/gu) ?? [opening]
    result = sentences[0]
    if (result.length < 18 && sentences[1]) result += sentences[1]
  }
  result = compact(result || opening).replace(/([一-鿿])([A-Za-z])/g, '$1 $2')
    .replace(/([A-Za-z])([一-鿿])/g, '$1 $2').replace(/。$/u, '')
  return shorten(result.replace(/，([\u4e00-\u9fa5]{2,3})$/u, (tail, noun) =>
    /^(?:主题|内容|目的|进度|状态|要求|时间|地点|预算|费用|风险|收益)$/.test(noun) ? '、' + noun : tail), 90)
}

export function barText(state) {
  const hint = '点击打开会话指南针'
  const goal = compact(state.goal)
  // Avoid echoing common secrets and raw links into the always-visible footer.
  if (state.status !== 'ready' || !goal ||
      /(?:https?:|:\/\/|password|passphrase|secret|api[_ -]?key|token|bearer |口令|私钥|密码|密钥|验证码|sk-[\w-]{8}|\d{9}|@|[A-Za-z0-9_-]{30})/iu.test(goal)) {
    return { text: '主线', tooltip: state.status === 'ready' ? hint : state.note || hint }
  }
  const topic = goal.replace(/^(?:做|建|写|生成|开发|制作)(?:一个|一份|一本|一套|个)\s*(?=.{4})/u, '')
  const brief = topic.split(/[，。！？；]/u)[0]
  return {
    text: shorten(brief.length >= 5 ? brief : topic, 10).replace(/[，、。]…$/u, '…'),
    tooltip: (state.pinned ? '已固定 · ' : '会话目标 · ') + shorten(goal, 120) + '\n' + hint
  }
}
