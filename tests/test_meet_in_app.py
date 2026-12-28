import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

from control import meet_in_app


class MeetInAppTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        access = Path(directory.name) / "access.json"
        patcher = patch.object(meet_in_app, "ACCESS", access)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.word = "shared test word"
        self.salt = b"\0" * 16
        self.write_config(["organizer", "second_admin"])
        self.failures = meet_in_app.FailedAttempts()

    def write_config(self, nicks):
        meet_in_app.save({
            "nicks": nicks,
            "word": {
                "salt": self.salt.hex(),
                "hash": meet_in_app.word_digest(self.word, self.salt),
            },
        })

    def request(self, body, client="192.0.2.1"):
        handler = meet_in_app.API.__new__(meet_in_app.API)
        raw = json.dumps(body).encode()
        handler.path = "/_meet/start"
        handler.headers = Mock()
        handler.headers.get_content_type.return_value = "application/json"
        headers = {"Content-Length": str(len(raw)), "X-Meet-Client": client}
        handler.headers.get.side_effect = headers.get
        handler.rfile = io.BytesIO(raw)
        handler.reply = Mock()
        handler.server = Mock()
        handler.server.failures = self.failures
        handler.do_POST()
        return handler

    def test_requires_nick_and_word(self):
        for body in (
            {"nick": "organizer"},
            {"nick": "organizer", "word": "wrong word"},
            {"nick": "not_allowed", "word": self.word},
        ):
            request = self.request(body)
            request.reply.assert_called_once_with(403, {"allowed": False})
            request.server.job.start.assert_not_called()

    def test_same_word_works_for_both_organizers(self):
        for nick in ("@Organizer", "second_admin"):
            request = self.request({"nick": nick, "word": self.word})
            request.reply.assert_called_once_with(202, {"status": "starting", "room": "/r/MeetInApp"})
            request.server.job.start.assert_called_once_with()

    def test_revocation_removes_one_organizer(self):
        self.write_config(["second_admin"])
        self.request({"nick": "organizer", "word": self.word}).reply.assert_called_once_with(
            403, {"allowed": False},
        )
        self.request({"nick": "second_admin", "word": self.word}).server.job.start.assert_called_once()

    def test_failed_attempts_are_limited_per_client(self):
        for _ in range(meet_in_app.FAILURE_LIMIT):
            self.request({"nick": "organizer"})
        body = {"nick": "organizer", "word": self.word}
        request = self.request(body)
        request.reply.assert_called_once_with(429, {"error": "try-again-later"})
        request.server.job.start.assert_not_called()
        self.request(body, client="192.0.2.2").server.job.start.assert_called_once()
