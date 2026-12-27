const meeting = document.getElementById("meeting");
const label = document.querySelector("label");
const button = document.getElementById("activate");
const status = document.getElementById("status");

async function display() {
  const choices = await chrome.runtime.sendMessage({ type: "grid-choices" });
  if (choices.error) throw new Error(choices.error);
  if (!choices.onGowo || !choices.meetings.length) {
    status.textContent = choices.onGowo ? "Открой вкладку звонка Jitsi." : "Перейди на вкладку Gowo.";
    return;
  }
  meeting.replaceChildren(...choices.meetings.map(item => {
    const option = document.createElement("option");
    option.value = item.id;
    option.textContent = item.title;
    return option;
  }));
  label.hidden = meeting.hidden = choices.enabled || choices.meetings.length === 1;
  button.textContent = choices.enabled ? "Скрыть участников" : "Показать участников";
  button.hidden = false;
  status.textContent = "";
  button.onclick = async () => {
    button.disabled = true;
    try {
      const result = await chrome.runtime.sendMessage(choices.enabled ? { type: "grid-disable" } : {
        type: "grid-enable", meeting: Number(meeting.value), gowo: choices.active,
      });
      if (result.error) status.textContent = result.error;
      else window.close();
    } catch {
      status.textContent = "Не удалось связаться с вкладками.";
    } finally {
      button.disabled = false;
    }
  };
}

void display().catch(error => { status.textContent = error.message; });
