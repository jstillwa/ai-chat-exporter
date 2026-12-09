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

  async function exportChats(ids, opts, report) {
    // Gemini can only export the conversation currently open in the tab.
    const currentId = getChatIdFromUrl()
    if (!currentId) {
      return { results: [{ id: ids[0] || '', ok: false, error: 'No Gemini conversation open — open a chat, then export' }], exported: 0 }
    }
    if (ids.length > 1 || (ids[0] && ids[0] !== currentId)) {
      return { results: [{ id: ids[0], ok: false, error: 'Gemini exports the currently open conversation only' }], exported: 0 }
    }

    const useCache = Date.now() - _chatCache.at < CHAT_CACHE_MS && _chatCache.data
    if (!useCache) {
      await loadFullHistory(report)
      const messages = extractMessages()
      if (!messages.length) {
        return { results: [{ id: currentId, ok: false, error: 'No messages found on the page' }], exported: 0 }
      }
      _chatCache = { at: Date.now(), data: { title: getActiveTitle(), messages } }
    }

    const { title, messages } = _chatCache.data
    const name = sanitizeFilename(title)
    if (opts.format === 'json') {
      triggerDownload(name + '.json', JSON.stringify({ title, id: currentId, messages }, null, 2), 'application/json')
    } else {
      triggerDownload(name + '.md', messagesToMarkdown(title, messages), 'text/markdown')
    }
    return { results: [{ id: currentId, ok: true }], exported: 1 }
  }

  return {
    listChats: null,               // no listing API; popup shows current chat
    listAllWithProjects: null,
    exportChats,
    deleteChats: null,             // no delete API
    currentChatId: getChatIdFromUrl,
    domOnly: true,
  }
}
