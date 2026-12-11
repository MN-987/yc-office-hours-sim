(() => {
  const stage = document.getElementById("stage");
  const chat = document.getElementById("chat");
  const title = document.getElementById("chat-title");
  const log = document.getElementById("chat-log");
  const form = document.getElementById("chat-form");
  const input = document.getElementById("chat-input");
  const sendBtn = document.getElementById("chat-send");
  const closeBtn = document.getElementById("chat-close");

  const histories = new Map();
  let mentor = null;

  const addLine = (role, text) => {
    const li = document.createElement("li");
    li.className = `msg ${role}`;
    li.textContent = text;
    log.appendChild(li);
    log.scrollTop = log.scrollHeight;
    return li;
  };

  const render = () => {
    log.replaceChildren();
    for (const m of histories.get(mentor.mentorId) ?? []) addLine(m.role, m.text);
  };

  const open = (detail) => {
    mentor = detail;
    if (!histories.has(mentor.mentorId)) {
      histories.set(mentor.mentorId, [{ role: "system", text: `Channel open. ${mentor.name} is listening.` }]);
    }
    title.textContent = mentor.name;
    render();
    chat.hidden = false;
    stage.classList.add("chatting");
    input.focus();
  };

  const close = () => {
    chat.hidden = true;
    stage.classList.remove("chatting");
  };

  const record = (role, text) => {
    histories.get(mentor.mentorId).push({ role, text });
    return addLine(role, text);
  };

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const message = input.value.trim();
    if (!message || !mentor) return;
    const current = mentor;
    input.value = "";
    record("user", message);
    const pending = addLine("mentor pending", "…");
    sendBtn.disabled = input.disabled = true;
    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ mentorId: current.mentorId, name: current.name, persona: current.persona, message }),
      });
      const data = await res.json().catch(() => ({ error: `HTTP ${res.status}` }));
      pending.remove();
      if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
      histories.get(current.mentorId).push({ role: "mentor", text: data.reply || "(no reply)" });
    } catch (err) {
      pending.remove();
      histories.get(current.mentorId).push({ role: "error", text: `Link failure: ${err.message}` });
    } finally {
      if (mentor === current) render();
      sendBtn.disabled = input.disabled = false;
      input.focus();
    }
  });

  closeBtn.addEventListener("click", close);
  document.getElementById("chat-unlock").addEventListener("click", () => stage.dispatchEvent(new CustomEvent("unlock-request")));
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && !chat.hidden) close(); });
  stage.addEventListener("mentor-selected", (e) => open(e.detail));
  stage.addEventListener("mentor-cleared", close);
})();
