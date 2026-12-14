// Compass V1.1 · 便签 / 等我拍板 / 进展 / 成果
// 由 panel.js 创建并驱动；只用 textContent 与 createElement，不联网、不碰剪贴板。
;(function () {
  'use strict'

  var MEMO_MAX = 1000
  var RECAP_MAX = 3
  var FILES_FOLD = 3
  var CLEAR_CONFIRM_MS = 4000

  function str(v) {
    return typeof v === 'string' ? v : ''
  }
  function num(v) {
    return typeof v === 'number' && isFinite(v) && v > 0 ? v : 0
  }
  function arr(v) {
    return Array.isArray(v) ? v : []
  }

  // ---------- 字段规整（缺失、旧版、非 ready 时一律给空值） ----------
  function normalizeExtra(raw) {
    var r = raw && typeof raw === 'object' ? raw : {}
    var recap = null
    if (r.recap && typeof r.recap === 'object' && (r.recap.mode === 'recent' || r.recap.mode === 'away')) {
      recap = {
        mode: r.recap.mode,
        manual: r.recap.mode === 'away' && r.recap.manual === true,
        leftAt: num(r.recap.leftAt),
        returnedAt: num(r.recap.returnedAt),
        count: Math.max(0, Math.floor(num(r.recap.count))),
        items: arr(r.recap.items)
          .filter(function (it) { return it && str(it.text).trim() })
          .map(function (it) { return { text: str(it.text), at: num(it.at) } }),
        overflow: r.recap.overflow === true
      }
    }
    var seen = {}
    return {
      memo: str(r.memo).trim().slice(0, MEMO_MAX),
      recap: recap,
      decisions: arr(r.decisions)
        .filter(function (d) {
          if (!d || typeof d.id !== 'string' || !d.id || seen['d' + d.id] || !str(d.text).trim()) return false
          seen['d' + d.id] = 1
          return true
        })
        .map(function (d) {
          return { id: d.id, text: str(d.text), context: str(d.context), at: num(d.at), done: d.done === true }
        }),
      files: arr(r.files)
        .filter(function (f) {
          if (!f || typeof f.id !== 'string' || !f.id || seen['f' + f.id]) return false
          seen['f' + f.id] = 1
          return true
        })
        .map(function (f) {
          return {
            id: f.id,
            jumpId: str(f.jumpId),
            name: str(f.name) || str(f.path).split(/[\\/]/).pop() || '未命名文件',
            path: str(f.path),
            kind: str(f.kind),
            source: str(f.source),
            at: num(f.at),
            canReveal: f.canReveal === true
          }
        }),
      activityNote: str(r.activityNote)
    }
  }

  // ---------- 时间 ----------
  function pad(n) {
    return n < 10 ? '0' + n : '' + n
  }
  function fmtTime(ms) {
    if (!ms) return ''
    var d = new Date(ms)
    if (isNaN(d.getTime())) return ''
    var now = new Date()
    var hm = pad(d.getHours()) + ':' + pad(d.getMinutes())
    if (d.toDateString() === now.toDateString()) return hm
    var y = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1)
    if (d.toDateString() === y.toDateString()) return '昨天 ' + hm
    if (d.getFullYear() === now.getFullYear()) return d.getMonth() + 1 + '月' + d.getDate() + '日 ' + hm
    return d.getFullYear() + '/' + (d.getMonth() + 1) + '/' + d.getDate() + ' ' + hm
  }

  function make(tag, cls, text) {
    var n = document.createElement(tag)
    if (cls) n.className = cls
    if (text != null) n.textContent = text
    return n
  }

  // Reference only symbols defined in this panel, never message text or file paths.
  var fileIcons = new Map([
    ['图片', 'picture'], ['视频', 'movie'], ['音频', 'audio'], ['文档', 'document'],
    ['数据', 'data'], ['代码', 'source-code'], ['项目', 'project'], ['压缩包', 'package'],
    ['目录', 'folder']
  ])
  function icon(symbol) {
    var ns = 'http://www.w3.org/2000/svg'
    var svg = document.createElementNS(ns, 'svg')
    var use = document.createElementNS(ns, 'use')
    svg.setAttribute('class', 'icon')
    svg.setAttribute('viewBox', '0 0 24 24')
    svg.setAttribute('aria-hidden', 'true')
    svg.setAttribute('focusable', 'false')
    use.setAttribute('href', '#art-' + symbol)
    svg.appendChild(use)
    return svg
  }

  // ---------- 工厂 ----------
  window.CompassV11 = function (api) {
    var $ = function (id) {
      return document.getElementById(id)
    }
    var el = {
      memo: $('memo'),
      memoEdit: $('memo-edit'),
      memoText: $('memo-text'),
      memoForm: $('memo-form'),
      memoInput: $('memo-input'),
      memoCounter: $('memo-counter'),
      memoSave: $('memo-save'),
      memoCancel: $('memo-cancel'),
      memoClear: $('memo-clear'),
      decide: $('decide'),
      decideCount: $('decide-count'),
      decideEmpty: $('decide-empty'),
      decideList: $('decide-list'),
      recap: $('recap'),
      recapLabel: $('recap-label'),
      recapTag: $('recap-tag'),
      recapSeen: $('recap-seen'),
      recapMeta: $('recap-meta'),
      recapList: $('recap-list'),
      recapEmpty: $('recap-empty'),
      files: $('files'),
      filesCount: $('files-count'),
      fileList: $('file-list'),
      filesMore: $('files-more'),
      activityNote: $('activity-note'),
      error: $('v11-error')
    }

    var cur = null // 当前会话的扩展数据
    var key = ''
    var epoch = 0 // 每次切换会话 +1，旧请求结果作废
    var memoEditing = false
    var memoBusy = false
    var clearTimer = 0
    var pending = {} // 进行中的拍板/已看过/定位请求，避免重复点击
    var ctxOpen = {} // 展开了上下文的拍板 id
    var pathOpen = {} // 按需显示路径的文件 id
    var filesExpanded = false
    var jumpStatus = null
    var jumpTimer = 0
    var sig = { decide: '', recap: '', files: '' }

    // ---------- 公共反馈 ----------
    function showError(text) {
      el.error.textContent = text || ''
      el.error.hidden = !text
    }

    function call(name, params, okText, failText, onDone) {
      var myEpoch = epoch
      var myKey = key
      var start = api.applyCount()
      showError('')
      return api.request(name, params).then(
        function (res) {
          if (myEpoch !== epoch) return
          if (res && res.state) api.accept(res.state, start)
          if (myEpoch !== epoch || key !== myKey) return
          var ok = !!(res && res.ok === true)
          if (onDone) onDone(ok, res && res.landed)
          if (ok) {
            if (okText) api.announce(okText)
          } else {
            showError(failText) // 不透传后端错误原文，避免泄漏异常细节
          }
        },
        function (err) {
          if (myEpoch !== epoch) return
          if (onDone) onDone(false)
          var msg = api.friendlyError(err, failText)
          if (msg) showError(msg)
        }
      )
    }

    // ---------- 便签 ----------
    function renderMemo() {
      var memo = cur ? cur.memo : ''
      el.memo.classList.toggle('has-memo', !!memo && !memoEditing)
      el.memo.classList.toggle('is-editing', memoEditing)
      if (el.memoText.textContent !== memo) el.memoText.textContent = memo
      el.memoText.hidden = memoEditing || !memo
      el.memoForm.hidden = !memoEditing
      el.memoEdit.hidden = memoEditing
      var label = memo ? '编辑' : '写便签'
      if (!el.memoEdit.firstElementChild || el.memoEdit.textContent !== label)
        el.memoEdit.replaceChildren(icon(memo ? 'pen' : 'write'), label)
      el.memoEdit.setAttribute('aria-label', memo ? '编辑便签' : '写便签')
      el.memoEdit.disabled = memoBusy
      el.memoClear.hidden = !memo
      updateMemoCounter()
    }

    function updateMemoCounter() {
      var len = el.memoInput.value.trim().length
      el.memoCounter.textContent = len + ' / ' + MEMO_MAX
      el.memoCounter.classList.toggle('is-over', len > MEMO_MAX)
      var same = cur && el.memoInput.value.trim() === cur.memo
      el.memoSave.disabled = memoBusy || len > MEMO_MAX || (len === 0 && !(cur && cur.memo)) || !!same
      el.memoCancel.disabled = memoBusy
      el.memoClear.disabled = memoBusy
      el.memoInput.readOnly = memoBusy
    }

    function disarmClear() {
      if (clearTimer) clearTimeout(clearTimer)
      clearTimer = 0
      el.memoClear.classList.remove('is-confirm')
      el.memoClear.textContent = '清空'
      el.memoSave.textContent = '保存'
    }

    function startMemo() {
      if (!cur || memoBusy) return
      memoEditing = true
      showError('')
      el.memoInput.value = cur.memo
      renderMemo()
      el.memoInput.focus()
      var end = el.memoInput.value.length
      el.memoInput.setSelectionRange(end, end)
    }

    function cancelMemo() {
      if (memoBusy) return
      memoEditing = false
      el.memoInput.value = ''
      disarmClear()
      showError('')
      renderMemo()
      el.memoEdit.focus()
    }

    function sendMemo(text, okText) {
      if (!cur || memoBusy) return
      memoBusy = true
      disarmClear()
      updateMemoCounter()
      call('memo', { key: key, memo: text }, okText, '便签保存失败，请稍后再试。', function (ok) {
        memoBusy = false
        if (ok) {
          memoEditing = false
          el.memoInput.value = ''
          renderMemo()
          el.memoEdit.focus()
        } else {
          renderMemo()
        }
      })
    }

    function saveMemo() {
      if (!memoEditing) return
      var text = el.memoInput.value.trim()
      if (text.length > MEMO_MAX) return updateMemoCounter()
      if (cur && text === cur.memo) return cancelMemo()
      // 删光已有便签再保存 = 清空，同样需要二次确认
      if (!text && cur && cur.memo) return onClear()
      sendMemo(text, text ? '便签已保存' : '便签已清空')
    }

    function onClear() {
      if (memoBusy || !cur || !cur.memo) return
      if (!clearTimer) {
        el.memoClear.classList.add('is-confirm')
        el.memoClear.textContent = '再点一次清空'
        if (!el.memoInput.value.trim()) el.memoSave.textContent = '确认清空'
        clearTimer = setTimeout(disarmClear, CLEAR_CONFIRM_MS)
        api.announce('再按一次将清空便签')
        return
      }
      sendMemo('', '便签已清空')
    }

    // ---------- 等我拍板 ----------
    function sortedDecisions() {
      return cur.decisions.slice().sort(function (a, b) {
        if (a.done !== b.done) return a.done ? 1 : -1
        return b.at - a.at
      })
    }

    function renderDecisions(force) {
      var list = cur ? sortedDecisions() : []
      var s = JSON.stringify([list, ctxOpen, pending])
      if (!force && s === sig.decide) return
      sig.decide = s
      var open = list.filter(function (d) { return !d.done }).length
      el.decideCount.textContent = open ? open + ' 项待定' : list.length ? '均已处理' : ''
      el.decide.classList.toggle('has-open', open > 0)
      el.decideEmpty.hidden = list.length > 0
      el.decide.classList.toggle('is-empty', list.length === 0)

      var focusId = document.activeElement && document.activeElement.getAttribute('data-focus')
      el.decideList.replaceChildren()
      var firstOpen = true
      list.forEach(function (d) {
        var li = make('li', 'decide-item' + (d.done ? ' is-done' : ''))
        if (!d.done && firstOpen) {
          li.classList.add('is-latest')
          firstOpen = false
        }
        var text = make('p', 'decide-text', d.text)
        li.appendChild(text)
        var row = make('div', 'decide-row')
        var meta = make('span', 'meta-line', (d.done ? '已处理' : '待定') + (d.at ? ' · ' + fmtTime(d.at) : ''))
        row.appendChild(meta)
        if (d.context.trim()) {
          var cBtn = make('button', 'mini-link', ctxOpen[d.id] ? '收起原文' : '原文')
          cBtn.type = 'button'
          cBtn.setAttribute('aria-expanded', ctxOpen[d.id] ? 'true' : 'false')
          cBtn.setAttribute('data-focus', 'ctx:' + d.id)
          cBtn.addEventListener('click', function () {
            if (ctxOpen[d.id]) delete ctxOpen[d.id]
            else ctxOpen[d.id] = 1
            renderDecisions()
          })
          row.appendChild(cBtn)
        }
        var dBtn = make('button', 'mini-btn' + (d.done ? '' : ' is-strong'), d.done ? '重开' : '标为已处理')
        dBtn.prepend(icon(d.done ? 'reopen' : 'confirm'))
        dBtn.type = 'button'
        dBtn.disabled = !!pending['d:' + d.id]
        dBtn.setAttribute('aria-label', (d.done ? '重开：' : '标为已处理：') + d.text.slice(0, 40))
        dBtn.setAttribute('data-focus', 'done:' + d.id)
        dBtn.addEventListener('click', function () {
          toggleDecision(d)
        })
        row.appendChild(dBtn)
        li.appendChild(row)
        if (d.context.trim() && ctxOpen[d.id]) li.appendChild(make('blockquote', 'decide-ctx', d.context))
        el.decideList.appendChild(li)
      })
      if (focusId) {
        var target = el.decideList.querySelector('[data-focus="' + focusId.replace(/"/g, '') + '"]')
        if (target) target.focus()
      }
    }

    function toggleDecision(d) {
      var pk = 'd:' + d.id
      if (pending[pk] || !cur) return
      pending[pk] = 1
      renderDecisions()
      var done = !d.done
      call('decision', { key: key, id: d.id, done: done }, done ? '已标为处理' : '已重开', '操作失败，请稍后再试。', function () {
        delete pending[pk]
        renderDecisions(true)
      })
    }

    // ---------- 进展 ----------
    function renderRecap() {
      var r = cur && cur.recap
      var s = JSON.stringify([r, pending.seen])
      if (s === sig.recap) return
      sig.recap = s
      if (!r) {
        el.recap.hidden = true
        return
      }
      el.recap.hidden = false
      var away = r.mode === 'away'
      el.recap.classList.toggle('is-away', away && r.count > 0)
      el.recapLabel.textContent = r.manual ? '暂离中' : away ? '上次离开后' : '最近进展'
      el.recapTag.hidden = away
      el.recapSeen.hidden = false
      el.recapSeen.replaceChildren(
        icon(r.manual ? 'play' : !away ? 'pause' : r.count > 0 ? 'confirm' : 'reopen'),
        r.manual ? '我回来了' : !away ? '暂离' : r.count > 0 ? '已看过' : '最近进展')
      el.recapSeen.title = !away ? '切换聊天会自动记录。离开电脑时，可点这里手动记录。' : ''
      el.recapSeen.disabled = !!pending.seen

      var parts = []
      if (away) {
        if (r.leftAt) parts.push('离开 ' + fmtTime(r.leftAt))
        if (r.returnedAt) parts.push('返回 ' + fmtTime(r.returnedAt))
        if (!r.manual && r.count) parts.push('新增' + (r.overflow ? '至少 ' : ' ') + r.count + ' 条')
      } else {
        var last = r.items.reduce(function (m, it) { return Math.max(m, it.at) }, 0)
        if (last) parts.push('更新于 ' + fmtTime(last))
        if (r.count) parts.push(r.overflow ? '至少 ' + r.count + ' 条' : '共 ' + r.count + ' 条')
      }
      el.recapMeta.textContent = parts.join(' · ')
      el.recapMeta.hidden = !parts.length

      el.recapList.replaceChildren()
      var items = away && !r.count ? [] : r.items.slice(0, RECAP_MAX)
      items.forEach(function (it) {
        var li = make('li', 'recap-item')
        li.appendChild(make('span', 'recap-text', it.text))
        if (it.at) li.appendChild(make('time', 'recap-time', fmtTime(it.at)))
        el.recapList.appendChild(li)
      })
      el.recapList.hidden = !items.length
      var more = r.overflow || r.items.length > RECAP_MAX || r.count > items.length
      var emptyText = ''
      if (r.manual) emptyText = '回来时点「我回来了」，查看这段时间的进展。'
      else if (away && !r.count) emptyText = '离开期间没有新进展'
      else if (!items.length) emptyText = '有新回复时，这里会显示进展。'
      else if (more && items.length) emptyText = '仅显示最近 ' + items.length + ' 条'
      el.recapEmpty.textContent = emptyText
      el.recapEmpty.hidden = !emptyText
    }

    function onSeen() {
      if (pending.seen || !cur || !cur.recap) return
      var start = cur.recap.mode === 'recent'
      var toggle = start || cur.recap.manual
      pending.seen = 1
      renderRecap()
      call(toggle ? 'away' : 'seen', toggle ? { key: key, away: start } : { key: key },
        start ? '已记录暂离时间' : toggle ? '已查看离开后的进展' : '已回到最近进展', '操作失败，请稍后再试。', function () {
        delete pending.seen
        sig.recap = ''
        renderRecap()
      })
    }

    // ---------- 成果 ----------
    function renderFiles(force) {
      var list = cur ? cur.files : []
      var s = JSON.stringify([list, pathOpen, filesExpanded, pending, jumpStatus])
      if (!force && s === sig.files) return
      sig.files = s
      el.files.hidden = !list.length
      if (!list.length) return
      el.filesCount.textContent = list.length + ' 个'
      var focusId = document.activeElement && document.activeElement.getAttribute('data-focus')
      el.fileList.replaceChildren()
      var shown = filesExpanded ? list : list.slice(0, FILES_FOLD)
      shown.forEach(function (f) {
        var li = make('li', 'file-item')
        var top = make('div', 'file-top')
        if (f.kind) {
          var type = make('span', 'tag', f.kind)
          type.dataset.kind = f.kind
          type.prepend(icon(fileIcons.get(f.kind) || 'document'))
          top.appendChild(type)
        }
        var name = make('span', 'file-name', f.name)
        name.title = f.name
        top.appendChild(name)
        li.appendChild(top)
        var row = make('div', 'decide-row')
        var meta = [f.source, fmtTime(f.at)].filter(Boolean).join(' · ')
        row.appendChild(make('span', 'meta-line', meta))
        var actions = make('div', 'file-actions')
        if (f.jumpId) {
          var jBtn = make('button', 'mini-btn is-strong file-jump',
            pending.jump === f.jumpId ? '定位中…' : '定位')
          jBtn.id = 'compass-jump-' + key + '-' + f.jumpId
          if (pending.jump !== f.jumpId) jBtn.prepend(icon('jump'))
          jBtn.type = 'button'
          jBtn.disabled = !!pending.jump
          jBtn.title = '跳到聊天中提到这份成果的位置'
          jBtn.setAttribute('aria-label', '定位到聊天原文 ' + f.name)
          jBtn.setAttribute('data-focus', 'jump:' + f.id)
          jBtn.addEventListener('click', function () { jump(f) })
          actions.appendChild(jBtn)
        }
        if (f.canReveal) {
          var rBtn = make('button', 'mini-btn file-reveal', '文件夹')
          rBtn.prepend(icon('folder'))
          rBtn.type = 'button'
          rBtn.title = '在资源管理器中选中此文件'
          rBtn.disabled = !!pending['r:' + f.id]
          rBtn.setAttribute('aria-label', '在文件夹中定位 ' + f.name)
          rBtn.setAttribute('data-focus', 'reveal:' + f.id)
          rBtn.addEventListener('click', function () {
            reveal(f)
          })
          actions.appendChild(rBtn)
        }
        if (f.path) {
          var pBtn = make('button', 'mini-link', pathOpen[f.id] ? '隐藏路径' : '查看路径')
          pBtn.type = 'button'
          pBtn.setAttribute('aria-expanded', pathOpen[f.id] ? 'true' : 'false')
          pBtn.setAttribute('data-focus', 'path:' + f.id)
          pBtn.addEventListener('click', function () {
            if (pathOpen[f.id]) delete pathOpen[f.id]
            else pathOpen[f.id] = 1
            renderFiles()
          })
          actions.appendChild(pBtn)
        }
        row.appendChild(actions)
        li.appendChild(row)
        if (jumpStatus && f.jumpId === jumpStatus.id) {
          var notice = make('div', 'meta-line jump-notice', jumpStatus.text)
          notice.setAttribute('role', 'status')
          li.appendChild(notice)
        }
        if (f.path && pathOpen[f.id]) li.appendChild(make('code', 'file-path', f.path))
        el.fileList.appendChild(li)
      })
      var hiddenN = list.length - FILES_FOLD
      el.filesMore.hidden = hiddenN <= 0
      el.filesMore.textContent = filesExpanded ? '收起' : '展开其余 ' + hiddenN + ' 个'
      el.filesMore.setAttribute('aria-expanded', filesExpanded ? 'true' : 'false')
      if (focusId) {
        var target = el.fileList.querySelector('[data-focus="' + focusId.replace(/"/g, '') + '"]')
        if (target) target.focus()
      }
    }

    function jump(f) {
      if (pending.jump || !cur || !f.jumpId) return
      clearTimeout(jumpTimer)
      jumpStatus = null
      pending.jump = f.jumpId
      renderFiles()
      call('jump', { key: key, id: f.id, jumpId: f.jumpId }, '', '', function (ok, landed) {
        delete pending.jump
        var text = !ok ? '暂时找不到原文，请回到此聊天后重试。' :
          landed === 'turn' ? '已回到这轮提问，未找到具体消息。' :
          f.source === '改动记录' ? '已定位到聊天中的改动记录。' : '已定位到聊天原文。'
        jumpStatus = { id: f.jumpId, text: text }
        renderFiles()
        api.announce(text)
        jumpTimer = setTimeout(function () {
          jumpStatus = null
          renderFiles()
        }, 5500)
      })
    }

    function reveal(f) {
      var pk = 'r:' + f.id
      if (pending[pk] || !cur) return
      pending[pk] = 1
      renderFiles()
      call('reveal', { key: key, id: f.id }, '', '无法在文件夹中选中此文件。', function () {
        delete pending[pk]
        renderFiles(true)
      })
    }

    // ---------- 事件 ----------
    el.memoEdit.addEventListener('click', startMemo)
    el.memoCancel.addEventListener('click', cancelMemo)
    el.memoClear.addEventListener('click', onClear)
    el.memoClear.addEventListener('blur', function (e) {
      if (e.relatedTarget !== el.memoSave) disarmClear()
    })
    el.memoForm.addEventListener('submit', function (e) {
      e.preventDefault()
      saveMemo()
    })
    el.memoInput.addEventListener('input', function () {
      if (clearTimer) disarmClear()
      updateMemoCounter()
    })
    el.memoInput.addEventListener('keydown', function (e) {
      if (e.isComposing || e.keyCode === 229) return // 输入法组字中，不拦截
      if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
        e.preventDefault()
        saveMemo()
      } else if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        cancelMemo()
      }
    })
    el.recapSeen.addEventListener('click', onSeen)
    el.filesMore.addEventListener('click', function () {
      filesExpanded = !filesExpanded
      renderFiles()
    })

    // ---------- 对外 ----------
    return {
      normalize: normalizeExtra,
      draft: function () {
        return memoEditing && !memoBusy ? el.memoInput.value : null
      },
      restoreDraft: function (text) {
        memoEditing = true
        el.memoInput.value = text
      },
      // 切换会话：清掉草稿、旧内容和所有异步反馈
      reset: function () {
        epoch++
        cur = null
        key = ''
        memoEditing = false
        memoBusy = false
        pending = {}
        clearTimeout(jumpTimer)
        jumpStatus = null
        ctxOpen = {}
        pathOpen = {}
        filesExpanded = false
        sig = { decide: '', recap: '', files: '' }
        el.memoInput.value = ''
        disarmClear()
        showError('')
        el.memoText.textContent = ''
        el.decideList.replaceChildren()
        el.recapList.replaceChildren()
        el.fileList.replaceChildren()
        el.recap.hidden = true
        el.files.hidden = true
        el.activityNote.textContent = ''
        el.activityNote.hidden = true
      },
      render: function (state) {
        if (!state || state.status !== 'ready') return
        key = state.key
        cur = state.extra
        renderMemo()
        renderDecisions()
        renderRecap()
        renderFiles()
        var note = cur.activityNote
        if (el.activityNote.textContent !== note) el.activityNote.textContent = note
        el.activityNote.hidden = !note
      },
      busy: function () {
        return memoBusy
      }
    }
  }
})()
