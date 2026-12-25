# Access

Read from `.kxmd/roles/writer.yaml`, `.kxmd/roles/planner.yaml`,
`.kxmd/roles/reviewer-arch.yaml`, `.kxmd/roles/reviewer-cli.yaml`,
`plugins/kxmd/src/role.ts`, `plugins/kxmd/src/commands.ts`,
`plugins/kxmd/src/harness.ts`, and `plugins/kxmd/src/project-config.ts`.

The four principals in this checkout are the v2 role files under `.kxmd/roles/`:
`writer.yaml`, `planner.yaml`, `reviewer-arch.yaml`, and `reviewer-cli.yaml`.
None of those files sets `tools`. `listRoles` in `plugins/kxmd/src/role.ts`
sets `toolsCount` from `tools.allow.length` and does not apply the list.

`isToolAllowed` in `plugins/kxmd/src/commands.ts` enforces `preset: read-only`
by denying mutating `kxmd_*` tools. `oneShotReadOnlyArgs` and
`oneShotWriterArgs` in `plugins/kxmd/src/harness.ts` are the harness argument
sets. Edit arguments exist for `pi`, `omp`, and `grok`. Other harnesses stay
on the read-only set. A live write step without an edit profile hands off
instead of spawning unconstrained (`unsupportedLiveWrite` in
`plugins/kxmd/src/engine.ts`).

`BUILTIN_TOOL_PRESETS` in `plugins/kxmd/src/project-config.ts` is
`coordinator`, `read-only`, `workspace-writer`, and `tests-writer`.

```yaml
--8<-- "architecture/access-schema.yaml"
```

## Related

- [Authentication](authentication.md)
- [Agent path](agent-path.md)
