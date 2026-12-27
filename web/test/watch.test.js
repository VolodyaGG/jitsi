import { test } from "node:test";
import assert from "node:assert/strict";
import { validateGowoUrl, decodeWatchMessage, encodeWatchMessage, isNewer } from "../dist/watch.js";

test("only direct HTTPS links at approved Gowo hosts are shared", () => {
  assert.equal(validateGowoUrl("https://gowo.io/room/abc"), "https://gowo.io/room/abc");
  for (const url of [
    "http://gowo.io/room/abc", "https://gowo.io.evil.example/abc",
    "https://gowo.io@evil.example/abc", "https://secret@gowo.io/abc",
    "https://gowo.io:8080/abc", "https://gowo.io/", "javascript:alert(1)",
  ]) assert.equal(validateGowoUrl(url), null, url);
});

test("late join sync keeps the latest valid revision", () => {
  const state = { url: "https://gowo.io/room/abc", clock: 10, revision: "a".repeat(36) };
  const lookup = encodeWatchMessage({ type: "request" });
  assert.deepEqual(decodeWatchMessage(lookup), { type: "request" });
  const reply = encodeWatchMessage({ type: "state", state });
  assert.deepEqual(decodeWatchMessage(reply), { type: "state", state });
  assert.equal(isNewer(state, undefined), true);
  assert.equal(isNewer(state, state), false);
  assert.equal(isNewer({ ...state, revision: "b".repeat(36) }, state), true);
  const spoofed = encodeWatchMessage({ type: "state", state: { ...state, clock: Number.MAX_SAFE_INTEGER } });
  assert.equal(decodeWatchMessage(spoofed, 10), null);
});
