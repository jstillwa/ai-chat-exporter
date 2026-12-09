# AI Chat Exporter

Chrome extension (MV3). Export and manage chats from ChatGPT, Claude, and
Gemini. One popup detects the open site and shows that site's chats.

![ChatGPT popup](docs/screenshots/popup-chatgpt.png)
![Claude popup](docs/screenshots/popup-claude.png)
![Gemini popup](docs/screenshots/popup-gemini.png)

## Install

1. Open `chrome://extensions`.
2. Turn on Developer mode.
3. Click **Load unpacked** and select this folder.
4. Sign in to the site you want to export from, then click the icon.

The extension stores no passwords. It calls each site from the page you are
signed into, so the site accepts the calls as your own.

## What each provider supports

| | ChatGPT | Claude | Gemini |
|---|---|---|---|
| List all chats | yes, plus chats hidden in projects | yes | yes |
| Export `.md` | yes | yes | yes |
| Export `.json` | yes | yes | yes |
| Artifacts | canvases, images, uploads, code-interpreter files | text blocks | page text |
| Delete chats | yes | yes | no |
| List cache | 5 minutes | 5 minutes | 5 minutes |

Screenshots contain mock data only.

## ChatGPT

Export pulls the full conversation tree from the internal API. Each canvas
version is rebuilt from its edit history by a regex engine. Citations become
links, charts become tables. Images, uploads, and code-interpreter files are
downloaded and bundled into a zip.

Chat listing reads all conversations, including chats that live only in
projects. Delete sends the same soft-delete the ChatGPT UI sends, after a
two-click confirm, and retries when the server rate-limits.

## Claude

Listing and export use the org-scoped internal API. Export renders the full
conversation tree with message text from content blocks. Delete is a
two-click confirm and soft-deletes via the API.

## Gemini

Gemini has no list API. The first load opens the chat-search dialog for about
two seconds. The dialog issues one signed search request. The provider reuses
that signature to run all further searches as background HTTP calls. One load
lists all chats in about ten seconds. A later load skips the dialog when the
page still holds a valid signature.

Export scrapes the rendered page. The provider scrolls the thread until the
message count stops growing, then reads each user query and reply. Code blocks
keep their language. Batch export opens each chat in turn and joins the
results into one file.

## Repository layout

| Path | Contents |
| ---- | -------- |
| `manifest.json` | MV3 manifest; host permissions for the three sites only |
| `content.js` | Picks the provider by hostname; routes popup messages |
| `providers/chatgpt.js` | ChatGPT API client, canvas replay, citations, zip builder |
| `providers/claude.js` | Claude API client |
| `providers/gemini.js` | Gemini scraper and search-signature listing |
| `popup.js`, `popup.html` | Popup UI |
| `test/` | Test suite and fixtures |

## Tests

```bash
node test/run.cjs
```

32 assertions cover the canvas regex engine, canvas replay on real fixtures,
branch extraction, citation transforms, and zip integrity.

## Security

See [SECURITY.md](SECURITY.md) for the permission list, the reporting
address, and the scope.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## Credits

- ChatGPT API knowledge and the canvas and citation engines come from
  [pionxzh/chatgpt-exporter](https://github.com/pionxzh/chatgpt-exporter) (MIT).
- The Gemini DOM approach follows
  [revivalstack/ai-chat-exporter](https://github.com/revivalstack/ai-chat-exporter) (MIT).
- The Claude provider grew from the claude-chat-manager extension.

## License

Hippocratic License 3.0. See [LICENSE.md](LICENSE.md).
