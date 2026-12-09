# AI Chat Exporter

Chrome extension (MV3) to export and manage your AI chats across **ChatGPT**, **Claude** and **Gemini** — full history, artifacts, canvases, images, uploaded files and code-interpreter files, bundled into `.md`/`.json` or a zip.

One popup, auto-detected per site. No credentials stored: everything runs same-origin in the page you're already signed into.

## Install (unpacked)

1. `chrome://extensions` → Developer mode → Load unpacked → this folder
2. Be signed into the site you want to export from, open it, click the icon

## What each provider does

| | ChatGPT | Claude | Gemini |
|---|---|---|---|
| list all chats | ✅ (+ hidden project chats) | ✅ | ✅ (search-probe harvest) |
| export `.md` | ✅ full tree, thinking blocks, citations, sources | ✅ full tree | ✅ DOM scrape |
| export `.json` | ✅ raw backend JSON | ✅ raw JSON | ✅ structured |
| artifacts | ✅ every canvas version replayed (regex engine), images, uploads, sandbox files | — (text blocks) | — (page text) |
| delete | ✅ soft delete, 2-click confirm, 429 retry | ✅ | — |
| list cache | ✅ 5 min, busted on delete/reload | ✅ 5 min | ✅ 5 min (scraped chat) |

Gemini has no internal REST API. Listing drives the "Search chats" dialog: each probe query makes the app issue a signed `GEMINI_WEB_GRAPHQL/executeQuery` (searchHistory, pageSize 50, capped per query), which the provider refetches to harvest `{id, title, timestamp}` — empty + letter probes merge until coverage stops growing (found 56-70 chats live). Exporting a conversation soft-navigates to `/app/<id>`, scrolls the `.chat-history-scroll-container` in bounded bursts until the message count stops growing, then scrapes `user-query`/`model-response` elements; `code-block`s become fenced markdown with their language. The currently open chat skips navigation. All verified live against a signed-in session.

## ChatGPT specifics (the deep one)

All calls go through the page's own session (`/api/auth/session` → accessToken → `/backend-api/...`), including the team `Chatgpt-Account-Id` header when a workspace is active. Logic ported from the current `pionxzh/chatgpt-exporter` userscript:

- conversation tree walk (`mapping` + `current_node`), skipping hidden/tool-only/thinking nodes
- canvas replay: every `canmore.create_textdoc` / `canmore.update_textdoc` replayed through a Python-regex engine (DOTALL, `re.Match.expand`, `(?P<name>)` groups) to rebuild each version; hand-edited versions marked unavailable
- citations: `content_references` markers, old `【n†(title)】` footnotes, sources lists, charts → tables, writing blocks
- files: `metadata.attachments` → `/files/download/{id}` (with `post_id` retry); `sandbox:/mnt/data/...` → `/conversation/{id}/interpreter/download`
- expired files are reported (`N files/images expired`), rendered as `[image no longer available]`
- deletes retry on 429 honoring `Retry-After` and pace at 500 ms

## Repo layout

- `manifest.json` — MV3, host permissions for the three sites only
- `content.js` — dispatcher: picks the provider by hostname, routes popup messages
- `providers/chatgpt.js` — backend-api client, canvas/citation engines, zip builder
- `providers/claude.js` — claude.ai org-scoped API client (ported from claude-chat-manager)
- `providers/gemini.js` — DOM scraper with lazy-load walker
- `popup.html/js` — chat list UI; hides unsupported controls per site
- `test/` — `node test/run.cjs` runs the canvas/citation/zip engine against real conversation fixtures from the upstream exporter's test suite

## Tests

```
node test/run.cjs
```

32 assertions: canvas regex engine (against upstream's own cases), replay on real fixtures, branch extraction, citations, footnotes, zip integrity.

## Credits

- ChatGPT API knowledge and canvas/citation engines ported from [pionxzh/chatgpt-exporter](https://github.com/pionxzh/chatgpt-exporter) (MIT)
- Gemini DOM approach informed by [revivalstack/ai-chat-exporter](https://github.com/revivalstack/ai-chat-exporter) (MIT)
- Claude provider evolved from the claude-chat-manager extension

## License

MIT
