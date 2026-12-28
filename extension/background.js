const meetingOrigin = "https://meet.yaposo.su";
const gowoOrigins = new Set([
  "https://gowo.io", "https://www.gowo.io", "https://gowo.tv", "https://www.gowo.tv",
]);
const fromMeeting = new Set(["offer", "roster", "meeting-ended"]);
let operations = Promise.resolve();

function roomName(url) {
  try {
    const { origin, pathname, username, password } = new URL(url);
    if (origin === meetingOrigin && !username && !password) {
      return /^\/r\/([A-Za-z0-9][A-Za-z0-9-]{0,63})\/?$/.exec(pathname)?.[1];
    }
  } catch {
    return undefined;
  }
}

function isMeeting(url) {
  return Boolean(roomName(url));
}

function isGowo(url) {
  try {
    return gowoOrigins.has(new URL(url).origin);
  } catch {
    return false;
  }
}

async function currentSession() {
  const { gridSession } = await chrome.storage.session.get("gridSession");
  return gridSession;
}

function deliver(tab, message) {
  return chrome.tabs.sendMessage(tab, message, { frameId: 0 });
}

async function end(session) {
  if (!session) return;
  await chrome.storage.session.remove("gridSession");
  await Promise.allSettled([session.meeting, session.gowo].map(tab => deliver(tab, {
    type: "grid-close", id: session.id,
  })));
}

function serialize(task) {
  const result = operations.then(task);
  operations = result.catch(() => {});
  return result;
}

async function getChoices() {
  const [active] = await chrome.tabs.query({ active: true, currentWindow: true });
  const session = await currentSession();
  const tabs = await chrome.tabs.query({ url: `${meetingOrigin}/r/*` });
  return {
    active: active?.id,
    onGowo: isGowo(active?.url),
    enabled: session?.gowo === active?.id,
    meetings: tabs.filter(tab => isMeeting(tab.url)).map(tab => ({
      id: tab.id,
      title: roomName(tab.url),
    })),
  };
}

async function activate(meetingId, gowoId) {
  const [meeting, gowo] = await Promise.all([chrome.tabs.get(meetingId), chrome.tabs.get(gowoId)]);
  if (!isMeeting(meeting.url) || !isGowo(gowo.url)) return { error: "Выбери открытые вкладки Jitsi и Gowo." };
  await end(await currentSession());

  const session = { id: crypto.randomUUID(), meeting: meetingId, gowo: gowoId };
  await chrome.storage.session.set({ gridSession: session });
  try {
    await deliver(gowoId, { type: "grid-open", id: session.id });
    await deliver(meetingId, { type: "grid-start", id: session.id });
    return { enabled: true };
  } catch {
    await end(session);
    return { error: "Обнови вкладки Jitsi и Gowo после установки расширения и попробуй снова." };
  }
}

async function fromPopup(message) {
  if (message.type === "grid-choices") return getChoices();
  if (message.type === "grid-enable") return activate(message.meeting, message.gowo);
  if (message.type === "grid-call-join") return openCall(message.gowo, message.url);
  if (message.type === "grid-disable") await end(await currentSession());
  return { enabled: false };
}

async function openCall(tabId, url) {
  const room = roomName(url);
  if (!room) return { error: "Вставь ссылку на встречу meet.yaposo.su/r/… из Telegram." };
  const tab = await chrome.tabs.get(tabId);
  if (!isGowo(tab.url)) return { error: "Сначала открой вкладку Gowo." };
  const session = await currentSession();
  if (session?.gowo === tabId) await end(session);
  try {
    return await deliver(tabId, { type: "grid-call-open", room });
  } catch {
    return { error: "Обнови вкладку Gowo и попробуй снова." };
  }
}

async function relay(message, sender) {
  const session = await currentSession();
  if (!session || message.id !== session.id || sender.frameId !== 0) return;
  const meetingSide = sender.tab?.id === session.meeting && isMeeting(sender.url);
  const gowoSide = sender.tab?.id === session.gowo && isGowo(sender.url);
  if (gowoSide && message.type === "grid-dismiss") {
    await end(session);
  } else if (message.type === "grid-signal"
    && ((meetingSide && fromMeeting.has(message.kind)) || (gowoSide && message.kind === "answer"))) {
    const destination = meetingSide ? session.gowo : session.meeting;
    try {
      await deliver(destination, message);
    } catch {
      await end(session);
    }
  }
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id || typeof message?.type !== "string"
    || !message.type.startsWith("grid-")) return false;
  const popup = sender.url === chrome.runtime.getURL("popup.html") && !sender.tab;
  const task = popup ? () => fromPopup(message) : () => relay(message, sender);
  serialize(task).then(result => respond(result ?? {})).catch(() => {
    respond({ error: "Не удалось связаться с вкладками." });
  });
  return true;
});

function onPageGone(tabId) {
  serialize(async () => {
    const session = await currentSession();
    if (session?.meeting === tabId || session?.gowo === tabId) await end(session);
  }).catch(() => {});
}

chrome.tabs.onRemoved.addListener(onPageGone);
chrome.tabs.onUpdated.addListener((tabId, change) => {
  if (change.status === "loading") onPageGone(tabId);
});
