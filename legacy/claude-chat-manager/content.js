// content.js -- runs on claude.ai. Scrapes the sidebar AND talks to the
// internal JSON API (same-origin, cookies sent automatically) for delete/export.
//
// CAVEAT: the API paths below are undocumented and may change. If delete/export
// stop working, re-run the console verification snippet to find current paths.

const API = {
  _org: null,
  _orgs: null,

  async listOrgs() {
    if (this._orgs) return this._orgs;
    const r = await fetch('/api/organizations', { credentials: 'include' });
    if (!r.ok) throw new Error('orgs HTTP ' + r.status);
    const orgs = await r.json();
    if (!Array.isArray(orgs) || !orgs.length) throw new Error('no organizations');
    this._orgs = orgs;
    return orgs;
  },

  // Org resolution, in priority order:
  //  1. lastActiveOrg cookie -- the org the claude.ai UI is currently in. Read
  //     live on every call (NOT cached), so switching orgs in the UI is picked
  //     up immediately with no stale-cache misroute.
  //  2. probe each org with a read-only GET of `probeId` (owning org returns 200).
  //  3. first org with a non-empty conversation list; else orgs[0].
  async orgId(probeId) {
    const ck = document.cookie.match(/(?:^|; )lastActiveOrg=([0-9a-f-]+)/i);
    if (ck) return ck[1];

    if (this._org) return this._org;
    const orgs = await this.listOrgs();
    if (orgs.length === 1) { this._org = orgs[0].uuid; return this._org; }

    if (probeId) {
      for (const o of orgs) {
        const r = await fetch(
          `/api/organizations/${o.uuid}/chat_conversations/${probeId}`,
          { credentials: 'include' });
        if (r.ok) { this._org = o.uuid; return this._org; }
      }
    }
    for (const o of orgs) {
      try {
        const r = await fetch(
          `/api/organizations/${o.uuid}/chat_conversations`,
          { credentials: 'include' });
        if (!r.ok) continue;
        const body = await r.json();
        const arr = Array.isArray(body) ? body : (body.conversations || []);
        if (arr.length) { this._org = o.uuid; return this._org; }
      } catch (_) { /* try next */ }
    }
    this._org = orgs[0].uuid;
    return this._org;
  },

  async getConversation(id) {
    const org = await this.orgId(id);
    const url = `/api/organizations/${org}/chat_conversations/${id}` +
                `?tree=True&rendering_mode=messages`;
    const r = await fetch(url, { credentials: 'include' });
    if (!r.ok) { this._org = null; throw new Error('get convo HTTP ' + r.status); }
    return r.json();
  },

  async deleteConversation(id) {
    const org = await this.orgId(id);   // GET-probe only; never DELETE-probes
    const url = `/api/organizations/${org}/chat_conversations/${id}`;
    const r = await fetch(url, { method: 'DELETE', credentials: 'include' });
    if (!r.ok) { this._org = null; throw new Error('delete HTTP ' + r.status); }
    return true;
  },
};

// ---- sidebar scraping (unchanged) -----------------------------------------

function getChats() {
  const nav = document.querySelector('nav');
  if (!nav) return { starred: [], recents: [] };
  const allUls = Array.from(nav.querySelectorAll('ul'));

  function extractChatsFromUl(ul) {
    if (!ul) return [];
    return Array.from(ul.querySelectorAll('a[href*="/chat/"]')).map(a => {
      const titleSpan = a.querySelector('span.truncate') || a.querySelector('span') || a;
      const title = titleSpan.textContent.trim() || 'Untitled';
      const href = a.getAttribute('href');
      const chatId = href.match(/\/chat\/([a-f0-9-]+)/)?.[1] || '';
      return { title, chatId, href, url: 'https://claude.ai' + href };
    });
  }

  const h2s = Array.from(nav.querySelectorAll('h2'));
  let starredUl = null, recentsUl = null;
  h2s.forEach(h2 => {
    const text = h2.textContent.trim();
    const parent = h2.closest('div.flex.flex-col');
    if (!parent) return;
    const ul = parent.querySelector('ul');
    if (text === 'Starred') starredUl = ul;
    if (text === 'Recents') recentsUl = ul;
  });

  if (!starredUl || !recentsUl) {
    const bigLists = allUls.filter(ul => ul.querySelectorAll('a[href*="/chat/"]').length > 0);
    if (bigLists.length >= 2) { starredUl = bigLists[0]; recentsUl = bigLists[1]; }
    else if (bigLists.length === 1) { recentsUl = bigLists[0]; }
  }

  return {
    starred: extractChatsFromUl(starredUl),
    recents: extractChatsFromUl(recentsUl),
  };
}

function getCurrentChatId() {
  const match = window.location.pathname.match(/\/chat\/([a-f0-9-]+)/);
  return match?.[1] || null;
}

// ---- export helpers --------------------------------------------------------

function messageText(m) {
  // Schema (confirmed 2026-06): chat_messages[].text is often '' with the real
  // payload in content[]. Block field name not fully confirmed, so grab .text
  // from ANY block regardless of type, and tag non-text blocks rather than
  // dropping them silently. Falls back to m.text last.
  if (Array.isArray(m.content) && m.content.length) {
    const parts = [];
    for (const b of m.content) {
      if (typeof b === 'string') { parts.push(b); continue; }
      if (b && typeof b.text === 'string' && b.text.trim()) { parts.push(b.text); continue; }
      if (b && typeof b.input === 'string' && b.input.trim()) { parts.push(b.input); continue; }
      if (b && b.type && b.type !== 'text') parts.push('[' + b.type + ']');
    }
    const joined = parts.join('\n\n').trim();
    if (joined) return joined;
  }
  return (m.text || '').trim();
}

function conversationToMarkdown(convo) {
  const name = convo.name || 'Untitled';
  const lines = [];
  lines.push('# ' + name);
  lines.push('');
  lines.push('- chatId: `' + (convo.uuid || '') + '`');
  if (convo.created_at) lines.push('- created: ' + convo.created_at);
  if (convo.updated_at) lines.push('- updated: ' + convo.updated_at);
  lines.push('');
  lines.push('---');
  lines.push('');
  const msgs = convo.chat_messages || [];
  for (const m of msgs) {
    const who = (m.sender === 'human' || m.sender === 'user') ? 'User' : 'Claude';
    lines.push('## ' + who);
    lines.push('');
    lines.push(messageText(m) || '_(no text content)_');
    lines.push('');
  }
  return lines.join('\n');
}

function sanitizeFilename(s) {
  return (s || 'chat').replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/-+/g, '-').replace(/^-|-$/g, '').slice(0, 80) || 'chat';
}

function triggerDownload(filename, content, mime) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

// ---- bulk operations -------------------------------------------------------

async function exportChats(ids, format) {
  const convos = [];
  const results = [];
  for (const id of ids) {
    try {
      const c = await API.getConversation(id);
      convos.push(c);
      results.push({ id, ok: true });
    } catch (e) {
      results.push({ id, ok: false, error: String(e.message || e) });
    }
    await new Promise(r => setTimeout(r, 120)); // be gentle
  }

  if (convos.length) {
    const stamp = new Date().toISOString().slice(0, 10);
    if (format === 'json') {
      const fn = convos.length === 1
        ? sanitizeFilename(convos[0].name) + '.json'
        : 'claude-chats-export-' + stamp + '.json';
      triggerDownload(fn, JSON.stringify(convos, null, 2), 'application/json');
    } else {
      const md = convos.map(conversationToMarkdown).join('\n\n---\n\n');
      const fn = convos.length === 1
        ? sanitizeFilename(convos[0].name) + '.md'
        : 'claude-chats-export-' + stamp + '.md';
      triggerDownload(fn, md, 'text/markdown');
    }
  }
  return { results, exported: convos.length };
}

async function deleteChats(ids) {
  const results = [];
  for (const id of ids) {
    try {
      await API.deleteConversation(id);
      results.push({ id, ok: true });
    } catch (e) {
      results.push({ id, ok: false, error: String(e.message || e) });
    }
    await new Promise(r => setTimeout(r, 150));
  }
  return { results, deleted: results.filter(r => r.ok).length };
}

// ---- message router --------------------------------------------------------

chrome.runtime.onMessage.addListener((request, sender, sendResponse) => {
  (async () => {
    try {
      if (request.action === 'getChats') {
        const data = getChats();
        data.currentChatId = getCurrentChatId();
        sendResponse(data);
      } else if (request.action === 'exportChats') {
        sendResponse(await exportChats(request.ids, request.format || 'md'));
      } else if (request.action === 'deleteChats') {
        sendResponse(await deleteChats(request.ids));
      } else {
        sendResponse({ error: 'unknown action' });
      }
    } catch (e) {
      sendResponse({ error: String(e.message || e) });
    }
  })();
  return true; // async
});
