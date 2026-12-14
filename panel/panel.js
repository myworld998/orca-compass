// Compass 会话指南针 · 面板脚本
// 只通过 orca.plugin.request / orca.plugin.on 与本插件 worker 通信；不联网、不碰剪贴板。
// 所有文字一律经 textContent 写入。
;(function () {
  'use strict'

  var GOAL_MAX = 400
  var REQUEST_TIMEOUT_MS = 10000
  var POLL_MS = 20000
  var RESET_CONFIRM_MS = 4000
  var STATUSES = { ready: 1, empty: 1, inactive: 1, error: 1 }

  var $ = function (id) {
    return document.getElementById(id)
  }
  var el = {
    app: $('app'),
    title: $('title'),
    bar: $('bar'),
    goal: $('goal'),
    toGoal: $('to-goal'),
    badge: $('badge'),
    refresh: $('refresh'),
    viewLoading: $('view-loading'),
    viewReady: $('view-ready'),
    viewEmpty: $('view-empty'),
    goalText: $('goal-text'),
    goalActions: $('goal-actions'),
    edit: $('edit'),
    reset: $('reset'),
    form: $('edit-form'),
    input: $('goal-input'),
    counter: $('counter'),
    save: $('save'),
    cancel: $('cancel'),
    origText: $('orig-text'),
    toggle: $('toggle'),
    note: $('note'),
    emptyTitle: $('empty-title'),
    emptyNote: $('empty-note'),
    error: $('error'),
    live: $('live')
  }

  // ---------- 运行时状态 ----------
  var state = null // 当前已显示的 State
  var lastSeq = -Infinity
  var applyCount = 0 // 每接受一次状态 +1，用于判断请求期间是否有更新的推送
  var editing = false
  var interrupted = null // Only while no chat is displayed. Never sent to the worker or another chat.
  var expanded = false
  var busy = false // 正在保存或恢复
  var refreshing = 0
  var resetArmedTimer = 0
  var pollTimer = 0
  var resyncTimer = 0
  var errorKind = '' // '' | 'read' | 'action'

  var plugin = window.orca && window.orca.plugin
  var v11 = null // V1.1 扩展区（便签/拍板/进展/成果），见 panel-v11.js

  // ---------- 工具 ----------
  function str(v) {
    return typeof v === 'string' ? v : ''
  }

  function normalize(raw) {
    if (!raw || typeof raw !== 'object') return null
    var seq = raw.seq
    if (typeof seq !== 'number' || !isFinite(seq)) return null
    if (!STATUSES[raw.status]) return null
    if (typeof raw.key !== 'string') return null
    return {
      seq: seq,
      status: raw.status,
      key: raw.key,
      title: str(raw.title),
      goal: str(raw.goal),
      original: str(raw.original),
      pinned: raw.pinned === true,
      note: str(raw.note),
      extra: v11 ? v11.normalize(raw) : null
    }
  }

  function friendlyError(err, fallback) {
    var code = err && typeof err.code === 'string' ? err.code : ''
    if (code === 'timeout') return '读取超时，请稍后刷新。'
    if (code === 'unavailable') return '后台服务暂未就绪，请稍后刷新。'
    if (code === 'cancelled') return ''
    return fallback
  }

  function announce(text) {
    el.live.textContent = ''
    if (text) el.live.textContent = text
  }

  function showError(text, kind) {
    errorKind = text ? kind || 'action' : ''
    el.error.textContent = text || ''
    el.error.hidden = !text
  }

  function request(name, params) {
    return plugin.request(name, params, { timeoutMs: REQUEST_TIMEOUT_MS })
  }

  // ---------- 状态接收 ----------
  // fromRequest: 来自本面板主动发起的请求；startCount: 请求发出时的 applyCount。
  // 推送只接受更大的 seq；请求结果在请求期间没有接受过别的状态时一律采信
  // （兼容 worker 重启后 seq 归零），否则也必须更大。
  function accept(raw, fromRequest, startCount) {
    var next = normalize(raw)
    if (!next) return false
    var fresh = next.seq > lastSeq
    if (!fresh && fromRequest && startCount === applyCount) fresh = true
    if (!fresh) {
      if (!fromRequest && next.seq < lastSeq) scheduleResync()
      return false
    }
    lastSeq = next.seq
    applyCount++
    var keyChanged = !state || state.key !== next.key
    if (keyChanged) onKeyChange(next)
    state = next
    if (next.status === 'empty') interrupted = null
    render()
    return true
  }

  function onKeyChange(next) {
    if (state && state.status === 'ready' && (!next || next.status === 'inactive' || next.status === 'error')) {
      interrupted = {
        key: state.key, goal: state.goal, memo: state.extra && state.extra.memo,
        goalDraft: editing && !busy ? el.input.value : null,
        memoDraft: v11 ? v11.draft() : null
      }
    }
    // 先清空旧 DOM 和异步反馈。仅短暂切到非聊天界面后返回同一会话才恢复。
    editing = false
    expanded = false
    el.input.value = ''
    el.origText.textContent = ''
    el.goalText.textContent = ''
    el.note.textContent = ''
    el.live.textContent = ''
    el.toGoal.hidden = true
    window.scrollTo(0, 0)
    if (v11) v11.reset()
    disarmReset()
    showError('')
    if (next && next.status === 'ready') {
      if (interrupted && interrupted.key === next.key) {
        if (interrupted.goalDraft !== null && interrupted.goal === next.goal) {
          editing = true
          el.input.value = interrupted.goalDraft
        }
        if (v11 && interrupted.memoDraft !== null && interrupted.memo === next.extra.memo)
          v11.restoreDraft(interrupted.memoDraft)
      }
      interrupted = null
    }
  }

  // ---------- 渲染 ----------
  // Keep short clauses together where space allows. Never change the saved
  // text or insert line breaks when a label is copied from the goal card.
  function showGoal(goal) {
    var label = goal || '尚未提取到目标'
    var compact = label.length > 52 || /[\r\n]/.test(label)
    el.goal.classList.toggle('long-copy', compact)
    el.goalText.classList.toggle('is-placeholder', !goal)
    if (el.goalText.textContent === label) return
    if (compact || !/[，；、。！？]/.test(label)) {
      el.goalText.textContent = label
      return
    }
    var parts = label.split(/(?<=[，；、。！？])/).filter(Boolean)
    var phrases = parts.map(function (part) {
      var phrase = document.createElement('span')
      phrase.textContent = part
      return phrase
    })
    el.goalText.replaceChildren(...phrases)
  }

  function render() {
    el.app.setAttribute('aria-busy', refreshing > 0 && !state ? 'true' : 'false')

    if (!state) {
      el.viewLoading.hidden = false
      el.viewReady.hidden = true
      el.viewEmpty.hidden = true
      el.badge.hidden = true
      return
    }

    el.viewLoading.hidden = true
    el.title.textContent = state.title.trim() || (state.status === 'ready' ? '未命名会话' : '—')
    el.title.title = state.title

    if (state.status !== 'ready') {
      el.viewReady.hidden = true
      el.viewEmpty.hidden = false
      el.badge.hidden = true
      var copy = emptyCopy(state.status)
      el.emptyTitle.textContent = copy
      el.emptyNote.textContent = state.note
      el.emptyNote.hidden = !state.note
      return
    }

    el.viewEmpty.hidden = true
    el.viewReady.hidden = false

    el.badge.hidden = false
    el.badge.textContent = state.pinned ? '已固定' : '自动'
    el.badge.classList.toggle('is-pinned', state.pinned)
    el.badge.title = state.pinned ? '目标已手动固定' : '目标由本地自动提取'

    showGoal(state.goal.trim())

    var original = state.original.trim() ? state.original : ''
    el.origText.textContent = original || '没有可显示的原始提问'
    el.origText.classList.toggle('is-placeholder', !original)

    el.note.textContent = state.note
    el.note.hidden = !state.note

    el.reset.hidden = !state.pinned
    if (!state.pinned) disarmReset()

    el.goalText.hidden = editing
    el.goalActions.hidden = editing
    el.form.hidden = !editing
    el.edit.disabled = busy
    el.reset.disabled = busy
    updateCounter()
    updateClamp()
    if (v11) v11.render(state)
  }

  function emptyCopy(status) {
    if (status === 'inactive') return '打开聊天会话后显示目标'
    if (status === 'error') return '暂时无法读取当前会话'
    return '本会话还没有可提取的提问'
  }

  function updateClamp() {
    if (!state || state.status !== 'ready') return
    el.origText.classList.add('is-clamped')
    var overflow = el.origText.scrollHeight - el.origText.clientHeight > 1
    if (expanded) el.origText.classList.remove('is-clamped')
    el.toggle.hidden = !overflow && !expanded
    el.toggle.textContent = expanded ? '收起' : '展开全文'
    el.toggle.setAttribute('aria-expanded', expanded ? 'true' : 'false')
  }

  function updateCounter() {
    var len = el.input.value.trim().length
    el.counter.textContent = len + ' / ' + GOAL_MAX
    el.counter.classList.toggle('is-over', len > GOAL_MAX)
    el.save.disabled = busy || len === 0 || len > GOAL_MAX
    el.cancel.disabled = busy
    el.input.readOnly = busy
  }

  function setRefreshing(delta) {
    refreshing = Math.max(0, refreshing + delta)
    el.refresh.classList.toggle('is-spinning', refreshing > 0)
    el.app.setAttribute('aria-busy', refreshing > 0 && !state ? 'true' : 'false')
  }

  // ---------- 动作 ----------
  function snapshot(manual) {
    if (!plugin) return Promise.resolve()
    var startCount = applyCount
    setRefreshing(1)
    return request('snapshot', {})
      .then(
        function (raw) {
          if (!normalize(raw)) {
            readFailed('读取结果无法识别，请稍后再试。', manual)
            return
          }
          accept(raw, true, startCount)
          if (errorKind === 'read') showError('')
          if (manual) announce('已刷新')
        },
        function (err) {
          var msg = friendlyError(err, '读取失败，请稍后刷新。')
          if (msg) readFailed(msg, manual)
        }
      )
      .then(function () {
        setRefreshing(-1)
      })
  }

  function readFailed(text, manual) {
    // A failed request must not leave another tab's objective visible.
    if (state) onKeyChange()
    state = null
    el.title.title = ''
    renderFatal(text)
  }

  function renderFatal(text) {
    el.viewLoading.hidden = true
    el.viewReady.hidden = true
    el.viewEmpty.hidden = false
    el.badge.hidden = true
    el.title.textContent = '—'
    el.emptyTitle.textContent = text
    el.emptyNote.hidden = true
    showError('')
    el.app.setAttribute('aria-busy', 'false')
  }

  function startEdit() {
    if (!state || state.status !== 'ready' || busy) return
    editing = true
    disarmReset()
    showError('')
    el.input.value = state.goal.trim()
    render()
    el.input.focus()
    var end = el.input.value.length
    el.input.setSelectionRange(end, end)
  }

  function cancelEdit() {
    if (busy) return
    editing = false
    el.input.value = ''
    showError('')
    render()
    el.edit.focus()
  }

  function save() {
    if (!state || !editing || busy) return
    var goal = el.input.value.trim()
    if (!goal || goal.length > GOAL_MAX) {
      updateCounter()
      return
    }
    var key = state.key
    var startCount = applyCount
    busy = true
    showError('')
    updateCounter()
    request('save', { key: key, goal: goal })
      .then(
        function (res) {
          busy = false
          if (res && res.state) accept(res.state, true, startCount)
          if (!state || state.key !== key || !editing) return render()
          if (res && res.ok === true) {
            editing = false
            el.input.value = ''
            render()
            el.edit.focus()
            announce('目标已保存并固定')
          } else {
            render()
            showError('保存失败，请确认当前会话并重试。')
          }
        },
        function (err) {
          busy = false
          render()
          if (state && state.key === key) {
            showError(friendlyError(err, '保存失败，请稍后再试。'))
          }
        }
      )
  }

  function disarmReset() {
    if (resetArmedTimer) clearTimeout(resetArmedTimer)
    resetArmedTimer = 0
    el.reset.classList.remove('is-confirm')
    el.reset.textContent = '恢复自动提取'
  }

  function onResetClick() {
    if (!state || !state.pinned || busy) return
    if (!resetArmedTimer) {
      el.reset.classList.add('is-confirm')
      el.reset.textContent = '再点一次确认恢复'
      resetArmedTimer = setTimeout(disarmReset, RESET_CONFIRM_MS)
      announce('再按一次将放弃固定目标，恢复自动提取')
      return
    }
    disarmReset()
    var key = state.key
    var startCount = applyCount
    busy = true
    showError('')
    render()
    request('reset', { key: key })
      .then(
        function (res) {
          busy = false
          if (res && res.state) accept(res.state, true, startCount)
          render()
          if (!state || state.key !== key) return
          if (res && res.ok === true) {
            el.edit.focus()
            announce('已恢复自动提取')
          } else {
            showError('恢复失败，请确认当前会话并重试。')
          }
        },
        function (err) {
          busy = false
          render()
          if (state && state.key === key) {
            showError(friendlyError(err, '恢复失败，请稍后再试。'))
          }
        }
      )
  }

  function toggleOriginal() {
    expanded = !expanded
    updateClamp()
  }

  // ---------- 漏推兜底 ----------
  function scheduleResync() {
    if (resyncTimer) return
    resyncTimer = setTimeout(function () {
      resyncTimer = 0
      snapshot(false)
    }, 300)
  }

  function schedulePoll() {
    if (pollTimer) clearTimeout(pollTimer)
    pollTimer = setTimeout(function () {
      pollTimer = 0
      if (document.visibilityState === 'visible' && !busy && !(v11 && v11.busy()) && refreshing === 0) {
        snapshot(false).then(schedulePoll)
      } else {
        schedulePoll()
      }
    }, POLL_MS)
  }

  // ---------- V1.1 扩展区 ----------
  if (typeof window.CompassV11 === 'function' && plugin && typeof plugin.request === 'function') {
    v11 = window.CompassV11({
      request: request,
      accept: function (raw, startCount) {
        return accept(raw, true, startCount)
      },
      applyCount: function () {
        return applyCount
      },
      announce: announce,
      friendlyError: friendlyError
    })
  }

  // ---------- 事件绑定 ----------
  // 只滚动指南针自己的内容。聊天原文的「定位」仍走独立的 worker 请求。
  el.toGoal.addEventListener('click', function () {
    el.goal.focus({ preventScroll: true })
    window.scrollTo(0, 0)
    el.toGoal.hidden = true
  })
  // Re-check on each scroll, including a rapid return and scroll down in one frame.
  // A long pinned goal may fill the panel, so use its heading as the boundary.
  var goalLabel = $('goal-label')
  function updateShortcut() {
    var hide = el.viewReady.hidden || (document.activeElement !== el.toGoal &&
      goalLabel.getBoundingClientRect().bottom > el.bar.offsetHeight)
    if (el.toGoal.hidden !== hide) el.toGoal.hidden = hide
  }
  el.toGoal.addEventListener('blur', updateShortcut)
  window.addEventListener('scroll', updateShortcut, { passive: true })
  window.addEventListener('resize', updateShortcut)
  el.refresh.addEventListener('click', function () {
    snapshot(true)
  })
  el.edit.addEventListener('click', startEdit)
  el.cancel.addEventListener('click', cancelEdit)
  el.reset.addEventListener('click', onResetClick)
  el.reset.addEventListener('blur', disarmReset)
  el.toggle.addEventListener('click', toggleOriginal)
  el.form.addEventListener('submit', function (e) {
    e.preventDefault()
    save()
  })
  el.input.addEventListener('input', updateCounter)
  el.input.addEventListener('keydown', function (e) {
    if (e.isComposing || e.keyCode === 229) return
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault()
      save()
    } else if (e.key === 'Escape') {
      e.preventDefault()
      e.stopPropagation()
      cancelEdit()
    }
  })

  if (typeof ResizeObserver === 'function') {
    var lastWidth = 0
    new ResizeObserver(function (entries) {
      var w = Math.round(entries[0].contentRect.width)
      if (w !== lastWidth) {
        lastWidth = w
        if (!expanded) updateClamp()
      }
    }).observe(el.viewReady)
  }

  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && plugin) snapshot(false)
  })

  // ---------- 启动 ----------
  if (!plugin || typeof plugin.request !== 'function') {
    renderFatal('当前 Orca 版本不支持此面板。')
    return
  }

  if (typeof plugin.on === 'function') {
    try {
      plugin.on('change', function (raw) {
        accept(raw, false, -1)
      })
    } catch (e) {
      // 订阅失败时仍可靠快照与轮询工作。
    }
  }

  render()
  snapshot(false)
  schedulePoll()
})()
