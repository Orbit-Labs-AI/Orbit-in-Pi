"""Offline CLI tests. Every system command and sound-file lookup is stubbed."""

from __future__ import annotations

import contextlib
import io
import signal
import subprocess
import sys
import unittest
from pathlib import Path
from unittest.mock import MagicMock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
import pi_notify


def command(code=0, stderr=""):
    child = MagicMock(returncode=code)
    child.__enter__.return_value = child
    child.communicate.return_value = (None, stderr)
    return child


class CliTests(unittest.TestCase):
    def start_patch(self, patcher):
        result = patcher.start()
        self.addCleanup(patcher.stop)
        return result

    def setUp(self):
        self.popen = self.start_patch(patch.object(pi_notify.subprocess, "Popen", return_value=command()))
        self.is_file = self.start_patch(patch.object(pi_notify.os.path, "isfile", return_value=True))
        self.start_patch(patch.object(pi_notify.sys, "platform", "darwin"))

    def cli(self, *argv):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = pi_notify.main(list(argv))
        return code, out.getvalue(), err.getvalue()

    def commands(self):
        return [call.args[0] for call in self.popen.call_args_list]

    def test_default_dry_run_is_banner_only(self):
        code, out, err = self.cli("hello", "--dry-run")
        self.assertEqual(code, 0)
        self.assertEqual(err, "")
        self.assertIn("banner(title='pi-notify', message='hello')", out)
        self.assertNotIn("dialog(", out)
        self.popen.assert_not_called()
        self.is_file.assert_not_called()

    def test_all_modes_dry_run(self):
        for mode in ("banner", "dialog", "both", "silent"):
            with self.subTest(mode=mode):
                code, out, _ = self.cli("done", "--mode", mode, "--dry-run")
                self.assertEqual(code, 0)
                self.assertEqual("banner(" in out, mode in ("banner", "both"))
                self.assertEqual("dialog(" in out, mode in ("dialog", "both"))
        self.popen.assert_not_called()

    def test_dry_run_options_and_order(self):
        code, out, _ = self.cli(
            "done", "--title", "Pi", "--mode", "both", "--timeout", "5",
            "--sound", "Ping", "--bell", "--dry-run",
        )
        self.assertEqual(code, 0)
        self.assertIn("banner(title='Pi', message='done'); sound(Ping); bell(); "
                      "dialog(title='Pi', message='done', timeout=5)", out)
        self.assertNotIn("\a", out)
        self.popen.assert_not_called()
        self.is_file.assert_not_called()

    def test_default_sound(self):
        _, out, _ = self.cli("quiet", "--mode", "silent", "--sound", "--dry-run")
        self.assertIn("sound(Glass)", out)

    def test_dialog_timeout_is_bounded_and_does_not_control_banner(self):
        for value, expected in (("0", 1), ("-2", 1), ("99999999", 300)):
            with self.subTest(value=value):
                _, out, _ = self.cli("done", "--mode", "dialog", "--timeout", value, "--dry-run")
                self.assertIn(f"timeout={expected}", out)
        _, out, _ = self.cli("done", "--timeout", "1", "--dry-run")
        self.assertNotIn("timeout=", out)

    def test_silent_no_actions(self):
        self.assertEqual(self.cli("quiet", "--mode", "silent"), (0, "", ""))
        self.popen.assert_not_called()
        self.is_file.assert_not_called()

    def test_default_execution_requests_only_banner(self):
        self.assertEqual(self.cli("hello"), (0, "", ""))
        self.assertEqual(self.commands(), [[
            pi_notify.OSASCRIPT, "-e", pi_notify.BANNER_SCRIPT, "--", "pi-notify", "hello",
        ]])
        kwargs = self.popen.call_args.kwargs
        self.popen.return_value.communicate.assert_called_once_with(timeout=10)
        self.assertFalse(kwargs["shell"])
        self.assertEqual(kwargs["stdin"], subprocess.DEVNULL)
        self.assertEqual(kwargs["stdout"], subprocess.DEVNULL)
        self.assertEqual(kwargs["stderr"], subprocess.PIPE)
        self.assertEqual(kwargs["errors"], "replace")

    def test_user_text_is_only_data_not_applescript_or_shell_source(self):
        title = '--mode=dialog; $(touch /tmp/never) \\ "title"'
        message = '"\nend run\ndo shell script "false"\n-- Unicode: 完成 🦊'
        code, _, _ = self.cli(f"--title={title}", "--", message)
        self.assertEqual(code, 0)
        command = self.commands()[0]
        self.assertEqual(command, [pi_notify.OSASCRIPT, "-e", pi_notify.BANNER_SCRIPT, "--", title, message])
        self.assertNotIn(title, command[2])
        self.assertNotIn(message, command[2])

    def test_explicit_dialog_has_data_args_and_wait_bound(self):
        self.assertEqual(self.cli("hello", "--mode", "dialog", "--timeout", "0"), (0, "", ""))
        self.assertEqual(self.commands(), [[
            pi_notify.OSASCRIPT, "-e", pi_notify.DIALOG_SCRIPT, "--", "pi-notify", "hello", "1",
        ]])
        self.popen.return_value.communicate.assert_called_once_with(timeout=11)

    def test_explicit_both_requests_banner_before_dialog(self):
        code, _, _ = self.cli("hello", "--mode", "both")
        self.assertEqual(code, 0)
        self.assertEqual([command[2] for command in self.commands()], [pi_notify.BANNER_SCRIPT, pi_notify.DIALOG_SCRIPT])

    def test_sound_is_requested_once_not_also_in_applescript(self):
        code, _, _ = self.cli("hello", "--sound")
        self.assertEqual(code, 0)
        commands = self.commands()
        self.assertEqual(len(commands), 2)
        self.assertNotIn("sound name", commands[0][2])
        self.assertEqual(commands[1], [pi_notify.AFPLAY, f"{pi_notify.SOUNDS_DIR}/Glass.aiff"])

    def test_bell_only_does_not_need_osascript_or_sound_file(self):
        self.assertEqual(self.cli("done", "--mode", "silent", "--bell"), (0, "\a", ""))
        self.popen.assert_not_called()
        self.is_file.assert_not_called()

    def test_missing_sound_is_failure_but_bell_still_runs(self):
        self.is_file.return_value = False
        code, out, err = self.cli("hello", "--sound", "Missing", "--bell")
        self.assertEqual(code, 1)
        self.assertEqual(out, "\a")
        self.assertIn("sound file not found:", err)
        self.assertEqual(len(self.commands()), 1)
        self.assertEqual(self.commands()[0][2], pi_notify.BANNER_SCRIPT)

    def test_banner_failure_is_not_success_or_a_dialog_fallback(self):
        self.popen.return_value = command(7, stderr="not permitted")
        code, out, err = self.cli("hello")
        self.assertEqual(code, 1)
        self.assertEqual(out, "")
        self.assertIn("banner exited with status 7: not permitted", err)
        self.assertIn("System Settings > Notifications", err)
        self.assertIn("Focus", err)
        self.assertIn("No dialog fallback", err)
        self.assertEqual(len(self.commands()), 1)
        self.assertEqual(self.commands()[0][2], pi_notify.BANNER_SCRIPT)

    def test_failure_does_not_skip_explicit_independent_actions(self):
        self.popen.side_effect = [
            command(1, stderr="denied"),
            command(0, stderr=""),
            command(0, stderr=""),
        ]
        code, out, _ = self.cli("hello", "--mode", "both", "--sound", "--bell")
        self.assertEqual(code, 1)
        self.assertEqual(out, "\a")
        self.assertEqual([command[0] for command in self.commands()], [pi_notify.OSASCRIPT, pi_notify.AFPLAY, pi_notify.OSASCRIPT])
        self.assertEqual(self.commands()[-1][2], pi_notify.DIALOG_SCRIPT)

    def test_launch_errors_are_reported(self):
        for exc in (FileNotFoundError("missing executable"), PermissionError("not executable"), OSError("bad host")):
            with self.subTest(error=exc):
                self.popen.reset_mock()
                self.popen.side_effect = exc
                code, _, err = self.cli("hello")
                self.assertEqual(code, 1)
                self.assertIn("banner could not start:", err)
                self.assertIn(str(exc), err)
                self.popen.assert_called_once()

    def test_timeout_is_reported_and_not_retried(self):
        child = self.popen.return_value
        child.returncode = None
        child.communicate.side_effect = subprocess.TimeoutExpired("osascript", 10)
        code, _, err = self.cli("hello")
        self.assertEqual(code, 1)
        self.assertIn("timed out after 10s", err)
        self.assertIn("delivery is unknown (not retried)", err)
        self.popen.assert_called_once()
        child.kill.assert_called_once()

    def test_termination_during_launch_stops_the_command_and_skips_later_actions(self):
        child = command(None)

        def launch(*args, **kwargs):
            signal.raise_signal(signal.SIGTERM)
            return child

        self.popen.side_effect = launch
        previous = signal.getsignal(signal.SIGTERM)
        with self.assertRaises(SystemExit):
            self.cli("hello", "--mode", "both", "--sound")
        self.assertEqual(signal.getsignal(signal.SIGTERM), previous)
        self.popen.assert_called_once()
        child.kill.assert_called_once()
        child.communicate.assert_not_called()

    def test_sound_launch_failure_is_reported(self):
        self.popen.side_effect = FileNotFoundError("afplay missing")
        code, _, err = self.cli("hello", "--mode", "silent", "--sound")
        self.assertEqual(code, 1)
        self.assertIn("sound could not start:", err)
        self.assertEqual(self.commands()[0][0], pi_notify.AFPLAY)

    def test_empty_stderr_failure_still_has_a_diagnostic(self):
        self.popen.return_value = command(1, stderr="")
        code, _, err = self.cli("hello")
        self.assertEqual(code, 1)
        self.assertIn("no diagnostic output", err)

    def test_diagnostics_are_bounded_and_strip_terminal_controls(self):
        self.popen.return_value = command(1, stderr="\x1b\x9b\a\n" + "x" * 2000)
        _, _, err = self.cli("hello")
        self.assertLess(len(err), 800)
        for control in ("\x1b", "\x9b", "\a"):
            self.assertNotIn(control, err)
        self.assertEqual(err.count("\n"), 2)

    def test_non_macos_fails_without_spawning(self):
        with patch.object(pi_notify.sys, "platform", "linux"):
            code, _, err = self.cli("hello")
        self.assertEqual(code, 1)
        self.assertIn("macOS is required", err)
        self.popen.assert_not_called()

    def test_dry_run_is_host_independent_and_does_not_check_files(self):
        with patch.object(pi_notify.sys, "platform", "win32"):
            code, _, err = self.cli("hello", "--sound", "--dry-run")
        self.assertEqual(code, 0)
        self.assertEqual(err, "")
        self.popen.assert_not_called()
        self.is_file.assert_not_called()

    def test_invalid_arguments_fail_before_spawning(self):
        for args in (
            [], ["hello", "--mode", "popup"], ["hello", "--timeout", "NaN"],
            ["hello", "--sound", "../../tmp/file"], ["hello", "--sound", "/etc/file"],
            ["hello", "--sound", "bad\nname"], ["hello", "--sound", "x" * 65],
            ["hello", "--title", "bad\0title"], ["bad\0message"],
        ):
            with self.subTest(args=args), contextlib.redirect_stderr(io.StringIO()):
                with self.assertRaises(SystemExit) as exc:
                    pi_notify.main(args)
                self.assertEqual(exc.exception.code, 2)
        self.popen.assert_not_called()

    def test_help_describes_banner_default_without_delivery_guarantee(self):
        help_text = pi_notify.build_parser().format_help()
        self.assertIn("Notification Center banner (default)", help_text)
        self.assertIn("macOS controls visibility and placement", help_text)
        self.assertNotIn("always visible", help_text)


if __name__ == "__main__":
    unittest.main()
