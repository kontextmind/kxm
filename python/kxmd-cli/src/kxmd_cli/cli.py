#!/usr/bin/env python3
"""kxmd — unified platform & agent workflow CLI.

Manages hosted KXMD workspaces and embeds the TypeScript/SQLite KXMD agent
module using one shared credential/config directory (~/.config/kxmd).
Environment overrides:
  KXMD_KEY             API key (overrides key= in ~/.config/kxmd/config)
  KXMD_API             Platform API base URL (default: https://kxmd.dev)
  KXMD_CONFIG_DIR      Config directory override (default: ~/.config/kxmd)
  KXMD_USER_CONFIG_DIR Alternate config directory override
  KXMD_RUNTIME_CLI     Path to embedded KXMD CLI dist/cli.js or executable
"""

from __future__ import annotations

import getpass
import json
import os
import re
import shutil
import stat
import subprocess
import sys
import tempfile
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

DEFAULT_API = "https://kxmd.dev"
CLI_VERSION = "0.7.231"
HARNESS_BINARIES = ("opencode", "claude", "codex", "grok", "agy", "kimi")

# Commands owned by the embedded KXMD agent/workflow module.
KXMD_MODULE_VERBS = frozenset({
    "init",
    "dash",
    "status",
    "workflow",
    "workflows",
    "run",
    "runs",
    "drive",
    "peer",
    "peers",
    "send",
    "task",
    "tasks",
    "role",
    "harness",
    "plugin",
    "skills",
    "context",
    "memory",
    "explain",
    "trust",
    "lane",
    "hub",
    "studio",
    "config",
    "assign",
    "land",
    "supervise",
    "improve",
    "models",
    "route",
    "gate",
    "signal",
    "goal",
    "suggest",
    "session",
    "auth",
    "completion",
    "state",
    "browser",
    "browser-bridge",
    "remote",
})


def _base_home(env: dict[str, str] | os._Environ[str] | None = None) -> Path:
    source = os.environ if env is None else env
    home_env = (source.get("HOME") or "").strip()
    if home_env:
        candidate = Path(home_env).expanduser()
        if candidate.is_absolute():
            return candidate.resolve()
    return Path.home()


def _legacy_config_dir(env: dict[str, str] | os._Environ[str] | None = None) -> Path:
    source = os.environ if env is None else env
    xdg = (source.get("XDG_CONFIG_HOME") or "").strip()
    base = Path(xdg).expanduser().resolve() if xdg else (_base_home(source) / ".config")
    return base / "kxmd"


def _v2_home_info(env: dict[str, str] | os._Environ[str] | None = None) -> dict[str, Any]:
    source = os.environ if env is None else env
    explicit_home = (source.get("KXMD_HOME") or "").strip()
    if explicit_home:
        home_path = Path(explicit_home).expanduser().resolve()
        return {
            "home": str(home_path),
            "active": True,
            "state_sqlite_present": (home_path / "state.sqlite").is_file(),
        }
    home_path = _base_home(source) / ".kxmd"
    sqlite_present = (home_path / "state.sqlite").is_file()
    cfg_present = (home_path / "config").is_file()
    return {
        "home": str(home_path),
        "active": bool(sqlite_present or cfg_present),
        "state_sqlite_present": sqlite_present,
    }


def config_dir(env: dict[str, str] | os._Environ[str] | None = None) -> Path:
    source = os.environ if env is None else env
    explicit = (source.get("KXMD_CONFIG_DIR") or source.get("KXMD_USER_CONFIG_DIR") or "").strip()
    if explicit:
        return Path(explicit).expanduser().resolve()
    v2 = _v2_home_info(source)
    if v2["active"]:
        return Path(v2["home"])
    return _legacy_config_dir(source)


def config_file(env: dict[str, str] | os._Environ[str] | None = None) -> Path:
    return config_dir(env) / "config"


def _parse_config_file(path: Path) -> dict[str, str]:
    out: dict[str, str] = {}
    for line in path.read_text(encoding="utf-8", errors="replace").splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith("#") or "=" not in stripped:
            continue
        k, v = stripped.split("=", 1)
        out[k.strip()] = v.strip()
    return out


def read_config_map(env: dict[str, str] | os._Environ[str] | None = None) -> dict[str, str]:
    path = config_file(env)
    if path.exists():
        return _parse_config_file(path)
    source = os.environ if env is None else env
    explicit = (source.get("KXMD_CONFIG_DIR") or source.get("KXMD_USER_CONFIG_DIR") or "").strip()
    if not explicit:
        legacy = _legacy_config_dir(source) / "config"
        if legacy != path and legacy.exists():
            return _parse_config_file(legacy)
    return {}


def write_config_map(values: dict[str, str], env: dict[str, str] | os._Environ[str] | None = None) -> Path:
    cdir = config_dir(env)
    cdir.mkdir(parents=True, exist_ok=True, mode=0o700)
    try:
        os.chmod(cdir, 0o700)
    except OSError:
        pass
    target = cdir / "config"
    lines = [f"{k}={v}" for k, v in values.items() if v != ""]
    body = ("\n".join(lines) + "\n") if lines else ""
    fd, tmp_name = tempfile.mkstemp(prefix=".config-", dir=str(cdir))
    try:
        os.write(fd, body.encode("utf-8"))
        os.close(fd)
        try:
            os.chmod(tmp_name, 0o600)
        except OSError:
            pass
        os.replace(tmp_name, target)
    except Exception:
        try:
            os.close(fd)
        except OSError:
            pass
        try:
            os.unlink(tmp_name)
        except OSError:
            pass
        raise
    try:
        os.chmod(target, 0o600)
    except OSError:
        pass
    return target


def resolve_api_base(api_override: str | None = None, env: dict[str, str] | os._Environ[str] | None = None) -> str:
    source = os.environ if env is None else env
    if api_override:
        return api_override.rstrip("/")
    env_api = (source.get("KXMD_API") or "").strip()
    if env_api:
        return env_api.rstrip("/")
    cfg_api = read_config_map(source).get("api", "").strip()
    if cfg_api:
        return cfg_api.rstrip("/")
    return DEFAULT_API


def origin(url: str) -> tuple[str, str, int | None]:
    parts = urllib.parse.urlsplit(url)
    scheme = parts.scheme.lower()
    host = (parts.hostname or "").rstrip(".").encode("idna").decode("ascii").lower()
    port = parts.port if parts.port is not None else {"http": 80, "https": 443}.get(scheme)
    return scheme, host, port


def clean(value: Any) -> Any:
    if isinstance(value, str):
        value = value.replace("\r\n", "\n").replace("\r", "\n")
        return "".join(c for c in value if c in "\n\t" or (ord(c) >= 0x20 and not (0x7F <= ord(c) <= 0x9F)))
    if isinstance(value, list):
        return [clean(v) for v in value]
    if isinstance(value, dict):
        return {k: clean(v) for k, v in value.items()}
    return value


class RedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        old = origin(req.full_url)
        new = origin(urllib.parse.urljoin(req.full_url, newurl))
        if old[0] == "https" and new[0] == "http":
            raise urllib.error.HTTPError(newurl, code, "refusing HTTPS-to-HTTP redirect", headers, fp)
        redirected = super().redirect_request(req, fp, code, msg, headers, newurl)
        if redirected is not None and old != new:
            for stored in (redirected.headers, redirected.unredirected_hdrs):
                for header in list(stored):
                    if header.lower() == "x-platform-key":
                        del stored[header]
        return redirected


OPENER = urllib.request.build_opener(RedirectHandler())


def resolve_key_info(env: dict[str, str] | os._Environ[str] | None = None) -> tuple[str | None, str]:
    source = os.environ if env is None else env
    env_key = (source.get("KXMD_KEY") or "").strip()
    if env_key:
        return env_key, "env"
    file_key = read_config_map(source).get("key", "").strip()
    if file_key:
        return file_key, "file"
    return None, "missing"


def key(env: dict[str, str] | os._Environ[str] | None = None) -> str:
    value, _ = resolve_key_info(env)
    if value:
        return value
    sys.exit(f"no API key: run `kxmd login`, set KXMD_KEY, or write key=… in {config_file(env)}")


def call(
    method: str,
    path: str,
    body: dict[str, Any] | None = None,
    *,
    api_base: str | None = None,
    api_key: str | None = None,
    env: dict[str, str] | os._Environ[str] | None = None,
) -> dict[str, Any]:
    base = resolve_api_base(api_override=api_base, env=env)
    token = api_key if api_key is not None else key(env)
    data = json.dumps(body).encode("utf-8") if body is not None else None
    req = urllib.request.Request(
        base + path,
        data=data,
        headers={
            "X-Platform-Key": token,
            "Content-Type": "application/json" if data is not None else "text/plain",
        },
        method=method,
    )
    try:
        with OPENER.open(req, timeout=30) as resp:
            return clean(json.load(resp))
    except urllib.error.HTTPError as err:
        try:
            payload = json.load(err)
            sys.exit(f"{path}: {clean(payload.get('error', err.code))}")
        except SystemExit:
            raise
        except Exception:
            sys.exit(f"{path}: HTTP {err.code}")


def resolve_kxmd_module(env: dict[str, str] | os._Environ[str] | None = None) -> dict[str, Any]:
    source = os.environ if env is None else env
    node_bin = shutil.which("node", path=source.get("PATH"))
    node_version: str | None = None
    node_major: int | None = None
    if node_bin:
        try:
            proc = subprocess.run(
                [node_bin, "--version"],
                capture_output=True,
                text=True,
                timeout=5,
                check=False,
            )
            if proc.returncode == 0:
                node_version = proc.stdout.strip()
                raw_major = node_version.lstrip("v").split(".", 1)[0]
                if raw_major.isdigit():
                    node_major = int(raw_major)
        except OSError:
            pass

    here = Path(__file__).resolve()
    candidates: list[tuple[str, Path]] = []
    override = (source.get("KXMD_RUNTIME_CLI") or "").strip()
    if override:
        candidates.append(("env", Path(override).expanduser().resolve()))

    # Layout A: kxmd-core/python/kxmd-cli/src/kxmd_cli/cli.py
    if len(here.parents) >= 5:
        candidates.append(("repo", here.parents[4] / "plugins" / "kxmd" / "dist" / "cli.js"))
    # Layout B: kxmd-portal/public/kxmd beside sibling kxmd-core/ checkout
    if len(here.parents) >= 3:
        candidates.append(("sibling", here.parents[2] / "kxmd-core" / "plugins" / "kxmd" / "dist" / "cli.js"))
    # Layout C: hosted workspace runtime install
    candidates.append(("bot-runtime", Path("/opt/kxmd-bot-runtime/node_modules/@kontextmind/kxmd/plugins/kxmd/dist/cli.js")))

    entrypoint: str | None = None
    entrypoint_source: str | None = None
    argv_prefix: list[str] | None = None

    for label, path in candidates:
        if not path.is_file():
            continue
        if path.suffix in (".js", ".mjs", ".cjs"):
            if not node_bin:
                continue
            entrypoint = str(path)
            entrypoint_source = label
            argv_prefix = [node_bin, "--disable-warning=ExperimentalWarning", str(path)]
            break
        entrypoint = str(path)
        entrypoint_source = label
        argv_prefix = [str(path)]
        break

    module_version: str | None = None
    if argv_prefix:
        try:
            proc = subprocess.run(
                [*argv_prefix, "--version"],
                capture_output=True,
                text=True,
                timeout=8,
                check=False,
            )
            if proc.returncode == 0:
                module_version = proc.stdout.strip().splitlines()[0] if proc.stdout.strip() else None
        except (OSError, subprocess.SubprocessError):
            pass

    return {
        "node": node_bin,
        "node_version": node_version,
        "node_ok": bool(node_major is not None and node_major >= 22),
        "entrypoint": entrypoint,
        "source": entrypoint_source,
        "argv_prefix": argv_prefix,
        "version": module_version,
        "ok": bool(argv_prefix),
    }


def _print_json(data: Any) -> None:
    print(json.dumps(data, indent=2))


def _open_url(url: str) -> None:
    opener = "open" if sys.platform == "darwin" else "xdg-open"
    subprocess.call([opener, url])


def _validate_platform_key(raw: str) -> str:
    value = raw.strip()
    if not value:
        sys.exit("API key cannot be empty")
    if not value.startswith("kxmd_") or value.startswith("kxmd_llm_"):
        sys.exit("invalid API key: expected a platform key starting with kxmd_ (not kxmd_llm_)")
    return value


def _map_local_kxmd_args(cmd: str, rest: list[str]) -> list[str]:
    if cmd == "workflows" and not rest:
        return ["workflow", "definitions"]
    if cmd == "workflows":
        return ["workflow", *rest]
    if cmd == "peers" and not rest:
        return ["peer", "list"]
    if cmd == "peers":
        return ["peer", *rest]
    if cmd == "tasks" and not rest:
        return ["task", "list"]
    if cmd == "tasks":
        return ["task", *rest]
    if cmd == "drive":
        return ["runs", "drive", *rest]
    if cmd == "send":
        return ["peer", "send", *rest]
    return [cmd, *rest]


def _forward_local_kxmd(cmd: str, rest: list[str], *, as_json: bool) -> int:
    info = resolve_kxmd_module()
    prefix = info.get("argv_prefix")
    if not prefix:
        msg = "embedded kxmd module not found (install Node 22+ and @kontextmind/kxmd, or set KXMD_RUNTIME_CLI)"
        if as_json:
            _print_json({"ok": False, "error": "kxmd_module_not_found", "message": msg})
        else:
            sys.stderr.write(msg + "\n")
        return 1
    mapped = _map_local_kxmd_args(cmd, rest)
    if as_json and "--json" not in mapped:
        mapped.append("--json")
    child_env = dict(os.environ)
    child_env.setdefault("KXMD_USER_CONFIG_DIR", str(config_dir()))
    proc = subprocess.run([*prefix, *mapped], env=child_env, check=False)
    return int(proc.returncode)


def _extract_global_flags(argv: list[str]) -> tuple[list[str], str | None, str | None, bool]:
    """Extract --workspace/-w, --api, and --json while keeping subcommand args intact."""
    rest: list[str] = []
    workspace: str | None = None
    api_base: str | None = None
    as_json = False
    i = 0
    while i < len(argv):
        tok = argv[i]
        if tok == "--":
            rest.extend(argv[i + 1 :])
            break
        if tok in ("-w", "--workspace") and i + 1 < len(argv):
            workspace = argv[i + 1]
            i += 2
            continue
        if tok.startswith("--workspace="):
            workspace = tok.split("=", 1)[1]
            i += 1
            continue
        if tok == "--api" and i + 1 < len(argv):
            api_base = argv[i + 1]
            i += 2
            continue
        if tok.startswith("--api="):
            api_base = tok.split("=", 1)[1]
            i += 1
            continue
        if tok == "--json":
            as_json = True
            i += 1
            continue
        rest.append(tok)
        i += 1
    return rest, workspace, api_base, as_json


def _handle_remote_kxmd(
    ws: str,
    cmd: str,
    rest: list[str],
    *,
    api_base: str | None,
    as_json: bool,
) -> int:
    # Normalize command + subcommand for remote workspace API endpoints.
    sub = rest[0] if rest else ""
    if cmd == "status":
        d = call("GET", f"/api/workspaces/{ws}/kxmd", api_base=api_base)
        if as_json:
            _print_json(d)
        else:
            t = d.get("tenant") or {}
            print(
                f"workspace: {d.get('workspace')}  project: {t.get('project')}  "
                f"hub: {(t.get('hub') or {}).get('state')}  runtime: {(t.get('runtime') or {}).get('state')}"
            )
        return 0

    if cmd == "workflows" or (cmd == "workflow" and sub in ("", "list", "definitions")):
        d = call("GET", f"/api/workspaces/{ws}/kxmd/workflows", api_base=api_base)
        if as_json:
            _print_json(d)
        else:
            for w in d.get("workflows") or []:
                print(f"{w['id']:<24} steps={w.get('stepCount', 0)}  {w.get('description', '')}")
        return 0

    if cmd == "workflow" and sub == "add":
        wf_args = rest[1:]
        if not wf_args:
            sys.exit("usage: kxmd -w NAME workflow add ID [--template TPL | --gate CMD] [--desc TEXT]")
        body: dict[str, Any] = {"id": wf_args[0]}
        i = 1
        while i < len(wf_args):
            if wf_args[i] == "--template" and i + 1 < len(wf_args):
                body["template"] = wf_args[i + 1]
                i += 2
            elif wf_args[i] == "--gate" and i + 1 < len(wf_args):
                body["gate_command"] = wf_args[i + 1]
                i += 2
            elif wf_args[i] == "--desc" and i + 1 < len(wf_args):
                body["description"] = wf_args[i + 1]
                i += 2
            else:
                i += 1
        out = call("POST", f"/api/workspaces/{ws}/kxmd/workflows", body, api_base=api_base)
        if as_json:
            _print_json(out)
        else:
            print("workflow saved:", out.get("ok"))
        return 0

    if cmd == "run":
        if not rest:
            sys.exit("usage: kxmd -w NAME run WORKFLOW PROMPT...")
        wf = rest[0]
        prompt = " ".join(rest[1:]) or "run workflow"
        out = call("POST", f"/api/workspaces/{ws}/kxmd/runs", {"workflow": wf, "prompt": prompt}, api_base=api_base)
        if as_json:
            _print_json(out)
        else:
            r = (out.get("run") or {}).get("run") or {}
            print(f"runId: {r.get('runId')}  status: {r.get('status')}")
        return 0

    if cmd == "drive" or (cmd == "runs" and sub == "drive"):
        run_args = rest[1:] if cmd == "runs" else rest
        if not run_args:
            sys.exit("usage: kxmd -w NAME drive RUN_ID")
        run_id = run_args[0]
        out = call("POST", f"/api/workspaces/{ws}/kxmd/runs/{run_id}/drive", {}, api_base=api_base)
        if as_json:
            _print_json(out)
        else:
            print("drive:", (out.get("drive") or {}).get("status"))
        return 0

    if cmd == "runs":
        d = call("GET", f"/api/workspaces/{ws}/kxmd/runs", api_base=api_base)
        if as_json:
            _print_json(d)
        else:
            for r in d.get("runs") or []:
                print(f"{r['runId']}  {r['workflowId']:<18}  {r['status']:<10}  {r.get('updatedAt', '')}")
        return 0

    if cmd == "peers" or (cmd == "peer" and sub in ("", "list")):
        d = call("GET", f"/api/workspaces/{ws}/kxmd/peers", api_base=api_base)
        if as_json:
            _print_json(d)
        else:
            for a in d.get("agents") or []:
                mark = "●" if a.get("online") else "○"
                print(f"{mark} {a['name']:<18} {a.get('host', ''):<14} {a.get('presence', '')}  {a.get('purpose', '')}")
        return 0

    if cmd == "send" or (cmd == "peer" and sub == "send"):
        send_args = rest[1:] if cmd == "peer" else rest
        if len(send_args) < 1:
            sys.exit("usage: kxmd -w NAME send TARGET MSG...")
        target = send_args[0]
        msg_text = " ".join(send_args[1:]) or "status"
        out = call(
            "POST",
            f"/api/workspaces/{ws}/kxmd/peers/send",
            {"target": target, "content": msg_text},
            api_base=api_base,
        )
        if as_json:
            _print_json(out)
        else:
            m = out.get("message") or {}
            print(f"status: {m.get('status')}  reply: {m.get('reply')}")
        return 0

    if cmd == "tasks" or (cmd == "task" and sub in ("", "list")):
        d = call("GET", f"/api/workspaces/{ws}/kxmd/tasks", api_base=api_base)
        if as_json:
            _print_json(d)
        else:
            for t in d.get("tasks") or []:
                tid = t.get("id") or t.get("taskId")
                print(f"{tid}  {t.get('status', 'open'):<10}  wf={t.get('workflowId') or t.get('workflow') or '-'}  {t.get('title', '')}")
        return 0

    if cmd == "task" and sub in ("add", "create"):
        task_args = rest[1:]
        if not task_args:
            sys.exit("usage: kxmd -w NAME task add WORKFLOW TITLE...")
        wf = task_args[0]
        title = " ".join(task_args[1:]) or "task"
        out = call("POST", f"/api/workspaces/{ws}/kxmd/tasks", {"workflow": wf, "title": title}, api_base=api_base)
        if as_json:
            _print_json(out)
        else:
            tk = out.get("task") or {}
            print("task created:", tk.get("id") or tk.get("taskId") or out.get("ok"))
        return 0

    if cmd == "explain":
        d = call("GET", f"/api/workspaces/{ws}/kxmd/explain", api_base=api_base)
        if as_json:
            _print_json(d)
        else:
            e = d.get("explain") or {}
            print(
                f"mode: {e.get('majorMode')}  domains: {','.join(e.get('enabledDomains') or [])}  "
                f"tokens: {e.get('totalTokens')} ({e.get('contextWindowRatio')}%)"
            )
        return 0

    if cmd == "studio":
        url = f"https://{ws}.kxmd.dev/_studio/"
        if as_json:
            _print_json({"ok": True, "workspace": ws, "url": url})
        else:
            print(url)
            if "--no-open" not in rest and "open" in rest:
                _open_url(url)
        return 0

    sys.exit(f"command '{cmd}' is not available remotely with --workspace {ws}; run it locally without --workspace")


def _cmd_login(args: list[str], *, api_base: str | None, as_json: bool) -> int:
    raw_key: str | None = None
    use_stdin = False
    offline = False
    i = 0
    while i < len(args):
        if args[i] == "--key" and i + 1 < len(args):
            raw_key = args[i + 1]
            i += 2
        elif args[i].startswith("--key="):
            raw_key = args[i].split("=", 1)[1]
            i += 1
        elif args[i] == "--stdin":
            use_stdin = True
            i += 1
        elif args[i] == "--offline":
            offline = True
            i += 1
        else:
            i += 1
    if raw_key is None:
        if use_stdin or not sys.stdin.isatty():
            raw_key = sys.stdin.read().strip()
        else:
            raw_key = getpass.getpass("KXMD API key (kxmd_...): ")
    validated = _validate_platform_key(raw_key)
    base = resolve_api_base(api_override=api_base)
    user_info: dict[str, Any] | None = None
    if not offline:
        user_info = call("GET", "/api/me", api_base=base, api_key=validated)
    values = read_config_map()
    values["key"] = validated
    if api_base or "api" not in values:
        values["api"] = base
    path = write_config_map(values)
    payload: dict[str, Any] = {
        "ok": True,
        "config": str(path),
        "api": values["api"],
        "verified": not offline,
    }
    if user_info:
        payload["user"] = user_info.get("user")
        payload["plan"] = user_info.get("plan")
    if as_json:
        _print_json(payload)
    else:
        who = f" as {payload['user']} ({payload.get('plan', '-')})" if payload.get("user") else ""
        print(f"logged in{who}; saved credentials to {path} (0600)")
    return 0


def _cmd_logout(*, as_json: bool) -> int:
    cdir = config_dir()
    cpath = config_file()
    values = read_config_map()
    had_key = "key" in values
    if had_key:
        values.pop("key", None)
        write_config_map(values)
    session_removed = False
    session_path = cdir / "session.token"
    if session_path.exists():
        session_path.unlink()
        session_removed = True
    payload = {
        "ok": True,
        "removed_key": had_key,
        "removed_session_token": session_removed,
        "config": str(cpath),
    }
    if as_json:
        _print_json(payload)
    else:
        if had_key or session_removed:
            print(f"logged out; cleared credentials from {cdir}")
        else:
            print(f"already logged out ({cdir})")
    return 0


def _cmd_doctor(args: list[str], *, workspace: str | None, api_base: str | None, as_json: bool) -> int:
    offline = "--offline" in args
    cdir = config_dir()
    cpath = config_file()
    warnings: list[str] = []

    cfg_mode: str | None = None
    if cpath.exists():
        try:
            mode = stat.S_IMODE(cpath.stat().st_mode)
            cfg_mode = oct(mode)
            if os.name == "posix" and (mode & 0o077):
                warnings.append(f"{cpath} permissions {cfg_mode} are wider than 0o600")
        except OSError:
            pass

    key_val, key_source = resolve_key_info()
    base = resolve_api_base(api_override=api_base)
    auth_check: dict[str, Any] = {
        "configured": bool(key_val),
        "source": key_source,
        "api": base,
        "verified": False,
    }
    if key_val and not offline:
        try:
            me = call("GET", "/api/me", api_base=base, api_key=key_val)
            auth_check["verified"] = True
            auth_check["user"] = me.get("user")
            auth_check["plan"] = me.get("plan")
        except SystemExit as exc:
            auth_check["error"] = str(exc)
            warnings.append(f"platform auth check failed: {exc}")

    kxmd_info = resolve_kxmd_module()
    if not kxmd_info["ok"]:
        warnings.append("embedded kxmd module not found")
    elif not kxmd_info["node_ok"] and kxmd_info["node"]:
        warnings.append(f"node version {kxmd_info['node_version']} is older than v22")

    harnesses = {name: shutil.which(name) is not None for name in HARNESS_BINARIES}

    module_doctor: dict[str, Any] | None = None
    if kxmd_info["ok"] and kxmd_info.get("argv_prefix"):
        doc_cmd = [*kxmd_info["argv_prefix"], "doctor", "--json"]
        if offline:
            doc_cmd.append("--offline")
        try:
            proc = subprocess.run(
                doc_cmd,
                capture_output=True,
                text=True,
                timeout=10,
                check=False,
            )
            if proc.returncode == 0 and proc.stdout.strip():
                parsed_doc = json.loads(proc.stdout.strip().splitlines()[-1])
                if isinstance(parsed_doc, dict) and parsed_doc.get("ok"):
                    module_doctor = {
                        "project": parsed_doc.get("project"),
                        "hub": parsed_doc.get("hub"),
                        "onboarding": parsed_doc.get("onboarding"),
                        "harnesses": parsed_doc.get("harnesses"),
                    }
        except (OSError, subprocess.SubprocessError, ValueError):
            pass

    ws_check: dict[str, Any] | None = None
    if workspace and not offline:
        try:
            d = call("GET", f"/api/workspaces/{workspace}/kxmd", api_base=base, api_key=key_val or None)
            t = d.get("tenant") or {}
            ws_check = {
                "workspace": d.get("workspace", workspace),
                "project": t.get("project"),
                "hub": (t.get("hub") or {}).get("state"),
                "runtime": (t.get("runtime") or {}).get("state"),
            }
        except SystemExit as exc:
            ws_check = {"workspace": workspace, "error": str(exc)}
            warnings.append(f"workspace check failed: {exc}")

    v2_home = _v2_home_info()
    report: dict[str, Any] = {
        "ok": bool(kxmd_info["ok"]),
        "cli_version": CLI_VERSION,
        "config_dir": {
            "path": str(cdir),
            "exists": cdir.exists(),
            "config_file": str(cpath),
            "config_exists": cpath.exists(),
            "mode": cfg_mode,
        },
        "v2_home": v2_home,
        "platform_auth": auth_check,
        "kxmd_module": {k: v for k, v in kxmd_info.items() if k != "argv_prefix"},
        "harnesses": harnesses,
        "warnings": warnings,
    }
    if ws_check is not None:
        report["workspace"] = ws_check
    if module_doctor is not None:
        report["module_doctor"] = module_doctor

    if as_json:
        _print_json(report)
    else:
        print(f"kxmd v{CLI_VERSION}")
        print(f"config:     {cdir} (config={'present' if cpath.exists() else 'absent'}{f' mode={cfg_mode}' if cfg_mode else ''})")
        print(f"auth:       {key_source} ({base})" + (f" user={auth_check['user']}" if auth_check.get("user") else ""))
        kxmd_ver = kxmd_info.get("version") or "unknown"
        print(f"kxmd module: {kxmd_info.get('entrypoint') or 'missing'} (v{kxmd_ver}, source={kxmd_info.get('source') or 'none'})")
        print(f"node:       {kxmd_info.get('node_version') or 'missing'}")
        found_h = [name for name, present in harnesses.items() if present]
        print(f"harnesses:  {', '.join(found_h) if found_h else 'none detected'}")
        if ws_check is not None:
            if "error" in ws_check:
                print(f"workspace:  {workspace} error={ws_check['error']}")
            else:
                print(f"workspace:  {ws_check['workspace']} hub={ws_check['hub']} runtime={ws_check['runtime']}")
        for w in warnings:
            print(f"warning:    {w}")
    return 0 if report["ok"] else 1


def _print_help() -> None:
    print(__doc__)
    print("""Global flags:
  -w, --workspace NAME     target hosted workspace (remote mode for kxmd module commands)
  --api URL                override platform API URL (default: https://kxmd.dev)
  --json                   emit JSON output

Auth & diagnostics:
  login [--key KEY | --stdin] [--offline]  save API key to ~/.config/kxmd/config (0600)
  logout                                   remove stored API key and session.token
  doctor [--offline]                       check config, auth, embedded kxmd module, and harnesses

Workspaces:
  ls                       list workspaces
  whoami                   show account + plan
  create NAME [--git URL] [--memory 1024|2048|4096]
  detail NAME              workspace info incl ports, tags, comment
  start|stop|restart NAME  workspace lifecycle
  destroy NAME             delete workspace
  tags NAME a,b,c          set tags (empty clears)
  port NAME [8000]         set web preview port (default 8000)
  comment NAME text        set note
  token                    show the stored project token id, never the token
  ssh NAME [ARGS...]       SSH into workspace
  open NAME                open workspace site in a browser
  browser|remote NAME      open workspace remote desktop (/_remote/)
  term|console NAME        open workspace terminal (/_console/)
  ide|vscode NAME          open workspace VS Code IDE (/_vscode/)
  studio NAME              open per-workspace Studio (/_studio/)

Embedded kxmd module (local by default, remote with --workspace NAME):
  dash                     open live TUI dashboard & first-run onboarding
  status                   show hub/runtime status
  workflows | workflow ... list or manage workflow definitions
  run WORKFLOW PROMPT...   start a workflow run
  runs | drive RUN_ID      list or drive runs
  peers | peer | send ...  inspect peers or send a message
  tasks | task ...         list or create tasks
  role | harness | plugin | skills | context | memory | explain | trust | lane | hub | ...
""")


def main(argv: list[str] | None = None) -> int:
    raw_argv = list(sys.argv[1:] if argv is None else argv)
    if raw_argv and raw_argv[0] in ("-h", "--help") and len(raw_argv) == 1:
        _print_help()
        return 0
    if raw_argv and raw_argv[0] in ("-V", "--version") and len(raw_argv) == 1:
        print(CLI_VERSION)
        return 0
    if not raw_argv:
        if (
            sys.stdin.isatty()
            and sys.stdout.isatty()
            and os.environ.get("KXMD_NO_TUI") != "1"
            and resolve_kxmd_module().get("ok")
        ):
            return _forward_local_kxmd("", [], as_json=False)
        _print_help()
        return 0

    if "--yes" in raw_argv or (os.environ.get("KXMD_YES") == "1" and all(a.startswith("-") for a in raw_argv)):
        only_flags = [a for a in raw_argv if a.startswith("-")]
        if len(only_flags) == len(raw_argv) and "-h" not in raw_argv and "--help" not in raw_argv:
            return _forward_local_kxmd(raw_argv[0], raw_argv[1:], as_json=("--json" in raw_argv))

    args, workspace, api_base, as_json = _extract_global_flags(raw_argv)
    if not args or args[0] in ("-h", "--help"):
        _print_help()
        return 0

    cmd = args[0]
    rest = args[1:]

    if cmd == "login":
        return _cmd_login(rest, api_base=api_base, as_json=as_json)
    if cmd == "logout":
        return _cmd_logout(as_json=as_json)
    if cmd == "doctor":
        return _cmd_doctor(rest, workspace=workspace, api_base=api_base, as_json=as_json)

    if cmd in KXMD_MODULE_VERBS:
        if workspace:
            return _handle_remote_kxmd(workspace, cmd, rest, api_base=api_base, as_json=as_json)
        return _forward_local_kxmd(cmd, rest, as_json=as_json)

    if cmd == "ls":
        data = call("GET", "/api/workspaces", api_base=api_base)
        if as_json:
            _print_json(data)
        else:
            for w in data.get("workspaces", []):
                mark = "●" if w["state"] == "running" else "○"
                tags = ",".join(w.get("tags") or [])
                print(f"{mark} {w['name']:<16} {w['state']:<9} {w.get('memory', ''):>5}MiB {w.get('cores', ''):>2}c  {tags}")
        return 0
    if cmd == "whoami":
        me = call("GET", "/api/me", api_base=api_base)
        if as_json:
            _print_json(me)
        else:
            print(f"user: {me['user']}  plan: {me['plan']}  hosts: {me['hosts']}/{me['limits']['hosts']}")
            print(f"pool: {me['limits']['cpu']} cpu / {me['limits']['memory_mib']} MiB")
            token_meta = me.get("project_token") or {}
            if token_meta.get("stored"):
                print(f"project token: stored  project={token_meta.get('project') or '-'}  id={token_meta.get('id') or '-'}")
            else:
                print("project token: absent")
        return 0
    if cmd == "create":
        name = rest[0] if rest else ""
        git = memory = None
        i = 1
        while i < len(rest):
            if rest[i] == "--git" and i + 1 < len(rest):
                git = rest[i + 1]
                i += 2
            elif rest[i] == "--memory" and i + 1 < len(rest):
                memory = rest[i + 1]
                i += 2
            else:
                i += 1
        body: dict[str, Any] = {"name": name, "git": git or ""}
        if memory:
            body["memory"] = memory
        out = call("POST", "/api/workspaces", body, api_base=api_base)
        if as_json:
            _print_json(out)
        else:
            print("created:", out.get("ok"))
        return 0
    if cmd in ("start", "stop", "restart"):
        name = rest[0] if rest else sys.exit("need NAME")
        out = call("DELETE", f"/api/workspaces/{name}", {"action": cmd}, api_base=api_base)
        if as_json:
            _print_json(out)
        else:
            print(f"{cmd} ok" if out.get("ok") else "done")
        return 0
    if cmd == "destroy":
        name = rest[0] if rest else sys.exit("need NAME")
        out = call("DELETE", f"/api/workspaces/{name}", {"action": "destroy"}, api_base=api_base)
        if as_json:
            _print_json(out)
        else:
            print("destroyed:", out.get("ok"))
        return 0
    if cmd == "detail":
        name = rest[0] if rest else sys.exit("need NAME")
        d = call("GET", "/api/workspaces/" + name, api_base=api_base)
        if as_json:
            _print_json(d)
        else:
            print(f"{d['name']}  vmid={d['vmid']}  {d['ip']}  {d['state']}")
            print(f"spec: {d['cores']}c / {d['memory']} MiB   webport: {d['port']}")
            print(f"ports: {', '.join(map(str, d['ports'])) or '-'}")
            print(f"tags: {', '.join(d['tags']) or '-'}   comment: {d.get('comment') or '-'}   git: {d.get('git') or '-'}")
            if d.get("git"):
                print(f"git clone {d['git']}")
                print(d["git"].removesuffix(".git") + "/tree/HEAD")
            print(
                f"ssh {d['name']}.kxmd.sh   site: https://{d['name']}.kxmd.dev   "
                f"console: https://{d['name']}.kxmd.dev/_console/   remote: https://{d['name']}.kxmd.dev/_remote/   "
                f"vscode: https://{d['name']}.kxmd.dev/_vscode/"
            )
        return 0
    if cmd == "tags":
        name = rest[0] if rest else sys.exit("need NAME")
        raw = rest[1] if len(rest) > 1 else ""
        out = call(
            "POST",
            f"/api/workspaces/{name}/tags",
            {"tags": [t for t in raw.split(",") if t.strip()]},
            api_base=api_base,
        )
        if as_json:
            _print_json(out)
        else:
            print("tags:", ", ".join(out["tags"]) or "(none)")
        return 0
    if cmd == "port":
        name = rest[0] if rest else sys.exit("need NAME")
        port_num = int(rest[1]) if len(rest) > 1 else 8000
        out = call("POST", f"/api/workspaces/{name}/port", {"port": port_num}, api_base=api_base)
        if as_json:
            _print_json(out)
        else:
            print("port:", out["port"])
        return 0
    if cmd == "comment":
        name = rest[0] if rest else sys.exit("need NAME")
        out = call(
            "POST",
            f"/api/workspaces/{name}/comment",
            {"comment": " ".join(rest[1:])},
            api_base=api_base,
        )
        if as_json:
            _print_json(out)
        else:
            print("comment:", out["comment"])
        return 0
    if cmd == "ssh":
        raw_name = rest[0] if rest else sys.exit("need NAME")
        name = raw_name.strip().lower().removesuffix(".kxmd.sh").removesuffix(".kxmd.dev")
        if not re.fullmatch(r"[a-z][a-z0-9-]{0,31}", name):
            sys.exit(f"invalid workspace slug: {raw_name!r}")
        user = call("GET", "/api/me", api_base=api_base).get("user") or ""
        target = f"{user}@{name}.kxmd.sh" if user else f"{name}.kxmd.sh"
        return int(subprocess.run(["ssh", "-o", f"SetEnv=KXMD_WORKSPACE={name}", target, *rest[1:]], check=False).returncode)
    if cmd == "open":
        name = rest[0] if rest else sys.exit("need NAME")
        _open_url(f"https://{name}.kxmd.dev")
        return 0
    if cmd in ("term", "console"):
        name = rest[0] if rest else sys.exit("need NAME")
        _open_url(f"https://{name}.kxmd.dev/_console/")
        return 0
    if cmd in ("ide", "vscode"):
        name = rest[0] if rest else sys.exit("need NAME")
        _open_url(f"https://{name}.kxmd.dev/_vscode/")
        return 0
    if cmd == "studio":
        name = rest[0] if rest else sys.exit("need NAME")
        _open_url(f"https://{name}.kxmd.dev/_studio/")
        return 0
    if cmd == "token":
        meta = call("GET", "/api/me/project-token", api_base=api_base)
        if as_json:
            _print_json(meta)
        elif not meta.get("stored"):
            reason = meta.get("reason") or "absent"
            print(f"project token: absent ({reason})")
        else:
            print(f"project token: stored  project={meta.get('project')}  id={meta.get('id')}  created={meta.get('created')}")
        return 0

    sys.exit(f"unknown command: {cmd}")


if __name__ == "__main__":
    raise SystemExit(main())
