# Agent path

Read from `plugins/kxmd/src/cli/project.ts`, `plugins/kxmd/src/engine.ts`,
`plugins/kxmd/src/worktree-witness.ts`, and `plugins/kxmd/src/oneshot-producer.ts`.

`kxmd run` resolves the project from the current directory and posts
`POST /v1/runs` to the Runtime supervisor (`cmdKxmdRun`). The response names
`kxmd runs drive <runId> --wait` as the next step. Drive posts
`POST /v1/runs/<runId>/drive` and later reads the drive receipt. The
supervisor's producer is the one-shot producer registered from
`plugins/kxmd/src/oneshot-producer.ts`. Around a live spawn, the engine takes
a checkout fingerprint, invokes the producer, then fingerprints again
(`captureWorktreeWitness` and `applyAuthoringWitness`). A write step that
does not change the tree cannot stay `passed`. A read-only step that changes
the tree cannot stay `passed`.

The one-shot producer appends length guidance before the JSON outcome suffix.
`outputStyle: terse` (the default for a new dispatch) tells a writer not to
restate the task, narrate steps, or shorten code and diffs, and tells
`reviewer-arch` and `reviewer-cli` to report findings as bullets with
`file:line` while keeping every required finding field. `outputStyle: default`
omits that paragraph and leaves the outcome suffix, including its concise
summary, unchanged. Set it on the role or on the workflow. A workflow value
overrides the role and is pinned with the compiled plan, so one run can be
compared with another. The routing record stores `outputStyle`, and
`kxmd routing report` groups on it and shows median `tokensOut`.

When the step's role lists the failure on `policy.fallback.onError`, a
walkable producer error is redispatched on the next admitted route before the
attempt settles. The engine records `routing.route_switched` and logs
`route_switch`. An empty or absent list does not take this path.

```mermaid
sequenceDiagram
  participant CLI as kxmd CLI
  participant Sup as Runtime supervisor
  participant Eng as engine
  participant Har as harness process
  CLI->>Sup: "POST /v1/runs"
  CLI->>Sup: "kxmd runs drive"
  Sup->>Eng: "producer dispatch"
  Eng->>Eng: "fingerprint before spawn"
  Eng->>Har: "one-shot harness"
  Har-->>Eng: "producer result"
  Eng->>Eng: "fingerprint after spawn"
  Eng-->>CLI: "drive receipt"
```

## Related

- [Platform](platform.md)
- [First workflow](../start/first-workflow.md)
