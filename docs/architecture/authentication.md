# Authentication

Read from `plugins/kxmd/src/harness.ts`, `plugins/kxmd/src/cli.ts`, and
`python/kxmd-control/src/kxmd_control/auth.py`.
`kxmd harness list` runs `probeHarnesses` (`cmdHarnessList` in
`plugins/kxmd/src/cli/project.ts`). For each detected harness that has
`authArgs`, `probeEntry` runs that command and `interpretAuth` reads the
output. KXMD does not store provider credentials. The probe only classifies
the harness command's own stdout.

| Harness | Probe command | Logged-in signal in this file |
| --- | --- | --- |
| Pi | no `authArgs` on the catalog entry | `authenticated` stays null with `auth_context_required`. A separate assignment probe can run `pi auth check`. |
| Claude | `auth status` | JSON `loggedIn: true`, method `claude.ai` or `api-key` |
| Codex | `login status` | `Logged in using ChatGPT` or `Logged in using an API key` |
| Grok | `models` | exact line `You are logged in with grok.com.` |
| Kimi | `provider list` | a line containing `managed:kimi`, `type=kimi`, or `Default model:` |
| agy | `models` | a model row matched by `AGY_MODEL_ROW`, method `antigravity-oauth` |
| omp | `models --json` | success, and a non-empty `models` array when JSON parses |
| deepseek | no `authArgs` | `authenticated` stays null with `auth_unknown` |

`kxmd auth` in `plugins/kxmd/src/cli.ts` is `kxmd auth token`. It inspects,
issues, or clears the local session token file. That token is a KXMD session
token, not a provider key. Provider logins stay in each harness.

The MG1 Python control API uses a separate Authentik boundary. It accepts only
RS256 tokens whose issuer and audience match its configured values, whose
`exp` is present and unexpired, and whose `kxmd_actor` is `user` or `runner`.
A token without `exp` is rejected.
The signed subject and actor kind must match
an explicit tenant membership; a user membership never authorizes a runner
token with the same subject. Only a user can create a tenant. The API does not
store the bearer token.

## Related

- [Access](access.md)
- [Harness routing](../reference/harness-routing.md)
