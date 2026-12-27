/* Shared by the two isolated content scripts. All media stays in this browser. */
const gridSlots = 9;

function gridSignal(id, kind, value) {
  return chrome.runtime.sendMessage({ type: "grid-signal", id, kind, value }).catch(() => {});
}

function gridPeer() {
  return new RTCPeerConnection({ iceServers: [] });
}

async function gridLocalDescription(peer, description) {
  await peer.setLocalDescription(description);
  if (peer.iceGatheringState !== "complete") {
    await new Promise(resolve => {
      const timeout = setTimeout(finish, 5000);
      function finish() {
        clearTimeout(timeout);
        peer.removeEventListener("icegatheringstatechange", check);
        resolve();
      }
      function check() {
        if (peer.iceGatheringState === "complete" || peer.signalingState === "closed") finish();
      }
      peer.addEventListener("icegatheringstatechange", check);
      check();
    });
  }
  return peer.localDescription?.toJSON();
}
