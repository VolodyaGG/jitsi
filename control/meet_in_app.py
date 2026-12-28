#!/usr/bin/env python3
"""MeetInApp start authorization, bound to Caddy's local upstream."""
import argparse
import fcntl
from getpass import getpass
import hashlib
import hmac
import json
import os
from pathlib import Path
import re
import secrets
import subprocess
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer

ACCESS = Path("/var/lib/meet-in-app/access.json")
ROOM = "/r/MeetInApp"
NICK = re.compile(r"[a-z0-9_]{5,32}")
WORD_MIN = 8
WORD_MAX = 96
FAILURE_LIMIT = 8
WINDOW_SECONDS = 60
MAX_CLIENTS = 1024


def normalize(nick):
    value = nick.strip().removeprefix("@").lower()
    return value if NICK.fullmatch(value) else ""


def settings():
    try:
        data = json.loads(ACCESS.read_text())
    except FileNotFoundError:
        return {"nicks": [], "word": None}
    if not isinstance(data, dict):
        raise ValueError("Invalid MeetInApp access file")
    # Keep organizers if an installation used the earlier personal-code format.
    if "nicks" not in data and all(NICK.fullmatch(nick) for nick in data):
        return {"nicks": sorted(data), "word": None}
    nicks, word = data.get("nicks"), data.get("word")
    if not isinstance(nicks, list) or any(
        not isinstance(nick, str) or not NICK.fullmatch(nick) for nick in nicks
    ):
        raise ValueError("Invalid MeetInApp organizers")
    if word is not None and (
        not isinstance(word, dict)
        or not isinstance(word.get("salt"), str)
        or not re.fullmatch(r"[a-f0-9]{32}", word["salt"])
        or not isinstance(word.get("hash"), str)
        or not re.fullmatch(r"[a-f0-9]{64}", word["hash"])
    ):
        raise ValueError("Invalid MeetInApp password record")
    return data


def word_digest(word, salt):
    return hashlib.scrypt(word.encode("utf-8"), salt=salt, n=16384, r=8, p=1, dklen=32).hex()


def valid_word(word):
    return isinstance(word, str) and WORD_MIN <= len(word) <= WORD_MAX


def allowed(data):
    if not isinstance(data, dict):
        return False
    nick = data.get("nick")
    word = data.get("word")
    if not isinstance(nick, str) or not valid_word(word):
        return False
    config = settings()
    verifier = config["word"]
    if verifier is None:
        return False
    matches_word = hmac.compare_digest(
        verifier["hash"], word_digest(word, bytes.fromhex(verifier["salt"])),
    )
    return matches_word and normalize(nick) in config["nicks"]


class FailedAttempts:
    def __init__(self):
        self.by_client = {}

    def limited(self, client):
        until, count = self.by_client.get(client, (0, 0))
        return until > time.monotonic() and count >= FAILURE_LIMIT

    def record(self, client):
        now = time.monotonic()
        until, count = self.by_client.get(client, (0, 0))
        if until <= now:
            if len(self.by_client) >= MAX_CLIENTS:
                self.by_client = {key: value for key, value in self.by_client.items() if value[0] > now}
                if len(self.by_client) >= MAX_CLIENTS:
                    self.by_client.pop(next(iter(self.by_client)))
            until, count = now + WINDOW_SECONDS, 0
        self.by_client[client] = until, count + 1


def save(data):
    # The setgid directory keeps newly replaced files readable only by the API group.
    with tempfile.NamedTemporaryFile(mode="w", dir=ACCESS.parent, delete=False) as handle:
        temporary = Path(handle.name)
        try:
            os.fchmod(handle.fileno(), 0o640)
            json.dump(data, handle, sort_keys=True)
            handle.flush()
            os.fsync(handle.fileno())
            temporary.replace(ACCESS)
        finally:
            temporary.unlink(missing_ok=True)


class StartJob:
    def __init__(self):
        self.status = "idle"

    def start(self):
        if self.status == "starting":
            return
        self.status = "starting"
        threading.Thread(target=self.run, daemon=True).start()

    def run(self):
        try:
            completed = subprocess.run(
                ["/usr/bin/sudo", "-n", "/usr/local/sbin/watch-stack", "start"],
                stdout=subprocess.DEVNULL, check=False, timeout=220,
            )
            self.status = "ready" if completed.returncode == 0 else "failed"
        except (OSError, subprocess.TimeoutExpired) as exc:
            print(f"MeetInApp could not start Jitsi: {exc}", flush=True)
            self.status = "failed"



class API(BaseHTTPRequestHandler):
    def setup(self):
        self.request.settimeout(4)
        super().setup()

    def log_message(self, _format, *_args):
        # Never log submitted credentials or user identifiers.
        pass

    def reply(self, status, data):
        body = json.dumps(data).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):  # noqa: N802
        if self.path != "/_meet/status":
            self.reply(404, {"error": "unknown-route"})
            return
        self.reply(200, {"status": self.server.job.status, "room": ROOM})

    def do_POST(self):  # noqa: N802
        if self.path != "/_meet/start":
            self.reply(404, {"error": "unknown-route"})
            return
        if self.headers.get_content_type() != "application/json":
            self.reply(415, {"error": "invalid-content-type"})
            return
        try:
            length = int(self.headers.get("Content-Length", "0"))
            if not 0 < length <= 512:
                raise ValueError("invalid length")
            data = json.loads(self.rfile.read(length))
        except (ValueError, UnicodeError, TimeoutError):
            self.reply(400, {"error": "invalid-request"})
            return
        client = self.headers.get("X-Meet-Client") or self.client_address[0]
        if self.server.failures.limited(client):
            self.reply(429, {"error": "try-again-later"})
            return
        try:
            authorized = allowed(data)
        except (OSError, ValueError):
            self.reply(503, {"error": "access-unavailable"})
            return
        if not authorized:
            self.server.failures.record(client)
            self.reply(403, {"allowed": False})
        else:
            self.server.job.start()
            self.reply(202, {"status": "starting", "room": ROOM})


def main():
    parser = argparse.ArgumentParser()
    commands = parser.add_subparsers(dest="action", required=True)
    for action in ("allow", "revoke"):
        commands.add_parser(action).add_argument("nick")
    commands.add_parser("list")
    commands.add_parser("set-word")
    commands.add_parser("serve")
    args = parser.parse_args()
    if args.action == "serve":
        with HTTPServer(("127.0.0.1", 18081), API) as server:
            server.job = StartJob()
            server.failures = FailedAttempts()
            server.serve_forever()
        return

    if args.action == "list":
        for nick in settings()["nicks"]:
            print(f"@{nick}")
        return
    if args.action == "set-word":
        word = getpass("Кодовое слово MeetInApp: ").strip()
        if not valid_word(word):
            parser.error(f"Введите от {WORD_MIN} до {WORD_MAX} символов")
        if word != getpass("Повторите кодовое слово: ").strip():
            parser.error("Кодовые слова не совпадают")
        salt = secrets.token_bytes(16)
        verifier = {"salt": salt.hex(), "hash": word_digest(word, salt)}
    else:
        nick = normalize(args.nick)
        if not nick:
            parser.error("Введите ник в Telegram")

    # Serialize overlapping admin updates while API readers see atomic snapshots.
    with ACCESS.with_suffix(".lock").open("a") as lock:
        os.fchmod(lock.fileno(), 0o600)
        fcntl.flock(lock, fcntl.LOCK_EX)
        data = settings()
        if args.action == "set-word":
            data["word"] = verifier
        elif args.action == "allow":
            data["nicks"] = sorted({*data["nicks"], nick})
        else:
            data["nicks"] = [allowed_nick for allowed_nick in data["nicks"] if allowed_nick != nick]
        save(data)


if __name__ == "__main__":
    main()
