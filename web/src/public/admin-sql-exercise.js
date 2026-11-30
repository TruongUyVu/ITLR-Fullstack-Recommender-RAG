const { renderResults } = await import("./sql-lab-ui.mjs" + new URL(import.meta.url).search);

for (const panel of document.querySelectorAll("[data-sql-author]")) {
  const form = panel.closest("form");
  const container = panel.querySelector("[data-sql-cards]");
  const template = panel.querySelector("[data-sql-card-template]");
  const addButton = panel.querySelector("[data-sql-add]");
  const listStatus = panel.querySelector("[data-sql-list-status]");
  const serialized = panel.querySelector('[name="sqlExercises"]');
  const entries = new Map();

  function read(entry) {
    const id = entry.card.dataset.id;
    return { id: id === "" ? null : Number(id), ...Object.fromEntries(
      Object.entries(entry.fields).map(([key, input]) => [key, input.value.trim()]),
    ) };
  }

  function referenceInput(entry) {
    const { setup, hiddenSetup, answer } = read(entry);
    return JSON.stringify({ setup, hiddenSetup, answer });
  }

  async function verify(entry) {
    const body = referenceInput(entry);
    entry.verify.disabled = true;
    entry.status.textContent = "Đang chạy đáp án trên cả hai bộ dữ liệu…";
    entry.output.hidden = true;
    entry.output.replaceChildren();
    try {
      const response = await fetch("/admin/sql-exercises/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": form.querySelector('[name="_csrf"]').value },
        body,
        signal: AbortSignal.timeout(32000),
      });
      const result = await response.json();
      if (referenceInput(entry) !== body) return;
      entry.status.textContent = response.ok ? "Đáp án chạy được và cho kết quả khác nhau trên hai bộ dữ liệu." : result.error;
      if (result.actual) {
        entry.output.hidden = false;
        renderResults(entry.output, result.actual);
      }
    } catch {
      if (referenceInput(entry) === body) entry.status.textContent = "Chưa kiểm tra được đáp án. Hãy thử lại.";
    } finally {
      entry.verify.disabled = false;
    }
  }

  function updateCards() {
    let number = 1;
    for (const entry of entries.values()) {
      entry.card.querySelector("[data-sql-number]").textContent = "Bài tập " + number;
      entry.remove.setAttribute("aria-label", "Gỡ bài tập " + number);
      number += 1;
    }
    addButton.disabled = entries.size >= 12;
  }

  function register(card) {
    const entry = {
      card,
      fields: Object.fromEntries([...card.querySelectorAll("[data-sql-key]")].map((node) => [node.dataset.sqlKey, node])),
      status: card.querySelector("[data-sql-author-status]"),
      output: card.querySelector("[data-sql-author-output]"),
      verify: card.querySelector("[data-sql-verify]"),
      remove: card.querySelector("[data-sql-remove]"),
    };
    entries.set(card, entry);
    for (const key of ["setup", "hiddenSetup", "answer"]) {
      entry.fields[key].addEventListener("input", () => {
        entry.status.textContent = "";
        entry.output.hidden = true;
        entry.output.replaceChildren();
      });
    }
    entry.verify.addEventListener("click", () => void verify(entry));
    entry.remove.addEventListener("click", () => {
      entries.delete(card);
      card.remove();
      updateCards();
      addButton.focus();
    });
    return entry;
  }

  for (const card of container.querySelectorAll("[data-sql-fields]")) register(card);
  updateCards();
  addButton.addEventListener("click", () => {
    const card = template.content.firstElementChild.cloneNode(true);
    container.append(card);
    const entry = register(card);
    listStatus.textContent = entries.size === 12 ? "Tối đa 12 bài tập mỗi bài học." : "";
    updateCards();
    entry.fields.title.focus();
  });

  form.addEventListener("submit", (event) => {
    serialized.value = JSON.stringify([...entries.values()].map(read));
    if (new URLSearchParams(new FormData(form, event.submitter || undefined)).toString().length > 950000) {
      event.preventDefault();
      listStatus.textContent = "Nội dung bài học quá lớn. Hãy dùng bộ dữ liệu nhỏ hơn.";
      return;
    }
    if (event.submitter?.value === "publish" && entries.size) listStatus.textContent = "Đang kiểm tra bài tập để xuất bản…";
  });
}
