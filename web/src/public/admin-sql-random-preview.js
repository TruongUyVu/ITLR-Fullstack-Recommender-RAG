const { element, renderResults } = await import("./sql-lab-ui.mjs" + new URL(import.meta.url).search);

export function setupFrozenSqlCases(container, otherFixedCount, onChange = () => {}) {
  const list = container.querySelector("[data-sql-frozen-list]");
  const limit = Number(container.dataset.limit);
  const field = container.querySelector('[name="sqlFrozenCaseIds"]');
  const ids = () => [...list.children].map((item) => item.dataset.frozenId);
  const hasSpace = () => ids().length + otherFixedCount() < limit;
  function update() {
    const saved = ids();
    container.hidden = !saved.length;
    if (field) field.value = JSON.stringify(saved);
    onChange();
  }
  list.addEventListener("click", (event) => {
    const button = event.target.closest("[data-remove-frozen]");
    if (!button) return;
    button.closest("[data-frozen-id]").remove();
    update();
  });
  return {
    ids, hasSpace,
    add(id) {
      if (ids().includes(id)) return true;
      if (!hasSpace()) return false;
      const item = element("li");
      item.dataset.frozenId = id;
      const remove = element("button", "Bỏ khỏi bài", "btn-ghost xs");
      remove.type = "button";
      remove.setAttribute("data-remove-frozen", "");
      item.append(element("span", "Bộ đã lưu " + id.slice(0, 8)), remove);
      list.append(item);
      update();
      return true;
    },
  };
}

function renderCase(result, open, save) {
  const details = element("details", undefined, "admin-sql-preview-case");
  details.open = open;
  const summary = "Bộ ngẫu nhiên " + result.number + (result.error || result.answer?.error ? " · Có lỗi" : "");
  details.append(element("summary", summary));
  if (result.error) {
    details.append(element("p", result.error, "alert"));
    return details;
  }

  const actions = element("div", undefined, "admin-content-actions admin-sql-preview-actions");
  if (result.csvUrl) {
    const download = element("a", "Tải CSV (ZIP)", "btn-ghost xs");
    download.href = result.csvUrl;
    download.setAttribute("aria-label", "Tải CSV (ZIP) cho bộ ngẫu nhiên " + result.number);
    actions.append(download);
  } else if (result.csvError) {
    details.append(element("p", result.csvError, "muted small"));
  }
  if (result.saveId) {
    const button = element("button", "Lưu thành bộ ẩn cố định", "btn-ghost xs");
    button.type = "button";
    button.setAttribute("aria-label", "Lưu thành bộ ẩn cố định số " + result.number);
    const status = element("span", undefined, "small");
    status.setAttribute("role", "status");
    button.addEventListener("click", () => void save(result.saveId, button, status));
    actions.append(button, status);
  }
  if (actions.childElementCount) details.append(actions);
  details.append(element("h4", "Dữ liệu trước khi chạy đáp án"));
  for (const { schema, name, sample } of result.tables) {
    details.append(element("h5", schema + "." + name));
    const table = element("div");
    if (sample.fields.length) {
      renderResults(table, { tables: [sample], tableCount: 1, affectedRows: 0 });
    } else {
      table.append(element("p", "Bảng không có cột để hiển thị.", "muted small"));
    }
    details.append(table);
  }
  if (!result.tableCount) details.append(element("p", "Không có bảng dữ liệu.", "muted small"));
  if (result.tableCount > result.tables.length) {
    details.append(element("p", "Đang xem " + result.tables.length + "/" + result.tableCount + " bảng.", "muted small"));
  }
  const answer = element("div");
  renderResults(answer, result.answer);
  details.append(element("h4", "Kết quả câu SQL đáp án"), answer);
  return details;
}

export function attachRandomSqlPreview(panel, inputs, read, frozen) {
  const form = panel.closest("form");
  const button = panel.querySelector("[data-random-preview-run]");
  const status = panel.querySelector("[data-random-preview-status]");
  const output = panel.querySelector("[data-random-preview-output]");
  let active;
  const headers = () => ({ "Content-Type": "application/json", "X-CSRF-Token": form.querySelector('[name="_csrf"]').value });

  async function save(id, saveButton, saveStatus) {
    if (frozen.ids().includes(id)) {
      saveStatus.textContent = "Bộ này đã có trong danh sách.";
      return;
    }
    if (!frozen.hasSpace()) {
      saveStatus.textContent = "Đã đủ số bộ cố định. Hãy bỏ một bộ nếu muốn thay thế.";
      return;
    }
    saveButton.disabled = true;
    saveStatus.textContent = "Đang lưu bộ dữ liệu…";
    try {
      const response = await fetch("/admin/sql-exercises/random-preview/save/" + encodeURIComponent(id), {
        method: "POST", headers: headers(), body: "{}",
      });
      const result = await response.json();
      if (!saveButton.isConnected) return;
      saveStatus.textContent = !response.ok ? result.error || "Chưa lưu được bộ dữ liệu."
        : frozen.add(result.id) ? "Đã lưu bộ dữ liệu. Lưu nháp hoặc xuất bản để gắn vào bài."
          : "Đã lưu bộ dữ liệu. Hãy bỏ một bộ cố định để thêm vào bài.";
    } catch {
      saveStatus.textContent = "Chưa lưu được bộ dữ liệu. Hãy thử lại.";
    } finally {
      saveButton.disabled = false;
    }
  }

  function reset() {
    active?.abort();
    active = undefined;
    button.disabled = false;
    status.textContent = "";
    output.hidden = true;
    output.replaceChildren();
  }
  for (const field of inputs) field.addEventListener("input", reset);
  button.addEventListener("click", async () => {
    reset();
    const request = new AbortController();
    active = request;
    button.disabled = true;
    status.textContent = "Đang tạo dữ liệu và chạy đáp án…";
    try {
      const response = await fetch(panel.dataset.endpoint, {
        method: "POST",
        headers: headers(),
        body: JSON.stringify(read()),
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(155000)]),
      });
      const result = await response.json();
      if (active !== request) return;
      if (!response.ok) {
        status.textContent = result.error || "Chưa tạo được phần xem trước.";
        return;
      }
      output.replaceChildren(...result.cases.map((item, index) => renderCase(item, index === 0, save)));
      output.hidden = false;
      const generated = result.cases.filter((item) => !item.error).length;
      status.textContent = "Đã tạo " + generated + "/" + result.cases.length + " bộ xem trước.";
    } catch {
      if (active === request) status.textContent = "Chưa tạo được phần xem trước. Hãy thử lại.";
    } finally {
      if (active === request) {
        active = undefined;
        button.disabled = false;
      }
    }
  });
  return reset;
}

for (const panel of document.querySelectorAll("[data-sql-random-preview-seeded]")) {
  const form = panel.closest("form");
  const count = form.querySelector('[name="sqlRandomCaseCount"]');
  const frozen = setupFrozenSqlCases(form.querySelector("[data-sql-frozen-cases]"),
    () => Number(form.querySelector("[data-sql-base-fixed-count]").value));
  const update = () => { panel.hidden = count.value === "0"; };
  count.addEventListener("change", update);
  update();
  attachRandomSqlPreview(panel, [count], () => ({ randomCaseCount: Number(count.value) }), frozen);
}
