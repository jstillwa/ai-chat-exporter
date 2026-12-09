// content.js -- dispatcher: picks the provider for the current site and
// routes popup messages to it. One extension, three sites.

'use strict'

let PROVIDER = null
let PROVIDER_KEY = null

function detectProvider() {
  const host = location.hostname
  if (host.includes('chatgpt.com')) return 'chatgpt'
  if (host.includes('claude.ai')) return 'claude'
  if (host.includes('gemini.google.com')) return 'gemini'
  return null
}

function getProvider() {
  const key = detectProvider()
  if (!key) return null
  if (PROVIDER && PROVIDER_KEY === key) return PROVIDER
  if (key === 'chatgpt') PROVIDER = createChatGPTProvider()
  else if (key === 'claude') PROVIDER = createClaudeProvider()
  else if (key === 'gemini') PROVIDER = createGeminiProvider()
  PROVIDER_KEY = key
  return PROVIDER
}

// guard against the popup's re-inject fallback registering us twice
if (!window.__aiExporterReady) {
  window.__aiExporterReady = true
  chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
    ;(async () => {
      const provider = getProvider()
      if (!provider) {
        sendResponse({ error: 'unsupported site', site: location.hostname })
        return
      }
      try {
        if (request.action === 'ping') {
          sendResponse({
            ok: true,
            provider: PROVIDER_KEY,
            chatId: provider.currentChatId?.() || null,
            title: document.title,
          })
        } else if (request.action === 'getChats') {
          if (!provider.listChats) {
            sendResponse({ domOnly: true, items: [], currentChatId: provider.currentChatId?.() || null, title: document.title })
          } else {
            const report = msg => { try { chrome.runtime.sendMessage({ action: 'progress', done: msg }) } catch { /* popup closed */ } }
            const items = await provider.listChats(request.max || 5000, request.refresh === true, report)
            sendResponse({ items: items.map(normalizeChatItem), currentChatId: provider.currentChatId?.() || null })
          }
        } else if (request.action === 'loadAllWithProjects') {
          if (!provider.listAllWithProjects) {
            const items = await provider.listChats(request.max || 5000, request.refresh === true)
            sendResponse({ items: items.map(normalizeChatItem), projects: [], currentChatId: provider.currentChatId?.() || null })
          } else {
            const { items, projects } = await provider.listAllWithProjects(request.max || 5000, request.refresh === true)
            sendResponse({ items: items.map(normalizeChatItem), projects: (projects || []).map(p => ({ id: p.id, name: p.display?.name })), currentChatId: provider.currentChatId?.() || null })
          }
        } else if (request.action === 'deleteChats') {
          if (!provider.deleteChats) {
            sendResponse({ error: 'deletion is not supported on this site' })
          } else {
            const out = await provider.deleteChats(request.ids, msg => {
              try { chrome.runtime.sendMessage({ action: 'progress', done: msg }) } catch { /* popup closed */ }
            })
            sendResponse(out)
          }
        } else if (request.action === 'exportChats') {
          const out = await provider.exportChats(request.ids, {
            format: request.format || 'md',
            includeImages: request.includeImages !== false,
            includeFiles: request.includeFiles !== false,
          }, msg => {
            try { chrome.runtime.sendMessage({ action: 'progress', done: msg }) } catch { /* popup closed */ }
          })
          sendResponse(out)
        } else {
          sendResponse({ error: 'unknown action' })
        }
      } catch (e) {
        sendResponse({ error: String(e.message || e) })
      }
    })()
    return true // async
  })
}

// Providers return different item shapes; the popup wants {id, title, updated, created}
function normalizeChatItem(c) {
  const chatgpt = typeof c.update_time === 'number' || typeof c.create_time === 'number'
  if (chatgpt) {
    return { id: c.id, title: c.title, updated: c.update_time, created: c.create_time }
  }
  // claude: {uuid, name, created_at, updated_at}
  return { id: c.uuid || c.id, title: c.name || c.title, updated: c.updated_at, created: c.created_at }
}
