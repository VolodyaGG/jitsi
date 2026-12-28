(() => {
  const origin = "https://meet.yaposo.su";
  const protocol = "companion:meeting-action";
  if (window.origin !== origin) return;

  if (window === window.top) {
    if (location.pathname.startsWith("/r/")) {
      document.addEventListener("DOMContentLoaded", () => {
        const header = document.querySelector("body > header.top");
        if (header) header.hidden = true;
        const conference = document.getElementById("conference");
        if (!conference) return;
        function labelRoom() {
          const room = conference.querySelector("iframe[title]");
          if (!room) return;
          room.setAttribute("aria-label", room.title);
          room.removeAttribute("title");
        }
        labelRoom();
        new MutationObserver(labelRoom).observe(conference, {
          childList: true, subtree: true, attributes: true, attributeFilter: ["title"],
        });
      }, { once: true });
    }
    window.addEventListener("message", event => {
      const room = document.querySelector("#conference iframe");
      const data = event.data;
      if (!room || event.source !== room.contentWindow || event.origin !== origin
        || data?.protocol !== protocol || !["stage", "copy"].includes(data.action)) return;
      location.assign("/_watch/native-action?" + new URLSearchParams({ action: data.action }));
    });
    return;
  }

  const send = action => window.top.postMessage({ protocol, action }, origin);

  function control(id, label) {
    const button = document.createElement("button");
    button.type = "button";
    button.id = id;
    button.setAttribute("aria-label", label);
    button.className = "companion-tool";
    return button;
  }

  const button = control("companion-gowo-stage", "Открыть Gowo");
  const logo = document.createElement("img");
  logo.src = "data:image/png;base64,__COMPANION_GOWO_PNG__";
  logo.alt = "";
  logo.width = 22;
  logo.height = 22;
  button.append(logo);

  const copy = control("companion-copy-invite", "Скопировать ссылку на звонок");
  copy.innerHTML = '<svg aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round"><path d="M10 13.5l4-4M8 16l-1 1a3 3 0 0 1-4-4l4-4a3 3 0 0 1 4 0M16 8l1-1a3 3 0 0 1 4 4l-4 4a3 3 0 0 1-4 0"/></svg>';
  copy.addEventListener("click", async event => {
    if (!event.isTrusted) return;
    const invite = new URL(window.top.location.pathname, origin);
    if (!/^\/r\/[a-z0-9][a-z0-9-]{0,63}\/?$/i.test(invite.pathname)) return;
    if (invite.pathname.toLowerCase().replace(/\/$/, "") === "/r/meetinapp") {
      invite.pathname = "/r/MeetInApp";
    }
    try {
      await navigator.clipboard.writeText(invite.href);
      showStatus("Ссылка скопирована");
    } catch {
      send("copy");
    }
  });

  const status = document.createElement("output");
  status.setAttribute("role", "status");
  status.hidden = true;
  Object.assign(status.style, {
    position: "fixed", bottom: "10px", right: "12px", background: "#22242d",
    color: "white", borderRadius: "6px", padding: "6px 9px", zIndex: "9999",
  });
  let statusTimer;
  function showStatus(message) {
    if (message === "Ссылка скопирована") {
      copy.classList.add("companion-copied");
      clearTimeout(statusTimer);
      statusTimer = setTimeout(() => { copy.classList.remove("companion-copied"); }, 1600);
      return;
    }
    status.textContent = message;
    status.hidden = false;
    clearTimeout(statusTimer);
    statusTimer = setTimeout(() => { status.hidden = true; }, 2500);
  }

  window.addEventListener("message", event => {
    if (event.source === window.top && event.origin === origin && typeof event.data?.companionStatus === "string") {
      showStatus(event.data.companionStatus);
    }
  });

  button.addEventListener("click", event => {
    if (event.isTrusted) send("stage");
  });

  const tooltip = document.createElement("span");
  tooltip.className = "companion-tool-tip";
  tooltip.hidden = true;
  tooltip.setAttribute("role", "tooltip");

  function describe(button) {
    const hide = () => { tooltip.hidden = true; };
    const show = () => {
      const rect = button.getBoundingClientRect();
      tooltip.textContent = button.getAttribute("aria-label");
      tooltip.hidden = false;
      const left = Math.min(innerWidth - tooltip.offsetWidth - 4,
        Math.max(4, rect.left + (rect.width - tooltip.offsetWidth) / 2));
      const top = Math.min(innerHeight - tooltip.offsetHeight - 2, rect.bottom + 5);
      Object.assign(tooltip.style, { left: left + "px", top: top + "px" });
    };
    button.addEventListener("pointerenter", show);
    button.addEventListener("pointerleave", hide);
    button.addEventListener("focus", show);
    button.addEventListener("blur", hide);
    button.addEventListener("click", hide);
  }

  const gowoSlot = document.createElement("div");
  const copySlot = document.createElement("div");
  gowoSlot.className = copySlot.className = "companion-tool-slot";
  gowoSlot.append(button);
  copySlot.append(copy);
  describe(button);
  describe(copy);

  function place() {
    const row = document.querySelector("#new-toolbox .toolbox-content-items");
    if (!row) return;
    const controls = [...row.querySelectorAll("[aria-label]")];
    const share = controls.find(control => /shar(?:e|ing) your screen|stop screen sharing|демонстрац.*экран|показ.*экран|поделиться экран/i.test(control.getAttribute("aria-label")));
    const camera = controls.find(control => /camera|камер|видеосвяз|(?:начать|остановить|включить|выключить) видео/i.test(control.getAttribute("aria-label")));
    let anchor = share || camera;
    while (anchor?.parentElement && anchor.parentElement !== row) anchor = anchor.parentElement;
    if (anchor?.parentElement === row) {
      if (anchor.nextElementSibling !== gowoSlot) anchor.after(gowoSlot);
    } else if (gowoSlot.parentElement !== row) {
      row.prepend(gowoSlot);
    }
    if (gowoSlot.nextElementSibling !== copySlot) gowoSlot.after(copySlot);
  }

  function watch() {
    const mask = document.createElement("style");
    mask.textContent = `
      #new-toolbox .companion-tool-slot { display: flex; align-items: center; }
      #new-toolbox button.companion-tool {
        appearance: none; border: 0; padding: 0; width: 40px; height: 40px;
        display: grid; place-items: center; border-radius: 6px;
        color: white; background: transparent; cursor: pointer;
        transition: background-color 120ms ease;
      }
      #new-toolbox button.companion-tool:hover { background: #303238; }
      #new-toolbox button.companion-tool:active { background: #3b3d43; }
      #new-toolbox button.companion-tool:focus-visible { outline: 2px solid white; outline-offset: -2px; }
      .companion-tool-tip {
        position: fixed; z-index: 9999; pointer-events: none; padding: 4px 7px;
        border-radius: 4px; background: #25272c; color: white; font: 12px system-ui, sans-serif;
      }
      .companion-tool-tip[hidden] { display: none; }
      #new-toolbox button.companion-tool.companion-copied { color: #74d7aa; }
      .companion-gowo-stage #largeVideoElementsContainer,
      .companion-gowo-stage #largeVideoBackgroundContainer { opacity: 0 !important; }
    `;
    document.head.append(mask);
    document.body.append(status, tooltip);
    place();
    new MutationObserver(place).observe(document.body, {
      childList: true, subtree: true, attributes: true, attributeFilter: ["aria-label"],
    });
  }

  if (document.body) watch();
  else document.addEventListener("DOMContentLoaded", watch, { once: true });
})();
