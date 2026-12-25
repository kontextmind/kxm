---
name: kxmd-browser-bridge
description: Locate the unpacked Brave or Chromium Browser Bridge extension, print its relay token, show relay status, and install the Native Messaging host. Playwright testing uses Obscura. Use when setting up kxmd browser-bridge, kxmd browser, or the local kxmd_browser tools.
---

# KXMD Browser Bridge

Use this skill to set up the local Brave or Chromium extension that backs the `kxmd_browser_*` tools. The extension talks to a token-authenticated loopback relay. It does not need a running hub.

Playwright tests and verification use Obscura through `kxmd-browser-verify`. Steel sessions, human takeover, and the live viewer stay on `kxmd-browser-session`. Do not point Playwright at this relay.

## Commands

| Command | Purpose | Key options |
|---|---|---|
| `kxmd browser-bridge path` | Print the unpacked extension directory | `--json` |
| `kxmd browser-bridge token` | Print the relay token, creating the token file on first use (mode 0600 on POSIX) | `--json`, `--path` |
| `kxmd browser-bridge status` | Print the relay port, extension directory, and token path | `--json` |
| `kxmd browser native-host` | Run the Chromium Native Messaging stdio bridge to the local relay | origin argument from Chrome |
| `kxmd browser install-native-host` | Write pinned Native Messaging manifests and a host shim | `--extension-id <id>`, `--host-binary <path>`, `--dry-run`, `--json` |

`--dry-run` is refused with `dry_run_unsupported` on `browser-bridge`. `browser install-native-host --dry-run` prints the shim and manifest paths and writes nothing.

Load the directory from `kxmd browser-bridge path` as an unpacked extension in `brave://extensions` or `chrome://extensions` (Developer mode). On first connect the extension pairs itself and pins its id in `browser-bridge.extension-id` beside the token file. `kxmd browser-bridge token` is the manual override. `--path` prints only the token file path and does not create the file.

The token is a credential. Do not repeat it in a peer message, a prompt, a commit, or a log. The operator pastes it into the extension popup.

The default relay is `127.0.0.1:17339` (`KXMD_BROWSER_BRIDGE_PORT`). The token file is `KXMD_BROWSER_BRIDGE_TOKEN_PATH`, or `browser-bridge.token` under `KXMD_USER_CONFIG_DIR` (default `~/.config/kxmd`). `KXMD_BROWSER_BRIDGE_TOKEN`, when set, is the token and no file is written.

## Tools

These tools run in the MCP server and in the Pi extension. They do not need a hub. A `read-only` tool policy allows `kxmd_browser_status`, `kxmd_browser_snapshot`, `kxmd_browser_screenshot`, `kxmd_browser_console`, and `kxmd_browser_network`. It blocks `kxmd_browser_tabs`, `kxmd_browser_navigate`, `kxmd_browser_interact`, `kxmd_browser_eval`, and `kxmd_browser_cdp`.
