# ChatGPT Chat & Artifact Exporter (Chrome extension)

Export your full ChatGPT history (all accounts/projects) with everything a
conversation contains: canvas documents and code (all replayed versions), images
(uploaded + generated + code-interpreter), uploaded files, and sandbox files —
bundled into a zip or as a single .md/.json.

## Install (unpacked)

1. Open `chrome://extensions`
2. Enable "Developer mode" (top right)
3. "Load unpacked" → select this folder
4. Log in to chatgpt.com, then click the extension icon

## Use

- The popup lists every conversation (search `/`, select-all, multi-select).
- **Export** → `.md` (full markdown with canvas blocks, thinking, sources,
  footnote citations) or `.json` (raw backend conversation JSON).
- **Delete** → same soft-delete the ChatGPT UI's delete button performs
  (`PATCH is_visible:false`); two-click arm/confirm, recoverable from
  Settings → Data Controls → Deleted chats during the retention window.
- Single chat with no artifacts → plain file; anything more → a `.zip` with
  `chat.md`, `canvas/`, `images/`, `files/`.
- **+ Projects** — also lists conversations hidden in projects (pinned
  projects are excluded from the main list).

## How it works

All calls go through the page's own session (same-origin, `/api/auth/session`
→ accessToken → `/backend-api/...`), so no credentials are stored. Logic is
ported from the current `pionxzh/chatgpt-exporter` userscript:

- conversation tree walk (`mapping` + `current_node`), skipping hidden /
  tool-only / thinking nodes
- canvas replay: every `canmore.create_textdoc` / `canmore.update_textdoc`
  call is replayed with a Python-regex engine (DOTALL, `re.Match.expand`) to
  rebuild each document version
- citations: new-style `content_references` markers + old `【n†(title)】`
  footnotes, sources lists, charts → tables, writing blocks
- files: `metadata.attachments` → `/backend-api/files/download/{id}`;
  `sandbox:/mnt/data/...` links → `/backend-api/conversation/{id}/interpreter/download`
- rate limits (429) are surfaced as an error with the server's Retry-After

## Files

- `manifest.json` — MV3, host permission chatgpt.com only
- `content.js` — API client + export engine (canvas replay, citations, zip builder)
- `popup.html/js` — chat list UI
- `test/` — `node test/run.js` runs the canvas/citation engine against
  real conversation fixtures from the upstream exporter's test suite
