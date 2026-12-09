// popup.js

let allChats = []
let selected = new Set()
let busy = false
let activeTabId = null
let activeTabUrl = ''

const $ = id => document.getElementById(id)
const chatListEl = $('chat-list')
const searchInput = $('search-input')
const statusMsg = $('status-msg')
const selCountEl = $('sel-count')
const downloadBtn = $('download-btn')
const deleteBtn = $('delete-btn')
const selectAllBtn = $('select-all-btn')
const fmtSelect = $('fmt-select')
const progressEl = $('progress')

function showStatus(msg, isErr) {
  statusMsg.textContent = msg
  statusMsg.classList.toggle('err', !!isErr)
}

function escapeHtml(t) {
  return String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

function highlight(text, query) {
  const escaped = escapeHtml(text)
  if (!query) return escaped
  const q = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  return escaped.replace(new RegExp(`(${q})`, 'gi'), '<mark>$1</mark>')
}

function fmtDate(iso) {
  try {
    const d = typeof iso === 'number' ? new Date(iso * 1000) : new Date(iso)
    if (isNaN(d)) return ''
    return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) + ' ' +
      d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
  } catch { return '' }
}

function getFilteredChats() {
  if (!searchInput.value.trim()) return allChats
  const q = searchInput.value.trim().toLowerCase()
  return allChats.filter(c => c.title.toLowerCase().includes(q) || c.id.toLowerCase().includes(q))
}

// two-click delete confirm (native confirm() blurs and closes the popup)
let deleteArmed = false
let deleteArmTimer = null
function disarmDelete() {
  deleteArmed = false
  clearTimeout(deleteArmTimer)
  if (deleteBtn) { deleteBtn.textContent = 'Delete'; deleteBtn.style.background = ''; deleteBtn.style.color = '' }
}

function updateToolbar() {
  const site = PROVIDER || ''
  const noDelete = site === 'gemini'
  deleteBtn.style.display = noDelete ? 'none' : ''
  $('projects-btn').style.display = site === 'chatgpt' ? '' : 'none'
  $('opt-images').parentElement.style.display = site === 'chatgpt' ? '' : 'none'
  $('opt-files').parentElement.style.display = site === 'chatgpt' ? '' : 'none'
  selCountEl.textContent = selected.size + ' selected'
  downloadBtn.disabled = selected.size === 0 || busy
  downloadBtn.textContent = selected.size ? `Export (${selected.size})` : 'Export'
  deleteBtn.disabled = selected.size === 0 || busy || noDelete
  if (!deleteArmed) deleteBtn.textContent = selected.size ? `Delete (${selected.size})` : 'Delete'
  const visible = getFilteredChats()
  const allVis = visible.length > 0 && visible.every(c => selected.has(c.id))
  selectAllBtn.textContent = allVis ? 'Clear all' : 'Select all'
  selectAllBtn.disabled = busy || visible.length === 0
}

function renderList() {
  const chats = getFilteredChats()
  if (!chats.length) {
    chatListEl.innerHTML = `<div class="empty-state">${searchInput.value ? 'No chats match.' : 'No chats found.'}</div>`
    updateToolbar()
    return
  }
  chatListEl.innerHTML = chats.map(c => `
    <div class="chat-item ${selected.has(c.id) ? 'selected' : ''}" data-id="${escapeHtml(c.id)}" title="${escapeHtml(c.title)}">
      <input type="checkbox" class="sel-box" data-id="${escapeHtml(c.id)}" ${selected.has(c.id) ? 'checked' : ''} />
      <div class="chat-info">
        <div class="chat-title">${highlight(c.title || 'Untitled', searchInput.value.trim())}</div>
        <div class="chat-sub">${c.current ? '● ' : ''}${fmtDate(c.updated)}</div>
      </div>
    </div>`).join('')

  chatListEl.querySelectorAll('.sel-box').forEach(box => {
    box.addEventListener('click', e => {
      e.stopPropagation()
      const id = box.dataset.id
      if (box.checked) selected.add(id); else selected.delete(id)
      box.closest('.chat-item').classList.toggle('selected', box.checked)
      disarmDelete()
      updateToolbar()
    })
  })
  updateToolbar()
}

function sendOnce(msg) {
  return new Promise(resolve => {
    chrome.tabs.sendMessage(activeTabId, msg, resp => {
      if (chrome.runtime.lastError) resolve({ error: chrome.runtime.lastError.message })
      else resolve(resp || { error: 'no response' })
    })
  })
}

async function send(msg, retries = 2) {
  let resp = await sendOnce(msg)
  while (resp && resp.error && /receiving end|no response/i.test(resp.error) && retries-- > 0) {
    await new Promise(r => setTimeout(r, 400))
    try { await chrome.scripting.executeScript({ target: { tabId: activeTabId }, files: ['providers/chatgpt.js', 'providers/claude.js', 'providers/gemini.js', 'content.js'] }) } catch {}
    resp = await sendOnce(msg)
  }
  return resp
}

let PROVIDER = null   // 'chatgpt' | 'claude' | 'gemini' | null

async function loadChats(withProjects = false) {
  busy = true
  updateToolbar()
  showStatus(withProjects ? 'Loading with projects…' : 'Loading…')
  const action = PROVIDER === 'gemini' ? 'getChats' : (withProjects ? 'loadAllWithProjects' : 'getChats')
  const resp = await send({ action, refresh: true })
  const progressListener = msg => { if (msg.action === 'progress') showStatus(msg.done) }
  chrome.runtime.onMessage.addListener(progressListener)
  busy = false
  updateToolbar()
  chrome.runtime.onMessage.removeListener(progressListener)
  if (resp.error) {
    chatListEl.innerHTML = `<div class="error-state">Could not list chats: ${escapeHtml(resp.error)}<br/>Log in and reopen.</div>`
    showStatus('Failed', true)
    return
  }

  if (resp.domOnly) {
    // provider without listing: offer the currently open conversation
    const title = resp.title || 'Current conversation'
    const id = resp.currentChatId
    allChats = id ? [{ id, title, updated: null, current: true }] : []
    renderList()
    showStatus(id ? 'Exports the open conversation' : 'Open a conversation first')
    return
  }

  allChats = resp.items.map(c => ({ ...c, current: c.id === resp.currentChatId }))
  showStatus(`${allChats.length} chats` + (resp.projects ? ` · ${resp.projects.length} projects` : ''))
  renderList()
}

async function exportSelected() {
  if (!selected.size || busy) return
  busy = true
  updateToolbar()
  progressEl.textContent = 'Starting…'
  showStatus('')

  const progressListener = msg => {
    if (msg.action === 'progress') { progressEl.textContent = msg.done; return }
    chrome.runtime.onMessage.removeListener(progressListener)
  }
  chrome.runtime.onMessage.addListener(progressListener)

  const ids = [...selected]
  const resp = await send({
    action: 'exportChats',
    ids,
    format: fmtSelect.value,
    includeImages: $('opt-images').checked,
    includeFiles: $('opt-files').checked,
  })
  busy = false
  progressEl.textContent = ''
  updateToolbar()
  if (resp.error) { showStatus('Export failed: ' + resp.error, true); return }
  chrome.runtime.onMessage.removeListener(progressListener)
  const failed = (resp.results || []).filter(r => !r.ok).length
  const skipped = ((resp.skippedFiles || []).length + (resp.skippedImages || []).length)
  showStatus(`Exported ${resp.exported}${failed ? `, ${failed} failed` : ''}${skipped ? `, ${skipped} files/images expired` : ''}`, failed > 0)
  selected.clear()
  renderList()
}

async function deleteSelected() {
  if (!selected.size || busy) return
  const n = selected.size
  if (!deleteArmed) {
    deleteArmed = true
    deleteBtn.textContent = `Confirm delete ${n}?`
    deleteBtn.style.background = '#cc4b3d'
    deleteBtn.style.color = '#fff'
    showStatus('Click Delete again within 4s — permanently deletes ' + n + ' chat(s)', true)
    clearTimeout(deleteArmTimer)
    deleteArmTimer = setTimeout(() => { disarmDelete(); updateToolbar(); showStatus('') }, 4000)
    return
  }
  disarmDelete()
  busy = true
  updateToolbar()
  progressEl.textContent = ''
  showStatus('Deleting ' + n + ' chat(s)…')
  const ids = [...selected]
  const resp = await send({ action: 'deleteChats', ids })
  busy = false
  updateToolbar()
  if (resp.error) { showStatus('Delete failed: ' + resp.error, true); return }
  const okIds = new Set((resp.results || []).filter(r => r.ok).map(r => r.id))
  const failed = (resp.results || []).filter(r => !r.ok)
  if (failed.length) {
    const byId = new Map(allChats.map(c => [c.id, c]))
    const names = failed.map(f => (byId.get(f.id)?.title || f.id.slice(0, 8)) + ': ' + (f.error || '?')).join('\n')
    console.warn('[ChatGPT Exporter] delete failures:\n' + names)
    showStatus(`Deleted ${resp.deleted}, ${failed.length} failed — first error: ${failed[0].error}`, true)
  } else {
    showStatus(`Deleted ${resp.deleted}`)
  }
  for (const id of okIds) selected.delete(id)
  allChats = allChats.filter(c => !okIds.has(c.id))
  renderList()
  if (resp.deleted > 0 && activeTabUrl.includes([...okIds][0])) {
    // the open conversation was deleted; would land on a dead page
    chrome.tabs.update(activeTabId, { url: 'https://chatgpt.com/' })
  }
}

// init
chrome.tabs.query({ active: true, currentWindow: true }, tabs => {
  const tab = tabs[0]
  activeTabId = tab.id
  activeTabUrl = tab.url || ''
  const host = tab.url || ''
  const site = host.includes('chatgpt.com') ? 'chatgpt'
    : host.includes('claude.ai') ? 'claude'
    : host.includes('gemini.google.com') ? 'gemini' : null
  const badge = $('site-badge')
  if (badge) badge.textContent = site || 'unsupported'
  const note = $('cap-note')
  if (note) note.textContent = site === 'chatgpt' ? 'canvas · images · uploads · sandbox files'
    : site === 'claude' ? 'full conversation trees'
    : 'search-probe listing · batch export'
  if (!site) {
    chatListEl.innerHTML = `<div class="error-state">Open <a href="https://chatgpt.com" target="_blank">ChatGPT</a>, <a href="https://claude.ai" target="_blank">Claude</a> or <a href="https://gemini.google.com" target="_blank">Gemini</a> first.</div>`
    return
  }
  PROVIDER = site
  if (site === 'gemini') {
    // Gemini listing types probe letters into the visible chat-search dialog
    // (the only way to harvest the chat list) — startling if unexpected, so
    // it only runs when asked, never on popup open.
    chatListEl.innerHTML = `<div class="empty-state">Gemini has no list API — the first load opens the chat-search dialog for ~2s to capture a request signature, then finishes via background HTTP (~5–10s).<br/><br/><button class="tb-btn" id="load-list-btn" style="font-size:12px;padding:6px 14px">Load chat list</button></div>`
    $('load-list-btn').addEventListener('click', () => loadChats())
    showStatus('')
    updateToolbar()
  } else {
    loadChats()
  }
})

$('reload-btn').addEventListener('click', () => { if (!busy) loadChats() })
$('projects-btn').addEventListener('click', () => { if (!busy) loadChats(true) })
downloadBtn.addEventListener('click', exportSelected)
deleteBtn.addEventListener('click', deleteSelected)
searchInput.addEventListener('input', () => { disarmDelete(); renderList() })
selectAllBtn.addEventListener('click', () => {
  const visible = getFilteredChats()
  const allVis = visible.length > 0 && visible.every(c => selected.has(c.id))
  if (allVis) visible.forEach(c => selected.delete(c.id))
  else visible.forEach(c => selected.add(c.id))
  disarmDelete()
  renderList()
})
document.addEventListener('keydown', e => {
  if (e.key === '/' && document.activeElement !== searchInput) {
    e.preventDefault(); searchInput.focus()
  }
})
