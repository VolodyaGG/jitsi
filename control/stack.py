#!/usr/bin/python3
"""Root-owned entry point. The bot may invoke only the commands listed in sudoers."""

import fcntl
import hashlib
import json
import os
import re
import shutil
import subprocess
import sys
import time
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.request import ProxyHandler, Request, build_opener

BASE = Path("/opt/watch-together")
RELEASES = BASE / "releases"
CURRENT = BASE / "current"
PREVIOUS = BASE / "previous"
DATA = Path("/var/lib/watch-together")
STATE = DATA / "stack.json"
JITSI_PULL_ORDER = ("prosody", "web", "jicofo", "jvb")
SERVICES = set(JITSI_PULL_ORDER)
IDLE_SECONDS = 900
OPENER = build_opener(ProxyHandler({}))


class ControlError(Exception):
    pass


class Deferred(ControlError):
    pass


def state_file(state: str | None = None, error: str | None = None) -> dict:
    if state is None:
        try:
            return json.loads(STATE.read_text())
        except FileNotFoundError:
            return {"state": "stopped"}
    payload = {"state": state}
    if error:
        payload["error"] = error
    temporary = STATE.with_suffix(".tmp")
    temporary.write_text(json.dumps(payload))
    temporary.replace(STATE)
    return payload


def release() -> Path:
    return CURRENT.resolve(strict=True)


def environment(directory: Path) -> dict[str, str]:
    return dict(line.split("=", 1) for line in (directory / ".env").read_text().splitlines() if line)


def compose(directory: Path, project: str, *args: str, timeout: int = 65) -> str:
    operation = " ".join(args) if args[0] == "pull" else args[0]
    try:
        process = subprocess.run(
            ["/usr/bin/docker", "compose", "--project-name", f"watch-{project}",
             "--env-file", str(directory / ".env"), "-f", str(directory / f"{project}.yml"), *args],
            cwd=directory, text=True, capture_output=True, timeout=timeout, check=False,
            env={"PATH": "/usr/sbin:/usr/bin:/sbin:/bin", "HOME": "/root"},
        )
    except subprocess.TimeoutExpired as exc:
        raise ControlError(f"Docker Compose: превышено время ожидания ({project} {operation}).") from exc
    if process.returncode:
        # Docker diagnostics can contain runtime environment values.
        raise ControlError(f"Docker Compose: ошибка {process.returncode} ({project} {operation}).")
    return process.stdout


def running(directory: Path) -> set[str]:
    return set(compose(directory, "jitsi", "ps", "--status", "running", "--services").splitlines())


def request(url: str, *, headers: dict | None = None, method: str = "GET") -> tuple[int, bytes]:
    try:
        with OPENER.open(Request(url, headers=headers or {}, method=method), timeout=2) as response:
            return response.status, response.read(4096)
    except HTTPError as exc:
        exc.close()
        return exc.code, b""
    except (OSError, URLError):
        return 0, b""


def presence_request(directory: Path, suffix: str = "", method: str = "GET") -> tuple[int, bytes]:
    token = environment(directory)["WATCH_PRESENCE_TOKEN"]
    return request(f"http://127.0.0.1:5280/watch_presence{suffix}", method=method,
                   headers={"Host": "muc.meet.jitsi", "Authorization": f"Bearer {token}"})


def presence(directory: Path) -> dict | None:
    code, body = presence_request(directory)
    if code != 200:
        return None
    try:
        data = json.loads(body)
        values = [data[key] for key in ("participants", "conferences", "idle_seconds")]
    except (ValueError, KeyError, TypeError):
        return None
    if any(type(value) is not int or value < 0 for value in values):
        return None
    participants, conferences, idle_seconds = values
    if conferences > participants or bool(conferences) != bool(participants):
        return None
    if participants and idle_seconds:
        return None
    return data


def healthy(directory: Path) -> bool:
    return (
        request("http://127.0.0.1:8000/config.js")[0] == 200
        and request("http://127.0.0.1:8888/about/health")[0] == 200
        and request("http://127.0.0.1:8080/about/health")[0] == 200
        and presence(directory) is not None
    )


def await_ready(check, seconds: int, error: str) -> None:
    deadline = time.monotonic() + seconds
    while time.monotonic() < deadline:
        if check():
            return
        time.sleep(2)
    raise ControlError(error)


def start(directory: Path) -> None:
    if running(directory) == SERVICES and healthy(directory):
        state_file("running")
        return
    state_file("starting")
    try:
        compose(directory, "jitsi", "up", "-d", "--no-recreate", "--pull", "never")
        await_ready(lambda: healthy(directory), 100, "Jitsi не прошёл проверку готовности за 100 с.")
    except ControlError as exc:
        state_file("failed", str(exc))
        # A partial start might already admit users. Leave it available for inspection.
        raise
    state_file("running")


def drain(directory: Path, force: bool) -> None:
    if force or not running(directory):
        return
    code, _ = presence_request(directory, "/drain", "POST")
    if code == 409:
        raise Deferred("В конференциях есть участники.")
    if code != 204:
        raise Deferred("Подсчёт участников пока недоступен.")


def stop(directory: Path, force: bool = False) -> None:
    drain(directory, force)
    state_file("stopping")
    try:
        compose(directory, "jitsi", "down", "--timeout", "15")
    except ControlError as exc:
        presence_request(directory, "/release", "POST")
        state_file("failed", str(exc))
        raise
    state_file("stopped")


def resources() -> dict:
    def cpu_sample() -> tuple[int, int]:
        fields = Path("/proc/stat").read_text().splitlines()[0].split()[1:9]
        values = list(map(int, fields))
        return sum(values), sum(values[3:5])

    total_before, idle_before = cpu_sample()
    time.sleep(0.15)
    total_after, idle_after = cpu_sample()
    total = max(total_after - total_before, 1)
    cpu = round(100 * (1 - (idle_after - idle_before) / total))
    memory = {}
    for line in Path("/proc/meminfo").read_text().splitlines():
        key, value = line.split(":", 1)
        if key in {"MemTotal", "MemAvailable"}:
            memory[key] = int(value.split()[0]) // 1024
    disk = shutil.disk_usage(DATA)
    return {
        "cpu": cpu, "ram_mib": memory["MemTotal"] - memory["MemAvailable"],
        "ram_total_mib": memory["MemTotal"], "disk_gib": round(disk.used / 2**30, 1),
        "disk_total_gib": round(disk.total / 2**30, 1),
    }


def status(directory: Path) -> dict:
    containers = running(directory)
    last = state_file()
    if not containers:
        occupancy = {"participants": 0, "conferences": 0}
        current_state = "failed" if last["state"] == "failed" else "stopped"
    else:
        occupancy = presence(directory)
        current_state = "running" if containers == SERVICES and healthy(directory) else "failed"
    return {**last, "state": current_state, "occupancy": occupancy, "resources": resources()}


def same_config(directory: Path, candidate: Path) -> bool:
    def digest(root: Path) -> dict:
        return {
            file.relative_to(root): hashlib.sha256(file.read_bytes()).digest()
            for file in root.rglob("*") if file.is_file()
        }

    return digest(directory) == digest(candidate)


def set_link(link: Path, directory: Path) -> None:
    temporary = link.with_suffix(".new")
    temporary.unlink(missing_ok=True)
    temporary.symlink_to(directory, target_is_directory=True)
    temporary.replace(link)


def up_edge(directory: Path) -> None:
    compose(directory, "edge", "up", "-d", "--pull", "never")
    await_ready(lambda: request("http://127.0.0.1:18080/health")[0] == 200,
                20, "Caddy did not pass its local health check.")


def retain_releases(*directories: Path | None) -> None:
    retained = set(directories)
    for directory in RELEASES.iterdir():
        if directory.is_dir() and not directory.is_symlink() and directory not in retained:
            shutil.rmtree(directory)


def deploy(candidate: Path) -> dict:
    previous = release() if CURRENT.is_symlink() else None
    if previous and same_config(previous, candidate):
        compose(previous, "edge", "up", "-d", "--no-recreate", "--pull", "never")
        await_ready(lambda: request("http://127.0.0.1:18080/health")[0] == 200,
                    20, "Caddy did not pass its local health check.")
        return {"result": "unchanged"}

    was_running = bool(previous and running(previous))
    if was_running and previous:
        occupancy = presence(previous)
        if occupancy is None:
            raise Deferred("Подсчёт участников пока недоступен.")
        if occupancy["participants"]:
            raise Deferred("В конференциях есть участники.")

    # Stage and validate before touching the running release. Compose pulls are
    # serialized with /meet so the daemon never has to build or pull on demand.
    for project in ("edge", "jitsi"):
        compose(candidate, project, "config", "--quiet")
    compose(candidate, "edge", "pull", timeout=300)
    # The images share layers. Pulling them one at a time avoids concurrent
    # snapshot extraction and gives each image its own timeout on a small VPS.
    for service in JITSI_PULL_ORDER:
        compose(candidate, "jitsi", "pull", service, timeout=300)
    compose(candidate, "edge", "run", "--rm", "--no-deps", "--entrypoint", "caddy",
            "edge", "validate", "--config", "/etc/caddy/Caddyfile", "--adapter", "caddyfile")

    if was_running and previous:
        stop(previous)

    version = RELEASES / f"{time.time_ns()}"
    try:
        shutil.copytree(candidate, version)
        up_edge(version)
        if was_running:
            start(version)
        set_link(CURRENT, version)
    except (OSError, ControlError) as exc:
        details = str(exc) if isinstance(exc, ControlError) else "Could not activate release files."
        try:
            if was_running and version.exists() and running(version):
                stop(version)  # A failed readiness probe is not permission to interrupt a call.
            if previous:
                up_edge(previous)
                if was_running:
                    start(previous)
            elif version.exists():
                compose(version, "edge", "down")
        except (OSError, ControlError) as rollback_error:
            if version.exists():
                set_link(CURRENT, version)
            if previous:
                set_link(PREVIOUS, previous)
            raise ControlError(f"{details} Automatic rollback deferred: {rollback_error}") from rollback_error
        outcome = "Previous release restored." if previous else "Initial release was not activated."
        raise ControlError(f"{details} {outcome}") from exc

    if previous:
        set_link(PREVIOUS, previous)
    retain_releases(version, previous)
    return {"result": "deployed"}


def execute(action: str, directory: Path) -> dict:
    if action == "status":
        return status(directory)
    if action == "start":
        start(directory)
        domain = environment(directory)["WATCH_DOMAIN"]
        room = "meet-" + os.urandom(16).hex()
        return {"state": "running", "url": f"https://{domain}/r/{room}"}
    if action == "idle":
        if running(directory) != SERVICES:
            return {"result": "skipped"}
        occupancy = presence(directory)
        if not occupancy or occupancy["participants"] or occupancy["idle_seconds"] < IDLE_SECONDS:
            return {"result": "skipped"}
        stop(directory)
        return {"result": "idle-stopped"}
    force = action.endswith("-confirmed")
    if action.startswith("stop"):
        stop(directory, force)
        return {"state": "stopped"}
    if running(directory):
        stop(directory, force)
    start(directory)
    return {"state": "running"}


def main() -> int:
    arguments = sys.argv[1:]
    actions = {"start", "status", "stop", "restart", "idle", "stop-confirmed", "restart-confirmed"}
    command = arguments[0] if arguments else ""
    if len(arguments) != 1 or command not in actions:
        if os.getuid() != 0 or not (
            arguments == ["rollback"]
            or len(arguments) == 2 and command == "deploy"
            and re.fullmatch(r"/opt/watch-together/staging\.[A-Za-z0-9_]+", arguments[1])
        ):
            return 64
    try:
        with (DATA / "stack.lock").open("a") as lock:
            try:
                fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            except BlockingIOError:
                if command == "status":
                    print(json.dumps({**state_file(), "busy": True, "resources": resources()}))
                else:
                    print(json.dumps({"result": "busy", "message": "Выполняется другая операция."}))
                return 0 if command in {"idle", "status"} else 75
            if command == "deploy":
                result = deploy(Path(arguments[1]))
            elif command == "rollback":
                result = deploy(PREVIOUS.resolve(strict=True))
            else:
                result = execute(command, release())
    except Deferred as exc:
        print(json.dumps({"result": "confirmation-required", "message": str(exc)}))
        return 0 if command == "idle" else 75
    except (ControlError, OSError, KeyError, ValueError) as exc:
        message = str(exc) if isinstance(exc, ControlError) else "Ошибка конфигурации управляющего сервиса."
        print(json.dumps({"result": "failed", "message": message}))
        return 1
    print(json.dumps(result))
    return 0


if __name__ == "__main__":
    sys.exit(main())
