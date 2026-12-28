const form = document.querySelector("form");
const input = form.querySelector("input");

function closeInvite() {
  location.assign("/gowo-invite-action?close");
}

window.showInviteError = message => {
  input.setCustomValidity(message);
  input.reportValidity();
};

input.addEventListener("input", () => input.setCustomValidity(""));
form.addEventListener("reset", () => input.setCustomValidity(""));
form.addEventListener("submit", event => {
  event.preventDefault();
  const url = new URL(input.value);
  if (url.protocol !== "https:" || !["gowo.io", "www.gowo.io", "gowo.tv", "www.gowo.tv"].includes(url.hostname)
    || url.port || url.username || url.password || url.pathname === "/") {
    window.showInviteError("Вставьте HTTPS-ссылку на комнату Gowo");
    return;
  }
  location.assign("/gowo-invite-action?" + new URLSearchParams({ url: url.href }));
});
form.querySelector('button[type="button"]').addEventListener("click", closeInvite);
document.addEventListener("keydown", event => {
  if (event.key === "Escape") closeInvite();
});
