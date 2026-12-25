# Install KXMD

KXMD has three parts you can install: the `kxmd` command-line tool, the Claude Code plugin, and the Pi package. This page installs each one and shows how to check it. Install the CLI first, because it is the only part that creates projects and starts a [hub](../glossary.md#hub); the plugin and the Pi package connect agents to one.

## Before you begin

- Node.js 22.19 or newer on the 22.x line, or Node.js 24 or newer, with npm. Check with `node --version`.
- Git.
- Claude Code, if you want the plugin.
- Pi, if you want Pi agents. Install it with `npm install --global @earendil-works/pi-coding-agent` and sign in to a model provider as the [Pi documentation](https://pi.dev/docs/latest) describes.
- The GitHub CLI (`gh`), only if `update.yaml` sets `source: github` so `kxmd update --kxmd` downloads the release tarball. When `gh` is missing, that command falls back to curl and still checks the release checksum. The manual curl commands are in [Upgrade KXMD](../operations/upgrade.md#update-the-cli-without-gh).

## Choose what to install

| Part | What it gives you | How to install |
|---|---|---|
| `kxmd` CLI | `kxmd init`, the hub, runs, backups and updates. Every setup needs it. | [npm](#install-the-cli) |
| Claude Code plugin | MCP tools, KXMD skills, a session-start brief, and optional pushed requests | [Claude Code marketplace](#install-the-claude-code-plugin) |
| Pi package | The Pi extension (tools, the `/kxmd` command, hub auto-start) and KXMD skills | [`pi install`](#install-the-pi-package) |
| Source checkout | The same CLI from a clone, for contributors | [`git clone` and `npm ci`](#run-from-a-source-checkout) |

## Install the CLI

1. Confirm that npm can see the package:

   ```bash
   npm view @kontextmind/kxmd version
   ```

   Expected output: the latest published version number.

2. Install it globally:

   ```bash
   npm install --global --omit=peer @kontextmind/kxmd
   ```

   `--omit=peer` skips the package's peer dependencies. They are Pi libraries that only the Pi extension loads, and Pi supplies them itself.

3. Check that `kxmd` is on your `PATH`:

   ```bash
   kxmd --version
   ```

   Expected output: the same version number that `npm view` printed.

Optionally, install tab completion for bash, zsh or fish. It also adds the npm global `bin` directory to `PATH` in your shell startup file when it is missing:

```bash
kxmd completion install
```

> [!NOTE]
> Only the npm install puts `kxmd` on your `PATH`. The Claude Code plugin and the Pi package do not install the CLI.

## Install the Claude Code plugin

In Claude Code:

```text
/plugin marketplace add kontextmind/kxmd
/plugin install kxmd@kxmd
/reload-plugins
```

Choose project scope to share the plugin with everyone who works in the repository. Claude Code then asks for the plugin options; [Quick start: Claude Code](quickstart-claude-code.md#6-configure-the-plugin) explains each one.

The same install from a shell, at project scope:

```bash
claude plugin marketplace add kontextmind/kxmd
claude plugin install kxmd@kxmd --scope project
```

Expected output:

```text
✔ Successfully installed plugin: kxmd@kxmd (scope: project)
5 userConfig options not yet set (3 required) — run /plugin configure kxmd@kxmd in Claude Code, or pass --config KEY=VALUE.
```

A project-scope install writes `{"enabledPlugins": {"kxmd@kxmd": true}}` to `.claude/settings.json`. Commit that file so teammates get the plugin too.

The plugin's MCP server and its session-start hook run `node` from the `PATH` that Claude Code uses. They are bundled with the plugin, so they do not need `kxmd` on `PATH`.

## Install the Pi package

In a terminal:

```bash
pi install git:github.com/kontextmind/kxmd@main
```

Restart Pi after you install or update the package. `pi list` shows it.

The package adds the KXMD extension and the KXMD Agent Skills to Pi. The extension registers the `kxmd_*` tools and the `/kxmd` command, and by default it starts a local hub in the background when none is running. [Quick start: Pi](quickstart-pi.md) connects two Pi agents.

## Run from a source checkout

Contributors can run the CLI from a clone instead of installing it:

```bash
git clone https://github.com/kontextmind/kxmd.git
cd kxmd
npm ci
node scripts/kxmd.mjs --version
```

Use `node scripts/kxmd.mjs` wherever the docs show `kxmd`. It runs the CLI bundle committed in `plugins/kxmd/dist/`. Update a checkout with `git pull` and `npm ci`. From this repository, `kxmd update --kxmd` installs those local files globally. [Develop KXMD](../contributing/development.md) covers building and testing.

## Update

| Part | Command |
|---|---|
| `kxmd` CLI | `kxmd update --kxmd` or `npm install --global --omit=peer @kontextmind/kxmd@latest` (check first with `kxmd update --check`) |
| Claude Code plugin | `claude plugin marketplace update kxmd`, then uninstall and reinstall the plugin; `claude plugin update` never refreshes it |
| Pi package | `pi update --extensions` |

Back up and stop the hub before you update the CLI. [Update the plugin](quickstart-claude-code.md#update-the-plugin) gives the reinstall commands and explains why an update is not enough, and [Upgrade KXMD](../operations/upgrade.md) covers the full procedure and rollback.

## Uninstall

```bash
npm uninstall --global @kontextmind/kxmd
claude plugin uninstall kxmd@kxmd
pi remove git:github.com/kontextmind/kxmd
```

Add `--scope project` to the `claude plugin uninstall` command for a project-scope install. Uninstalling leaves project files (`.kxmd/`) and the hub database in place.

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `kxmd: command not found` after the npm install | The npm global `bin` directory is not on `PATH` | Run `"$(npm prefix --global)/bin/kxmd" completion install`, then restart the shell |
| npm warns `EBADENGINE` | Node.js is older than 22.19, or is 23 | Install Node.js 22.19 or newer on 22.x, or 24 or newer |
| The `kxmd_*` tools do not appear in Claude Code | `node` is not on the `PATH` Claude Code uses, or the plugin is disabled | Check `/mcp`, `node --version` and `claude plugin list`, then run `/reload-plugins` |
| Pi update fails with `couldn't find remote ref refs/heads/master` | An old Pi checkout tracks `master` | Run `pi remove git:github.com/kontextmind/kxmd`, then install again with `@main` |

## Next steps

- Connect Claude Code to a hub: [Quick start: Claude Code](quickstart-claude-code.md)
- Connect two Pi agents: [Quick start: Pi](quickstart-pi.md)
- Run a workflow: [Run your first workflow](first-workflow.md)
- Every `kxmd` command: [CLI reference](../reference/cli-reference.md)
