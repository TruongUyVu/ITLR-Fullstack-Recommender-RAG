const { renderResults } = await import("./sql-lab-ui.mjs" + new URL(import.meta.url).search);
const { attachRandomSqlPreview, setupFrozenSqlCases } = await import("./admin-sql-random-preview.js" + new URL(import.meta.url).search);

for (const panel of document.querySelectorAll("[data-sql-author]")) {
  const form = panel.closest("form");
  const container = panel.querySelector("[data-sql-cards]");
  const template = panel.querySelector("[data-sql-card-template]");
  const addButton = panel.querySelector("[data-sql-add]");
  const listStatus = panel.querySelector("[data-sql-list-status]");
  const serialized = panel.querySelector('[name="sqlExercises"]');
  const maxHidden = Number(panel.dataset.maxHiddenCases);
  const entries = new Map();

  function read(entry) {
    const id = entry.card.dataset.id;
    const randomCaseCount = Number(entry.randomCount.value);
    const setups = [...entry.cases.querySelectorAll("[data-sql-hidden-setup]")].map((input) => input.value.trim());
    const frozenCaseIds = entry.frozen.ids();
    const hiddenSetups = (randomCaseCount > 0 || frozenCaseIds.length) && setups.every((setup) => !setup) ? [] : setups;
    return { id: id === "" ? null : Number(id), ...Object.fromEntries(
      Object.entries(entry.fields).map(([key, input]) => [key, input.value.trim()]),
    ), hiddenSetups, frozenCaseIds, randomCaseCount };
  }

  function referenceInput(entry) {
    const { setup, hiddenSetups, frozenCaseIds, randomCaseCount, randomSetup, answer } = read(entry);
    return JSON.stringify({ setup, hiddenSetups, frozenCaseIds, randomCaseCount, randomSetup, answer });
  }

  async function verify(entry) {
    const body = referenceInput(entry);
    entry.verify.disabled = true;
    entry.status.textContent = "Đang chạy đáp án trên dữ liệu mẫu và tất cả bộ dữ liệu ẩn…";
    entry.output.hidden = true;
    entry.output.replaceChildren();
    try {
      const response = await fetch("/admin/sql-exercises/verify", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": form.querySelector('[name="_csrf"]').value },
        body,
        signal: AbortSignal.timeout(250000),
      });
      const result = await response.json();
      if (referenceInput(entry) !== body) return;
      entry.status.textContent = response.ok
        ? "Đáp án hợp lệ trên dữ liệu mẫu và " + result.hiddenCount + " bộ dữ liệu ẩn."
        : result.error;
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
      entry.card.id = "sql-draft-" + (entry.card.dataset.id || "new-" + number);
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
      cases: card.querySelector("[data-sql-hidden-list]"),
      randomCount: card.querySelector("[data-sql-random-count]"),
    };
    entries.set(card, entry);
    function resetVerification() {
      entry.status.textContent = "";
      entry.output.hidden = true;
      entry.output.replaceChildren();
    }
    for (const key of ["setup", "answer", "randomSetup"]) entry.fields[key].addEventListener("input", resetVerification);
    const randomField = card.querySelector("[data-sql-random-field]");
    entry.randomCount.addEventListener("change", () => {
      randomField.hidden = entry.randomCount.value === "0";
      resetVerification();
    });
    entry.frozen = setupFrozenSqlCases(card.querySelector("[data-sql-frozen-cases]"),
      () => [...entry.cases.querySelectorAll("[data-sql-hidden-setup]")].filter((input) => input.value.trim()).length,
      () => { labelCases(); resetVerification(); }, entry.fields.answer);
    const resetRandomPreview = attachRandomSqlPreview(card.querySelector("[data-sql-random-preview]"),
      [entry.randomCount, entry.fields.randomSetup, entry.fields.answer], () => ({
        randomCaseCount: Number(entry.randomCount.value),
        randomSetup: entry.fields.randomSetup.value.trim(),
        answer: entry.fields.answer.value.trim(),
      }), entry.frozen);
    entry.cases.addEventListener("input", resetVerification);
    const addCase = card.querySelector("[data-sql-hidden-add]");
    const caseTemplate = card.querySelector("[data-sql-hidden-template]");
    function labelCases() {
      const cases = [...entry.cases.children];
      for (const [index, item] of cases.entries()) {
        item.querySelector("[data-sql-hidden-label]").textContent = "Bộ dữ liệu ẩn " + (index + 1);
        item.querySelector("[data-sql-hidden-remove]").setAttribute("aria-label", "Gỡ bộ dữ liệu ẩn " + (index + 1));
      }
      addCase.disabled = cases.length + entry.frozen.ids().length >= maxHidden;
    }
    addCase.addEventListener("click", () => {
      const item = caseTemplate.content.firstElementChild.cloneNode(true);
      entry.cases.append(item);
      labelCases();
      resetVerification();
      item.querySelector("textarea").focus();
    });
    entry.cases.addEventListener("click", (event) => {
      const button = event.target.closest("[data-sql-hidden-remove]");
      if (!button) return;
      button.closest("[data-sql-hidden-case]").remove();
      labelCases();
      resetVerification();
      addCase.focus();
    });
    labelCases();
    entry.verify.addEventListener("click", () => void verify(entry));
    entry.remove.addEventListener("click", () => {
      resetRandomPreview();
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
