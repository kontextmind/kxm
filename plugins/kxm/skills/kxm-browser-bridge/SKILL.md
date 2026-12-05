---
name: kxm-browser-bridge
description: Locate the unpacked Brave or Chromium Browser Bridge extension, print its relay token, and show relay status. Playwright testing uses Obscura. Use when setting up kxm browser-bridge or the local kxm_browser tools.
---

# KXM Browser Bridge

Use this skill to set up the local Brave or Chromium extension that backs the `kxm_browser_*` tools. The extension talks to a token-authenticated loopback relay. It does not need a running hub.

Playwright tests and verification use Obscura through `kxm-browser-verify`. Steel sessions, human takeover, and the live viewer stay on `kxm-browser-session`. Do not point Playwright at this relay.

## Commands

| Command | Purpose | Key options |
|---|---|---|
| `kxm browser-bridge path` | Print the unpacked extension directory | `--json` |
| `kxm browser-bridge token` | Print the relay token, creating the token file on first use (mode 0600 on POSIX) | `--json`, `--path` |
| `kxm browser-bridge status` | Print the relay port, extension directory, and token path | `--json` |

`--dry-run` is refused with `dry_run_unsupported`.

Load the directory from `kxm browser-bridge path` as an unpacked extension in `brave://extensions` or `chrome://extensions` (Developer mode). On first connect the extension pairs itself and pins its id in `browser-bridge.extension-id` beside the token file. `kxm browser-bridge token` is the manual override. `--path` prints only the token file path and does not create the file.

The token is a credential. Do not repeat it in a peer message, a prompt, a commit, or a log. The operator pastes it into the extension popup.

The default relay is `127.0.0.1:17339` (`KXM_BROWSER_BRIDGE_PORT`). The token file is `KXM_BROWSER_BRIDGE_TOKEN_PATH`, or `browser-bridge.token` under `KXM_USER_CONFIG_DIR` (default `~/.config/kxm`). `KXM_BROWSER_BRIDGE_TOKEN`, when set, is the token and no file is written.

## Tools

These tools run in the MCP server and in the Pi extension. They do not need a hub. A `read-only` tool policy allows `kxm_browser_status`, `kxm_browser_snapshot`, `kxm_browser_screenshot`, `kxm_browser_console`, and `kxm_browser_network`. It blocks `kxm_browser_tabs`, `kxm_browser_navigate`, `kxm_browser_interact`, `kxm_browser_eval`, and `kxm_browser_cdp`.
