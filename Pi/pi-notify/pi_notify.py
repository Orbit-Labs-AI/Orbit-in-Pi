#!/usr/bin/env python3
"""Request macOS Notification Center banners; dialogs are explicit opt-in.

A successful command submits a request, not proof of display. macOS controls
permission, Focus, notification style, placement and duration. No dialog fallback.
Pure standard library; macOS 12+ (dry runs also work on other platforms).
"""

from __future__ import annotations

import argparse
import os
import re
import signal
import subprocess
import sys

OSASCRIPT = "/usr/bin/osascript"
AFPLAY = "/usr/bin/afplay"
SOUNDS_DIR = "/System/Library/Sounds"
DEFAULT_SOUND = "Glass"
COMMAND_TIMEOUT = 10
MAX_DIALOG_TIMEOUT = 300
BANNER_SCRIPT = """on run argv
    display notification (item 2 of argv) with title (item 1 of argv)
end run"""
DIALOG_SCRIPT = """on run argv
    display alert (item 1 of argv) message (item 2 of argv) giving up after ((item 3 of argv) as integer)
end run"""


def diagnostic(text: str) -> str:
    """Bound subprocess diagnostics and remove terminal control characters."""
    return "".join(char if char.isprintable() else " " for char in text[:500]).strip()


def error(message: str) -> None:
    print(f"pi-notify: error: {message}", file=sys.stderr)


def run_command(label: str, argv: list[str], timeout: int = COMMAND_TIMEOUT) -> bool:
    """Wait for a bounded local command so launch and execution errors are visible."""
    cancelled = False
    waiting = False

    def stop(signum, _frame):
        nonlocal cancelled
        cancelled = True
        # A signal during Popen must not lose the handle to a command it has just started.
        if waiting:
            raise SystemExit(128 + signum)

    previous = signal.signal(signal.SIGTERM, stop)
    try:
        with subprocess.Popen(
            argv,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
            encoding="utf-8",
            errors="replace",
            shell=False,
        ) as command:
            try:
                waiting = True
                if not cancelled:
                    _, stderr = command.communicate(timeout=timeout)
            finally:
                waiting = False
                # The context manager reaps the command before Python exits.
                if command.returncode is None:
                    command.kill()
    except subprocess.TimeoutExpired:
        error(f"{label} timed out after {timeout}s; delivery is unknown (not retried)")
        return False
    except OSError as exc:
        error(f"{label} could not start: {diagnostic(str(exc))}")
        return False
    finally:
        signal.signal(signal.SIGTERM, previous)
        if cancelled:
            raise SystemExit(128 + signal.SIGTERM)
    if command.returncode != 0:
        detail = diagnostic(stderr or "") or "no diagnostic output"
        error(f"{label} exited with status {command.returncode}: {detail}")
        return False
    return True


def notify_banner(title: str, message: str) -> bool:
    """Request a system banner using data arguments, never interpolated source."""
    return run_command("banner", [OSASCRIPT, "-e", BANNER_SCRIPT, "--", title, message])


def notify_dialog(title: str, message: str, timeout: int) -> bool:
    """Show a centered alert only when the caller explicitly selected it."""
    return run_command(
        "dialog",
        [OSASCRIPT, "-e", DIALOG_SCRIPT, "--", title, message, str(timeout)],
        timeout=timeout + COMMAND_TIMEOUT,
    )


def play_sound(sound: str) -> bool:
    path = f"{SOUNDS_DIR}/{sound}.aiff"
    if not os.path.isfile(path):
        error(f"sound file not found: {path}")
        return False
    # Only afplay requests sound: no duplicate AppleScript sound name request.
    return run_command("sound", [AFPLAY, path])


def ring_bell() -> bool:
    try:
        sys.stdout.write("\a")
        sys.stdout.flush()
    except OSError as exc:
        error(f"terminal bell failed: {diagnostic(str(exc))}")
        return False
    return True


def dialog_timeout(args: argparse.Namespace) -> int:
    return min(max(args.timeout, 1), MAX_DIALOG_TIMEOUT)


def plan_actions(args: argparse.Namespace) -> list[str]:
    """Describe actions in execution order; no dependencies or OS calls required."""
    actions = []
    if args.mode in ("banner", "both"):
        actions.append(f"banner(title={args.title!r}, message={args.message!r})")
    if args.sound:
        actions.append(f"sound({args.sound})")
    if args.bell:
        actions.append("bell()")
    if args.mode in ("dialog", "both"):
        actions.append(f"dialog(title={args.title!r}, message={args.message!r}, timeout={dialog_timeout(args)})")
    return actions


def text_argument(value: str) -> str:
    if "\0" in value:
        raise argparse.ArgumentTypeError("text must not contain NUL characters")
    return value


def sound_argument(value: str) -> str:
    if not re.fullmatch(r"[A-Za-z][A-Za-z0-9 _-]{0,63}", value):
        raise argparse.ArgumentTypeError("sound must be a system sound name, not a path (for example Glass)")
    return value


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="pi-notify",
        description="Request a macOS Notification Center banner (default), or opt in to a dialog. "
        "macOS controls visibility and placement; there is no dialog fallback.",
    )
    parser.add_argument("message", type=text_argument, help="notification body text")
    parser.add_argument("--title", type=text_argument, default="pi-notify", help="notification title (default: pi-notify)")
    parser.add_argument(
        "--mode",
        choices=["banner", "dialog", "both", "silent"],
        default="banner",
        help="banner: Notification Center (default); dialog: centered alert, auto-dismisses; "
        "both: explicitly request both; silent: sound/bell only",
    )
    parser.add_argument(
        "--timeout",
        type=int,
        default=15,
        metavar="SECONDS",
        help="dialog-only auto-dismiss delay (default: 15, clamped to 1–300); does not control banners",
    )
    parser.add_argument(
        "--sound",
        type=sound_argument,
        nargs="?",
        const=DEFAULT_SOUND,
        default=None,
        metavar="NAME",
        help=f"play a system sound once via afplay from {SOUNDS_DIR} (default name: {DEFAULT_SOUND})",
    )
    parser.add_argument("--bell", action="store_true", help="ring the terminal bell")
    parser.add_argument("--dry-run", action="store_true", help="print planned actions without executing them")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    if args.dry_run:
        print("pi-notify dry run:", "; ".join(plan_actions(args)) or "(nothing)")
        return 0
    if sys.platform != "darwin":
        error("macOS is required; use --dry-run to inspect the plan on other hosts")
        return 1

    ok = True
    if args.mode in ("banner", "both") and not notify_banner(args.title, args.message):
        error("banner request failed; check System Settings > Notifications (usually Script Editor) "
              "and Focus. No dialog fallback was attempted")
        ok = False
    # Independent, explicitly requested actions still run after a failure.
    if args.sound and not play_sound(args.sound):
        ok = False
    if args.bell and not ring_bell():
        ok = False
    if args.mode in ("dialog", "both") and not notify_dialog(args.title, args.message, dialog_timeout(args)):
        ok = False
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(main())
