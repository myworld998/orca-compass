import { createHash } from 'node:crypto'
import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { prepareJournal, prepareTurn } from './journal.mjs'

export function localRoot() {
  return process.env.ORCA_USER_DATA_PATH ||
    join(process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'orca')
}

function readOnly(file) {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=200')
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

function transaction(db, read) {
  db.exec('BEGIN')
  try { return read() } finally { db.exec('ROLLBACK') }
}

function fingerprint(...parts) {
  return createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 40)
}

export function openSource(root = localRoot()) {
  // Never choose a profile by recency. Current desktop uses one profile.
  const base = join(root, 'profiles')
  const profiles = readdirSync(base, { withFileTypes: true })
    .filter(entry => entry.isDirectory() && existsSync(join(base, entry.name, 'profile-state.db')))
  if (profiles.length !== 1) throw new Error('ambiguous_profile')
  const profile = profiles[0].name
  const layout = readOnly(join(base, profile, 'profile-state.db'))
  let journal
  function close() {
    try { journal?.close() } finally { layout.close() }
  }

  try {
    journal = readOnly(join(root, 'agent-session-domain.db'))
    const part = layout.prepare(`SELECT payload FROM profile_state_document_parts
      WHERE domain='workspaceSession' AND part_key=?`)
    const view = layout.prepare("SELECT json_extract(payload,'$.activeView') AS name FROM profile_state_documents WHERE domain='ui'")
    function get(...keys) {
      const row = part.get(JSON.stringify(keys))
      return row ? JSON.parse(row.payload) : null
    }

    function focus() {
      // In 1.4.309 the workspace surface (including Chat) is named 'terminal'.
      if (view.get()?.name !== 'terminal') return null
      const workspace = get('activeWorktreeId')
      if (!workspace || get('activeWorkspaceExecutionHostId') !== 'local' ||
          get('activeTabTypeByWorktree', workspace) !== 'agent-session') return null
      const groupId = get('activeGroupIdByWorktree', workspace)
      const group = get('tabGroups', workspace)?.find(g => g?.id === groupId)
      if (!groupId || !group?.activeTabId) return null
      const tab = get('unifiedTabs', workspace)?.find(t =>
        t?.id === group.activeTabId && t.groupId === groupId && t.worktreeId === workspace)
      if (!tab || tab.contentType !== 'agent-session' || tab.executionHostId !== 'local' ||
          typeof tab.entityId !== 'string' || !tab.entityId) return null
      const location = workspace.split('::').at(-1)
      return { id: tab.entityId, title: String(tab.customLabel || tab.label || '').slice(0, 100),
        workspace: /^[a-z]:[\\/]/i.test(location) ? location : '' }
    }

    // /clear may retain the session id. Use the most recent explicit clear, not a
    // model's context compaction, as the beginning of a fresh conversation.
    const head = journal.prepare(`SELECT epoch, last_sequence,
      COALESCE((SELECT MAX(i.sequence) FROM journal_items i
        WHERE i.session_id=c.session_id AND i.epoch=c.epoch AND i.hidden=0 AND i.context_clear=1),0) AS floor
      FROM journal_chat_state c WHERE c.session_id=?`)
    const first = journal.prepare(`SELECT i.item_id, i.revision, i.payload_json
      FROM journal_items i LEFT JOIN journal_submission_attempts a
      ON a.session_id=i.session_id AND a.epoch=i.epoch AND a.item_id=i.item_id AND a.current=1
      WHERE i.session_id=? AND i.epoch=? AND i.sequence>? AND i.hidden=0
        AND i.root=1 AND i.subagent_row=0 AND i.kind='message' AND i.message_role='user'
        AND i.command_entry=0 AND (a.item_id IS NULL OR a.admitted_personal=1)
        -- Forwarded messages and notices may lack a submission record.
        -- Keep malformed candidates so the reader still fails closed.
        AND CASE WHEN json_valid(i.payload_json) THEN
          json_extract(i.payload_json,'$.body.from') IS NULL
          AND json_extract(i.payload_json,'$.body.orcaNotice') IS NULL
          AND COALESCE(json_extract(i.payload_json,'$.body.stoppedBeforeStart'),0)=0
        ELSE 1 END
      ORDER BY i.ordinal LIMIT 1`)
    let last, collect, turn
    function read(force = false) {
      const tab = transaction(layout, focus)
      if (!tab) {
        last = undefined
        return { status: 'inactive', note: '切到本机的聊天标签，即可查看本次目标。' }
      }
      return transaction(journal, () => {
        const info = head.get(tab.id)
        if (!info) return { status: 'empty', note: '正在等待本机聊天记录。' }
        const { epoch, floor, last_sequence } = info
        if (!force && last && last.id === tab.id && last.epoch === epoch &&
            last.floor === floor && last.sequence === last_sequence) {
          return { ...last.data, title: tab.title }
        }
        const row = first.get(tab.id, epoch, floor)
        if (!row) {
          last = undefined
          return { status: 'empty', note: '发出第一条提问后，这里会显示会话目标。' }
        }
        const key = fingerprint(profile, tab.id, epoch, floor, row.item_id)
        let body
        try { body = JSON.parse(row.payload_json)?.body } catch { /* unsupported record */ }
        if (body?.role !== 'user' || !Array.isArray(body.blocks))
          return { status: 'error', note: '原始提问格式无法识别，未显示其他会话的目标。' }
        const text = body.blocks.filter(b => b?.type === 'text' && typeof b.text === 'string')
          .map(b => b.text).join('\n')
        // Panel posts have a 256 KiB limit, including JSON escaping.
        const cropped = text.length > 32000
        const data = {
          status: 'ready', key, original: text.slice(0, 32000),
          note: cropped ? '原文较长，显示前 32,000 个字符。' :
            text.trim() ? '' : '首条消息没有文字，可以手动填写目标。'
        }
        let activity
        try {
          collect ??= prepareJournal(journal)
          activity = collect({ id:tab.id,key,epoch,floor,sequence:last_sequence,workspace:tab.workspace,force })
        } catch {
          // A future schema change must not break the original question or pinned goal.
          collect = undefined
        }
        last = { id: tab.id, epoch, floor, workspace:tab.workspace, sequence: last_sequence, data, activity }
        return { ...data, title: tab.title }
      })
    }
    function target(key, jumpId) {
      if (!jumpId || last?.data.key !== key) return
      const file = last.activity?.files.find(f=>f.jumpId === jumpId)
      if (!file || !file.at || !Number.isSafeInteger(file.ordinal)) return
      turn ??= prepareTurn(journal)
      return transaction(journal, () => ({
        ...turn(last, file), path:file.path, at:file.at, diff:file.source==='改动记录',
        workspace:last.workspace, button:'compass-jump-' + key + '-' + file.jumpId
      }))
    }
    return { read, close, target, activity: key => last?.data.key === key ? last.activity : undefined }
  } catch (error) {
    close()
    throw error
  }
}
