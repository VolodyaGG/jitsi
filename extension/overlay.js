const gridStyles = new CSSStyleSheet();
gridStyles.replaceSync(`
  :host { all: initial; position: fixed; top: 16px; right: 16px;
    z-index: 2147483647; color: #fff; pointer-events: none;
    width: min(390px, calc(100vw - 24px)); }
  * { box-sizing: border-box; }
  [hidden] { display: none !important; }
  .bar { display: flex; justify-content: flex-end; gap: 5px; margin-bottom: 6px; }
  button, .notice { font: 500 12px system-ui, sans-serif; color: white;
    background: #10131bd9; border: 0; border-radius: 8px; padding: 6px 9px; }
  button { cursor: pointer; pointer-events: auto; }
  button:disabled { opacity: .5; cursor: default; }
  button:focus-visible { outline: 2px solid #fff; }
  .grip { cursor: grab; touch-action: none; user-select: none; }
  .grip:active { cursor: grabbing; }
  .grid { display: grid; grid-template-columns: repeat(var(--columns, 3), minmax(0, 1fr));
    gap: 10px; }
  .tile { position: relative; overflow: hidden; min-width: 0; aspect-ratio: 16 / 11;
    border-radius: 12px; background: #29314c; }
  .tile video, .avatar { position: absolute; inset: 0; width: 100%; height: 100%; }
  .tile video { object-fit: cover; }
  .avatar { display: grid; place-items: center; padding-bottom: 14px;
    font: 600 21px system-ui, sans-serif; letter-spacing: .03em; }
  .name { position: absolute; bottom: 4px; left: 4px; right: 4px;
    overflow: hidden; white-space: nowrap; text-overflow: ellipsis;
    color: #fff; background: #10131bbd; border-radius: 5px; padding: 2px 4px;
    font: 500 10px system-ui, sans-serif; }
  .notice { display: table; margin: 0 0 0 auto; max-width: 240px; }
`);

let gridOverlay;
const sizeMin = 80;
const sizeMax = 280;
const sizeStep = 20;

function overlayElement(tag, className, text) {
  const item = document.createElement(tag);
  item.className = className;
  if (text) item.textContent = text;
  return item;
}

function stopOverlay() {
  if (!gridOverlay) return;
  document.removeEventListener("fullscreenchange", gridOverlay.attach);
  window.removeEventListener("resize", gridOverlay.resize);
  gridOverlay.host.remove();
  gridOverlay.peer.close();
  gridOverlay = undefined;
}

function enableDrag(session, grip) {
  const position = (left, top) => {
    const rect = session.host.getBoundingClientRect();
    session.host.style.left = `${Math.max(0, Math.min(left, innerWidth - rect.width))}px`;
    session.host.style.top = `${Math.max(0, Math.min(top, innerHeight - rect.height))}px`;
    session.host.style.right = "auto";
  };
  session.clamp = () => {
    if (!session.host.style.left) return;
    const rect = session.host.getBoundingClientRect();
    position(rect.left, rect.top);
  };
  session.resize = () => sizeGrid(session);
  window.addEventListener("resize", session.resize);
  let dragging;
  grip.addEventListener("pointerdown", event => {
    if (event.button !== 0) return;
    const rect = session.host.getBoundingClientRect();
    dragging = { id: event.pointerId, x: event.clientX - rect.left, y: event.clientY - rect.top };
    grip.setPointerCapture(event.pointerId);
  });
  grip.addEventListener("pointermove", event => {
    if (dragging?.id === event.pointerId) position(event.clientX - dragging.x, event.clientY - dragging.y);
  });
  grip.addEventListener("lostpointercapture", () => { dragging = undefined; });
}

function sizeGrid(session) {
  const count = session.people.length;
  const columns = Math.min(3, Math.max(1, count));
  const rows = Math.max(1, Math.ceil(count / columns));
  const availableHeight = Math.max(48, innerHeight - 55 - (rows - 1) * 10);
  const tileWidth = Math.min(session.tileSize, Math.floor(availableHeight * 16 / (11 * rows)));
  const width = count ? columns * tileWidth + (columns - 1) * 10 : 240;
  session.grid.style.setProperty("--columns", columns);
  session.host.style.width = `min(${width}px, calc(100vw - 24px))`;
  session.smaller.disabled = session.tileSize <= sizeMin;
  session.larger.disabled = session.tileSize >= sizeMax;
  session.clamp();
}

function resizeBy(session, delta) {
  session.tileSize = Math.max(sizeMin, Math.min(sizeMax, session.tileSize + delta));
  sizeGrid(session);
  void chrome.storage.local.set({ gridTileSize: session.tileSize }).catch(() => {});
}

function attachFullscreen(session) {
  const { host } = session;
  const fullscreen = document.fullscreenElement;
  // The Gowo room's own fullscreen button expands its .player-area wrapper.
  // An iframe's internal fullscreen button instead expands the foreign document.
  const target = fullscreen && !["IFRAME", "VIDEO", "AUDIO"].includes(fullscreen.tagName)
    ? fullscreen : document.documentElement;
  if (host.parentElement !== target) target.append(host);
  session.clamp();
}

function updateTile(session, person) {
  let tile = session.tiles.get(person.id);
  if (!tile) {
    const element = overlayElement("div", "tile");
    const avatar = overlayElement("div", "avatar");
    const video = overlayElement("video", "video");
    video.autoplay = true;
    video.muted = true;
    video.playsInline = true;
    const name = overlayElement("span", "name");
    element.append(avatar, video, name);
    tile = { element, avatar, video, name };
    session.tiles.set(person.id, tile);
  }
  const initials = person.name.split(/\s+/).slice(0, 2).map(word => [...word][0] || "").join("");
  tile.name.textContent = person.name;
  tile.avatar.textContent = initials.toLocaleUpperCase() || "?";
  const track = session.tracks.get(person.slot);
  const showVideo = Boolean(person.video && track && track.readyState === "live" && !track.muted);
  tile.video.hidden = !showVideo;
  tile.avatar.hidden = showVideo;
  if (showVideo) {
    if (tile.video.srcObject?.getVideoTracks()[0] !== track) {
      tile.video.srcObject = new MediaStream([track]);
      void tile.video.play().catch(() => {});
    }
  } else {
    tile.video.srcObject = null;
  }
  return tile.element;
}

function renderRoster(session) {
  const { people } = session;
  const ids = new Set(people.map(person => person.id));
  for (const [id, tile] of session.tiles) {
    if (!ids.has(id)) {
      tile.video.srcObject = null;
      tile.element.remove();
      session.tiles.delete(id);
    }
  }
  session.notice.hidden = Boolean(people.length);
  session.notice.textContent = session.ended ? "Звонок завершён." : "Ожидаем участников Jitsi…";
  // Keep existing video elements in place when only track availability changes.
  people.forEach((person, index) => {
    const tile = updateTile(session, person);
    const previous = session.grid.children[index];
    if (previous !== tile) session.grid.insertBefore(tile, previous || null);
  });
  sizeGrid(session);
}

function startOverlay(id) {
  stopOverlay();
  const host = document.createElement("jitsi-gowo-grid");
  const shadow = host.attachShadow({ mode: "closed" });
  shadow.adoptedStyleSheets = [gridStyles];
  const bar = overlayElement("div", "bar");
  const grip = overlayElement("button", "grip", "Перетащить");
  const fullscreen = overlayElement("button", "fullscreen", "⛶");
  const smaller = overlayElement("button", "smaller", "−");
  const larger = overlayElement("button", "larger", "+");
  const close = overlayElement("button", "close", "Скрыть");
  grip.type = fullscreen.type = smaller.type = larger.type = close.type = "button";
  fullscreen.title = "На весь экран вместе с сеткой";
  fullscreen.setAttribute("aria-label", fullscreen.title);
  smaller.setAttribute("aria-label", "Уменьшить плитки");
  larger.setAttribute("aria-label", "Увеличить плитки");
  bar.append(grip, fullscreen, smaller, larger, close);
  const grid = overlayElement("div", "grid");
  const notice = overlayElement("p", "notice", "Ожидаем участников Jitsi…");
  notice.setAttribute("role", "status");
  shadow.append(bar, grid, notice);

  const peer = gridPeer();
  const session = {
    id, peer, host, grid, notice, smaller, larger, tracks: new Map(), tiles: new Map(),
    people: [], tileSize: 120,
  };
  gridOverlay = session;
  enableDrag(session, grip);
  session.attach = () => attachFullscreen(session);
  session.attach();
  document.addEventListener("fullscreenchange", session.attach);
  sizeGrid(session);
  void chrome.storage.local.get("gridTileSize").then(({ gridTileSize }) => {
    if (gridOverlay !== session || session.sizeChanged || !Number.isInteger(gridTileSize)) return;
    session.tileSize = Math.max(sizeMin, Math.min(sizeMax, gridTileSize));
    sizeGrid(session);
  }).catch(() => {});

  smaller.addEventListener("click", () => { session.sizeChanged = true; resizeBy(session, -sizeStep); });
  larger.addEventListener("click", () => { session.sizeChanged = true; resizeBy(session, sizeStep); });
  fullscreen.addEventListener("click", async () => {
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        const area = document.querySelector(".player-area");
        if (!area) {
          window.alert("Сначала открой комнату с плеером Gowo.");
          return;
        }
        await area.requestFullscreen();
      }
    } catch {
      window.alert("Chrome не смог открыть полноэкранный режим.");
    }
  });
  close.addEventListener("click", () => {
    void chrome.runtime.sendMessage({ type: "grid-dismiss", id }).catch(() => {});
    stopOverlay();
  });
  peer.addEventListener("track", event => {
    const slot = peer.getTransceivers().indexOf(event.transceiver);
    if (slot < 0 || slot >= gridSlots || event.track.kind !== "video") return;
    session.tracks.set(slot, event.track);
    for (const type of ["mute", "unmute", "ended"]) {
      event.track.addEventListener(type, () => { if (gridOverlay === session) renderRoster(session); });
    }
    if (gridOverlay === session) renderRoster(session);
  });
}

async function applyOffer(session, offer) {
  await session.peer.setRemoteDescription(offer);
  const answer = await gridLocalDescription(session.peer, await session.peer.createAnswer());
  if (gridOverlay === session && answer) await gridSignal(session.id, "answer", answer);
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id) return;
  if (message.type === "grid-open") {
    startOverlay(message.id);
    respond({});
  } else if (gridOverlay && gridOverlay.id === message.id) {
    const session = gridOverlay;
    if (message.type === "grid-close") stopOverlay();
    if (message.type === "grid-signal") {
      if (message.kind === "offer") {
        void applyOffer(session, message.value).catch(() => {});
      } else if (message.kind === "roster") {
        session.people = message.value;
        renderRoster(session);
      } else if (message.kind === "meeting-ended") {
        session.ended = true;
        session.people = [];
        session.peer.close();
        renderRoster(session);
      }
    }
    respond({});
  }
});
