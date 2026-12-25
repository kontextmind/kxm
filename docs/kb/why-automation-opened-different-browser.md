---
schema: "kxmd.doc.v1"
id: "KB-BROWSER-005"
type: "kb"
title: "Why did automation open a different browser?"
project: "kxmd"
status: "accepted"
owner: "@operator"
created: "2026-09-14"
updated: "2026-09-27"
authority: "instruction"
confidence: "verified"
summary: "Prevent accidental local browser launches. Playwright attaches to Obscura, or to Steel with Authentik Basic auth when KXMD_BROWSER=steel."
tags: ["browser", "cdp", "playwright", "agent-browser", "troubleshooting"]
related: ["docs/guides/browser-automation.md", "docs/kb/how-to-connect-playwright-to-obscura.md", "docs/kb/how-to-connect-playwright-to-steel.md"]
---

# Why did automation open a different browser?

Playwright testing connects to Obscura at `http://127.0.0.1:9222` unless `KXMD_BROWSER=steel`. A local Chrome window means the client launched a browser instead of attaching over CDP. The Obscura steps are in [How do I connect Playwright to Obscura?](how-to-connect-playwright-to-obscura.md).

You expected automation to run on Obscura, or on a Steel takeover session, but a local Chrome window opened, or the agent's actions never appeared in the session you were watching.

## Causes

1. **The script called `chromium.launch()` instead of
   `chromium.connectOverCDP()`.**
   - `chromium.launch()` starts a browser on the local machine.
   - **Fix:** Obscura has no auth headers. Call `connectBrowserOverCdp()`, or `chromium.connectOverCDP()` with `resolveObscuraCdpEndpoint()`. For `KXMD_BROWSER=steel`, pass `{ headers }` from `formatCDPConnect()`.
2. **`agent-browser` ran without `--cdp`.**
   - `agent-browser open <url>` without `--cdp` starts a local headless
     browser.
   - **Fix:** pass `--cdp` with the Obscura URL from `resolveObscuraCdpEndpoint()`.
     For a Steel takeover session, `agent-browser --cdp` takes a URL only and
     cannot send the Authentik `Authorization` header, so use Playwright and
     `connectBrowserOverCdp()`. Do not put the credential in the URL. See
     [How do I connect Playwright to Obscura?](how-to-connect-playwright-to-obscura.md)
     and
     [How do I connect Playwright to the existing Steel session?](how-to-connect-playwright-to-steel.md).
3. **The Playwright client had no CDP endpoint, or Steel auth was missing.**
   - A script that falls back to `chromium.launch()` when no CDP URL is set
     opens a local browser.
   - **Fix:** use `resolveObscuraCdpEndpoint()` (default
     `http://127.0.0.1:9222`). For a Steel takeover session, set
     `KXMD_BROWSER=steel` and load `STEEL_AUTH_BASIC` with `op read` (or
     `STEEL_AUTH_HEADER`, or `STEEL_AUTH_USER` and `STEEL_AUTH_TOKEN`).
     `STEEL_API_KEY` is deprecated. Steel and Caddy do not enforce it.
     `kxmd` 0.7.135 or newer is required for Steel.
