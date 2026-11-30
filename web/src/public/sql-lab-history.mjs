const outcomeLabels = {
  ran: "Đã chạy",
  correct: "Đúng",
  different: "Kết quả chưa khớp",
  "sql-error": "Lỗi SQL",
  limit: "Vượt giới hạn đối chiếu",
  unavailable: "Chưa thể kiểm tra",
};
const dateFormat = new Intl.DateTimeFormat("vi-VN", { dateStyle: "short", timeStyle: "short" });

function element(tag, text) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
}

function createId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = [...bytes].map((value) => value.toString(16).padStart(2, "0")).join("");
  return hex.replace(/^(........)(....)(....)(....)(............)$/, "$1-$2-$3-$4-$5");
}

export function createSqlHistory(lab, choiceLabels, replay, archivedLabels = new Map()) {
  const panel = lab.querySelector(".sql-lab-history");
  const notice = panel.querySelector(".sql-history-status");
  const list = panel.querySelector(".sql-history-entries");
  const more = panel.querySelector("[data-history-more]");
  const retry = panel.querySelector("[data-history-retry]");
  const url = "/api/lessons/" + lab.dataset.lessonId + "/sql-attempts";
  const entries = new Map();
  const pending = new Map();
  const failed = new Set();
  let loaded = false;
  let loading = false;
  let loadFailed = false;
  let next = null;

  function render() {
    if (!panel.open) return;
    const open = new Set([...list.querySelectorAll("details[open]")].map((row) => row.dataset.attempt));
    const items = [...entries.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));

    list.replaceChildren(...items.map((attempt) => {
      const card = element("details");
      card.dataset.attempt = attempt.id;
      card.open = open.has(attempt.id);
      const when = dateFormat.format(new Date(attempt.createdAt));
      const label = choiceLabels.get(attempt.exampleIndex) || archivedLabels.get(attempt.exampleIndex) || "Bài tập đã gỡ";
      const action = attempt.action === "check" ? "Kiểm tra" : "Chạy SQL";
      card.append(element("summary", when + " · " + label + " · " + action + " · " + outcomeLabels[attempt.outcome]));
      const body = element("div");
      body.className = "sql-history-item";
      const pre = element("pre");
      pre.append(element("code", attempt.sql));
      body.append(pre);
      if (attempt.feedback) body.append(element("p", attempt.feedback));
      if (attempt.hints.length) {
        const hints = element("ol");
        hints.append(...attempt.hints.map((hint) => element("li", hint)));
        body.append(element("strong", "Gợi ý đã mở"), hints);
      }
      const runAgain = element("button", "Nạp lại SQL");
      runAgain.type = "button";
      runAgain.className = "btn-ghost xs";
      if (choiceLabels.has(attempt.exampleIndex)) {
        runAgain.addEventListener("click", () => replay(attempt));
        body.append(runAgain);
      }
      card.append(body);
      return card;
    }));
    notice.textContent = failed.size ? "Có lần chạy hoặc gợi ý chưa lưu được."
      : loadFailed ? "Chưa tải được lịch sử."
      : loading ? "Đang tải lịch sử…"
      : !items.length && loaded ? "Chưa có lần chạy SQL nào."
      : pending.size ? "Đang lưu lịch sử…" : "";
    retry.hidden = !loadFailed && !failed.size;
    more.hidden = !next;
    more.disabled = loading;
  }

  async function load() {
    if (loading) return;
    loading = true;
    loadFailed = false;
    render();
    try {
      const response = await fetch(url + (next ? "?before=" + encodeURIComponent(next) : ""));
      if (!response.ok) throw Error("Unable to load SQL history");
      const result = await response.json();
      for (const attempt of result.attempts) {
        if (!entries.has(attempt.id)) entries.set(attempt.id, attempt);
      }
      next = result.next;
      loaded = true;
    } catch {
      loadFailed = true;
    } finally {
      loading = false;
      render();
    }
  }

  async function save(attempt) {
    pending.set(attempt.id, attempt);
    failed.delete(attempt.id);
    render();
    try {
      const csrf = document.cookie.match(/(?:^|;\s*)csrf=([a-f0-9]+)/)?.[1] || "";
      const response = await fetch(url + "/" + attempt.id, {
        method: "PUT",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
        body: JSON.stringify(attempt),
        keepalive: true,
      });
      if (!response.ok) throw Error("Unable to save SQL history");
      const { createdAt, activity } = await response.json();
      if (pending.get(attempt.id) === attempt) {
        entries.set(attempt.id, { ...attempt, createdAt });
        pending.delete(attempt.id);
      }
      if (activity) lab.dispatchEvent(new CustomEvent("sql-lab:activity-saved", {
        bubbles: true, detail: activity,
      }));
    } catch {
      if (pending.get(attempt.id) === attempt) failed.add(attempt.id);
    } finally {
      render();
    }
  }

  panel.addEventListener("toggle", () => {
    if (!panel.open) return;
    if (!loaded) void load();
    else render();
  });
  more.addEventListener("click", load);
  retry.addEventListener("click", () => {
    if (loadFailed) void load();
    for (const id of failed) {
      const attempt = pending.get(id);
      if (attempt) void save(attempt);
    }
  });

  return {
    record(fields) {
      const attempt = { ...fields, id: createId(), hints: [], createdAt: new Date().toISOString() };
      entries.set(attempt.id, attempt);
      void save(attempt);
      return attempt.id;
    },
    addHint(id, hint) {
      const current = entries.get(id);
      if (!current || current.hints.length >= 3) return;
      const attempt = { ...current, hints: [...current.hints, hint] };
      entries.set(id, attempt);
      void save(attempt);
    },
  };
}
