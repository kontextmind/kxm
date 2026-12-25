from __future__ import annotations

import io
import json
import os
import stat
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest import mock

CLI_SRC = Path(__file__).resolve().parents[1] / "src"
if str(CLI_SRC) not in sys.path:
    sys.path.insert(0, str(CLI_SRC))

from kxmd_cli import cli  # noqa: E402


class FakeResponse:
    def __init__(self, payload: dict):
        self._data = json.dumps(payload).encode("utf-8")

    def read(self, n: int = -1) -> bytes:
        return self._data

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


class UnifiedKxmdCliTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory(prefix="kxmd-cli-test-")
        self.root = Path(self._tmp.name)
        self.cfg_dir = self.root / "kxmd-cfg"
        self.old_env = os.environ.copy()
        os.environ["KXMD_CONFIG_DIR"] = str(self.cfg_dir)
        os.environ.pop("KXMD_KEY", None)
        os.environ.pop("KXMD_USER_CONFIG_DIR", None)

    def tearDown(self) -> None:
        os.environ.clear()
        os.environ.update(self.old_env)
        self._tmp.cleanup()

    def _run(self, argv: list[str]) -> tuple[int, str]:
        buf = io.StringIO()
        with redirect_stdout(buf):
            code = cli.main(argv)
        return code, buf.getvalue()

    def test_login_writes_0600_config_and_logout_clears_credentials(self) -> None:
        with self.assertRaises(SystemExit):
            self._run(["login", "--key", "kxmd_llm_not_a_platform_key", "--offline"])

        with mock.patch.object(cli.OPENER, "open", return_value=FakeResponse({"user": "alice", "plan": "alpha"})):
            code, out = self._run(["login", "--key", "kxmd_test_12345", "--api", "https://kxmd.dev", "--json"])
        self.assertEqual(code, 0)
        parsed = json.loads(out)
        self.assertTrue(parsed["ok"])
        self.assertEqual(parsed["user"], "alice")

        cfg_path = self.cfg_dir / "config"
        self.assertTrue(cfg_path.exists())
        mode = stat.S_IMODE(cfg_path.stat().st_mode)
        self.assertEqual(mode, 0o600)
        self.assertIn("key=kxmd_test_12345", cfg_path.read_text(encoding="utf-8"))

        # Seed a session.token to verify logout clears both.
        session_tok = self.cfg_dir / "session.token"
        session_tok.write_text("tok\n", encoding="utf-8")

        code, out = self._run(["logout", "--json"])
        self.assertEqual(code, 0)
        logout = json.loads(out)
        self.assertTrue(logout["removed_key"])
        self.assertTrue(logout["removed_session_token"])
        self.assertFalse(session_tok.exists())
        self.assertNotIn("kxmd_test_12345", cfg_path.read_text(encoding="utf-8"))
        self.assertIn("api=https://kxmd.dev", cfg_path.read_text(encoding="utf-8"))

    def test_doctor_offline_reports_config_module_and_harnesses(self) -> None:
        code, out = self._run(["doctor", "--offline", "--json"])
        self.assertEqual(code, 0)
        report = json.loads(out)
        self.assertTrue(report["ok"])
        self.assertEqual(report["config_dir"]["path"], str(self.cfg_dir.resolve()))
        self.assertTrue(report["kxmd_module"]["ok"])
        self.assertIn("opencode", report["harnesses"])
        self.assertIn("claude", report["harnesses"])
        if "module_doctor" in report:
            self.assertIn("project", report["module_doctor"])
            self.assertIn("hub", report["module_doctor"])
            self.assertIn("onboarding", report["module_doctor"])

    def test_local_kxmd_forwarding_passes_unified_config_dir(self) -> None:
        captured: dict[str, object] = {}

        def fake_run(cmd, env=None, check=False):
            captured["cmd"] = cmd
            captured["env"] = env
            return mock.Mock(returncode=0)

        real_run = __import__("subprocess").run

        def dispatch_run(cmd, **kwargs):
            if kwargs.get("capture_output"):
                return real_run(cmd, **kwargs)
            captured["cmd"] = cmd
            captured["env"] = kwargs.get("env")
            return mock.Mock(returncode=0)

        with mock.patch.object(cli.subprocess, "run", side_effect=dispatch_run):
            code, _ = self._run(["role", "list", "--json"])
            self.assertEqual(code, 0)
            self.assertIn("role", captured["cmd"])
            self.assertIn("list", captured["cmd"])
            self.assertIn("--json", captured["cmd"])
            self.assertEqual(captured["env"]["KXMD_USER_CONFIG_DIR"], str(self.cfg_dir.resolve()))

    def test_remote_workspace_dispatch(self) -> None:
        cli.write_config_map({"key": "kxmd_remote_key", "api": "https://kxmd.dev"})
        calls: list[tuple[str, str, str | None]] = []

        def fake_open(req, timeout=30):
            body = req.data.decode("utf-8") if req.data else None
            calls.append((req.get_method(), req.full_url, body))
            if req.full_url.endswith("/kxmd/workflows"):
                return FakeResponse({"workflows": [{"id": "default", "stepCount": 2, "description": "demo"}]})
            if req.full_url.endswith("/kxmd/runs"):
                return FakeResponse({"run": {"run": {"runId": "run_1", "status": "created"}}})
            return FakeResponse({"workspace": "demo", "tenant": {"project": "p1", "hub": {"state": "ok"}, "runtime": {"state": "ok"}}})

        with mock.patch.object(cli.OPENER, "open", side_effect=fake_open):
            self.assertEqual(self._run(["-w", "demo", "status", "--json"])[0], 0)
            self.assertEqual(self._run(["--workspace", "demo", "workflows"])[0], 0)
            self.assertEqual(self._run(["-w", "demo", "run", "default", "ship", "feature"])[0], 0)

        self.assertEqual(calls[0][:2], ("GET", "https://kxmd.dev/api/workspaces/demo/kxmd"))
        self.assertEqual(calls[1][:2], ("GET", "https://kxmd.dev/api/workspaces/demo/kxmd/workflows"))
        self.assertEqual(calls[2][:2], ("POST", "https://kxmd.dev/api/workspaces/demo/kxmd/runs"))
        self.assertEqual(json.loads(calls[2][2]), {"workflow": "default", "prompt": "ship feature"})

    def test_dash_verb_forwarded_to_embedded_module(self) -> None:
        self.assertIn("dash", cli.KXMD_MODULE_VERBS)
        captured: dict[str, object] = {}
        real_run = __import__("subprocess").run

        def dispatch_run(cmd, **kwargs):
            if kwargs.get("capture_output"):
                return real_run(cmd, **kwargs)
            captured["cmd"] = cmd
            return mock.Mock(returncode=0)

        with mock.patch.object(cli.subprocess, "run", side_effect=dispatch_run):
            code, _ = self._run(["dash", "--screen", "workflows"])
            self.assertEqual(code, 0)
            self.assertIn("dash", captured["cmd"])
            self.assertIn("--screen", captured["cmd"])
            self.assertIn("workflows", captured["cmd"])

    def test_v2_module_verbs_forwarded_to_embedded_module(self) -> None:
        for verb in ("state", "browser", "browser-bridge", "remote"):
            self.assertIn(verb, cli.KXMD_MODULE_VERBS)

        captured_cmds: list[list[str]] = []
        real_run = __import__("subprocess").run

        def dispatch_run(cmd, **kwargs):
            if kwargs.get("capture_output"):
                return real_run(cmd, **kwargs)
            captured_cmds.append(list(cmd))
            return mock.Mock(returncode=0)

        with mock.patch.object(cli.subprocess, "run", side_effect=dispatch_run):
            self.assertEqual(self._run(["state", "status", "--json"])[0], 0)
            self.assertEqual(self._run(["browser", "install-native-host", "--extension-id", "a" * 32])[0], 0)
            self.assertEqual(self._run(["browser-bridge", "token"])[0], 0)
            self.assertEqual(self._run(["remote", "whoami", "--json"])[0], 0)

        self.assertEqual(len(captured_cmds), 4)
        self.assertIn("state", captured_cmds[0])
        self.assertIn("browser", captured_cmds[1])
        self.assertIn("browser-bridge", captured_cmds[2])
        self.assertIn("remote", captured_cmds[3])

    def test_v2_home_config_precedence_legacy_fallback_and_doctor(self) -> None:
        fake_home = self.root / "fake-home"
        legacy_dir = fake_home / ".config" / "kxmd"
        legacy_dir.mkdir(parents=True)
        (legacy_dir / "config").write_text("key=kxmd_legacy_tok\napi=https://kxmd.dev\n", encoding="utf-8")

        base_env = {"HOME": str(fake_home)}
        # Without KXMD_HOME or ~/.kxmd markers, falls back to legacy ~/.config/kxmd.
        self.assertEqual(cli.config_dir(base_env), legacy_dir.resolve())
        self.assertEqual(cli.read_config_map(base_env)["key"], "kxmd_legacy_tok")

        # With explicit KXMD_HOME, resolves to KXMD_HOME with read-only fallback to legacy config.
        v2_home = self.root / "v2-home"
        v2_env = {"HOME": str(fake_home), "KXMD_HOME": str(v2_home)}
        self.assertEqual(cli.config_dir(v2_env), v2_home.resolve())
        self.assertEqual(cli.read_config_map(v2_env)["key"], "kxmd_legacy_tok")
        self.assertFalse((v2_home / "config").exists())

        # Once ~/.kxmd/state.sqlite exists, ~/.kxmd activates even without KXMD_HOME.
        dot_kxmd = fake_home / ".kxmd"
        dot_kxmd.mkdir(parents=True)
        (dot_kxmd / "state.sqlite").write_bytes(b"")
        self.assertEqual(cli.config_dir(base_env), dot_kxmd.resolve())
        self.assertEqual(cli.read_config_map(base_env)["key"], "kxmd_legacy_tok")

        # Explicit KXMD_CONFIG_DIR still beats KXMD_HOME.
        override_dir = self.root / "override"
        override_env = {**v2_env, "KXMD_CONFIG_DIR": str(override_dir)}
        self.assertEqual(cli.config_dir(override_env), override_dir.resolve())

        # doctor --offline --json includes additive v2_home block.
        os.environ.pop("KXMD_CONFIG_DIR", None)
        os.environ["HOME"] = str(fake_home)
        os.environ["KXMD_HOME"] = str(v2_home)
        v2_home.mkdir(parents=True, exist_ok=True)
        (v2_home / "state.sqlite").write_bytes(b"")
        code, out = self._run(["doctor", "--offline", "--json"])
        self.assertEqual(code, 0)
        report = json.loads(out)
        self.assertEqual(report["v2_home"], {
            "home": str(v2_home.resolve()),
            "active": True,
            "state_sqlite_present": True,
        })
        self.assertEqual(report["config_dir"]["path"], str(v2_home.resolve()))

    def test_ssh_passes_setenv_kxmd_workspace(self) -> None:
        cli.write_config_map({"key": "kxmd_ssh_key", "api": "https://kxmd.dev"})
        captured: dict[str, object] = {}

        def fake_run(cmd, check=False):
            captured["cmd"] = list(cmd)
            return mock.Mock(returncode=0)

        with mock.patch.object(cli.OPENER, "open", return_value=FakeResponse({"user": "alice"})), \
             mock.patch.object(cli.subprocess, "run", side_effect=fake_run):
            code, _ = self._run(["ssh", "opensesame", "--", "uname", "-a"])
            self.assertEqual(code, 0)
            self.assertEqual(
                captured["cmd"],
                ["ssh", "-o", "SetEnv=KXMD_WORKSPACE=opensesame", "alice@opensesame.kxmd.sh", "uname", "-a"],
            )
            code2, _ = self._run(["ssh", "OpenSesame.kxmd.sh"])
            self.assertEqual(code2, 0)
            self.assertEqual(
                captured["cmd"],
                ["ssh", "-o", "SetEnv=KXMD_WORKSPACE=opensesame", "alice@opensesame.kxmd.sh"],
            )
            for bad in ("foo BAR=baz", "-oProxyCommand=x", "bad/slug", "x" * 33):
                with self.assertRaises(SystemExit):
                    self._run(["ssh", bad])

    def test_portal_public_kxmd_matches_package_cli(self) -> None:
        pkg_cli = Path(__file__).resolve().parents[1] / "src" / "kxmd_cli" / "cli.py"
        portal_cli = Path(__file__).resolve().parents[4] / "kxmd-portal" / "public" / "kxmd"
        if not portal_cli.exists():
            self.skipTest("sibling kxmd-portal checkout not present")
        self.assertEqual(portal_cli.read_bytes(), pkg_cli.read_bytes())


if __name__ == "__main__":
    unittest.main()
