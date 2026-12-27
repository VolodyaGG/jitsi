from pathlib import Path
from unittest import TestCase
from unittest.mock import patch

from control import stack

DIRECTORY = Path("/release")


class LifecycleTest(TestCase):
    def test_blank_compose_output_means_every_service_is_stopped(self):
        with patch.object(stack, "compose", return_value="\n"):
            self.assertEqual(stack.running(DIRECTORY), set())

    def test_idle_only_stops_with_authoritative_fifteen_minutes(self):
        for occupancy in [
            None,
            {"participants": 1, "idle_seconds": 900},
            {"participants": 0, "idle_seconds": 899},
        ]:
            with self.subTest(occupancy=occupancy), patch.object(stack, "running", return_value=stack.SERVICES), \
                 patch.object(stack, "presence", return_value=occupancy), patch.object(stack, "stop") as stop:
                self.assertEqual(stack.execute("idle", DIRECTORY), {"result": "skipped"})
                stop.assert_not_called()
        with patch.object(stack, "running", return_value=stack.SERVICES), \
             patch.object(stack, "presence", return_value={"participants": 0, "idle_seconds": 900}), \
             patch.object(stack, "stop") as stop:
            self.assertEqual(stack.execute("idle", DIRECTORY), {"result": "idle-stopped"})
            stop.assert_called_once_with(DIRECTORY)

    def test_stop_checks_atomic_drain_before_touching_containers(self):
        for code in (409, 0, 403):
            with self.subTest(code=code), patch.object(stack, "running", return_value=stack.SERVICES), \
                 patch.object(stack, "presence_request", return_value=(code, b"")), \
                 patch.object(stack, "compose") as compose:
                with self.assertRaises(stack.Deferred):
                    stack.stop(DIRECTORY)
                compose.assert_not_called()

    def test_deploy_defers_active_calls_without_pull(self):
        with patch.object(stack.CURRENT.__class__, "is_symlink", return_value=True), \
             patch.object(stack, "release", return_value=DIRECTORY), \
             patch.object(stack, "same_config", return_value=False), \
             patch.object(stack, "running", return_value=stack.SERVICES), \
             patch.object(stack, "presence", return_value={"participants": 1}), \
             patch.object(stack, "compose") as compose:
            with self.assertRaises(stack.Deferred):
                stack.deploy(Path("/candidate"))
            compose.assert_not_called()
