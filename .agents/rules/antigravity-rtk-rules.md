# RTK - Rust Token Killer (Google Antigravity)

**Usage**: Token-optimized CLI proxy for shell commands.

## Rule

Always prefix **sandboxed** shell commands with `rtk` to minimize token consumption.

## Exemption: Unsandboxed (`BypassSandbox: true`) Commands

Never wrap `BypassSandbox: true` commands in `rtk`, wrapper binaries (`env`, `sudo`, `timeout`, `xargs`, `eval`), or shell chains (`&&`, `;`, `||`, `$VAR`, `${VAR}`, `$(...)`, or backticks). Invoke the target binary directly so prefix-based approval allowlisting works:

- `git -C <repo-path> ...`
- `gh pr create --repo <org/repo> --base main --head <branch> --title "<plain ASCII>" --body-file /tmp/kxmd-pr-<repo>.md`
- `/Users/eddieflores/source/kxmd/kxmd-core/python/.venv/bin/python <checked-in-script>.py ...`

Always pass PR descriptions via `--body-file /tmp/kxmd-pr-<repo>.md` with a plain ASCII `--title` instead of inline multi-line `--body` strings or backticks.

Examples:

```bash
rtk git status
rtk cargo test
rtk ls src/
rtk grep "pattern" src/
rtk find "*.rs" .
rtk docker ps
rtk gh pr list
```

## Meta Commands

```bash
rtk gain              # Show token savings
rtk gain --history    # Command history with savings
rtk discover          # Find missed RTK opportunities
rtk proxy <cmd>       # Run raw (no filtering, for debugging)
```

## Why

RTK filters and compresses command output before it reaches the LLM context, cutting up to 90% of the bash output on common operations. Always use `rtk <cmd>` instead of raw commands.
