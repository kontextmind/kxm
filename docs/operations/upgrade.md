# Upgrade KXMD

Move the `kxmd` CLI, the hub, the Runtime, and the Claude Code or Pi integrations to a new release, and roll back if the new release misbehaves. This page is for operators. KXMD stores have no migrations, so the order of steps matters more than usual.

## Before you begin

- Protected storage for a full backup; see [Back up and restore KXMD](backup-and-restore.md).
- A window in which the hub, the Runtime supervisor and long-lived workers may stop.
- The GitHub CLI (`gh`, signed in), only when `update.yaml` sets `source: github`. When `gh` is not installed, that command downloads the same `kxmd-<version>.tgz` with curl and still checks the release sha256 before installing. Without a working `kxmd` either, use the curl commands in [Update the CLI without gh](#update-the-cli-without-gh).

## Check for an update

```bash
kxmd update --check
```

Expected output when a newer release exists:

```text
kxmd 0.7.1 → 0.7.2 available · kxmd update
```

From a source checkout, the check makes no network call and reports the checkout instead:

```text
kxmd 0.7.1 (running from source at /work/kxmd)
```

The check reads `update.yaml` under the user state root. Its `source` is `npm` by default; `github` (release tarballs) is also accepted. When the working directory is this repository, `kxmd update --kxmd` installs the local files instead of fetching. See [Updater settings](../reference/config-reference.md#updater-settings-kxmdupdatev1). Add `--json` to see the install kind KXMD detected.

## Stop the services and back up

Stop everything that holds a KXMD database open, in this order, and confirm each one is down:

```bash
kxmd runtime stop
kxmd hub stop            # also stops long-lived workers that recorded PID claims
kxmd runtime status      # expect "runtime supervisor is not running"
```

Pause service-manager restarts and background hub starts (`hub.autoStart`) until the upgrade finishes. An old process that keeps running against a store the new release rewrites, or a new process that opens an old store, fails closed at best.

Then take the stopped-state backup in [Back up everything else](backup-and-restore.md#back-up-everything-else), and record the current version with `kxmd --version`.

## Upgrade the CLI

Use the path that matches how KXMD was installed. `kxmd update --kxmd` applies an update only for a global npm install; for every other install kind it exits `2` and prints the command to use instead.

| Install kind | Upgrade with |
|---|---|
| Global npm install | `kxmd update --kxmd` (npm registry, or GitHub tarball with `source: github`), or `npm install --global --omit=peer @kontextmind/kxmd@latest` |
| Pi package | `pi update` |
| Claude Code marketplace plugin | Reinstall the plugin; see the plugin note below |
| Project dependency | `npm install @kontextmind/kxmd@latest` in that project |
| Source checkout | `git pull`, then `npm ci` |

`kxmd update --kxmd` refuses to install a GitHub release that does not publish a SHA-256 digest for its tarball (`release_digest_missing`) or whose download does not match it (`release_digest_mismatch`). When `gh --version` fails, the download step is `curl --fail --silent --show-error --location` against `https://github.com/kontextmind/kxmd/releases/download/v<version>/kxmd-<version>.tgz`, and the digest check is unchanged. Preview the steps first:

```bash
kxmd update --kxmd --dry-run
```

### Update the CLI without gh

On a host that has neither `gh` nor a working `kxmd`, download the release tarball and check the digest printed on the GitHub release before installing:

```bash
version=0.7.166
curl --fail --silent --show-error --location \
  --output "kxmd-${version}.tgz" \
  "https://github.com/kontextmind/kxmd/releases/download/v${version}/kxmd-${version}.tgz"
sha256sum "kxmd-${version}.tgz"
npm install --global --omit=peer "./kxmd-${version}.tgz"
```

Refuse a tarball whose sha256 does not match the release asset digest.

### Update harnesses and plugins

Bare `kxmd update` (same as `--all`) runs detected harness `--self` updaters first, then the kxmd package, then extensions and models; `--kxmd` alone updates only kxmd. Narrow it with a harness id and one scope:

```bash
kxmd update --dry-run               # plan every detected harness
kxmd update pi --extensions         # pi update --extensions
kxmd update claude --extensions     # claude plugin update kxmd -y (user scope); see the note below
kxmd update pi --models             # refresh Pi model catalogs
```

> [!IMPORTANT]
> The release job sets the plugin's version only inside its build and never commits it, so the plugin's version never changes. Claude Code installs new plugin code only when that version changes, so `claude plugin update` (and `kxmd update claude --extensions`, which runs it) reports "already at the latest version" and keeps the old copy. Reinstalling is the upgrade path: follow [Update the plugin](../start/quickstart-claude-code.md#update-the-plugin).

## Start and verify

1. Start the hub (or its service), then the Runtime with `kxmd runtime start`. Restart workers too. Do this after the upgrade and again before `kxmd hub bind --cloud`, so an older supervisor does not keep a binding it cannot read.
2. Check `kxmd hub view`, `/ready` and `/metrics`.
3. Check `kxmd runtime status` until every project reports `ok` or `no_hub`.
4. Send one request between two agents and read one Runtime run with `kxmd runs status <run-id>`.
5. Restart long-lived workers and reload Claude Code (`/reload-plugins`) so every agent runs the matching release.

## Understand schema changes

Each store records a schema version. Hub stores and Runtime event stores are never upgraded in place. The Runtime registry copies schema 1 forward to schema 2 and keeps every existing row.

| Store | Location | Created by |
|---|---|---|
| Hub store | `.kxmd/state/kxmd.db` (`KXMD_DATA_PATH`) | `kxmd hub start` |
| Runtime registry | `runtime/registry.db` under the user state root | The Runtime supervisor |
| Run event store | `runtime/projects/<key>/run-events.db` under the user state root | The Runtime supervisor |

- A store **newer** than the running release refuses to open (`runtime_schema_newer`). Do not delete it; run the release that created it, or upgrade.
- A hub store or event store **older** than the running release also refuses to open (`runtime_schema_outdated`), and the error names the store. There is no migration for those stores. A registry at schema 1 opens, and its rows stay.

When a release changes a schema, either stay on the old release, or accept a fresh store: stop the owner, move the old file aside (keep it with your backup), and start the owner, which re-creates it. `kxmd init` rebuilds no database. A fresh hub store loses message and workflow history; a fresh Runtime store loses local run history. Check the changelog for schema changes before you upgrade.

> [!CAUTION]
> Deleting a store is irreversible for the history it holds. Move it aside instead, and keep the pre-upgrade backup until the new release has run cleanly.

## Roll back

1. Stop the Runtime, the hub and the workers.
2. Reinstall the earlier release the same way you upgraded (for npm, `npm install --global --omit=peer @kontextmind/kxmd@<version>`).
3. Restore the pre-upgrade backup of every store the new release touched. Never open a newer-schema store with an older release.
4. Start and verify as above.

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| `install_kind_source` or `install_kind_<kind>` from `kxmd update --kxmd` | KXMD was not installed with a global npm install | Use the command from the table above |
| `release_digest_missing` or `release_digest_mismatch` | The GitHub release has no or a different digest | Wait for a published release, or install from npm |
| `kxmd_update_config_invalid` | `update.yaml` has an unknown field or a wrong type | Fix it; only `schema`, `auto` and `source` are allowed |
| The hub refuses to start with `runtime_schema_outdated`, or a Runtime project reports that its store is not readable | The store predates this release | Roll back, or move the store aside and start fresh |
| Claude still runs the old plugin | Releases never change the plugin's version, so an update keeps the cached copy | Reinstall as [Update the plugin](../start/quickstart-claude-code.md#update-the-plugin) describes |

## Next steps

- Confirm the service is healthy: [Monitor KXMD](monitoring.md)
- Recover from a failed upgrade: [Back up and restore KXMD](backup-and-restore.md)
- Every `kxmd update` flag: [CLI reference](../reference/cli-reference.md#kxmd-update)
