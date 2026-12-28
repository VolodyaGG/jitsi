(() => {
  const element = id => document.getElementById(id);
  const local = location.protocol === "tauri:";
  if (!local && location.pathname !== "/") return;
  const base = local ? "https://meet.yaposo.su" : location.origin;
  element("welcome").hidden = false;
  const form = element("meet-access");
  const nick = element("meet-nick");
  const word = element("meet-word");
  const create = element("create");
  const status = element("meet-status");
  let starting = false;

  function updateButton() {
    const length = word.value.trim().length;
    create.disabled = starting || !/^@?[a-z0-9_]{5,32}$/i.test(nick.value.trim())
      || length < 8 || length > 96;
  }

  form.addEventListener("input", () => {
    status.textContent = "";
    updateButton();
  });
  updateButton();

  form.addEventListener("submit", async event => {
    event.preventDefault();
    if (starting || create.disabled) return;
    starting = true;
    create.disabled = nick.disabled = word.disabled = true;
    status.textContent = "Запускаем MeetInApp…";
    try {
      const response = await fetch(new URL("/_meet/start", base), {
        credentials: "omit",
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ nick: nick.value.trim(), word: word.value.trim() }),
      });
      if (response.status === 403) throw new Error("Проверьте ник и кодовое слово.");
      if (response.status === 429) throw new Error("Слишком много попыток. Попробуйте через минуту.");
      if (response.status !== 202) throw new Error("Сервис запуска недоступен.");
      for (let attempt = 0; attempt < 110; attempt++) {
        const check = await fetch(new URL("/_meet/status", base), { credentials: "omit", cache: "no-store" });
        if (check.ok) {
          const state = await check.json();
          if (state.status === "ready") {
            location.assign(new URL("/r/MeetInApp", base));
            return;
          }
          if (state.status === "failed") throw new Error("Jitsi не запустился. Попробуйте ещё раз.");
        }
        await new Promise(resolve => window.setTimeout(resolve, 2000));
      }
      throw new Error("Время ожидания запуска вышло. Попробуйте ещё раз.");
    } catch (error) {
      starting = false;
      nick.disabled = word.disabled = false;
      const message = error instanceof Error ? error.message : "Сервис запуска недоступен.";
      updateButton();
      status.textContent = message;
    }
  });
})();
