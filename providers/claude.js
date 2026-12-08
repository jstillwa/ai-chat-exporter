// providers/claude.js -- Claude provider: internal claude.ai JSON API.
// Org-scoped conversation listing, full-tree fetch, markdown export,
// soft delete. Ported from the claude-chat-manager extension.

'use strict'

function createClaudeProvider() {
  const API = {
    _org: null,
    _orgs: null,

    async listOrgs() {
      if (this._orgs) return this._orgs
      const r = await fetch('/api/organizations', { credentials: 'include' })
      if (!r.ok) throw new Error('orgs HTTP ' + r.status)
      const orgs = await r.json()
      if (!Array.isArray(orgs) || !orgs.length) throw new Error('no organizations')
      this._orgs = orgs
      return orgs
    },

    // Org resolution, in priority order:
    //  1. lastActiveOrg cookie -- the org the claude.ai UI is currently in. Read
    //     live on every call (NOT cached), so switching orgs in the UI is picked
    //     up immediately with no stale-cache misroute.
    //  2. probe each org with a read-only GET of `probeId` (owning org returns 200).
    //  3. first org with a non-empty conversation list; else orgs[0].
    async orgId(probeId) {
      const ck = document.cookie.match(/(?:^|; )lastActiveOrg=([0-9a-f-]+)/i)
      if (ck) return ck[1]

      if (this._org) return this._org
      const orgs = await this.listOrgs()
      if (orgs.length === 1) { this._org = orgs[0].uuid; return this._org }

      if (probeId) {
        for (const o of orgs) {
          const r = await fetch(
            `/api/organizations/${o.uuid}/chat_conversations/${probeId}`,
            { credentials: 'include' })
          if (r.ok) { this._org = o.uuid; return this._org }
        }
      }
      for (const o of orgs) {
        try {
          const r = await fetch(
            `/api/organizations/${o.uuid}/chat_conversations`,
            { credentials: 'include' })
          if (!r.ok) continue
          const body = await r.json()
          const arr = Array.isArray(body) ? body : (body.conversations || [])
          if (arr.length) { this._org = o.uuid; return this._org }
        } catch (_) { /* try next */ }
      }
      this._org = orgs[0].uuid
      return this._org
    },

    async getConversation(id) {
      const org = await this.orgId(id)
      const url = `/api/organizations/${org}/chat_conversations/${id}` +
                  `?tree=True&rendering_mode=messages`
      const r = await fetch(url, { credentials: 'include' })
      if (!r.ok) { this._org = null; throw new Error('get convo HTTP ' + r.status) }
      return r.json()
    },

    async deleteConversation(id) {
      const org = await this.orgId(id)   // GET-probe only; never DELETE-probes
      const url = `/api/organizations/${org}/chat_conversations/${id}`
      const r = await fetch(url, { method: 'DELETE', credentials: 'include' })
      if (!r.ok) { this._org = null; throw new Error('delete HTTP ' + r.status) }
      return true
    },
  }

  // 5-minute list cache, same as the ChatGPT provider
  const LIST_CACHE_MS = 5 * 60 * 1000
  let _listCache = { at: 0, items: [] }

  async function listChats(max = 5000, refresh = false) {
    if (!refresh && Date.now() - _listCache.at < LIST_CACHE_MS && _listCache.items.length) {
      return _listCache.items
    }
    const org = await API.orgId()
    const r = await fetch(`/api/organizations/${org}/chat_conversations`, { credentials: 'include' })
    if (!r.ok) throw new Error('conversations HTTP ' + r.status)
    const body = await r.json()
    const items = (Array.isArray(body) ? body : (body.conversations || [])).slice(0, max)
    _listCache = { at: Date.now(), items }
    return items
  }

  // ---- export ---------------------------------------------------------------

  function messageText(m) {
    // chat_messages[].text is often '' with the real payload in content[].
    // Grab .text from ANY block and tag non-text blocks rather than dropping them.
    if (Array.isArray(m.content) && m.content.length) {
      const parts = []
      for (const b of m.content) {
        if (typeof b === 'string') { parts.push(b); continue }
        if (b && typeof b.text === 'string' && b.text.trim()) { parts.push(b.text); continue }
        if (b && typeof b.input === 'string' && b.input.trim()) { parts.push(b.input); continue }
        if (b && b.type && b.type !== 'text') parts.push('[' + b.type + ']')
      }
      const joined = parts.join('\n\n').trim()
      if (joined) return joined
    }
    return (m.text || '').trim()
  }

  function conversationToMarkdown(convo) {
    const lines = []
    lines.push(`# ${convo.name || 'Untitled'}`)
    lines.push('')
    lines.push(`- chatId: \`${convo.uuid || ''}\``)
    if (convo.created_at) lines.push(`- created: ${convo.created_at}`)
    if (convo.updated_at) lines.push(`- updated: ${convo.updated_at}`)
    lines.push('')
    lines.push('---')
    lines.push('')
    const msgs = convo.chat_messages || []
    for (const m of msgs) {
      const who = (m.sender === 'human' || m.sender === 'user') ? 'You' : 'Claude'
      lines.push(`#### ${who}:`)
      lines.push('')
      lines.push(messageText(m) || '_(no text content)_')
      lines.push('')
    }
    return lines.join('\n')
  }

  function sanitizeFilename(s) {
    return (s || 'chat').replace(/[^A-Za-z0-9._-]+/g, '-')
      .replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 80) || 'chat'
  }

  function triggerDownload(filename, content, mime) {
    const blob = new Blob([content], { type: mime })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 4000)
  }

  async function exportChats(ids, opts, report) {
    const results = []
    const stamp = new Date().toISOString().slice(0, 10)
    const convos = []
    for (let i = 0; i < ids.length; i++) {
      try {
        report?.(`conversation ${i + 1}/${ids.length}`)
        const c = await API.getConversation(ids[i])
        convos.push(c)
        results.push({ id: ids[i], ok: true })
      } catch (e) {
        results.push({ id: ids[i], ok: false, error: String(e.message || e) })
      }
      await new Promise(r => setTimeout(r, 150))
    }

    if (!convos.length) return { results, exported: 0 }

    if (convos.length === 1) {
      const c = convos[0]
      if (opts.format === 'json') {
        triggerDownload(sanitizeFilename(c.name) + '.json', JSON.stringify(c, null, 2), 'application/json')
      } else {
        triggerDownload(sanitizeFilename(c.name) + '.md', conversationToMarkdown(c), 'text/markdown')
      }
      return { results, exported: 1 }
    }

    // batch: one md per conversation, joined with separators
    const md = convos.map(conversationToMarkdown).join('\n\n---\n\n')
    if (opts.format === 'json') {
      triggerDownload(`claude-chats-export-${stamp}.json`, JSON.stringify(convos, null, 2), 'application/json')
    } else {
      triggerDownload(`claude-chats-export-${stamp}.md`, md, 'text/markdown')
    }
    return { results, exported: convos.length }
  }

  async function deleteChats(ids, report) {
    const results = []
    for (let i = 0; i < ids.length; i++) {
      try {
        await API.deleteConversation(ids[i])
        results.push({ id: ids[i], ok: true })
      } catch (e) {
        results.push({ id: ids[i], ok: false, error: String(e.message || e) })
      }
      if (i < ids.length - 1) await new Promise(r => setTimeout(r, 300))
    }
    _listCache = { at: 0, items: [] }  // bust after mutations
    return { results, deleted: results.filter(r => r.ok).length }
  }

  function getChatIdFromUrl() {
    const m = window.location.pathname.match(/\/chat\/([a-f0-9-]+)/)
    return m ? m[1] : null
  }

  return {
    listChats,
    listAllWithProjects: null,   // no projects concept
    exportChats,
    deleteChats,
    currentChatId: getChatIdFromUrl,
  }
}
