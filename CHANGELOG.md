# Changelog

All notable changes to this project are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses
[semantic versioning](https://semver.org/).

## [2.0.0] - 2026-12-08

### Added

- Combined extension: ChatGPT, Claude, and Gemini in one popup, detected by
  the open site.
- ChatGPT provider: full backend-api export with canvas replay (a
  Python-regex engine rebuilds every canvas version), citation transforms,
  image and file downloads, code-interpreter files, project chats that the
  main list omits, soft delete with 429 retry, and a 5-minute list cache.
- Claude provider: org-scoped listing, markdown and JSON export, soft
  delete, ported from the claude-chat-manager extension.
- Gemini provider: conversation export from the rendered page with
  scroll-based history loading, fenced code blocks, batch export via
  soft navigation, and chat listing through the signed GraphQL search
  (background HTTP after one signature capture).
- Batch export: many conversations in one zip (ChatGPT) or one markdown or
  JSON file.
- Test suite: 32 assertions over real conversation fixtures from the
  upstream exporters.
- Two-click delete confirmation, per-failure error reporting, and rate
  limit handling.

## [1.x] - 2026-11 to 2026-12

Standalone extensions that this project replaced:

- claude-chat-manager: Claude chat listing, export, and delete
- chatgpt-chat-exporter: ChatGPT export with artifacts

Both are preserved under `legacy/`.

[2.0.0]: https://github.com/jstillwa/ai-chat-exporter/releases/tag/v2.0.0
