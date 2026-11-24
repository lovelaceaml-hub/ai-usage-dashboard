"""Read quota from Antigravity's documented /usage and status line interfaces."""
import errno
import fcntl
import json
import os
from pathlib import Path
import pty
import re
import select
import shlex
import shutil
import struct
import subprocess
import sys
import tempfile
import termios
import time

ANSI_CSI = re.compile(rb"\x1b\[[0-?]*[ -/]*[@-~]")
QUOTA_FILTER = """
    select(.agent_state == "idle") |
    {plan_tier, quota: ((.quota // {}) | with_entries(
        select(.key | IN("gemini-5h", "gemini-weekly", "3p-5h", "3p-weekly")) |
        .value |= {remaining_fraction, reset_time, disabled}
    ))}
"""


def read_usage(agy, workspace):
    snapshot = workspace / "quota.json"
    jq = shutil.which("jq", path=os.pathsep.join((
        "/usr/bin", "/opt/homebrew/bin", "/usr/local/bin", os.environ.get("PATH", ""),
    )))
    if jq is None:
        return 5, None
    # The status line invokes this repeatedly. Write only quota fields and publish atomically.
    callback = (
        f'umask 077; out={shlex.quote(str(snapshot))}; '
        f'{shlex.quote(jq)} -ce {shlex.quote(QUOTA_FILTER)} > "$out.$$" '
        '&& /bin/mv -f "$out.$$" "$out" || /bin/rm -f "$out.$$"'
    )
    settings = json.dumps({
        "useG1Credits": False,
        "modelProvider": "",
        "trustedWorkspaces": [str(workspace)],
        "statusLine": {"type": "command", "command": callback},
    })
    env = {key: value for key, value in os.environ.items()
           if key not in {"GEMINI_API_KEY", "GOOGLE_API_KEY"}}
    env["TERM"] = "xterm-256color"
    master, slave = pty.openpty()
    child = None
    try:
        fcntl.ioctl(slave, termios.TIOCSWINSZ, struct.pack("HHHH", 36, 120, 0, 0))
        child = subprocess.Popen(
            ["/usr/bin/nice", "-n", "19", agy, "--model", "gemini-4-hydrogen-medium",
             "--mode", "plan", "--settings", settings],
            cwd=workspace, env=env, stdin=slave, stdout=slave, stderr=slave,
            start_new_session=True,
        )
        output = b""
        typed_usage = False
        submitted_at = None
        panel_at = None
        deadline = time.monotonic() + 25
        while time.monotonic() < deadline and child.poll() is None:
            if select.select([master], [], [], 0.2)[0]:
                try:
                    output = (output + os.read(master, 8192))[-32768:]
                except OSError as error:
                    if error.errno != errno.EIO:
                        raise
                    break
            screen = ANSI_CSI.sub(b"", output)
            if not typed_usage and snapshot.exists():
                # Type the built-in command at the interactive prompt. Passing it as an
                # initial prompt would send it to a model instead of opening the panel.
                os.write(master, b"/usage")
                typed_usage = True
                output = b""
            if typed_usage and submitted_at is None and b"View model quota usage" in screen:
                # Confirm that the CLI selected the local command before pressing Enter.
                baseline = snapshot.stat().st_mtime_ns
                os.write(master, b"\r")
                submitted_at = time.monotonic()
                output = b""
                continue
            if (submitted_at is not None and panel_at is None and
                    b"Models & Quota" in screen and b"Weekly" in screen):
                panel_at = time.monotonic()
            if (panel_at is not None and time.monotonic() - panel_at >= 3
                    and snapshot.stat().st_mtime_ns > baseline):
                payload = json.loads(snapshot.read_text())
                if payload["quota"]:
                    return 0, payload
        if not snapshot.exists():
            return 4, None
        if submitted_at is None:
            return 2, None
        return 3, None
    finally:
        if child is not None and child.poll() is None:
            child.terminate()
            try:
                child.wait(2)
            except subprocess.TimeoutExpired:
                child.kill()
                child.wait()
        os.close(slave)
        os.close(master)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="ai-usage-agy-") as directory:
        exit_code, result = read_usage(sys.argv[1], Path(directory).resolve())
    if result is not None:
        print(json.dumps(result))
    sys.exit(exit_code)
