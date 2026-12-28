(() => {
  const iframe = document.querySelector("#conference iframe");
  const meeting = iframe?.contentDocument;
  const stage = meeting?.getElementById("largeVideoContainer");
  if (!stage || !stage.getClientRects().length) {
    meeting?.documentElement.classList.remove("companion-gowo-stage");
    return null;
  }

  const frame = iframe.getBoundingClientRect();
  const view = stage.getBoundingClientRect();
  const visible = element => {
    const style = meeting.defaultView.getComputedStyle(element);
    return element.getClientRects().length && style.visibility !== "hidden" && style.display !== "none";
  };
  if (!visible(stage) || [...meeting.querySelectorAll('[role="dialog"][aria-modal="true"]')].some(visible)) {
    meeting.documentElement.classList.remove("companion-gowo-stage");
    return null;
  }

  let right = Math.min(view.right, frame.width);
  // Extend to the actual call toolbar, keeping a narrow separation.
  const toolbar = meeting.querySelector("#new-toolbox .toolbox-content-items");
  let bottom = toolbar && visible(toolbar)
    ? Math.min(frame.height, toolbar.getBoundingClientRect().top - 2)
    : Math.min(view.bottom, frame.height - 60);
  for (const strip of meeting.querySelectorAll(".filmstrip, #filmstripRemoteVideos")) {
    if (!visible(strip)) continue;
    const rect = strip.getBoundingClientRect();
    if (rect.height > 55 && rect.width >= view.width * 0.55
      && rect.top > view.top + view.height * 0.6 && rect.top < bottom) {
      bottom = rect.top;
    }
    if (rect.width > 40 && rect.height >= view.height * 0.55
      && rect.left > view.left + view.width * 0.6 && rect.left < right) {
      right = rect.left;
    }
  }

  const left = Math.max(0, view.left);
  const top = Math.max(0, view.top);
  const fits = right - left >= 181 && bottom - top >= 121;
  meeting.documentElement.classList.toggle("companion-gowo-stage", fits);
  return fits ? [frame.left + left, frame.top + top, right - left, bottom - top] : null;
})()
