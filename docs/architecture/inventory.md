# Surfaces

Read from `plugins/kxmd/src/cli.ts`, `plugins/kxmd/src/config-editor.ts`,
`plugins/kxmd/src/extension.ts`, `scripts/kxmd-hub.mjs`,
`plugins/kxmd/src/hub.ts`, `plugins/kxmd/src/runtime-supervisor.ts`,
`plugins/kxmd/src/runtime-paths.ts`, `plugins/kxmd/src/mcp-server.ts`,
`plugins/kxmd/src/oneshot-producer.ts`, `plugins/kxmd/src/studio-layout.ts`,
`plugins/kxmd/src/cli/types.ts` (`workspaceDirs`),
`plugins/kxmd/src/local-snapshot.ts`, `scripts/kxmd-worker.mjs`, and
`python/kxmd-control/src/kxmd_control/{api,registry}.py`.

| Surface | Started by | Listener or path | Store it owns | Defining file |
| --- | --- | --- | --- | --- |
| `kxmd` CLI | `node scripts/kxmd.mjs` or the installed bin | no listener | none | `plugins/kxmd/src/cli.ts` |
| Configuration editor | `kxmd config edit --scope project\|user`; OMP/Pi `/kxmd config` uses project scope | `.kxmd/config.yaml` or the user `config.yaml` | the selected config file; only bounded non-secret scalar fields | `plugins/kxmd/src/config-editor.ts` |
| Hub | `kxmd hub start` via `scripts/kxmd-hub.mjs` | `127.0.0.1:7331` | `.kxmd/state/kxmd.db` under the workspace state dir | `plugins/kxmd/src/hub.ts` |
| Hub credentials | written when the hub starts | `hub-env.json` under the user state root | that JSON file, not SQLite | `plugins/kxmd/src/hub-env.ts` |
| Hub cloud binding | `kxmd hub bind <url> --cloud --token-env/--token-command` | no listener; writes the binding record and never stores the token | binding record; token stays in the named env or command | `plugins/kxmd/src/cli/hub.ts` |
| Runtime supervisor | `kxmd runtime` / `scripts/kxmd-runtime-supervisor.mjs` | `127.0.0.1` and the requested port, or ephemeral | registry and event stores below | `plugins/kxmd/src/runtime-supervisor.ts` |
| Runtime registry | opened by the supervisor | `runtime/registry.db` under the user state root | `registry.db`. A lane worktree registers under its project: same project id, its own control root, `lane_of` set. A registering root is the primary worktree when its git common dir is `<root>/.git`; if that primary registers while the live home row is not primary, the primary becomes the home row and every other live row of that repository becomes its lane. | `plugins/kxmd/src/runtime-paths.ts` |
| Runtime event store | opened by the supervisor | `runtime/projects/<key>/run-events.db` | `run-events.db`. `kxmd improve report` and `kxmd routing report` read the home store and every lane store for the registered project id through one read-only query of `registry.db` (`plugins/kxmd/src/improve-sources.ts`). An absent registry, or a checkout that is not registered, reads only that checkout's own store. Paths come from the stored project keys. | `plugins/kxmd/src/runtime-paths.ts` |
| MCP server | Claude plugin or stdio launch | stdio | none | `plugins/kxmd/src/mcp-server.ts` |
| One-shot harness | supervisor producer | child process, no listener | none | `plugins/kxmd/src/oneshot-producer.ts` |
| Pi worker | `kxmd agent worker` | no HTTP listener in `scripts/kxmd-worker.mjs` | none of its own | `scripts/kxmd-worker.mjs` |
| Studio | `kxmd studio serve` | `127.0.0.1:4242` | none; `/api/control/account` is a bounded relay to the configured control API | `plugins/kxmd/src/studio-layout.ts` |
| Python control API | ASGI server loading `kxmd_control.api:app` | deployment-selected; the package declares no network default | `kxmd_registry` in the fixed `kxmd` PostgreSQL database and the configured tenant artifact root | `python/kxmd-control/src/kxmd_control/api.py` |
| Workspace config | `workspaceDirs` | `.kxmd/config`, or `KXMD_CONFIG_DIR` | files in that directory | `plugins/kxmd/src/cli/types.ts` |
| Workspace logs | `workspaceDirs` | `.kxmd/logs`, or `KXMD_LOGS_DIR` | log files | `plugins/kxmd/src/cli/types.ts` |
| Workspace assets | `workspaceDirs` | `.kxmd/assets`, or `KXMD_ASSETS_DIR` | asset files | `plugins/kxmd/src/cli/types.ts` |
| Workspace state | `workspaceDirs` | `.kxmd/state`, or `KXMD_STATE_DIR` | `kxmd.db` when the hub uses this directory | `plugins/kxmd/src/cli/types.ts` |
| Lane registry | `kxmd lane create` | no listener | `lanes.json` under the workspace state dir | `plugins/kxmd/src/cli/lanes.ts` |
| Landing | `kxmd land` via `scripts/pr-land.mjs` | no listener | `land-release-context.json` and `land-phases-before.json` under `.kxmd/logs` | `scripts/pr-land.mjs` |
| Assignment runner entry | `kxmd assign <verb>` | no listener | none; the runner writes task records | `plugins/kxmd/src/cli/assign.ts` |
| Docs site | `kxmd docs serve` via `ops/docs-site/serve.py` | the tailnet IPv4 from `tailscale ip -4` and one port; refuses any other address | none; serves the built `site/` | `ops/docs-site/serve.py` |

On macOS the user state root is `Library/Application Support/KXMD` under the
home directory (`kxmdUserStateRoot` in `plugins/kxmd/src/bindings.ts`). Windows
uses `AppData/Local/KXMD`. Other platforms use `$XDG_STATE_HOME/kxmd` or
`.local/state/kxmd`. `KXMD_STATE_HOME` overrides that root when it is absolute.
The tracker mentions `docs/operations.md` for the six backup roots. That page
indexes the operations guides and links the six roots to
[Backup and restore](../operations/backup-and-restore.md). It also holds
[Cross-box peer attach](../operations.md#cross-box-peer-attach).

## Related

- [Platform](platform.md)
- [Backup and restore](../operations/backup-and-restore.md)
