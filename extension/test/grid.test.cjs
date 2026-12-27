const assert = require("node:assert/strict");
const path = require("node:path");
const test = require("node:test");
const { chromium } = require(process.env.WATCH_OVERLAY_PLAYWRIGHT || "playwright");

const extension = path.dirname(__dirname);

const jitsiPage = "<iframe id='conference-frame'></iframe><div id='conference'></div><script>"
  + "const frame = document.querySelector('iframe'); frame.src = '/test-conference'; "
  + "document.querySelector('#conference').append(frame);</script>";
const jitsiConference = `
  <div id="participant_abc1" class="videocontainer">
    <span class="displayname">Камера</span><video autoplay muted playsinline></video>
  </div>
  <div id="participant_abc2" class="videocontainer">
    <span class="displayname">Аватар</span>
  </div>
  <script>
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 64;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#008b37';
    ctx.fillRect(0, 0, 64, 64);
    window.testStream = canvas.captureStream(12);
    document.querySelector('video').srcObject = testStream;
    setInterval(() => ctx.fillRect(0, 0, 64, 64), 100);
  </script>
`;
const gowoPage = "<style>body{background:#ff6767}</style><main>Тестовая страница Gowo</main>";

async function readGrid(cdp) {
  const { root } = await cdp.send("DOM.getDocument", { depth: -1, pierce: true });
  function findHost(node) {
    if (node.nodeName === "JITSI-GOWO-GRID") return node;
    for (const child of node.children || []) {
      const match = findHost(child);
      if (match) return match;
    }
  }
  const host = findHost(root);
  const shadow = host?.shadowRoots?.[0];
  if (!shadow) return null;
  const { nodeIds } = await cdp.send("DOM.querySelectorAll", {
    nodeId: shadow.nodeId, selector: ".tile",
  });
  const result = await Promise.all(nodeIds.map(async nodeId => {
    const { object } = await cdp.send("DOM.resolveNode", { nodeId });
    const details = await cdp.send("Runtime.callFunctionOn", {
      objectId: object.objectId,
      functionDeclaration: `function () {
        const video = this.querySelector("video");
        return { name: this.querySelector(".name").textContent, avatar: !this.querySelector(".avatar").hidden,
          video: !video.hidden && video.videoWidth > 0 };
      }`,
      returnByValue: true,
    });
    return details.result.value;
  }));
  return result;
}

async function until(read, ok) {
  for (let attempt = 0; attempt < 36; attempt++) {
    const value = await read();
    if (ok(value)) return value;
    await new Promise(resolve => setTimeout(resolve, 350));
  }
  return read();
}

test("shares a camera and an avatar locally in a transparent overlay", { timeout: 50000 }, async t => {
  const context = await chromium.launchPersistentContext("", {
    channel: "chromium",
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  t.after(() => context.close());
  await context.route("https://meet.yaposo.su/**", route => route.fulfill({
    contentType: "text/html; charset=utf-8",
    body: new URL(route.request().url()).pathname === "/test-conference" ? jitsiConference : jitsiPage,
  }));
  await context.route("https://gowo.io/**", route => route.fulfill({
    contentType: "text/html; charset=utf-8", body: gowoPage,
  }));

  const meeting = await context.newPage();
  const gowo = await context.newPage();
  const jitsiUrl = "https://meet.yaposo.su/r/test";
  const gowoUrl = "https://gowo.io/test";
  await meeting.goto(jitsiUrl);
  await gowo.goto(gowoUrl);
  await meeting.frameLocator("#conference iframe").locator("video").waitFor();
  const worker = context.serviceWorkers()[0] || await context.waitForEvent("serviceworker");
  const started = await worker.evaluate(async ({ jitsiUrl, gowoUrl }) => {
    const [source] = await chrome.tabs.query({ url: jitsiUrl });
    const [destination] = await chrome.tabs.query({ url: gowoUrl });
    return activate(source.id, destination.id);
  }, { jitsiUrl, gowoUrl });
  assert.deepEqual(started, { enabled: true });

  const overlay = gowo.locator("jitsi-gowo-grid");
  await overlay.waitFor();
  const surface = await overlay.evaluate(element => ({
    background: getComputedStyle(element).backgroundColor, pointer: getComputedStyle(element).pointerEvents,
    closed: element.shadowRoot === null,
  }));
  assert.deepEqual(surface, { background: "rgba(0, 0, 0, 0)", pointer: "none", closed: true });

  const cdp = await context.newCDPSession(gowo);
  const tiles = await until(() => readGrid(cdp), value => value?.some(tile => tile.video));
  assert.deepEqual(tiles, [
    { name: "Камера", avatar: false, video: true },
    { name: "Аватар", avatar: true, video: false },
  ]);

  await meeting.frameLocator("#conference iframe").locator("#participant_abc1").evaluate(element => {
    element.querySelector("video").srcObject = null;
  });
  const fallback = await until(() => readGrid(cdp), value => value?.length === 2 && value.every(tile => tile.avatar));
  assert.deepEqual(fallback, [
    { name: "Камера", avatar: true, video: false },
    { name: "Аватар", avatar: true, video: false },
  ]);

  await meeting.close();
  await overlay.waitFor({ state: "detached" });
});
