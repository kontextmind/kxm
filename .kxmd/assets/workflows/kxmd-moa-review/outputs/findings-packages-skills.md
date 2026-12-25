# Findings: packages, extensions, skills

## Current surfaces (too many names)

| Surface | Name today | Should be |
|---|---|---|
| npm package | `@kontextmind/kxmd` | keep until a real 0.5 rename |
| bin | `kxmd`, `kxmd-hub`, `kxmd-worker` | `kxmd` only; hub/worker via `kxmd mesh hub` / `kxmd agent worker` |
| Claude plugin | `kxmd` | `kxmd` (core) + later `kxmd` add-on for non-localhost |
| Pi extension path | `plugins/kxmd/src/extension.ts` | same folder until split |
| Skill | `plugins/kxmd/skills/kxmd` | `kxmd` operator skill + `kxmd` peer-protocol skill |
| Env | `KXMD_*` | keep (compat); document as mesh transport, not CLI name |

## Local vs mesh

SSSF already had two backends (`claude_code` vs `pi`) per agent. kxmd should have two **hosts**:

| Host | Hub | Skill load |
|---|---|---|
| `local` | `127.0.0.1:7331` | extension + operator skill |
| `mesh` | non-loopback + `NEURO_MESH=1` | same + mesh skill + auth |

`host.json` on PayK12 records this but nothing reads it yet. CLI `hostMode()` sniffs the hub URL instead. Pick one: file or URL, not both.

## Skill rewrite (owed)

The skill still starts “Call `kxmd_list`”. Add a front-matter section:

1. If the user is an operator → `kxmd …`
2. If you are a peer agent → `mesh_*`
3. Envelopes: always `kxmd.worker-result.v1`

Until that lands, every Pi worker taught by the skill will ignore the CLI we just built.

## Dist / install

`scripts/kxmd.mjs` runs `dist/cli.js`. Source `cli.ts` has Commander; **generated dist may be the old `pi-mesh` parser**. Release path is broken until `npm run build` and `check:generated`.

## Critic recommendation

Do not split neuro / neuro-mesh packages this week. Rename user-facing strings and skill first. Package split is a 0.5 that will churn Claude marketplace install instructions twice.
