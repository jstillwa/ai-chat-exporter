# Security Policy

## Supported versions

| Version | Supported |
| ------- | --------- |
| 2.0.x   | yes       |
| < 2.0   | no        |

## Reporting a vulnerability

Email security concerns to the repository owner via the GitHub profile
(@jstillwa). Use a GitHub private security advisory when possible:
**Security → Report a vulnerability** on this repository.

Please include:

- A description of the issue and its impact
- Steps to reproduce, or a proof of concept
- The affected file(s) and code path(s)

You will receive a response within 7 days. Please do not open public issues
for security reports.

## Scope

This extension runs only on three host sites and requests these Chrome
permissions:

| Permission | Why it is needed |
| ---------- | ---------------- |
| `https://chatgpt.com/*` | Export and list chats via ChatGPT's internal API |
| `https://claude.ai/*` | Export, list, and delete chats via Claude's internal API |
| `https://gemini.google.com/*` | Export and list chats via Gemini's page and search API |
| `storage` | Nothing currently; reserved for future settings |
| `activeTab` | Talk to the tab you have open when you click the popup |
| `scripting` | Re-inject the content script after a page reload |

## Design notes relevant to security

- The extension stores no credentials. All API calls are same-origin
  `fetch` calls from the page you are already signed into. Your session
  cookies are used exactly as the site itself uses them.
- No data is sent anywhere except the host site you are browsing.
- Deletes are soft deletes at the provider's API. They can be reversed from
  the provider's own trash/settings UI during its retention window.
- The Gemini provider drives the page DOM (typing into the search dialog,
  scrolling the thread). This happens only in the tab you clicked and only
  for the operation you started.

## What is out of scope

- Vulnerabilities in the host sites themselves (report to OpenAI, Anthropic,
  or Google)
- The upstream exporters this project credits; report issues there first for
  provider-specific logic
