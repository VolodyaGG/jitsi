import { decodeWatchMessage, encodeWatchMessage, isNewer, validateGowoUrl } from "./watch.js";
import type { WatchMessage, WatchState } from "./watch.js";

interface Jitsi {
  addEventListener(event: string, callback: (data: never) => void): void;
  executeCommand(command: string, ...arguments_: string[]): void;
  getParticipantsInfo(): { participantId: string }[];
  getIFrame(): HTMLIFrameElement;
  dispose(): void;
}

declare global {
  interface Window {
    JitsiMeetExternalAPI?: new (domain: string, options: object) => Jitsi;
  }
}

function element<ElementType extends HTMLElement = HTMLElement>(id: string): ElementType {
  const found = document.getElementById(id);
  if (!found) throw new Error(`Отсутствует элемент ${id}`);
  return found as ElementType;
}

const roomPattern = /^\/r\/([A-Za-z0-9][A-Za-z0-9-]{0,63})\/?$/;
const buttonId = "watch-together";
const icon = "data:image/svg+xml;base64," + btoa(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="none" stroke="white" stroke-width="2" d="M3 5h18v14H3z"/><path fill="white" d="m9 8 7 4-7 4z"/></svg>',
);

const layout = element("layout");
const panel = element("panel");
const connection = element("connection");
const connectionMessage = element("connection-message");
const retry = element("retry");
const actions = element("actions");
const form = element<HTMLFormElement>("share");
const urlInput = element<HTMLInputElement>("gowo-url");
const openRoom = element<HTMLAnchorElement>("open-room");
const embed = element("embed");
const player = element("player");
const embedHelp = element("embed-help");
const status = element("watch-status");
const room = roomPattern.exec(location.pathname)?.[1]?.toLowerCase();

let api: Jitsi | undefined;
let localParticipant: string | undefined;
let state: WatchState | undefined;
let loading = false;
let noticeTimer: number | undefined;

function notice(message: string): void {
  const banner = element("notice");
  banner.textContent = message;
  banner.hidden = false;
  window.clearTimeout(noticeTimer);
  noticeTimer = window.setTimeout(() => { banner.hidden = true; }, 5000);
}

function showWatchState(): void {
  openRoom.hidden = !state;
  embed.hidden = !state;
  player.replaceChildren();
  embedHelp.hidden = true;
  if (state) {
    openRoom.href = state.url;
    status.textContent = "Комната просмотра открыта для участников звонка.";
  } else {
    openRoom.removeAttribute("href");
    status.textContent = "Ссылкой на комнату Gowo пока никто не поделился.";
  }
}

function send(message: WatchMessage, target?: string): void {
  if (!localParticipant || !api) return;
  const encoded = encodeWatchMessage(message);
  const recipients = target ? [target] : api.getParticipantsInfo().map(person => person.participantId);
  for (const recipient of recipients) {
    if (recipient !== localParticipant) api.executeCommand("sendEndpointTextMessage", recipient, encoded);
  }
}

function sync(target?: string): void {
  send(state ? { type: "state", state } : { type: "request" }, target);
}

function leave(): void {
  localParticipant = undefined;
  state = undefined;
  api?.dispose();
  api = undefined;
  panel.hidden = true;
  layout.hidden = true;
  actions.hidden = true;
  urlInput.value = "";
  showWatchState();
  connection.hidden = false;
  connectionMessage.textContent = "Вы вышли из встречи.";
  retry.hidden = false;
}

function loadApi(): Promise<NonNullable<Window["JitsiMeetExternalAPI"]>> {
  if (window.JitsiMeetExternalAPI) return Promise.resolve(window.JitsiMeetExternalAPI);
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    const timeout = window.setTimeout(failed, 10000);
    function failed(): void {
      window.clearTimeout(timeout);
      script.remove();
      reject(new Error("Jitsi недоступен"));
    }
    script.src = "/external_api.js";
    script.onerror = failed;
    script.onload = () => {
      window.clearTimeout(timeout);
      if (window.JitsiMeetExternalAPI) resolve(window.JitsiMeetExternalAPI);
      else failed();
    };
    document.head.append(script);
  });
}

async function connect(): Promise<void> {
  if (!room || loading || api) return;
  loading = true;
  retry.hidden = true;
  connection.hidden = false;
  connectionMessage.textContent = "Подключаем Jitsi…";
  try {
    const ExternalApi = await loadApi();
    const instance = new ExternalApi(location.host, {
      roomName: room,
      parentNode: element("conference"),
      lang: "ru",
      configOverwrite: {
        disableDeepLinking: true,
        customToolbarButtons: [{ id: buttonId, icon, text: "Совместный просмотр" }],
      },
    });
    api = instance;
    instance.getIFrame().title = "Видеовстреча Jitsi";
    instance.addEventListener("toolbarButtonClicked", ({ key }: { key: string }) => {
      if (key !== buttonId) return;
      if (!localParticipant) {
        notice("Сначала войдите в конференцию.");
        return;
      }
      panel.hidden = !panel.hidden;
      if (!panel.hidden) sync();
    });
    instance.addEventListener("videoConferenceJoined", ({ id }: { id: string }) => {
      localParticipant = id;
      actions.hidden = false;
      sync();
    });
    instance.addEventListener("participantJoined", ({ id }: { id: string }) => sync(id));
    instance.addEventListener("dataChannelOpened", () => sync());
    instance.addEventListener("endpointTextMessageReceived", (event: {
      senderInfo?: { id?: string };
      eventData?: { text?: string };
    }) => {
      const sender = event.senderInfo?.id;
      const text = event.eventData?.text;
      if (!localParticipant || !sender || sender === localParticipant || typeof text !== "string") return;
      const message = decodeWatchMessage(text);
      if (message?.type === "request" && state) send({ type: "state", state }, sender);
      if (message?.type === "state" && isNewer(message.state, state)) {
        const previousUrl = state?.url;
        state = message.state;
        if (state.url !== previousUrl) {
          showWatchState();
          if (panel.hidden) notice("Доступна комната совместного просмотра.");
        }
      }
    });
    instance.addEventListener("videoConferenceLeft", () => {
      localParticipant = undefined;
      panel.hidden = true;
      player.replaceChildren();
    });
    instance.addEventListener("readyToClose", leave);
    layout.hidden = false;
    connection.hidden = true;
  } catch {
    api?.dispose();
    api = undefined;
    connectionMessage.textContent = "Jitsi недоступен. Попросите владельца запустить его через /meet.";
    retry.hidden = false;
  } finally {
    loading = false;
  }
}

form.addEventListener("submit", event => {
  event.preventDefault();
  if (!localParticipant) return;
  const url = validateGowoUrl(urlInput.value.trim());
  if (!url) {
    status.textContent = "Введите HTTPS-ссылку на комнату Gowo.";
    return;
  }
  const previousUrl = state?.url;
  state = { url, clock: Math.max(Date.now(), (state?.clock ?? 0) + 1), revision: crypto.randomUUID() };
  urlInput.value = "";
  if (previousUrl !== url) showWatchState();
  sync();
});

embed.addEventListener("click", () => {
  if (!state || player.firstChild) return;
  const frame = document.createElement("iframe");
  frame.src = state.url;
  frame.title = "Комната Gowo";
  frame.referrerPolicy = "no-referrer";
  frame.allow = "autoplay; fullscreen; picture-in-picture; microphone 'none'; camera 'none'";
  player.append(frame);
  embed.hidden = true;
  embedHelp.hidden = false;
});

element("close").addEventListener("click", () => { panel.hidden = true; });
element("copy").addEventListener("click", async () => {
  const invite = new URL(`/r/${room}`, location.origin).href;
  try {
    await navigator.clipboard.writeText(invite);
    notice("Приглашение скопировано.");
  } catch {
    notice(invite);
  }
});
retry.addEventListener("click", () => { void connect(); });

showWatchState();
if (room) void connect();
else if (location.pathname === "/") {
  element("welcome").hidden = false;
  element("create").addEventListener("click", () => {
    location.assign(`/r/meet-${crypto.randomUUID()}`);
  });
} else {
  connection.hidden = false;
  connectionMessage.textContent = "Проверьте ссылку на встречу.";
}
