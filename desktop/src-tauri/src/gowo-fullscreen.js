(() => {
  if (!window.origin.startsWith("https://")) return;

  // Each frame fills its own viewport. Parents expand only the iframe that requested it.
  const protocol = "jitsi-companion/fullscreen/1";
  let active;
  const runningInFrame = window.parent !== window;

  function notify(target, action) {
    target.postMessage({ protocol, action }, "*");
  }

  function changed(element) {
    for (const name of ["fullscreenchange", "webkitfullscreenchange"]) {
      (element.isConnected ? element : document).dispatchEvent(new Event(name, { bubbles: true }));
    }
  }

  function exit({ tellParent = true, tellChild = true } = {}) {
    if (!active) return;
    const { element, undo, child } = active;
    active = undefined;
    if (tellChild && child) notify(child, "clear");
    undo();
    changed(element);
    if (tellParent && runningInFrame) notify(window.parent, "exit");
  }

  function enter(element, child) {
    if (active?.element === element) return;
    if (active) exit({ tellParent: false });

    const styles = new Map();
    function override(target, properties) {
      for (const [name, value] of Object.entries(properties)) {
        const previous = styles.get(target) ?? [];
        previous.push([name, target.style.getPropertyValue(name), target.style.getPropertyPriority(name)]);
        styles.set(target, previous);
        target.style.setProperty(name, value, "important");
      }
    }

    override(element, {
      position: "fixed", inset: "0", width: "100%", height: "100%",
      "max-width": "none", "max-height": "none", margin: "0", padding: "0",
      border: "0", "box-sizing": "border-box", "z-index": "2147483647",
      background: "black", "object-fit": "contain", overflow: "hidden",
    });
    override(document.documentElement, { overflow: "hidden" });
    for (const stream of element.querySelectorAll(".stream")) {
      override(stream, { height: "100%" });
    }

    // The top layer avoids clipping by the player's transformed or overflowing ancestors.
    const addPopover = typeof element.showPopover === "function" && !element.hasAttribute("popover");
    let promoted = false;
    if (addPopover) {
      element.setAttribute("popover", "manual");
      try {
        element.showPopover();
        promoted = true;
      } catch {
        element.removeAttribute("popover");
      }
    }

    const observer = new MutationObserver(() => {
      if (!element.isConnected || (child && child !== element.contentWindow)) exit();
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
    const onLoad = () => exit();
    if (child) element.addEventListener("load", onLoad, { once: true });
    active = {
      element, child,
      undo() {
        observer.disconnect();
        if (child) element.removeEventListener("load", onLoad);
        if (promoted) {
          element.hidePopover();
          element.removeAttribute("popover");
        }
        for (const [target, properties] of styles) {
          for (const [name, value, priority] of properties.reverse()) {
            if (value) target.style.setProperty(name, value, priority);
            else target.style.removeProperty(name);
          }
        }
      },
    };

    if (runningInFrame) notify(window.parent, "enter");
    changed(element);
  }

  function requestFullscreen() {
    if (!(this instanceof HTMLElement) || !this.isConnected) {
      return Promise.reject(new TypeError("Fullscreen requires a connected HTML element"));
    }
    enter(this);
    return Promise.resolve();
  }

  function exitFullscreen() {
    exit();
    return Promise.resolve();
  }

  for (const name of ["requestFullscreen", "webkitRequestFullscreen", "webkitRequestFullScreen"]) {
    Object.defineProperty(Element.prototype, name, { configurable: true, writable: true, value: requestFullscreen });
  }
  for (const name of ["exitFullscreen", "webkitExitFullscreen", "webkitCancelFullScreen"]) {
    Object.defineProperty(Document.prototype, name, { configurable: true, writable: true, value: exitFullscreen });
  }
  for (const name of ["fullscreenElement", "webkitFullscreenElement", "webkitCurrentFullScreenElement"]) {
    Object.defineProperty(Document.prototype, name, { configurable: true, get: () => active?.element ?? null });
  }
  for (const name of ["fullscreenEnabled", "webkitFullscreenEnabled"]) {
    Object.defineProperty(Document.prototype, name, { configurable: true, get: () => true });
  }
  Object.defineProperty(Document.prototype, "webkitIsFullScreen", { configurable: true, get: () => Boolean(active) });

  for (const name of ["webkitEnterFullscreen", "webkitEnterFullScreen"]) {
    Object.defineProperty(HTMLVideoElement.prototype, name, { configurable: true, writable: true, value: requestFullscreen });
  }
  for (const name of ["webkitExitFullscreen", "webkitExitFullScreen"]) {
    Object.defineProperty(HTMLVideoElement.prototype, name, { configurable: true, writable: true, value: exitFullscreen });
  }

  window.addEventListener("message", event => {
    if (event.data?.protocol !== protocol) return;
    if (runningInFrame && event.source === window.parent && event.data.action === "clear") {
      exit({ tellParent: false });
      return;
    }
    if (event.data.action === "exit" && active?.child === event.source) {
      exit({ tellChild: false });
      return;
    }
    if (event.data.action !== "enter") return;
    const frame = [...document.querySelectorAll("iframe")].find(candidate => (
      candidate.contentWindow === event.source
      && (candidate.allowFullscreen || /(?:^|;)\s*fullscreen(?:\s|;|$)/.test(candidate.allow))
    ));
    if (frame) enter(frame, event.source);
  });

  window.addEventListener("keydown", event => {
    if (!active || event.key !== "Escape") return;
    event.preventDefault();
    event.stopImmediatePropagation();
    exit();
  }, true);
  window.addEventListener("pagehide", () => exit());
})();
