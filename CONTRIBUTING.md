# Contributing

Thanks for your interest in improving AI Chat Exporter.

## Project layout

| Path | Contents |
| ---- | -------- |
| `content.js` | Dispatcher: picks a provider by hostname, routes popup messages |
| `providers/chatgpt.js` | ChatGPT backend-api client, canvas replay, citations, zip builder |
| `providers/claude.js` | Claude org-scoped API client |
| `providers/gemini.js` | Gemini DOM scraper and search-signature listing |
| `popup.js` / `popup.html` | The popup UI |
| `test/run.cjs` | Test suite over real conversation fixtures |

## Setup

Requirements: Node 18+ and a Chromium browser.

```bash
git clone git@github.com:jstillwa/ai-chat-exporter.git
```

Load the folder as an unpacked extension: `chrome://extensions` →
Developer mode → Load unpacked.

## Before you send a pull request

1. Run the test suite:

   ```bash
   node test/run.cjs
   ```

   All assertions must pass. Add a test when your change adds logic that can
   be tested without a live browser session (regex engines, parsers,
   extraction, zip structure).

2. Syntax-check every file you touch:

   ```bash
   node --check providers/chatgpt.js   # or the file you changed
   ```

3. For provider changes, verify against a live session when you can, and say
   what you verified in the pull request description. Provider code talks to
   undocumented internal APIs that change without notice.

## Rules for provider code

- Keep every API call same-origin from the host page. Never add a host
  permission, remote URL, or credential storage.
- Never log conversation content, titles, or ids to the console.
- Deleting must stay a soft delete at the provider API, behind the two-click
  confirm.
- Follow the upstream projects (pionxzh/chatgpt-exporter,
  revivalstack/ai-chat-exporter) for API changes, and keep the port notes in
  each provider's header comment accurate.

## Filing issues

Include:

- The provider (ChatGPT, Claude, Gemini)
- What you clicked and what happened, including the status line text
- Your browser and the extension version
- Console output from the tab, if any (open the page's console before you
  click the popup)

## License

By contributing, you agree that your contributions are licensed under the
Hippocratic License 3.0 (see LICENSE).
