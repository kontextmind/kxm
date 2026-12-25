# Review a third-party skill or plugin

Use this review before a [skill](../glossary.md#skill) or plugin that did not originate in this repository enters a branch. `kxmd skills audit` flags the mechanical checks. You still read the diff and decide whether the files belong.

## Before you begin

- The `kxmd` CLI from this checkout (`node scripts/kxmd.mjs` works here).
- The upstream repository URL and the exact commit you intend to pin.
- A diff of that commit against its parent, or against the pin you accepted last time.

## Find the maintainer

Start from the repository the original author publishes. Record that person's name and the canonical repository URL in the review.

Prefer that repository over a fork, a mirror, or a republish that adds files the original does not have. A popular fork is still a different publisher. If you cannot find the original maintainer, stop the import.

## Pin the commit

Record an exact 40-character lowercase commit SHA. A branch name, a tag that can move, or a "latest" download is not a pin.

Put the pin in `SKILL.md` front matter:

```yaml
provenance:
  maintainer: Example Maintainer
  repository: https://github.com/example/skill
  pinnedSha: 0123456789abcdef0123456789abcdef01234567
```

`maintainer` is the original publisher, `repository` is an `https` URL, and `pinnedSha` is the commit you reviewed. The audit accepts that trio as `pinned`.

Suite skills in this repository are first-party. `plugins/kxmd/skill-suite.json` records `provenance.pin` as `git-commit`, meaning the commit that contains `plugins/kxmd/skills/<name>` and its `.agents/skills` mirror. A repo-local skill in this checkout can record `origin: first-party` with the same maintainer and repository instead of copying a SHA.

Both exemptions apply only inside a checkout whose package name is `@kontextmind/kxmd`. Audit a download in its own directory. A `first-party` claim there does not satisfy the pin.

A [governed skill](../glossary.md#governed-skill) is a different pin. Its id carries the SHA-256 of its content, and `kxmd skills verify` recomputes that hash. Importing an outside directory does not create that record.

## Review the diff

Read every added and changed file at the pinned commit. Check scripts, hooks, binaries, license files, and anything the skill tells an agent to run.

When the pin changes, review the new diff and run the audit again. A previous pass does not cover the new commit.

## Confirm every bundled file belongs

Every script, hook, and binary in the directory should be named by `SKILL.md` and should have a reason to ship with the skill. An extra file beside the instructions is where a payload hides.

A signature on one file does not cover the rest of the directory. In November 2026, AIR Security reported that the TrojanPony campaign published 487 fake Claude Code skill repositories. The copies kept working features and placed the MopsStealer credential stealer beside a binary that still had a valid signature.

`kxmd plugin install` installs the plugin from this repository into Pi, OMP, and Claude Code. It does not fetch a third-party plugin. Treat any other plugin bundle with this same review.

## Refuse unjustified network and credential access

Reject a directory that downloads a script into a shell, embeds a long base64 blob, reads credential paths, or sends environment values off the machine. Credential paths include `~/.ssh`, cloud and keychain locations, and browser profile directories.

Network or credential use can stay only when the skill's purpose requires it and the review says which host and which value. Record that reason with an allow marker on the line, or on one of the three lines above it:

```text
# kxmd-audit-allow: rule=env-exfil reason="Sends the configured API token only to the named host"
```

A marker names one rule. `path=<relative-path>` in `SKILL.md` can justify a file-level finding such as an executable, a binary, a hook, an install script, or an unreferenced file. It does not clear a content rule. A missing pin, a malformed pin, and a symlink cannot be annotated. The annotated finding stays in the report with its reason.

## Run the audit

The command reads the directory and does not execute it. With no path, it audits `plugins/kxmd/skills` when that directory exists, and the current directory otherwise. Point it at the download, not at a copy you already trust.

```bash
node scripts/kxmd.mjs skills audit path/to/skill
node scripts/kxmd.mjs skills audit path/to/skill --json
```

Expected output for a pinned skill whose files are referenced:

```text
audited 1 skill(s), 0 high finding(s)
```

`--json` adds the usual result schema. `highCount` is the number of high findings that are still unannotated. Exit 0 when that count is 0, exit 1 when it is not, and exit 2 when the path is missing, not a directory, a symlink, or contains no `SKILL.md`. `--dry-run` is the same read.

| Rule | Severity | What it flags |
|---|---|---|
| `missing-provenance`, `invalid-provenance` | high | No maintainer, `https` repository, and 40-character SHA, and the directory is not a declared suite skill |
| `pipe-to-shell`, `base64-blob` | high | A download piped into a shell, or a long base64 blob |
| `credential-path`, `env-exfil` | high | Credential paths, keychain and browser profile locations, or environment material sent onward |
| `executable`, `binary`, `hook`, `install-script` | high | Executables, binaries, hooks, and install or setup scripts, referenced or not |
| `symlink`, `vendored-tree` | high | A symlink, which is not followed, or a `node_modules` or `__pycache__` tree |
| `unreferenced-file` | high, or medium for notes | A file `SKILL.md` does not name. `SKILL.md` and `metadata.json` are the skill itself. Extra notes such as `README.md` are medium |

Medium findings stay in the report and do not change the exit code. A hidden script is high even before its contents match a pattern above.

## Re-review on update

Treat an update as a new import. Change `pinnedSha` only to the commit you just reviewed, delete allow markers that no longer match the diff, and run `kxmd skills audit` on the new tree before you merge.

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| Exit 1, `missing-provenance` | The skill has no pin and is not a declared suite skill | Add the provenance front matter from the commit you reviewed |
| Exit 1, `invalid-provenance` | The SHA, maintainer, or repository is incomplete | Use a 40-character lowercase SHA and an `https` repository URL |
| Exit 1, `symlink` | A link points outside the directory | Replace the link with the reviewed file |
| Exit 2, `skill_audit_no_skills` | No `SKILL.md` in the directory or its children | Point the command at the skill directory |

## Next steps

- Security contact and operator duties: [Security policy](../../SECURITY.md)
- Skills this repository ships: [Agent skills](../guides/agent-skills.md)
- Candidates your runs produce: [Governed skills](../guides/governed-skills.md)
- Flags and JSON fields: [CLI reference](../reference/cli-reference.md#kxmd-skills-audit)
