const { runSqlWorker, renderResults } = await import("./sql-lab-ui.mjs" + new URL(import.meta.url).search);

for (const panel of document.querySelectorAll("[data-sql-author]")) {
  const form = panel.closest("form");
  const container = panel.querySelector("[data-sql-cards]");
  const template = panel.querySelector("[data-sql-card-template]");
  const addButton = panel.querySelector("[data-sql-add]");
  const listStatus = panel.querySelector("[data-sql-list-status]");
  const serialized = panel.querySelector('[name="sqlExercises"]');
  const entries = new Map();
  let publishing = false;

  function read(entry) {
    const id = entry.card.dataset.id;
    return { id: id === "" ? null : Number(id), ...Object.fromEntries(
      Object.entries(entry.fields).map(([key, input]) => [key, input.value.trim()]),
    ) };
  }

  function isChecked(entry, { setup, answer }) {
    return entry.checked?.setup === setup && entry.checked.answer === answer;
  }

  function verify(entry) {
    if (entry.pending) return entry.pending;
    const values = read(entry);
    if (isChecked(entry, values)) return true;
    if (!values.answer) {
      entry.status.textContent = "Nhập câu SQL đáp án trước khi chạy thử.";
      entry.fields.answer.focus();
      return false;
    }
    entry.verify.disabled = true;
    entry.status.textContent = "Đang chạy câu SQL đáp án…";
    entry.pending = (async () => {
      try {
        const result = await runSqlWorker(panel.dataset.worker, { setup: values.setup, sql: values.answer, collect: true });
        const current = read(entry);
        if (current.setup !== values.setup || current.answer !== values.answer) {
          entry.status.textContent = "Dữ liệu mẫu hoặc đáp án đã thay đổi. Hãy chạy thử lại.";
          return false;
        }
        entry.output.hidden = false;
        renderResults(entry.output, result.actual);
        if (result.actual.error) entry.status.textContent = "Dữ liệu mẫu hoặc câu SQL đáp án có lỗi.";
        else if (!result.comparisonData) entry.status.textContent = "Kết quả vượt giới hạn chấm bài. Dùng dữ liệu mẫu nhỏ hơn.";
        else if (!result.comparisonData.length) entry.status.textContent = "Đáp án cần tạo bảng kết quả bằng SELECT hoặc RETURNING.";
        else {
          entry.checked = { setup: values.setup, answer: values.answer, reference: result.comparisonData };
          entry.status.textContent = "Đáp án chạy thành công.";
        }
        return Boolean(entry.checked);
      } catch (error) {
        entry.status.textContent = error.message;
        return false;
      } finally {
        entry.pending = null;
        entry.verify.disabled = publishing;
      }
    })();
    return entry.pending;
  }

  function updateCards() {
    let number = 1;
    for (const entry of entries.values()) {
      entry.card.querySelector("[data-sql-number]").textContent = "Bài tập " + number;
      entry.remove.setAttribute("aria-label", "Gỡ bài tập " + number);
      number += 1;
    }
    addButton.disabled = publishing || entries.size >= 12;
  }

  function register(card) {
    const entry = {
      card, checked: null, pending: null,
      fields: Object.fromEntries([...card.querySelectorAll("[data-sql-key]")].map((node) => [node.dataset.sqlKey, node])),
      status: card.querySelector("[data-sql-author-status]"),
      output: card.querySelector("[data-sql-author-output]"),
      verify: card.querySelector("[data-sql-verify]"),
      remove: card.querySelector("[data-sql-remove]"),
    };
    entries.set(card, entry);
    function resetCheck() {
      entry.checked = null;
      entry.status.textContent = "";
      entry.output.hidden = true;
      entry.output.replaceChildren();
    }
    entry.fields.setup.addEventListener("input", resetCheck);
    entry.fields.answer.addEventListener("input", resetCheck);
    entry.verify.addEventListener("click", () => void verify(entry));
    entry.remove.addEventListener("click", () => {
      entries.delete(card);
      card.remove();
      updateCards();
      addButton.focus();
    });
    return entry;
  }

  function serialize(submitter, publish) {
    serialized.value = JSON.stringify([...entries.values()].map((entry) => ({
      ...read(entry), ...(publish ? { reference: entry.checked.reference } : {}),
    })));
    if (new URLSearchParams(new FormData(form, submitter || undefined)).toString().length <= 950000) return true;
    listStatus.textContent = "Nội dung bài học quá lớn. Hãy dùng dữ liệu mẫu hoặc kết quả nhỏ hơn.";
    return false;
  }

  function lock(value) {
    publishing = value;
    for (const entry of entries.values()) {
      for (const input of Object.values(entry.fields)) input.readOnly = value;
      entry.remove.disabled = value;
      entry.verify.disabled = value || Boolean(entry.pending);
    }
    updateCards();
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

  form.addEventListener("submit", async (event) => {
    if (publishing) {
      event.preventDefault();
      return;
    }
    listStatus.textContent = "";
    const submitter = event.submitter;
    const publish = submitter?.value === "publish";
    if (!publish || [...entries.values()].every((entry) => isChecked(entry, read(entry)))) {
      if (!serialize(submitter, publish)) event.preventDefault();
      return;
    }
    event.preventDefault();
    lock(true);
    listStatus.textContent = "Đang kiểm tra đáp án trước khi xuất bản…";
    let ready = true;
    try {
      for (const entry of entries.values()) {
        if (!await verify(entry)) {
          listStatus.textContent = entry.card.querySelector("[data-sql-number]").textContent + " chưa sẵn sàng.";
          ready = false;
          break;
        }
      }
    } finally {
      lock(false);
    }
    if (ready) form.requestSubmit(submitter);
  });
}
