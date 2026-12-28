const callStyles = new CSSStyleSheet();
callStyles.replaceSync(`
  :host { all: initial; position: fixed; top: 16px; right: 16px;
    z-index: 2147483647; width: min(390px, calc(100vw - 32px));
    color: #eef0ff; font: 13px system-ui, sans-serif; }
  section { border-radius: 12px; overflow: hidden; background: #10131b;
    box-shadow: 0 5px 25px #0008; }
  header { display: flex; align-items: center; justify-content: flex-end; gap: 5px; padding: 6px; }
  strong { margin-right: auto; margin-left: 5px; }
  button { font: inherit; color: inherit; background: #2f3b58;
    border: 0; border-radius: 6px; padding: 5px 8px; cursor: pointer; }
  button:focus-visible { outline: 2px solid #fff; }
  iframe { display: block; width: 100%; height: min(485px, calc(100dvh - 65px)); border: 0; }
  [hidden] { display: none !important; }
  :host([data-collapsed]) { width: max-content; }
`);

const embeddedOrigin = "https://meet.yaposo.su";
let embeddedCall;

function showEmbeddedCall(room) {
  if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,63}$/.test(room)) return { error: "Некорректная комната." };
  if (embeddedCall) {
    if (embeddedCall.room !== room) return { error: "Сначала выйди из текущего звонка кнопкой «Закрыть»." };
    embeddedCall.setCollapsed(false);
    return { opened: true };
  }

  const host = document.createElement("jitsi-gowo-call");
  const shadow = host.attachShadow({ mode: "closed" });
  shadow.adoptedStyleSheets = [callStyles];
  const panel = document.createElement("section");
  panel.setAttribute("aria-label", "Звонок Jitsi");
  const header = document.createElement("header");
  const title = document.createElement("strong");
  title.textContent = "Звонок Jitsi";
  const toggle = overlayElement("button", "toggle", "Свернуть");
  const close = overlayElement("button", "close", "Закрыть");
  toggle.type = close.type = "button";
  header.append(title, toggle, close);

  const frame = document.createElement("iframe");
  const url = new URL(`/${room}`, embeddedOrigin);
  url.hash = new URLSearchParams({
    "config.disableDeepLinking": "true",
    "config.startWithAudioMuted": "true",
    "config.startWithVideoMuted": "true",
  }).toString();
  frame.src = url.href;
  frame.title = "Видеовстреча Jitsi";
  frame.referrerPolicy = "no-referrer";
  frame.allow = ["camera", "microphone", "autoplay", "fullscreen"]
    .map(feature => `${feature} ${embeddedOrigin}`).join("; ");
  panel.append(header, frame);
  shadow.append(panel);
  document.documentElement.append(host);

  function setCollapsed(value) {
    host.toggleAttribute("data-collapsed", value);
    frame.hidden = value;
    toggle.textContent = value ? "Развернуть" : "Свернуть";
    toggle.setAttribute("aria-expanded", String(!value));
  }

  embeddedCall = { room, setCollapsed };
  toggle.addEventListener("click", () => setCollapsed(!frame.hidden));
  close.addEventListener("click", () => {
    host.remove();
    embeddedCall = undefined;
  });
  setCollapsed(false);
  return { opened: true };
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || message.type !== "grid-call-open") return;
  respond(showEmbeddedCall(message.room));
});
