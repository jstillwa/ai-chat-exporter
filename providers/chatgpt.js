// providers/chatgpt.js -- ChatGPT provider: internal backend-api client.
// Same-origin fetches with the session accessToken; full conversation tree,
// canvas replay, attachments, code-interpreter files, soft delete, list cache.
//
// Ported from the chatgpt-exporter userscript (pionxzh) API knowledge.

'use strict'

function createChatGPTProvider() {
  // content.js -- runs on chatgpt.com. Talks to the internal JSON API
  // (same-origin, cookies sent automatically) to list and export conversations
  // with their artifacts (canvas documents/code, images, uploaded and
  // code-interpreter files).
  //
  // API knowledge ported from the chatgpt-exporter userscript (pionxzh),
  // which tracks the current backend-api surface.

  'use strict'

  // ---------------------------------------------------------------------------
  // Session / auth
  // ---------------------------------------------------------------------------

  let _session = null
  let _accountsCheck = null

  function getCookie(key) {
    return document.cookie.match(`(^|;)\\s*${key}\\s*=\\s*([^;]+)`)?.pop() || ''
  }

  async function fetchSession() {
    if (_session) return _session
    const r = await fetch('/api/auth/session', { credentials: 'include' })
    if (!r.ok) throw new Error('session HTTP ' + r.status + ' — are you logged in?')
    _session = await r.json()
    return _session
  }

  async function getAccessToken() {
    const s = await fetchSession()
    if (!s.accessToken) throw new Error('No accessToken in session — log in first')
    return s.accessToken
  }

  async function getTeamAccountId() {
    try {
      if (!_accountsCheck) {
        const token = await getAccessToken()
        const r = await fetch('/backend-api/accounts/check/v4-2023-04-27', {
          credentials: 'include',
          headers: { Authorization: `Bearer ${token}`, 'X-Authorization': `Bearer ${token}` },
        })
        if (!r.ok) return null
        _accountsCheck = await r.json()
      }
      const workspaceId = getCookie('_account')
      if (workspaceId && _accountsCheck.accounts?.[workspaceId]) {
        return _accountsCheck.accounts[workspaceId].account.account_id || null
      }
    } catch { /* personal account, no header needed */ }
    return null
  }

  class RateLimitError extends Error {
    constructor(retryAfterHeader) {
      super('Too Many Requests (429)')
      this.name = 'RateLimitError'
      const secs = retryAfterHeader != null ? Number.parseInt(retryAfterHeader, 10) : Number.NaN
      this.retryAfterMs = Number.isFinite(secs) && secs > 0 ? secs * 1000 : 30000
    }
  }

  async function fetchApi(url, options) {
    const accessToken = await getAccessToken()
    const accountId = await getTeamAccountId()
    const response = await fetch(url, {
      ...options,
      credentials: 'include',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'X-Authorization': `Bearer ${accessToken}`,
        ...(accountId ? { 'Chatgpt-Account-Id': accountId } : {}),
        ...options?.headers,
      },
    })
    if (!response.ok) {
      if (response.status === 429) throw new RateLimitError(response.headers.get('Retry-After'))
      let detail = ''
      try { const body = await response.json(); if (body?.detail) detail = `: ${body.detail}` } catch { /* no body */ }
      throw new Error(`HTTP ${response.status}${detail}`)
    }
    return response.json()
  }

  // ---------------------------------------------------------------------------
  // API endpoints
  // ---------------------------------------------------------------------------

  async function fetchConversationsPage(offset, limit = 100) {
    return fetchApi(`/backend-api/conversations?offset=${offset}&limit=${limit}&order=updated`)
  }

  async function fetchAllConversations(max = 5000, onBatch) {
    const items = []
    const limit = 100
    let offset = 0
    while (true) {
      const page = await fetchConversationsPage(offset, limit)
      if (!page.items || page.items.length === 0) break
      items.push(...page.items)
      onBatch?.(page.items, page.total)
      if (page.total == null || offset + limit >= page.total) break
      offset += limit
    }
    return items.slice(0, max)
  }

  // 5-minute conversation-list cache: opening the popup re-lists on every
  // click otherwise. Any mutation (delete) or explicit reload busts it.
  const LIST_CACHE_MS = 5 * 60 * 1000
  let _listCache = { at: 0, items: [] }

  async function getCachedConversations(max, force = false) {
    if (!force && Date.now() - _listCache.at < LIST_CACHE_MS && _listCache.items.length) {
      return _listCache.items
    }
    const items = await fetchAllConversations(max)
    _listCache = { at: Date.now(), items }
    return items
  }

  function invalidateListCache() {
    _listCache = { at: 0, items: [] }
  }

  // Projects ("gizmos") hold conversations that the main list leaves out when pinned
  async function fetchProjects() {
    const out = []
    let cursor = null
    while (true) {
      const url = `/backend-api/gizmos/snorlax/sidebar?conversations_per_gizmo=0${cursor ? `&cursor=${cursor}` : ''}`
      const page = await fetchApi(url)
      out.push(...(page.items || []))
      if (page.cursor == null) break
      cursor = page.cursor
    }
    return out.map(g => g.gizmo.gizmo)
  }

  async function fetchProjectConversationsPage(projectId, cursor = 0, limit = 50) {
    const url = `/backend-api/gizmos/${projectId}/conversations?cursor=${encodeURIComponent(cursor)}&limit=${limit}`
    const page = await fetchApi(url)
    return { items: page.items || [], cursor: page.cursor ?? null }
  }

  async function fetchHiddenProjectConversations(projects, inMainList, max = 5000, onBatch) {
    // A project is hidden from the main list when its newest chats are missing there.
    const found = []
    for (const p of projects) {
      let cursor = 0
      let firstPage = true
      while (found.length < max) {
        const { items, cursor: next } = await fetchProjectConversationsPage(p.id, cursor)
        const missing = items.filter(c => !inMainList(c.id))
        if (firstPage && items.length > 0 && missing.length === 0) break
        firstPage = false
        if (missing.length) { found.push(...missing); onBatch?.(missing) }
        if (items.length === 0 || next == null) break
        cursor = next
      }
    }
    return found
  }

  async function fetchConversation(id) {
    const convo = await fetchApi(`/backend-api/conversation/${id}`)
    return { id, ...convo }
  }

  async function deleteConversation(id) {
    // same soft-delete the ChatGPT UI's Delete button performs: the
    // conversation disappears from lists but stays recoverable in Settings
    // -> Data Controls -> Deleted chats (retention window applies)
    const r = await fetchApi(`/backend-api/conversation/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ is_visible: false }),
    })
    return r.success === true
  }

  async function fetchAttachmentBlob(fileId, messageId) {
    // returns { blob, fileName, contentType } or { missing: true, reason }
    // Free-tier files expire out of storage; the info endpoint then 404s.
    // Retry once with post_id (the owning message id) before concluding that.
    const attempts = [
      `/backend-api/files/download/${fileId}?post_id=&inline=false`,
      ...(messageId ? [`/backend-api/files/download/${fileId}?post_id=${messageId}&inline=false`] : []),
    ]
    let lastErr = null
    for (const url of attempts) {
      let info
      try {
        info = await fetchApi(url)
      } catch (e) {
        lastErr = e
        continue
      }
      if (info.status === 'error') throw new Error(info.error_message || info.error_code || 'file error')
      try {
        const r = await fetch(info.download_url, { credentials: 'include' })
        if (!r.ok) { lastErr = new Error('download HTTP ' + r.status); continue }
        return { blob: await r.blob(), fileName: info.file_name, contentType: info.mime_type }
      } catch (e) { lastErr = e }
    }
    throw lastErr || new Error('file unavailable')
  }

  async function fetchSandboxFileBlob(conversationId, messageId, link) {
    // link: sandbox:/mnt/data/<name> -> interpreter/download endpoint
    const path = decodeURIComponent(link.replace(/^sandbox:/, ''))
    const url = `/backend-api/conversation/${conversationId}/interpreter/download?message_id=${messageId}&sandbox_path=${encodeURIComponent(path)}`
    const info = await fetchApi(url)
    if (info.status === 'error') throw new Error(info.error_message || info.error_code || 'sandbox file error')
    const r = await fetch(info.download_url, { credentials: 'include' })
    if (!r.ok) throw new Error('download HTTP ' + r.status)
    return { blob: await r.blob(), fileName: info.file_name, contentType: info.mime_type }
  }

  // ---------------------------------------------------------------------------
  // Page helpers
  // ---------------------------------------------------------------------------

  function getChatIdFromUrl() {
    const m = location.pathname.match(/^\/(?:c|g\/[a-z0-9-]+\/c)\/([0-9a-f-]{36})/i)
    return m ? m[1] : null
  }

  // ---------------------------------------------------------------------------
  // Message filtering / processing (ported from exporter's processConversation)
  // ---------------------------------------------------------------------------

  const SANDBOX_LINK_RE = /^sandbox:(\/mnt\/data\/.+)$/
  const IMAGE_POINTER_RE = /^(?:sediment|file-service):\/\/(.+)$/

  function shouldSkipMessage(message) {
    if (!message || !message.content) return true
    if (message.recipient != null && message.recipient !== 'all') return true
    const ct = message.content.content_type
    if (ct === 'thoughts' || ct === 'reasoning_recap') return true
    if (message.metadata?.is_visually_hidden_from_conversation) return true
    if (message.metadata?.is_thinking_preamble_message) return true
    if (message.author.role === 'assistant' && ct === 'text' && !(message.content.parts || []).join('').trim()) return true
    if (message.author.role === 'tool') {
      if (message.author.name === 'file_search') return true
      if (message.metadata?.command === 'context_stuff') return true
      const hasExecImgs = ct === 'execution_output'
        && !!(message.metadata?.aggregate_result?.messages || []).some(m => m.message_type === 'image')
      const hasMultiImgs = ct === 'multimodal_text'
        && (message.content.parts || []).some(p => typeof p !== 'string' && p?.content_type === 'image_asset_pointer')
      if (!hasExecImgs && !hasMultiImgs) return true
    }
    return false
  }

  function getFileAttachments(message) {
    // non-image uploads (images already render as image parts)
    return (message.metadata?.attachments ?? [])
      .filter(a => a.name && !a.mime_type?.startsWith('image/'))
  }

  // Walk the branch from current_node to the root, in order, skipping hidden nodes
  function extractBranch(conversation) {
    const mapping = conversation.mapping
    const startNodeId = conversation.current_node
      || Object.values(mapping).find(n => !n.children || n.children.length === 0)?.id
    if (!startNodeId) throw new Error('Failed to find start node.')
    const result = []
    let id = startNodeId
    while (id) {
      const node = mapping[id]
      if (!node || node.parent === undefined) break
      const m = node.message
      if (
        m?.author.role !== 'system'
        && m?.content?.content_type !== 'model_editable_context'
        && m?.content?.content_type !== 'user_editable_context'
        && !shouldSkipMessage(m)
      ) result.unshift(node)
      id = node.parent
    }
    return result
  }

  // ---------------------------------------------------------------------------
  // Canvas replay (ported from exporter's utils/canvas.ts)
  // ---------------------------------------------------------------------------

  const CANVAS_CREATE = 'canmore.create_textdoc'
  const CANVAS_UPDATE = 'canmore.update_textdoc'
  const CANVAS_COMMENT = 'canmore.comment_textdoc'
  const FULL_REWRITE_PATTERNS = ['.*', '(?s).*', '^.*$', '(?s)^.*$', '[\\s\\S]*', '^[\\s\\S]*$']

  function escapeControlCharactersInStrings(text) {
    let result = ''
    let inString = false
    for (let i = 0; i < text.length; i++) {
      const char = text[i]
      if (inString && char === '\\') { result += char + (text[++i] ?? ''); continue }
      if (char === '"') inString = !inString
      if (inString && char === '\n') result += '\\n'
      else if (inString && char === '\r') result += '\\r'
      else if (inString && char === '\t') result += '\\t'
      else result += char
    }
    return result
  }

  function parseCanvasJson(text) {
    for (const candidate of [text, escapeControlCharactersInStrings(text)]) {
      try {
        const v = JSON.parse(candidate)
        if (v && typeof v === 'object' && !Array.isArray(v)) return v
      } catch { /* try next */ }
    }
    return null
  }

  function getCallText(call) {
    if (call.content.content_type === 'text') return call.content.parts.join('')
    if (call.content.content_type === 'code') return call.content.text
    return ''
  }

  function stringField(body, key) {
    const v = body?.[key]
    return typeof v === 'string' ? v : undefined
  }

  function toRegExp(pattern, global) {
    let flags = 's'
    let source = pattern
    const inline = /^\(\?([aiLmsux]+)\)/.exec(source)
    if (inline) {
      if (inline[1].includes('x') || inline[1].includes('L')) return null
      if (inline[1].includes('i')) flags += 'i'
      if (inline[1].includes('m')) flags += 'm'
      source = source.slice(inline[0].length)
    }
    const multiline = flags.includes('m')
    let converted = ''
    let inClass = false
    for (let i = 0; i < source.length; i++) {
      const char = source[i]
      if (char === '\\') {
        const next = source[i + 1]
        if (!inClass && next === 'A') converted += '(?<![\\s\\S])'
        else if (!inClass && next === 'Z') converted += '(?![\\s\\S])'
        else converted += char + (next ?? '')
        i++
      } else if (inClass) {
        if (char === ']') inClass = false
        converted += char
      } else if (char === '[') {
        inClass = true
        converted += char
        if (source[i + 1] === '^') converted += source[++i]
        if (source[i + 1] === ']') converted += source[++i]
      } else if (source.startsWith('(?P<', i)) {
        converted += '(?<'
        i += 3
      } else if (source.startsWith('(?P=', i)) {
        const close = source.indexOf(')', i)
        if (close === -1) return null
        converted += `\\k<${source.slice(i + 4, close)}>`
        i = close
      } else if (char === '$' && !multiline) {
        converted += '(?=\\n?(?![\\s\\S]))'
      } else {
        converted += char
      }
    }
    try { return new RegExp(converted, global ? `${flags}g` : flags) } catch { return null }
  }

  const TEMPLATE_ESCAPES = { n: '\n', t: '\t', r: '\r', f: '\f', v: '\v', a: '\x07', b: '\b', '\\': '\\' }

  function expandReplacement(template, match) {
    const groups = 'groups' in match ? match.groups : undefined
    let result = ''
    for (let i = 0; i < template.length; i++) {
      const char = template[i]
      if (char !== '\\') { result += char; continue }
      const next = template[++i]
      if (next === undefined) return null
      if (next === 'g') {
        const reference = /^<([^>]+)>/.exec(template.slice(i + 1))
        if (!reference) return null
        const key = reference[1]
        if (/^\d+$/.test(key)) {
          if (Number(key) >= match.length) return null
          result += match[Number(key)] ?? ''
        } else {
          if (!groups || !(key in groups)) return null
          result += groups[key] ?? ''
        }
        i += reference[0].length
      } else if (next === '0') {
        const octal = /^[0-7]{0,2}/.exec(template.slice(i + 1))[0]
        result += String.fromCharCode(Number.parseInt(`0${octal}`, 8))
        i += octal.length
      } else if (/\d/.test(next)) {
        const digits = /^\d/.test(template[i + 1] ?? '') ? next + template[i + 1] : next
        const number = Number(digits)
        if (number >= match.length) return null
        result += match[number] ?? ''
        i += digits.length - 1
      } else if (next in TEMPLATE_ESCAPES) {
        result += TEMPLATE_ESCAPES[next]
      } else if (/[A-Za-z]/.test(next)) {
        return null
      } else {
        result += char + next
      }
    }
    return result
  }

  function applyCanvasUpdate(content, update) {
    const regex = toRegExp(update.pattern, update.multiple === true)
    if (!regex) return null
    const matches = update.multiple === true
      ? [...content.matchAll(regex)]
      : [regex.exec(content)].filter(m => m !== null)
    if (matches.length === 0) return null
    let result = ''
    let end = 0
    for (const match of matches) {
      const replacement = expandReplacement(update.replacement, match)
      if (replacement === null) return null
      result += content.slice(end, match.index) + replacement
      end = match.index + match[0].length
    }
    return result + content.slice(end)
  }

  function formatCanvasBody(type, content) {
    if (!type.startsWith('code/')) return content
    const language = type.slice('code/'.length)
    const fence = '`'.repeat(Math.max(3, ...[...content.matchAll(/`+/g)].map(run => run[0].length + 1)))
    return `${fence}${language === 'react' ? 'jsx' : language}\n${content}\n${fence}`
  }

  /**
   * Replays every canmore.* tool call on the exported branch, producing the
   * canvas version each tool reply produced. Returns array of blocks
   * { nodeId, title, type, content, label } for artifact collection, and the
   * mapping with canvas "blocks" injected as pseudo assistant messages.
   */
  function replayCanvases(conversation) {
    const mapping = conversation.mapping
    const branch = []
    for (let id = conversation.current_node; id && mapping[id]; id = mapping[id].parent) branch.unshift(id)

    const documents = new Map()
    const artifacts = []
    for (const id of branch) {
      const node = mapping[id]
      const reply = node.message
      const name = reply?.author.role === 'tool' ? reply.author.name : undefined
      if (!reply || (name !== CANVAS_CREATE && name !== CANVAS_UPDATE && name !== CANVAS_COMMENT)) continue

      const call = node.parent ? mapping[node.parent]?.message : undefined
      const meta = reply.metadata?.canvas
      if (!call || call.recipient !== name || !meta || meta.is_failure || !meta.textdoc_id) continue

      const body = parseCanvasJson(getCallText(call))
      const docId = meta.textdoc_id

      let doc = documents.get(docId)
      if (name === CANVAS_CREATE) {
        doc = {
          title: meta.title || stringField(body, 'name') || 'Canvas',
          type: meta.textdoc_type || stringField(body, 'type') || 'document',
          version: meta.version,
          content: stringField(body, 'content') ?? '',
        }
        documents.set(docId, doc)
        artifacts.push({ nodeId: id, docId, ...doc, label: 'created' })
        continue
      }

      // update or comment on existing doc
      if (!doc) {
        doc = { title: meta.title || 'Canvas', type: meta.textdoc_type || 'document' }
        documents.set(docId, doc)
      }
      const known = doc.content !== undefined
        && (meta.from_version == null || doc.version == null || meta.from_version === doc.version)
      doc.version = meta.version

      if (name === CANVAS_COMMENT) continue

      const updates = Array.isArray(body?.updates) ? body.updates.filter(u => typeof u.pattern === 'string' && typeof u.replacement === 'string') : []
      if (updates.length === 0) continue

      let content = known ? doc.content : undefined
      let replayable = content !== undefined
      for (const update of updates) {
        if (content === undefined) {
          content = FULL_REWRITE_PATTERNS.includes(update.pattern)
            ? expandReplacement(update.replacement, ['']) ?? undefined
            : undefined
        } else {
          content = applyCanvasUpdate(content, update) ?? undefined
        }
        if (content === undefined) replayable = false
      }
      if (content !== undefined) doc.content = content
      artifacts.push({ nodeId: id, docId, title: doc.title, type: doc.type, content, label: replayable && content !== undefined ? 'updated' : 'unavailable' })
    }
    return artifacts
  }

  // ---------------------------------------------------------------------------
  // Citations transform (ported from exporter's utils/citations.ts)
  // ---------------------------------------------------------------------------

  const CitationMarkerRegex = /\uE200cite(?:\uE202[^\uE200\uE201]*)+\uE201/gu
  const UrlMarkerRegex = /\uE200url\uE202([^\uE200\uE201\uE202]*)\uE202([^\uE200\uE201\uE202]+)\uE201/gu
  const EntityMarkerRegex = /\uE200entity\uE202([^\uE200\uE201]*)\uE201/gu
  const ImageGroupMarkerRegex = /\uE200image_group\uE202([^\uE200\uE201]*)\uE201/gu
  const WritingDirectiveRegex = /^:::writing\{([^}\n]*)\}[ \t]*\n([\s\S]*?)\n:::[ \t]*$/gm

  function escapeMdText(t) {
    return t
      .replace(/[\\`*[<~]|(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, '\\$&')
      .replace(/&(?=#?\w+;)/g, '\\&')
      .replace(/(^|\s)(#+)$/, '$1\\$2')
  }

  function escapeMdUrl(u) {
    return u.replaceAll('<', '%3C').replaceAll('>', '%3E').replaceAll('\n', '')
  }

  function escapeCiteLabel(t) {
    return t.replaceAll('\\', '\\\\').replaceAll('[', '\\[').replaceAll(']', '\\]').replaceAll('\n', ' ')
  }

  function normalizeCitationText(input) {
    return input
      .replaceAll(/[\u00A0\u202F\u2007\u2060]/gu, ' ')
      .replaceAll(/[\u2010-\u2015\u2212]/gu, '-')
      .replaceAll(/[\uE203\uE204]/gu, '')
  }

  function getSourceLabel(source) {
    return source.attribution?.trim() || source.title?.trim() || source.url?.trim() || 'Source'
  }

  function formatCitationSource(source) {
    const label = getSourceLabel(source)
    const url = source.url?.trim()
    if (!url) return escapeCiteLabel(label)
    return `[${escapeCiteLabel(label)}](<${escapeMdUrl(url)}>)`
  }

  function dedupeSources(sources) {
    const seen = new Set()
    const result = []
    for (const s of sources) {
      const key = s.url?.trim() || getSourceLabel(s)
      if (!key || seen.has(key)) continue
      seen.add(key)
      result.push(s)
    }
    return result
  }

  function getInlineSources(ref) {
    const sources = []
    for (const item of ref.items ?? []) {
      sources.push(item)
      sources.push(...(item.supporting_websites ?? []))
    }
    sources.push(...(ref.fallback_items ?? []))
    if (sources.length === 0 && ref.type === 'file' && ref.name) sources.push({ title: ref.name })
    if (sources.length === 0 && (ref.url || ref.title || ref.attribution)) sources.push(ref)
    const safeUrls = ref.safe_urls?.filter(Boolean) ?? []
    if (sources.length === 0 && safeUrls.length) sources.push(...safeUrls.map(url => ({ title: url, url })))
    return dedupeSources(sources)
  }

  function formatAlt(alt) {
    return alt?.replaceAll(/\[([^\]]*)\]\(\)/g, '$1') ?? ''
  }

  function formatImageResults(ref) {
    return (ref.images ?? [])
      .map(entry => {
        const image = entry.image_result ?? entry
        const src = image.content_url?.trim()
        if (!src) return ''
        const md = `![${escapeCiteLabel(image.title?.trim() || 'Image')}](<${escapeMdUrl(src)}>)`
        const page = image.url?.trim()
        return page ? `[${md}](<${escapeMdUrl(page)}>)` : md
      })
      .filter(Boolean)
      .join('\n\n')
  }

  function formatChart(chart) {
    const { meta, xKey, series = [], data = [], formattedData } = chart ?? {}
    if (!xKey || series.length === 0 || data.length === 0) return ''
    const cell = v => String(v ?? '').replaceAll('|', '\\|').replaceAll('\n', ' ')
    const row = cells => `| ${cells.map(cell).join(' | ')} |`
    const rows = data.map((point, index) => row([
      point[xKey],
      ...series.map(({ dataKey, valueSuffix = '' }) => formattedData?.[index]?.[dataKey]
        ?? (point[dataKey] == null ? '' : `${point[dataKey]}${valueSuffix}`)),
    ]))
    const table = [
      row([xKey, ...series.map(({ dataKey, label }) => label || dataKey)]),
      row([xKey, ...series].map(() => '---')),
      ...rows,
    ].join('\n')
    const description = meta?.description?.trim()
    return description ? `${description}\n\n${table}` : table
  }

  function formatWritingBlock(data) {
    const content = typeof data.content === 'string' ? data.content.trim() : ''
    const subject = typeof data.subject === 'string' ? data.subject.trim() : ''
    if (!subject) return content
    const heading = `**${escapeCiteLabel(subject)}**`
    return content ? `${heading}\n\n${content}` : heading
  }

  function getInteractiveImages(data, metadata) {
    let queries
    try { queries = JSON.parse(data)?.query } catch { return [] }
    if (!Array.isArray(queries)) return []
    const components = Object.values(metadata?.model_dil_v2?.appData?.opGenui?.componentResults ?? {})
    return components.flatMap(c => c?.state?.images ?? []).filter(img => queries.includes(img.image_search_query))
  }

  function formatInlineReference(ref) {
    if (ref.type === 'client_defined_widget' && ref.data?.widget_type === 'charts_widget_v2') {
      return formatChart(ref.data.content)
    }
    if (ref.type === 'client_defined_widget' && ref.data?.widget_type === 'writing_block') {
      return formatWritingBlock(ref.data)
    }
    if (ref.type === 'image_group' || ref.type === 'image_v2') {
      const images = formatImageResults(ref)
      if (images) return images
      return formatAlt(ref.alt)
    }
    const sources = getInlineSources(ref)
    if (sources.length > 0) return `(${sources.map(formatCitationSource).join(', ')})`
    return formatAlt(ref.alt)
  }

  function getSourcesFootnoteSources(contentRefs) {
    const sources = contentRefs
      .filter(ref => ref.type === 'sources_footnote')
      .flatMap(ref => {
        if (ref.sources?.length) return ref.sources
        if (ref.items?.length) return ref.items
        if (ref.fallback_items?.length) return ref.fallback_items
        if (ref.safe_urls?.length) return ref.safe_urls.map(url => ({ title: url, url }))
        return []
      })
    return dedupeSources(sources)
  }

  function appendSourcesSection(input, sources, label = 'Sources') {
    const trimmed = input.trimEnd()
    const list = [`**${escapeMdText(label)}:**`, '', ...sources.map(s => `- ${formatCitationSource(s)}`)].join('\n')
    return trimmed ? `${trimmed}\n\n${list}` : list
  }

  function transformContentReferences(input, metadata, includeSourceList = true) {
    const contentRefs = metadata?.content_references ?? []
    let output = normalizeCitationText(input)

    const sortedRefs = [...contentRefs]
      .filter(ref => ref.type !== 'sources_footnote')
      .sort((a, b) => (b.matched_text?.length || 0) - (a.matched_text?.length || 0))

    const fileReplacements = new Set()
    for (const ref of sortedRefs) {
      if (!ref.matched_text) continue
      if (ref.type === 'client_defined_widget' && ref.data?.widget_type === 'code_block') continue
      if (ref.type === 'url') continue
      const matchedText = normalizeCitationText(ref.matched_text)
      if (!matchedText) continue
      const replacement = formatInlineReference(ref)
      output = output.replaceAll(matchedText, () => replacement)
      if (ref.type === 'file' && replacement) fileReplacements.add(replacement)
    }

    output = output.replaceAll(WritingDirectiveRegex, (_, attributes, content) => {
      const subject = /(?:^|\s)subject="([^"]*)"/.exec(attributes)?.[1]
      return formatWritingBlock({ content, subject })
    })

    for (const replacement of fileReplacements) {
      const escaped = replacement.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&')
      output = output.replaceAll(new RegExp(`${escaped}(?:\\s*${escaped})+`, 'g'), () => replacement)
    }

    output = output.replaceAll(UrlMarkerRegex, (_, label, url) => formatCitationSource({ title: label, url }))
    output = output.replaceAll(EntityMarkerRegex, (marker, data) => {
      let name = null
      try {
        const parsed = JSON.parse(data)
        if (Array.isArray(parsed) && typeof parsed[1] === 'string') name = parsed[1]
      } catch { /* keep marker */ }
      return name === null ? marker : escapeCiteLabel(name)
    })
    output = output.replaceAll(ImageGroupMarkerRegex, (_, data) => {
      const images = getInteractiveImages(data, metadata)
      if (!images.length) return ''
      return formatImageResults({ images })
    })
    output = output.replace(CitationMarkerRegex, '')

    if (includeSourceList) {
      const sources = getSourcesFootnoteSources(contentRefs)
      if (sources.length > 0) output = appendSourcesSection(output, sources)
    }

    return output.replace(/[\uE200-\uE20F]/g, '')
  }

  function transformFootNotes(input, metadata) {
    const footNoteMarkRegex = /【(\d+)†\((.+?)\)】/g
    const citationList = []
    const output = input.replace(footNoteMarkRegex, (match, citeIndex) => {
      const citation = metadata?.citations?.find(c => c.metadata?.extra?.cited_message_idx === +citeIndex)
      if (citation) {
        citationList.push(citation)
        return `[^${citeIndex}]`
      }
      return match
    })
    const citationText = citationList.map(c => {
      const idx = c.metadata?.extra?.cited_message_idx ?? 1
      const title = c.metadata?.title ?? 'No title'
      return `[^${idx}]: ${title}`
    }).join('\n')
    return citationText ? `${output}\n\n${citationText}` : output
  }

  // ---------------------------------------------------------------------------
  // Image/file asset collection (collect from all message kinds)
  // ---------------------------------------------------------------------------

  const MarkdownImageRegex = /!\[[^\]\n]*\]\((sandbox:\/mnt\/data\/(?:[^()\s]|\([^()\s]*\))+|data:image\/[\w.+-]+;base64,[\w+/=]+)(?:\s+"[^"\n]*")?\)/g
  const SandboxFileLinkRegex = /(?<!!)\[[^\]\n]*\]\((sandbox:\/mnt\/data\/(?:[^()\s]|\([^()\s]*\))+)(?:\s+"[^"\n]*")?\)/g

  function collectImageSources(conversation) {
    const sources = new Map() // key -> {src, messageId?, nodeIds: []}
    const add = (src, messageId) => {
      const key = messageId ? `${messageId}\n${src}` : src
      if (!sources.has(key)) sources.set(key, { src, messageId })
    }
    for (const node of Object.values(conversation.mapping)) {
      const m = node.message
      if (!m?.content) continue
      const ct = m.content.content_type
      if (ct === 'multimodal_text') {
        for (const part of m.content.parts || []) {
          if (typeof part === 'object' && part?.content_type === 'image_asset_pointer' && typeof part.asset_pointer === 'string') {
            add(part.asset_pointer, undefined)
          }
        }
      }
      if (ct === 'execution_output') {
        for (const msg of m.metadata?.aggregate_result?.messages || []) {
          if (msg.message_type === 'image' && msg.image_url) add(msg.image_url, undefined)
        }
      }
      if (m.author.role === 'assistant' && (ct === 'text' || ct === 'multimodal_text')) {
        for (const part of m.content.parts || []) {
          if (typeof part !== 'string') continue
          for (const [, url] of part.matchAll(MarkdownImageRegex)) {
            if (SANDBOX_LINK_RE.test(url)) add(url, m.id)
          }
        }
      }
    }
    return [...sources.values()]
  }

  function collectFileSources(conversation) {
    const sources = []
    for (const node of Object.values(conversation.mapping)) {
      const m = node.message
      if (!m?.content) continue
      for (const attachment of getFileAttachments(m)) {
        sources.push({ kind: 'attachment', id: attachment.id, name: attachment.name, nodeId: node.id })
      }
      if (m.author.role === 'assistant' && (m.content.content_type === 'text' || m.content.content_type === 'multimodal_text')) {
        for (const part of m.content.parts || []) {
          if (typeof part !== 'string') continue
          for (const [, link] of part.matchAll(SandboxFileLinkRegex)) {
            sources.push({ kind: 'sandbox', link, messageId: m.id, name: decodeURIComponent(link.split('/').pop() || 'file') })
          }
        }
      }
    }
    // dedupe sandbox links (same reply+path = same file)
    const seen = new Set()
    return sources.filter(s => {
      const key = s.kind === 'sandbox' ? `${s.messageId}\n${s.link}` : s.id
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
  }

  function collectCanvasFinalDocs(artifacts) {
    // last version of each canvas doc
    const final = new Map()
    for (const a of artifacts) {
      if (a.content !== undefined) final.set(a.docId, a)
    }
    return [...final.values()]
  }

  // ---------------------------------------------------------------------------
  // Markdown rendering
  // ---------------------------------------------------------------------------

  function renderImageRef(src, images) {
    // images: Map<src, path> of downloaded images; failed ones render as a marker
    if (images && images.has(src)) return `![image](${toRelUrl(images.get(src))})`
    return '[image no longer available]'
  }

  function toRelUrl(path) {
    return path.split('/').map(s => encodeURIComponent(s).replace(/[()]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)).join('/')
  }

  function messageToMarkdown(message, images) {
    const role = message.author.role === 'user' ? 'You' : 'ChatGPT'
    const out = []
    out.push(`#### ${role}:`)
    out.push('')
    const content = message.content
    const meta = message.metadata
    const renderImage = src => renderImageRef(src, images)

    let text = ''
    switch (content.content_type) {
      case 'text':
        text = content.parts?.join('\n') || ''
        break
      case 'code':
        text = 'Code:\n```\n' + content.text + '\n```'
        break
      case 'execution_output':
        if (meta?.aggregate_result?.messages) {
          text = meta.aggregate_result.messages.filter(m => m.message_type === 'image').map(m => renderImage(m.image_url)).join('\n')
        } else {
          text = 'Result:\n```\n' + content.text + '\n```'
        }
        break
      case 'tether_quote':
        text = '> ' + (content.title || content.text || '')
        break
      case 'tether_browsing_display': {
        const ml = meta?._cite_metadata?.metadata_list
        text = Array.isArray(ml) && ml.length ? ml.map(({ title, url }) => `> [${title}](${url})`).join('\n') : ''
        break
      }
      case 'multimodal_text':
        text = (content.parts || []).map(part => {
          if (typeof part === 'string') return part
          if (part.content_type === 'image_asset_pointer') return renderImage(part.asset_pointer)
          if (part.content_type === 'audio_transcription') return `[audio] ${part.text}`
          return ''
        }).join('\n')
        break
      default:
        text = `[Unsupported Content: ${content.content_type}]`
    }

    if (message.author.role === 'assistant') {
      text = transformContentReferences(text, meta)
      text = transformFootNotes(text, meta)
    }
    // strip interactive widget markup, keep ChatGPT's own Markdown version
    const fallback = meta?.model_dil_v2?.fallbackMarkdown
    if (typeof fallback === 'string' && fallback.trim() && content.content_type === 'text') {
      const leading = text.slice(0, text.length - text.trimStart().length)
      const trailing = text.slice(text.trimEnd().length)
      text = leading + fallback.replaceAll(/<escape>([\s\S]*?)<\/escape>/g, '$1') + trailing
    }
    out.push(text || '_(no text content)_')
    out.push('')
    return out.join('\n')
  }

  function thinkingToMarkdown(thinking) {
    if (!thinking || !thinking.thoughts.length) return ''
    const body = thinking.thoughts.map(t => t.content || t.summary).filter(Boolean).join('\n\n')
    if (!body) return ''
    const label = thinking.durationSeconds != null ? `Thought for ${thinking.durationSeconds} seconds` : 'Thinking'
    return `<details>\n<summary>${label}</summary>\n\n${body}\n\n</details>\n\n`
  }

  function formatThinkingForNode(mapping, node, exported) {
    // Gather reasoning_recap/thoughts nodes between this assistant node and the previous user node
    const exportedIds = new Set(exported.map(n => n.id))
    const thoughts = []
    let duration
    // walk up from node through parents that are thinking nodes
    let cur = node.parent && mapping[node.parent]
    while (cur && cur.message && !exportedIds.has(cur.id)) {
      const m = cur.message
      if (m.content?.content_type === 'reasoning_recap') {
        duration = m.metadata?.finished_duration_sec ?? (Number((/(\d+)/.exec(m.content.content || '') || [])[0]) || undefined)
      } else if (m.content?.content_type === 'thoughts') {
        for (const t of m.content.thoughts || []) {
          if (t.content || t.summary) thoughts.unshift({ summary: t.summary, content: t.content })
        }
      } else if (m.author.role === 'user') {
        break
      }
      cur = cur.parent && mapping[cur.parent]
    }
    if (!thoughts.length) return ''
    return { thoughts, durationSeconds: duration }
  }

  function conversationToMarkdown(conversation, exportedNodes, canvasArtifactsByNode, images, attachmentsInfo) {
    const lines = []
    lines.push(`# ${conversation.title || 'ChatGPT Conversation'}`)
    lines.push('')
    lines.push(`- chatId: \`${conversation.id}\``)
    if (conversation.create_time) lines.push(`- created: ${new Date(conversation.create_time * 1000).toISOString()}`)
    if (conversation.update_time) lines.push(`- updated: ${new Date(conversation.update_time * 1000).toISOString()}`)
    lines.push('')
    lines.push('---')
    lines.push('')

    for (const node of exportedNodes) {
      const m = node.message
      const who = m.author.role === 'user' ? 'You' : 'ChatGPT'
      lines.push(`#### ${who}:`)
      lines.push('')

      const thinking = m.author.role === 'assistant' ? formatThinkingForNode(conversation.mapping, node, exportedNodes) : ''
      if (thinking) lines.push(thinkingToMarkdown(thinking))

      lines.push(messageToMarkdown(m, images) || '_(no text content)_')
      lines.push('')

      // canvas versions produced at this point
      const blocks = canvasArtifactsByNode.get(node.id) || []
      for (const b of blocks) {
        if (b.content === undefined) {
          lines.push(`**Canvas ${b.label} (${b.title}) — content unavailable** (document was edited by hand)`)
        } else {
          lines.push(`**Canvas ${b.label} (${b.title}):**`)
          lines.push('')
          lines.push(formatCanvasBody(b.type, b.content))
        }
        lines.push('')
      }

      const atts = (attachmentsInfo.get(node.id) || []).map(a =>
        a.exportPath ? `- 📎 [${a.name}](${toRelUrl(a.exportPath)})` : `- 📎 ${a.name}`)
      if (atts.length) { lines.push(atts.join('\n')); lines.push('') }
    }
    return lines.join('\n')
  }

  // ---------------------------------------------------------------------------
  // Model name
  // ---------------------------------------------------------------------------

  function getModelName(slug) {
    if (!slug) return 'ChatGPT'
    const aliases = [
      ['auto', 'Auto'], ['gpt-5-nano', 'GPT-5 nano'], ['gpt-5-mini', 'GPT-5 mini'],
      ['gpt-4.5', 'GPT-4.5'], ['gpt-3.5', 'GPT-3.5'],
    ]
    for (const [p, n] of aliases) if (slug.startsWith(p)) return n
    const gpt = /^gpt-(\d+)(o)?(?:-(\d)(?=-|$))?/.exec(slug)
    if (gpt) {
      const [, major, omni = '', minor] = gpt
      return `GPT-${major}${minor ? `.${minor}` : ''}${omni}`
    }
    const reasoning = /^o\d+/.exec(slug)
    if (reasoning) return reasoning[0]
    return slug
  }

  // ---------------------------------------------------------------------------
  // Downloads (in-page blob download)
  // ---------------------------------------------------------------------------

  function sanitizeFilename(s) {
    return (s || 'chat').replace(/[\u0000-\u001f<>:"/\\|?*~]/g, '')
      .replace(/\s+/g, ' ').trim().slice(0, 150) || 'chat'
  }

  function triggerDownload(filename, content, mime) {
    const blob = content instanceof Blob ? content : new Blob([content], { type: mime })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    document.body.appendChild(a)
    a.click()
    a.remove()
    setTimeout(() => URL.revokeObjectURL(url), 4000)
  }

  // ---------------------------------------------------------------------------
  // Export engine
  // ---------------------------------------------------------------------------

  const EXPORT = {
    async: null, // set per run
  }

  async function exportConversation(id, opts, report) {
    const raw = await fetchConversation(id)
    const conversation = { id, ...raw }

    const exportedNodes = extractBranch(conversation)
    const canvasArtifacts = replayCanvases(conversation)
    const canvasByNode = new Map()
    for (const a of canvasArtifacts) {
      // attribute canvas block to the next exported assistant node after the tool reply
      const next = exportedNodes.find(n => n.id === a.nodeId)
        || exportedNodes.find(n => n.message?.create_time != null && n.message.create_time >= (conversation.mapping[a.nodeId]?.message?.create_time ?? 0))
      if (next) {
        if (!canvasByNode.has(next.id)) canvasByNode.set(next.id, [])
        canvasByNode.get(next.id).push(a)
      }
    }

    // images
    const images = new Map()   // src -> path in export
    const imageBlobs = new Map() // path -> {blob, name}
    const skippedImages = []
    if (opts.includeImages) {
      // collect with the owning message id so expired files can retry with post_id
      const sources = collectImageSources(conversation)
      // map pointer -> messageId from raw mapping (multimodal parts carry their message id)
      const pointerToMessage = new Map()
      for (const node of Object.values(conversation.mapping)) {
        const m = node.message
        if (!m?.content) continue
        for (const part of m.content.parts || []) {
          if (typeof part === 'object' && part?.content_type === 'image_asset_pointer') {
            pointerToMessage.set(part.asset_pointer, m.id)
          }
        }
      }
      let n = 0
      for (const { src, messageId } of sources) {
        n++
        report?.(`image ${n}/${sources.length}`)
        try {
          let blobInfo
          const pointer = IMAGE_POINTER_RE.exec(src)?.[1]
          if (pointer) blobInfo = await fetchAttachmentBlob(pointer, messageId || pointerToMessage.get(src))
          else if (SANDBOX_LINK_RE.test(src) && messageId) blobInfo = await fetchSandboxFileBlob(id, messageId, src)
          else continue
          const ext = extForMime(blobInfo.contentType) || guessExt(blobInfo.blob)
          const folder = `images/${String(n).padStart(3, '0')}_${sanitizeFilename(blobInfo.fileName || 'image')}`
          const path = folder + '.' + ext
          images.set(src, path)
          imageBlobs.set(path, blobInfo.blob)
        } catch (e) {
          skippedImages.push({ src, reason: String(e.message || e) })
        }
      }
    }

    // files (uploads + sandbox files)
    const fileBlobs = new Map() // path -> blob
    const attachmentsInfo = new Map() // nodeId -> [{name, exportPath}]
    const skippedFiles = []
    if (opts.includeFiles) {
      const sources = collectFileSources(conversation)
      let n = 0
      for (const source of sources) {
        n++
        report?.(`file ${n}/${sources.length}`)
        try {
          const blobInfo = source.kind === 'attachment'
            ? await fetchAttachmentBlob(source.id)
            : await fetchSandboxFileBlob(id, source.messageId, source.link)
          const name = sanitizeFilename(blobInfo.fileName || decodeURIComponent(source.name)) || 'file'
          const folder = sanitizeFilename(source.kind === 'attachment' ? source.id : source.messageId)
          const path = `files/${folder}/${name}`
          fileBlobs.set(path, blobInfo.blob)
          if (source.kind === 'attachment' && source.nodeId) {
            if (!attachmentsInfo.has(source.nodeId)) attachmentsInfo.set(source.nodeId, [])
            attachmentsInfo.get(source.nodeId).push({ name, exportPath: path })
          }
        } catch (e) {
          skippedFiles.push({ name: source.name, reason: String(e.message || e) })
        }
      }
    }

    const canvasDocs = collectCanvasFinalDocs(canvasArtifacts)

    const markdown = conversationToMarkdown(conversation, exportedNodes, canvasByNode, images, attachmentsInfo)
    const base = sanitizeFilename(conversation.title || 'chat')

    if (opts.format === 'json') {
      // full raw conversation JSON, untouched
      return { name: base + '.json', blob: new Blob([JSON.stringify(conversation, null, 2)], { type: 'application/json' }), canvasDocs, imageBlobs, fileBlobs, skippedFiles, skippedImages, conversation }
    }
    return { name: base + '.md', blob: new Blob([markdown], { type: 'text/markdown' }), canvasDocs, imageBlobs, fileBlobs, skippedFiles, skippedImages, conversation, markdown }
  }

  // minimal ZIP builder (store or deflate via CompressionStream)
  async function buildZip(files) {
    // files: Map<name, Blob|Uint8Array> — must not exceed ~4 GB; fine for chats
    const encoder = new TextEncoder()
    const chunks = []
    const central = []
    let offset = 0

    const crcTable = []
    for (let n = 0; n < 256; n++) {
      let c = n
      for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1
      crcTable[n] = c >>> 0
    }
    function crc32(bytes) {
      let c = 0xFFFFFFFF
      for (let i = 0; i < bytes.length; i++) c = crcTable[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8)
      return (c ^ 0xFFFFFFFF) >>> 0
    }

    for (const [name, data] of files) {
      const raw = typeof data?.arrayBuffer === 'function' ? new Uint8Array(await data.arrayBuffer()) : data
      // deflate when available, else store
      let compressed = null
      try {
        if (typeof CompressionStream !== 'undefined') {
          const buf = await new Response(new Blob([raw]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer()
          compressed = new Uint8Array(buf)
        }
      } catch { /* store */ }
      const useDeflate = compressed && compressed.length < raw.length
      const payload = useDeflate ? compressed : raw
      const crc = crc32(raw)
      const nameBytes = encoder.encode(name)

      const local = new Uint8Array(30 + nameBytes.length)
      const dv = new DataView(local.buffer)
      dv.setUint32(0, 0x04034b50, true)
      dv.setUint16(4, 20, true)                    // version needed
      dv.setUint16(6, 0x0800, true)                // flags: UTF-8 names
      dv.setUint16(8, useDeflate ? 8 : 0, true)    // method
      dv.setUint16(10, 0, true)                    // time
      dv.setUint16(12, 0x21, true)                 // date (1996-01-01)
      dv.setUint32(14, crc, true)
      dv.setUint32(18, payload.length, true)
      dv.setUint32(22, raw.length, true)
      dv.setUint16(26, nameBytes.length, true)
      dv.setUint16(28, 0, true)
      local.set(nameBytes, 30)
      chunks.push(local, payload)

      central.push({ nameBytes, crc, compressedSize: payload.length, size: raw.length, offset, method: useDeflate ? 8 : 0 })
      offset += local.length + payload.length
    }

    const centralOffset = offset
    for (const e of central) {
      const h = new Uint8Array(46 + e.nameBytes.length)
      const dv = new DataView(h.buffer)
      dv.setUint32(0, 0x02014b50, true)
      dv.setUint16(4, 20, true)
      dv.setUint16(6, 20, true)
      dv.setUint16(8, 0x0800, true)
      dv.setUint16(10, e.method, true)
      dv.setUint16(12, 0, true)
      dv.setUint16(14, 0x21, true)
      dv.setUint32(16, e.crc, true)
      dv.setUint32(20, e.compressedSize, true)
      dv.setUint32(24, e.size, true)
      dv.setUint16(28, e.nameBytes.length, true)
      dv.setUint32(42, e.offset, true)
      h.set(e.nameBytes, 46)
      chunks.push(h)
      offset += h.length
    }

    const end = new Uint8Array(22)
    const dv = new DataView(end.buffer)
    dv.setUint32(0, 0x06054b50, true)
    dv.setUint16(8, central.length, true)
    dv.setUint16(10, central.length, true)
    dv.setUint32(12, offset - centralOffset, true)
    dv.setUint32(16, centralOffset, true)
    chunks.push(end)

    return new Blob(chunks, { type: 'application/zip' })
  }

  function extForMime(mime) {
    const map = {
      'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp',
      'application/pdf': 'pdf', 'text/plain': 'txt', 'text/markdown': 'md',
      'application/zip': 'zip', 'application/json': 'json',
    }
    return map[(mime || '').split(';')[0].trim()] || null
  }

  async function guessExt(blob) {
    const b = new Uint8Array(await blob.slice(0, 12).arrayBuffer())
    const sig = [[0x89, 0x50, 0x4E, 0x47, 'png'], [0xFF, 0xD8, 0xFF, 'jpg'], [0x47, 0x49, 0x46, 'gif'], [0x52, 0x49, 0x46, 0x46, null, null, null, null, 0x57, 0x45, 0x42, 0x50, 'webp'], [0x25, 0x50, 0x44, 0x46, 'pdf']]
    for (const s of sig) {
      const ext = s[s.length - 1]
      if (s.slice(0, -1).every((byte, i) => byte === null || b[i] === byte)) return ext
    }
    return 'bin'
  }

  async function exportChats(ids, opts, report) {
    const results = []
    for (let i = 0; i < ids.length; i++) {
      try {
        report?.(`conversation ${i + 1}/${ids.length}`)
        const out = await exportConversation(ids[i], opts, sub => report?.(`conversation ${i + 1}/${ids.length}: ${sub}`))
        results.push({ id: ids[i], ok: true, ...out })
      } catch (e) {
        results.push({ id: ids[i], ok: false, error: String(e.message || e) })
      }
    }

    // Download
    if (results.length === 0) return { results, exported: 0 }

    const stamp = new Date().toISOString().slice(0, 10)
    const anyArtifacts = results.some(r => r.ok && (r.imageBlobs.size || r.fileBlobs.size || (r.canvasDocs && r.canvasDocs.length)))

    if (results.length === 1 && results[0].ok && !anyArtifacts) {
      triggerDownload(results[0].name, results[0].blob)
      return { results, exported: 1, skippedFiles: results[0].skippedFiles, skippedImages: results[0].skippedImages }
    }

    if (results.length === 1 && results[0].ok && anyArtifacts) {
      const r = results[0]
      const zipFiles = new Map()
      zipFiles.set(r.name.replace(/\.(md|json)$/, '.md' === r.name.slice(-3) ? '.md' : '.json'), r.blob)
      // canvas docs as files
      r.canvasDocs.forEach((doc, i) => {
        const ext = doc.type.startsWith('code/') ? (doc.type.split('/')[1] === 'react' ? 'jsx' : doc.type.split('/')[1]) : 'md'
        const name = `canvas/${String(i + 1).padStart(2, '0')}_${sanitizeFilename(doc.title)}.${ext}`
        zipFiles.set(name, new Blob([doc.content], { type: 'text/plain' }))
      })
      r.imageBlobs.forEach((blob, path) => zipFiles.set(path, blob))
      r.fileBlobs.forEach((blob, path) => zipFiles.set(path, blob))
      const zip = await buildZip(zipFiles)
      triggerDownload(`${sanitizeFilename(r.conversation.title || 'chat')}.zip`, zip)
      return { results, exported: 1, skippedFiles: r.skippedFiles, skippedImages: r.skippedImages }
    }

    // batch: zip of per-conversation folders
    const zipFiles = new Map()
    const summary = []
    let n = 0
    for (const r of results) {
      n++
      if (!r.ok) { summary.push(`FAILED: ${r.id}: ${r.error}`); continue }
      const folder = sanitizeFilename(`${String(n).padStart(3, '0')}_${r.conversation.title || r.id}`)
      zipFiles.set(`${folder}/${r.name}`, r.blob)
      r.canvasDocs.forEach((doc, i) => {
        const ext = doc.type.startsWith('code/') ? (doc.type.split('/')[1] === 'react' ? 'jsx' : doc.type.split('/')[1]) : 'md'
        zipFiles.set(`${folder}/canvas/${String(i + 1).padStart(2, '0')}_${sanitizeFilename(doc.title)}.${ext}`, new Blob([doc.content], { type: 'text/plain' }))
      })
      r.imageBlobs.forEach((blob, path) => zipFiles.set(`${folder}/${path}`, blob))
      r.fileBlobs.forEach((blob, path) => zipFiles.set(`${folder}/${path}`, blob))
      summary.push(`${folder}/${r.name}`)
    }
    zipFiles.set('_summary.txt', new Blob([summary.join('\n')], { type: 'text/plain' }))
    const zip = await buildZip(zipFiles)
    triggerDownload(`chatgpt-export-${stamp}.zip`, zip)
    return { results, exported: results.filter(r => r.ok).length, skippedFiles: results.flatMap(r => r.skippedFiles || []), skippedImages: results.flatMap(r => r.skippedImages || []) }
  }



  return {
    listChats: (max, refresh) => getCachedConversations(max, refresh),
    listAllWithProjects: async (max, refresh) => {
      const main = await getCachedConversations(max, refresh)
      const inMain = new Set(main.map(c => c.id))
      const projects = await fetchProjects()
      const hidden = await fetchHiddenProjectConversations(projects, id => inMain.has(id), max)
      return { items: [...main, ...hidden], projects }
    },
    exportChats: (ids, opts, report) => exportChats(ids, opts, report),
    deleteChats: async (ids, report) => {
      // Mutations are rate-limited harder than reads: a fast second PATCH
      // can 429 or trip bot detection (403 Unusual activity), so retry.
      const results = []
      for (let i = 0; i < ids.length; i++) {
        const id = ids[i]
        let result
        for (let attempt = 0; ; attempt++) {
          try {
            const ok = await deleteConversation(id)
            result = { id, ok, error: ok ? null : 'API returned success=false' }
            break
          } catch (e) {
            const isRate = e instanceof RateLimitError
            if (attempt < (isRate ? 3 : 1)) {
              const wait = isRate ? Math.min(e.retryAfterMs, 30000) : 3000
              report?.(`delete: retrying in ${Math.round(wait / 1000)}s (attempt ${attempt + 2})`)
              await new Promise(r => setTimeout(r, wait))
              continue
            }
            result = { id, ok: false, error: String(e.message || e) }
            break
          }
        }
        results.push(result)
        if (result.ok) invalidateListCache()
        if (i < ids.length - 1) await new Promise(r => setTimeout(r, 500))
      }
      return { results, deleted: results.filter(r => r.ok).length }
    },
    currentChatId: () => getChatIdFromUrl(),
  }
}
