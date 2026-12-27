import os
from unittest import TestCase

os.environ.setdefault("TELEGRAM_OWNER_ID", "100")

from control.bot import OWNER_ID, Access


class DelegatedAccessTest(TestCase):
    def setUp(self):
        self.access = Access(":memory:")
        self.addCleanup(self.access.db.close)
        self.access.bind(-12345)

    def test_group_scope_revocation_and_owner_only_private_control(self):
        group = -12345
        player = OWNER_ID + 1
        self.assertFalse(self.access.allows(player, group, "supergroup", "start"))
        self.assertTrue(self.access.grant(player, "player"))
        self.assertTrue(self.access.allows(player, group, "supergroup", "start"))
        self.assertTrue(self.access.allows(player, group, "supergroup", "stop"))
        self.assertFalse(self.access.allows(player, group, "supergroup", "restart"))
        self.assertFalse(self.access.allows(player, group - 1, "supergroup", "start"))
        self.assertFalse(self.access.allows(player, player, "private", "start"))
        self.assertTrue(self.access.allows(OWNER_ID, OWNER_ID, "private", "restart"))
        self.assertTrue(self.access.revoke(str(player)))
        self.assertFalse(self.access.allows(player, group, "supergroup", "stop"))

    def test_username_reassignment_does_not_transfer_existing_access(self):
        original = OWNER_ID + 1
        newcomer = OWNER_ID + 2
        self.access.remember(original, "Player")
        self.access.grant(original, "player")
        self.access.remember(newcomer, "PLAYER")
        self.assertEqual(self.access.candidate("player"), newcomer)
        self.assertFalse(self.access.grant(newcomer, "player"))
        self.assertTrue(self.access.allows(original, -12345, "group", "start"))
        self.assertFalse(self.access.allows(newcomer, -12345, "group", "start"))
