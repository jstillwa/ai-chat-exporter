// providers/gemini.js -- Gemini provider: DOM scraping.
// Gemini has no internal REST API like ChatGPT/Claude; messages live in
// <user-query>/<model-response> custom elements, and older messages lazy-load
// as you scroll to the top. Export walks the DOM after triggering those loads.
//
// Approach ported from revivalstack/ai-chat-exporter (MIT).

'use strict'

function createGeminiProvider() {
  const MESSAGE_SELECTOR = 'user-query, model-response'
  const SIDEBAR_ACTIVE_CHAT_SELECTOR = 'a[data-test-id="conversation"].selected .conversation-title'
  const TOPBAR_ACTIVE_CHAT_SELECTOR = 'conversation-actions .conversation-title'

  // 5-minute cache of the scraped current chat (scraping is the expensive part)
  const CHAT_CACHE_MS = 5 * 60 * 1000
  let _chatCache = { at: 0, data: null }

  // conversation-list cache (search-probing is slow: ~2s per query)
  const LIST_CACHE_MS = 5 * 60 * 1000
  let _listCache = { at: 0, items: [] }

  // ---- conversation listing via the search dialog --------------------------
  //
  // Gemini has no list REST API. The "Search chats" dialog issues a signed
  // GraphQL query (GEMINI_WEB_GRAPHQL/executeQuery, searchHistory with
  // pageSize 50, results capped per query). We drive that input with a set
  // of probe queries (empty + each letter), refetch each signed URL, and
  // merge conversationIds. Verified live: empty+vowels found 70 chats.

  async function searchProbe(input, q) {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
    setter.call(input, q)
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await new Promise(r => setTimeout(r, 2200))
    const urls = performance.getEntriesByType('resource').map(r => r.name).
      filter(u => u.includes('/graphql/schemas/GEMINI_WEB_GRAPHQL/executeQuery'))
    if (!urls.length) return []
    // refetch the signed URL: same-origin, same credentials, no signature forging
    const r = await fetch(urls[urls.length - 1], { credentials: 'same-origin', headers: { Accept: 'application/json' } })
    if (!r.ok) return []
    const body = await r.text()
    let data
    try { data = JSON.parse(body)[0]?.data?.viewer?.rpcs?.searchHistory } catch { return [] }
    return (data?.historySnippets || []).map(s => ({
      id: s.conversation.conversationId,
      title: s.conversation.title,
      ts: s.snippets?.[0]?.timestamp || null,
    }))
  }

  async function openSearchDialog() {
    // close if a stale dialog is open, then reopen fresh
    const close = [...document.querySelectorAll('button')].find(b => /close/i.test(b.getAttribute('aria-label') || ''))
    if (document.querySelector('input[type="search"]')) return document.querySelector('input[type="search"]')
    const btn = [...document.querySelectorAll('button')].
      find(b => b.getAttribute('aria-label') === 'Search chats')
    if (!btn) throw new Error('Search chats button not found — open gemini.google.com/app first')
    btn.click()
    for (let i = 0; i < 10; i++) {
      await new Promise(r => setTimeout(r, 400))
      const input = document.querySelector('input[type="search"]')
      if (input) return input
    }
    throw new Error('search dialog did not open')
  }

  async function listChats(max = 1000, refresh = false, report) {
    if (!refresh && Date.now() - _listCache.at < LIST_CACHE_MS && _listCache.items.length) {
      return _listCache.items
    }
    const input = await openSearchDialog()
    const seen = new Map()
    // empty query lists recents; each letter widens coverage. Stop early once
    // a full probe round adds nothing new (most accounts converge after ~6).
    const probes = ['', ...'abcdefghijklmnopqrstuvwxyz']
    let prevSize = 0
    let staleRounds = 0
    for (const q of probes) {
      if (seen.size >= max) break
      if (staleRounds >= 3) break
      report?.(`searching: ${seen.size} chats found (${q === '' ? 'recent' : JSON.stringify(q)})`)
      for (const hit of await searchProbe(input, q)) {
        if (!seen.has(hit.id)) seen.set(hit.id, hit)
      }
      if (seen.size === prevSize) staleRounds++
      else staleRounds = 0
      prevSize = seen.size
    }
    // close the dialog: click the search button again (toggle) or Escape
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', keyCode: 27, which: 27, bubbles: true }))
    const items = [...seen.values()].slice(0, max)
    _listCache = { at: Date.now(), items }
    return items
  }

  function getChatIdFromUrl() {
    // /app/<hex id> — the conversation id is the path segment
    const m = window.location.pathname.match(/^\/app\/([0-9a-f]+)/)
    return m ? m[1] : null
  }

  function getActiveTitle() {
    const sidebar = document.querySelector(SIDEBAR_ACTIVE_CHAT_SELECTOR)
    if (sidebar && sidebar.textContent.trim()) return sidebar.textContent.trim()
    const topbar = document.querySelector(TOPBAR_ACTIVE_CHAT_SELECTOR)
    if (topbar && topbar.textContent.trim()) return topbar.textContent.trim()
    // document.title is "<chat title> - Google Gemini" on a conversation page
    let t = document.title.replace(/\s*-\s*Google Gemini\s*$/i, '').replace(/^Gemini\s*-\s*/, '').trim()
    return t || 'chat'
  }

  function extractMessages() {
    const items = [...document.querySelectorAll(MESSAGE_SELECTOR)]
    const messages = []
    for (const item of items) {
      const tag = item.tagName.toLowerCase()
      let author, contentEl
      if (tag === 'user-query') {
        author = 'user'
        contentEl = item.querySelector('div.query-content')
      } else {
        author = 'ai'
        contentEl = item.querySelector('message-content')
      }
      if (!contentEl) continue
      messages.push({
        author,
        text: contentToMarkdown(contentEl),
      })
    }
    return messages
  }

  // message HTML -> markdown. Code blocks become fenced blocks with their
  // language; everything else keeps innerText (Gemini renders markdown as HTML,
  // so headings/lists/tables survive as text).
  function contentToMarkdown(el) {
    const clone = el.cloneNode(true)
    for (const cb of clone.querySelectorAll('code-block')) {
      const lang = cb.querySelector('.code-block-decoration span, .code-block-language')?.textContent?.trim() || ''
      const code = cb.querySelector('pre')?.innerText ?? cb.innerText
      const fence = '`'.repeat(Math.max(3, ...[...code.matchAll(/`+/g)].map(r => r[0].length + 1)))
      const holder = document.createElement('div')
      holder.textContent = `${fence}${lang}\n${code}${fence}`
      cb.replaceWith(holder)
    }
    return clone.innerText.replace(/^you said\s+/i, '').trim()
  }

  // Scroll to the top in bursts so Gemini lazy-loads older messages, until the
  // message count stops growing. Bounded so it can never hang forever.
  async function loadFullHistory(report) {
    // verified live: the thread scrolls inside .chat-history-scroll-container
    const scroller = document.querySelector('.chat-history-scroll-container')
      || document.querySelector('chat-window')?.shadowRoot?.querySelector('scroll-container')
      || document.scrollingElement
    if (!scroller) return

    const progress = document.querySelector('mat-progress-bar')
    let prevCount = extractMessages().length
    for (let round = 0; round < 40; round++) {
      scroller.scrollTop = 0
      // wait for the loading bar to appear and disappear, or a short settle
      await new Promise(r => setTimeout(r, 1200))
      const bar = document.querySelector('mat-progress-bar[mode="indeterminate"], mat-progress-bar:not([hidden])')
      if (bar) {
        await new Promise(r => {
          const gone = () => { clearTimeout(t); r() }
          const t = setTimeout(gone, 6000)
          setTimeout(gone, 6000) // bound: give up after 6s regardless
        })
        await new Promise(r => setTimeout(r, 400))
      }
      const count = extractMessages().length
      report?.(`loading history: ${count} messages`)
      if (count === prevCount) break
      prevCount = count
    }
  }

  function messagesToMarkdown(title, messages) {
    const lines = []
    lines.push(`# ${title}`)
    lines.push('')
    lines.push('---')
    lines.push('')
    for (const m of messages) {
      lines.push(`#### ${m.author === 'user' ? 'You' : 'Gemini'}:`)
      lines.push('')
      lines.push(m.text || '_(no text content)_')
      lines.push('')
    }
    return lines.join('\n')
  }

  // shortcut: already unused above; kept out. Gemini message text comes from
  // message-content innerText directly in extractMessages().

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

  function normalizeChatId(id) {
    // list ids are 'c_<hex>', the URL carries the bare hex — same conversation
    return String(id || '').replace(/^c_/, '')
  }

  async function exportChats(ids, opts, report) {
    const currentId = getChatIdFromUrl()
    if (!currentId && ids.length === 1) {
      return { results: [{ id: ids[0] || '', ok: false, error: 'No Gemini conversation open — open a chat, then export' }], exported: 0 }
    }

    const results = []
    const convos = []
    for (let i = 0; i < ids.length; i++) {
      const id = ids[i]
      try {
        if (normalizeChatId(id) === currentId) {
          // already loaded in this tab
          await loadFullHistory(msg => report?.(`chat ${i + 1}/${ids.length}: ${msg}`))
          const messages = extractMessages()
          if (!messages.length) throw new Error('No messages found on the page')
          _chatCache = { at: Date.now(), data: { title: getActiveTitle(), messages } }
          convos.push({ id, ..._chatCache.data })
          results.push({ id, ok: true })
          continue
        }
        // navigate to the conversation, wait for its messages to render
        report?.(`chat ${i + 1}/${ids.length}: opening`)
        history.pushState({}, '', `/app/${normalizeChatId(id)}`)
        window.dispatchEvent(new PopStateEvent('popstate'))
        await new Promise(r => setTimeout(r, 2500))
        let loaded = 0
        for (let t = 0; t < 12; t++) {
          loaded = document.querySelectorAll('user-query, model-response').length
          if (loaded > 0) break
          await new Promise(r => setTimeout(r, 1000))
        }
        if (!loaded) {
          // soft navigation failed; fall back to a hard navigation
          location.href = `/app/${normalizeChatId(id)}`
          throw new Error('navigation in progress — re-run export for this chat')
        }
        await loadFullHistory(msg => report?.(`chat ${i + 1}/${ids.length}: ${msg}`))
        const messages = extractMessages()
        if (!messages.length) throw new Error('No messages found')
        const title = getActiveTitle()
        convos.push({ id, title, messages })
        results.push({ id, ok: true })
      } catch (e) {
        results.push({ id, ok: false, error: String(e.message || e) })
      }
    }

    if (!convos.length) return { results, exported: 0 }

    const stamp = new Date().toISOString().slice(0, 10)
    if (convos.length === 1) {
      const { title, messages } = convos[0]
      const name = sanitizeFilename(title)
      if (opts.format === 'json') {
        triggerDownload(name + '.json', JSON.stringify(convos[0], null, 2), 'application/json')
      } else {
        triggerDownload(name + '.md', messagesToMarkdown(title, messages), 'text/markdown')
      }
      return { results, exported: 1 }
    }

    // batch: all conversations in one markdown with separators, or a JSON array
    if (opts.format === 'json') {
      triggerDownload(`gemini-chats-${stamp}.json`, JSON.stringify(convos, null, 2), 'application/json')
    } else {
      const md = convos.map(c => messagesToMarkdown(c.title, c.messages)).join('\n\n---\n\n')
      triggerDownload(`gemini-chats-${stamp}.md`, md, 'text/markdown')
    }
    return { results, exported: convos.length }
  }

  return {
    listChats: async (max, refresh, report) => {
      const items = await listChats(max, refresh, report)
      return items.map(c => ({ id: c.id, title: c.title, updated: c.ts, created: null }))
    },
    listAllWithProjects: null,
    exportChats,
    deleteChats: null,             // no delete API
    currentChatId: getChatIdFromUrl,
    domOnly: false,
  }
}
