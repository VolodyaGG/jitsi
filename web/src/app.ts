interface Jitsi {
  addEventListener(event: string, callback: (data: never) => void): void;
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
const layout = element("layout");
const connection = element("connection");
const connectionMessage = element("connection-message");
const retry = element("retry");
const actions = element("actions");
const meetRoom = "/r/MeetInApp";
const room = roomPattern.exec(location.pathname)?.[1]?.toLowerCase();

let api: Jitsi | undefined;
let loading = false;
let noticeTimer: number | undefined;

function notice(message: string): void {
  const banner = element("notice");
  banner.textContent = message;
  banner.hidden = false;
  window.clearTimeout(noticeTimer);
  noticeTimer = window.setTimeout(() => { banner.hidden = true; }, 5000);
}

function leave(): void {
  api?.dispose();
  api = undefined;
  layout.hidden = true;
  actions.hidden = true;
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
      configOverwrite: room === "meetinapp"
        ? { disableDeepLinking: true, subject: "MeetInApp" }
        : { disableDeepLinking: true },
    });
    api = instance;
    instance.getIFrame().title = "Видеовстреча Jitsi";
    instance.addEventListener("videoConferenceJoined", () => { actions.hidden = false; });
    instance.addEventListener("readyToClose", leave);
    layout.hidden = false;
    connection.hidden = true;
  } catch {
    api?.dispose();
    api = undefined;
    connectionMessage.textContent = room === "meetinapp"
      ? "MeetInApp ещё не запущен. Попросите организатора создать видеосессию."
      : "Jitsi недоступен. Попросите организатора запустить звонок.";
    retry.hidden = false;
  } finally {
    loading = false;
  }
}

element("copy").addEventListener("click", async () => {
  const invite = new URL(room === "meetinapp" ? meetRoom : `/r/${room}`, location.origin).href;
  try {
    await navigator.clipboard.writeText(invite);
    notice("Приглашение скопировано.");
  } catch {
    notice(invite);
  }
});
retry.addEventListener("click", () => { void connect(); });


if (room) {
  if (room === "meetinapp") document.title = "MeetInApp";
  void connect();
} else if (location.pathname !== "/") {
  connection.hidden = false;
  connectionMessage.textContent = "Проверьте ссылку на встречу.";
}
