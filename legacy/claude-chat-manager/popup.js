// popup.js

let allData = { starred: [], recents: [], currentChatId: null };
let activeTab = 'recents';
let searchQuery = '';
let selected = new Set();   // chatIds
let busy = false;
let activeTabId = null;
let activeTabUrl = '';

// inline-confirm state for delete (native confirm() closes the popup, so we
// use a two-click arm/confirm directly on the button instead)
let deleteArmed = false;
let deleteArmTimer = null;

const $ = (id) => document.getElementById(id);
const chatListEl = $('chat-list');
const searchInput = $('search-input');
const statusMsg = $('status-msg');
const selCountEl = $('sel-count');
const deleteBtn = $('delete-btn');
const downloadBtn = $('download-btn');
const selectAllBtn = $('select-all-btn');
const fmtSelect = $('fmt-select');

// -- helpers ----------------------------------------------------------------

function showStatus(msg, isErr) {
  if (!statusMsg) return;
  statusMsg.textContent = msg;
  statusMsg.classList.toggle('err', !!isErr);
}

function copyToClipboard(text) {
  navigator.clipboard.writeText(text).then(() => showStatus('Copied link'));
}

function openChat(url) {
  if (busy) return;
  chrome.tabs.update(activeTabId, { url });
  window.close();
}

function openNewChat() {
  chrome.tabs.update(activeTabId, { url: 'https://claude.ai/new' });
  window.close();
}

function escapeHtml(t) {
  return t.replace(/&/g, '&amp;').replace(/</g, '&lt;')
          .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function highlight(text, query) {
  if (!query) return escapeHtml(text);
  const escaped = escapeHtml(text);
  const q = query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return escaped.replace(new RegExp(`(${q})`, 'gi'), '<mark>$1</mark>');
}

// disarm the delete confirmation if it was armed
function disarmDelete() {
  deleteArmed = false;
  clearTimeout(deleteArmTimer);
  if (deleteBtn) { deleteBtn.style.background = ''; deleteBtn.style.color = ''; }
}

// -- selection model --------------------------------------------------------

function getFilteredChats() {
  const all = [...allData.starred, ...allData.recents]
    .filter((c, i, arr) => arr.findIndex(x => x.chatId === c.chatId) === i);
  let chats = activeTab === 'starred' ? allData.starred
            : activeTab === 'recents' ? allData.recents : all;
  if (searchQuery) {
    const q = searchQuery.toLowerCase();
    chats = chats.filter(c =>
      c.title.toLowerCase().includes(q) || c.chatId.toLowerCase().includes(q));
  }
  return chats;
}

function updateToolbar() {
  const n = selected.size;
  if (selCountEl) selCountEl.textContent = n + ' selected';
  if (downloadBtn) {
    downloadBtn.disabled = n === 0 || busy;
    downloadBtn.textContent = n ? `Download (${n})` : 'Download';
  }
  if (deleteBtn) {
    deleteBtn.disabled = n === 0 || busy;
    // do not clobber the armed "Confirm delete?" label
    if (!deleteArmed) deleteBtn.textContent = n ? `Delete (${n})` : 'Delete';
  }
  if (selectAllBtn) {
    const visible = getFilteredChats();
    const allVisSelected = visible.length > 0 && visible.every(c => selected.has(c.chatId));
    selectAllBtn.textContent = allVisSelected ? 'Clear all' : 'Select all';
    selectAllBtn.disabled = busy || visible.length === 0;
  }
}

// -- rendering --------------------------------------------------------------

function renderChatItem(chat, query) {
  const isActive = chat.chatId === allData.currentChatId;
  const isSel = selected.has(chat.chatId);
  const icon = isActive ? '>' : '-';
  const shortId = chat.chatId ? chat.chatId.substring(0, 8) + '...' : '';
  return `
    <div class="chat-item ${isActive ? 'active-chat' : ''} ${isSel ? 'selected' : ''}"
         data-url="${escapeHtml(chat.url)}" data-id="${escapeHtml(chat.chatId)}"
         title="${escapeHtml(chat.title)}">
      <input type="checkbox" class="sel-box" data-id="${escapeHtml(chat.chatId)}" ${isSel ? 'checked' : ''} />
      <div class="chat-icon">${icon}</div>
      <div class="chat-info">
        <div class="chat-title">${highlight(chat.title, query)}</div>
        <div class="chat-id">${shortId}</div>
      </div>
    </div>`;
}

function renderList() {
  if (!chatListEl) return;
  const chats = getFilteredChats();
  if (chats.length === 0) {
    chatListEl.innerHTML = `<div class="empty-state">${
      searchQuery ? 'No chats match your search.' : 'No chats found.'}</div>`;
    updateToolbar();
    return;
  }

  if (activeTab === 'all' && !searchQuery) {
    const starredIds = new Set(allData.starred.map(c => c.chatId));
    const s = chats.filter(c => starredIds.has(c.chatId));
    const r = chats.filter(c => !starredIds.has(c.chatId));
    let html = '';
    if (s.length) { html += `<div class="section-label">Starred (${s.length})</div>`; html += s.map(c => renderChatItem(c, '')).join(''); }
    if (r.length) { html += `<div class="section-label">Recents (${r.length})</div>`; html += r.map(c => renderChatItem(c, '')).join(''); }
    chatListEl.innerHTML = html;
  } else {
    chatListEl.innerHTML = chats.map(c => renderChatItem(c, searchQuery)).join('');
  }

  chatListEl.querySelectorAll('.sel-box').forEach(box => {
    box.addEventListener('click', (e) => {
      e.stopPropagation();
      const id = box.dataset.id;
      if (box.checked) selected.add(id); else selected.delete(id);
      box.closest('.chat-item').classList.toggle('selected', box.checked);
      disarmDelete();         // changing selection cancels a pending confirm
      updateToolbar();
    });
  });

  chatListEl.querySelectorAll('.chat-item').forEach(item => {
    item.addEventListener('click', (e) => {
      if (e.target.closest('.sel-box')) return;
      openChat(item.dataset.url);
    });
  });

  updateToolbar();
}

function updateCounts() {
  const all = [...allData.starred, ...allData.recents]
    .filter((c, i, arr) => arr.findIndex(x => x.chatId === c.chatId) === i);
  if ($('recents-count')) $('recents-count').textContent = allData.recents.length;
  if ($('starred-count')) $('starred-count').textContent = allData.starred.length;
  if ($('all-count')) $('all-count').textContent = all.length;
}

// -- messaging (with retry for not-yet-ready content script) ----------------

function sendOnce(msg) {
  return new Promise((resolve) => {
    chrome.tabs.sendMessage(activeTabId, msg, (resp) => {
      if (chrome.runtime.lastError) resolve({ error: chrome.runtime.lastError.message });
      else resolve(resp || { error: 'no response' });
    });
  });
}

async function send(msg, retries = 2) {
  let resp = await sendOnce(msg);
  while (resp && resp.error && /receiving end|no response/i.test(resp.error) && retries-- > 0) {
    await new Promise(r => setTimeout(r, 400));
    resp = await sendOnce(msg);
  }
  return resp;
}

function setBusy(b) { busy = b; updateToolbar(); }

async function downloadSelected() {
  if (!selected.size || busy) return;
  setBusy(true);
  showStatus('Exporting ' + selected.size + ' chat(s)...');
  const resp = await send({ action: 'exportChats', ids: [...selected], format: fmtSelect ? fmtSelect.value : 'md' });
  setBusy(false);
  if (resp.error) { showStatus('Export failed: ' + resp.error, true); return; }
  const failed = (resp.results || []).filter(r => !r.ok).length;
  showStatus(`Downloaded ${resp.exported}` + (failed ? `, ${failed} failed` : ''), failed > 0);
}

async function deleteSelected() {
  if (!selected.size || busy) return;
  const n = selected.size;

  // first click arms; second click within 4s executes. No native confirm()
  // because that blurs and closes the popup, killing the operation.
  if (!deleteArmed) {
    deleteArmed = true;
    deleteBtn.textContent = `Confirm? deletes ${n}`;
    deleteBtn.style.background = '#cc785c';
    deleteBtn.style.color = '#fff';
    showStatus('Click Delete again within 4s to permanently delete', true);
    clearTimeout(deleteArmTimer);
    deleteArmTimer = setTimeout(() => { disarmDelete(); updateToolbar(); showStatus(''); }, 4000);
    return;
  }

  disarmDelete();
  setBusy(true);
  showStatus('Deleting ' + n + ' chat(s)...');
  const ids = [...selected];
  const resp = await send({ action: 'deleteChats', ids });
  setBusy(false);
  if (resp.error) { showStatus('Delete failed: ' + resp.error, true); return; }

  const okIds = new Set((resp.results || []).filter(r => r.ok).map(r => r.id));
  const failed = (resp.results || []).filter(r => !r.ok).length;
  allData.starred = allData.starred.filter(c => !okIds.has(c.chatId));
  allData.recents = allData.recents.filter(c => !okIds.has(c.chatId));
  okIds.forEach(id => selected.delete(id));
  updateCounts();
  renderList();
  showStatus(`Deleted ${resp.deleted}` + (failed ? `, ${failed} failed` : ''), failed > 0);
  if (resp.deleted > 0) {
    // Refresh NOW, while the popup is still alive (a setTimeout here dies when
    // the popup closes). If we deleted the chat currently open in the tab,
    // reloading would hit a not-found page, so go to /recents instead.
    const onDeletedChat = [...okIds].some(id => activeTabUrl.includes(id));
    if (onDeletedChat) chrome.tabs.update(activeTabId, { url: 'https://claude.ai/recents' });
    else chrome.tabs.reload(activeTabId);
  }
}

// -- init -------------------------------------------------------------------

function showError(html) { if (chatListEl) chatListEl.innerHTML = `<div class="error-state">${html}</div>`; }

function loadChats(retries = 3) {
  chrome.tabs.sendMessage(activeTabId, { action: 'getChats' }, (response) => {
    if (chrome.runtime.lastError || !response || response.error) {
      if (retries > 0) { setTimeout(() => loadChats(retries - 1), 500); return; }
      showError('Could not read the sidebar.<br/>Refresh claude.ai and reopen this popup.');
      return;
    }
    allData = response;
    updateCounts();
    renderList();
  });
}

function init() {
  chrome.tabs.query({ active: true, currentWindow: true }, (tabs) => {
    const tab = tabs[0];
    activeTabId = tab.id;
    activeTabUrl = tab.url || '';
    if (!tab.url || !tab.url.includes('claude.ai')) {
      showError('Open <a href="https://claude.ai" target="_blank">claude.ai</a> first, then click this extension.');
      return;
    }
    loadChats();
  });
}

// -- listeners (guarded so a partial DOM cannot kill the whole popup) --------

document.querySelectorAll('.tab-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    activeTab = btn.dataset.tab;
    disarmDelete();
    renderList();
  });
});

if (searchInput) searchInput.addEventListener('input', (e) => {
  searchQuery = e.target.value.trim();
  renderList();
});

if (selectAllBtn) selectAllBtn.addEventListener('click', () => {
  const visible = getFilteredChats();
  const allVisSelected = visible.length > 0 && visible.every(c => selected.has(c.chatId));
  if (allVisSelected) visible.forEach(c => selected.delete(c.chatId));
  else visible.forEach(c => selected.add(c.chatId));
  disarmDelete();
  renderList();
});

if (downloadBtn) downloadBtn.addEventListener('click', downloadSelected);
if (deleteBtn) deleteBtn.addEventListener('click', deleteSelected);
if ($('new-chat-btn')) $('new-chat-btn').addEventListener('click', openNewChat);

document.addEventListener('keydown', (e) => {
  if (e.key === '/' && document.activeElement !== searchInput) {
    e.preventDefault(); if (searchInput) searchInput.focus();
  }
});

init();
