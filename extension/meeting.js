let gridMeeting;

function meetingDocument() {
  try {
    const frame = document.querySelector("#conference iframe");
    return frame?.contentDocument;
  } catch {
    return null;
  }
}

function participants() {
  const frame = meetingDocument();
  if (!frame) return [];
  const users = new Map();
  for (const tile of frame.querySelectorAll(".videocontainer[id^='participant_']")) {
    const id = /^participant_([\w-]+?)(?:_.*)?$/.exec(tile.id)?.[1];
    if (!id) continue;
    const name = tile.querySelector(".displayname")?.textContent?.trim().slice(0, 80);
    const video = tile.querySelector("video");
    const track = video?.srcObject?.getVideoTracks?.().find(item => item.readyState === "live"
      && item.enabled && !item.muted);
    const previous = users.get(id);
    users.set(id, { id, name: name || previous?.name || "Участник", track: track || previous?.track });
  }
  return [...users.values()].slice(0, gridSlots);
}

function stopMeetingGrid() {
  if (!gridMeeting) return;
  clearInterval(gridMeeting.timer);
  gridMeeting.peer.close();
  gridMeeting = undefined;
}

async function updateMeetingGrid(session) {
  if (gridMeeting !== session || session.updating) return;
  session.updating = true;
  try {
    const people = participants();
    const ids = new Set(people.map(person => person.id));
    for (const slot of session.slots) {
      if (!ids.has(slot.id)) slot.id = undefined;
    }
    const roster = [];
    for (const person of people) {
      let slot = session.slots.find(item => item.id === person.id);
      if (!slot) slot = session.slots.find(item => !item.id);
      if (!slot) continue;
      slot.id = person.id;
      const track = person.track ?? null;
      if (slot.sender.track !== track) {
        try {
          await slot.sender.replaceTrack(track);
        } catch {
          await slot.sender.replaceTrack(null);
        }
      }
      roster.push({ id: person.id, name: person.name, slot: slot.index, video: Boolean(slot.sender.track) });
    }
    for (const slot of session.slots) {
      if (!slot.id && slot.sender.track) await slot.sender.replaceTrack(null);
    }
    const snapshot = JSON.stringify(roster);
    if (gridMeeting === session && session.snapshot !== snapshot) {
      session.snapshot = snapshot;
      void gridSignal(session.id, "roster", roster);
    }
    if (!meetingDocument() && session.hadRoom && gridMeeting === session) {
      void gridSignal(session.id, "meeting-ended");
      stopMeetingGrid();
    }
    session.hadRoom ||= Boolean(meetingDocument());
  } catch {
    // The peer can close while an asynchronous track replacement is pending.
  } finally {
    session.updating = false;
  }
}

async function startMeetingGrid(id) {
  stopMeetingGrid();
  const peer = gridPeer();
  const slots = Array.from({ length: gridSlots }, (_, index) => ({
    index, sender: peer.addTransceiver("video", { direction: "sendonly" }).sender,
  }));
  const session = { id, peer, slots };
  gridMeeting = session;
  await updateMeetingGrid(session);
  if (gridMeeting !== session) return;
  const offer = await gridLocalDescription(peer, await peer.createOffer());
  if (offer && gridMeeting === session) void gridSignal(id, "offer", offer);
  if (gridMeeting === session) {
    session.timer = setInterval(() => { void updateMeetingGrid(session); }, 800);
  }
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id) return;
  if (message.type === "grid-start") {
    respond({});
    void startMeetingGrid(message.id).catch(() => {
      void gridSignal(message.id, "meeting-ended");
    });
  } else if (gridMeeting?.id === message.id) {
    if (message.type === "grid-close") stopMeetingGrid();
    if (message.type === "grid-signal" && message.kind === "answer") {
      void gridMeeting.peer.setRemoteDescription(message.value).catch(() => {});
    }
    respond({});
  }
});
