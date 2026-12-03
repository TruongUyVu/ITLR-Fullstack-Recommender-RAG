const { element, renderResults } = await import("./sql-lab-ui.mjs" + new URL(import.meta.url).search);

const frozenUsageUrl = (id) => "/admin/sql-exercises/frozen/" + encodeURIComponent(id) + "/usage";

async function postAdminSql(form, url, body, signal) {
  const response = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-CSRF-Token": form.querySelector('[name="_csrf"]').value },
    body: JSON.stringify(body),
    signal,
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "Chưa xử lý được yêu cầu.");
  return result;
}

export function setupFrozenSqlCases(container, otherFixedCount, onChange = () => {}, answerField) {
  const form = container.closest("form");
  const section = container.querySelector("[data-sql-frozen-section]");
  const list = container.querySelector("[data-sql-frozen-list]");
  const template = container.querySelector("[data-sql-frozen-template]");
  const listStatus = container.querySelector("[data-sql-frozen-status]");
  const limit = Number(container.dataset.limit);
  const field = container.querySelector('[name="sqlFrozenCaseIds"]');
  const ids = () => [...list.children].map((item) => item.dataset.frozenId);
  const hasSpace = () => ids().length + otherFixedCount() < limit;
  function update() {
    const saved = ids();
    section.hidden = !saved.length;
    if (field) field.value = JSON.stringify(saved);
    onChange();
    refreshPicker();
  }
  const closePreviews = new WeakMap();

  function register(item) {
    const id = encodeURIComponent(item.dataset.frozenId);
    const name = item.querySelector("[data-frozen-name]");
    const save = item.querySelector("[data-save-frozen-name]");
    const view = item.querySelector("[data-view-frozen]");
    const status = item.querySelector("[data-frozen-status]");
    const output = item.querySelector("[data-frozen-output]");
    let active;

    function closePreview() {
      active?.abort();
      active = undefined;
      view.setAttribute("aria-expanded", "false");
      view.textContent = "Xem dữ liệu và đáp án";
      output.hidden = true;
      output.replaceChildren();
    }
    closePreviews.set(item, closePreview);

    save.addEventListener("click", async () => {
      save.disabled = true;
      status.hidden = false;
      status.textContent = "Đang lưu tên…";
      const requested = name.value;
      try {
        const result = await postAdminSql(form, "/admin/sql-exercises/frozen/" + id + "/name", { name: requested },
          AbortSignal.timeout(10000));
        if (name.value === requested) name.value = result.name;
        status.textContent = "Đã lưu tên bộ dữ liệu.";
      } catch (error) {
        status.textContent = "Chưa lưu được tên. " + error.message;
      } finally {
        save.disabled = false;
      }
    });
    name.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" || event.isComposing) return;
      event.preventDefault();
      save.click();
    });

    view.addEventListener("click", async () => {
      if (view.getAttribute("aria-expanded") === "true") return closePreview();
      const request = new AbortController();
      active = request;
      view.setAttribute("aria-expanded", "true");
      view.textContent = "Đóng dữ liệu và đáp án";
      output.hidden = false;
      output.replaceChildren(element("p", "Đang đọc bộ đã lưu và chạy đáp án…", "muted small"));
      try {
        const url = container.dataset.previewUrl + id + container.dataset.previewSuffix;
        const result = await postAdminSql(form, url, { answer: answerField?.value.trim() },
          AbortSignal.any([request.signal, AbortSignal.timeout(32000)]));
        if (active !== request || !item.isConnected) return;
        output.replaceChildren();
        appendDatasetPreview(output, result, "Kết quả câu SQL đáp án hiện tại");
      } catch (error) {
        if (active === request) output.replaceChildren(element("p", "Chưa xem được bộ đã lưu. " + error.message, "alert"));
      } finally {
        if (active === request) active = undefined;
      }
    });

    item.querySelector("[data-remove-frozen]").addEventListener("click", () => {
      closePreview();
      item.remove();
      update();
      listStatus.hidden = false;
      listStatus.textContent = "Đã bỏ bộ khỏi bản đang soạn. Lưu nháp hoặc xuất bản để lưu thay đổi.";
    });
  }

  for (const item of list.children) register(item);
  answerField?.addEventListener("input", () => {
    for (const item of list.children) closePreviews.get(item)();
  });
  function add(id, savedName = "") {
    if (ids().includes(id)) return true;
    if (!hasSpace()) return false;
    const item = template.content.firstElementChild.cloneNode(true);
    item.dataset.frozenId = id;
    item.querySelector("[data-frozen-usage-link]").href = frozenUsageUrl(id);
    const name = item.querySelector("[data-frozen-name]");
    name.placeholder = "Bộ đã lưu " + id.slice(0, 8);
    name.value = savedName ?? "";
    register(item);
    list.append(item);
    listStatus.hidden = true;
    update();
    return true;
  }

  const frozen = { ids, hasSpace, add };
  const refreshPicker = setupFrozenLibrary(container.querySelector("[data-sql-frozen-picker]"), frozen);
  return frozen;
}

function setupFrozenLibrary(picker, frozen) {
  const search = picker.querySelector("[data-frozen-search]");
  const find = picker.querySelector("[data-frozen-find]");
  const results = picker.querySelector("[data-frozen-results]");
  const choice = picker.querySelector("[data-frozen-choice]");
  const attach = picker.querySelector("[data-frozen-attach]");
  const usage = picker.querySelector("[data-frozen-picker-usage]");
  const pages = picker.querySelector("[data-frozen-pages]");
  const previous = picker.querySelector("[data-frozen-previous]");
  const next = picker.querySelector("[data-frozen-next]");
  const status = picker.querySelector("[data-frozen-picker-status]");
  let datasets = [];
  let nextOffset = null;
  let previousOffset = null;
  let searchTerm = "";
  let active;

  function updateSelection() {
    attach.disabled = !choice.value || datasets.some(dataset => dataset.id === choice.value && dataset.pending);
    usage.hidden = !choice.value;
    if (choice.value) usage.href = frozenUsageUrl(choice.value);
    else usage.removeAttribute("href");
  }

  function showChoices() {
    if (!picker.open) return;
    const selected = choice.value;
    const attached = new Set(frozen.ids());
    const placeholder = element("option", "Chọn bộ dữ liệu");
    placeholder.value = "";
    choice.replaceChildren(placeholder, ...datasets.map(({ id, name, pending }) => {
      const label = (name ? name + " · " : "Bộ chưa đặt tên · ") + id.slice(0, 8);
      const option = element("option", attached.has(id) ? label + " · Đã gắn" : pending ? label + " · Chờ duyệt" : label);
      option.value = id;
      option.disabled = attached.has(id);
      return option;
    }));
    if (!attached.has(selected) && datasets.some(({ id }) => id === selected)) choice.value = selected;
    updateSelection();
  }

  async function loadPage(term, start) {
    active?.abort();
    const request = new AbortController();
    active = request;
    status.textContent = "Đang tải bộ dữ liệu đã lưu…";
    results.hidden = true;
    pages.hidden = true;
    try {
      const query = new URLSearchParams({ q: term, offset: String(start) });
      const response = await fetch("/admin/sql-exercises/frozen?" + query, {
        headers: { Accept: "application/json" },
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(10000)]),
      });
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (active !== request || !picker.isConnected) return;
      datasets = data.datasets;
      nextOffset = data.nextOffset;
      previousOffset = data.previousOffset;
      searchTerm = term;
      choice.value = "";
      showChoices();
      results.hidden = !datasets.length;
      pages.hidden = previousOffset === null && nextOffset === null;
      previous.disabled = previousOffset === null;
      next.disabled = nextOffset === null;
      status.textContent = datasets.length ? "" : "Không tìm thấy bộ dữ liệu đã lưu.";
    } catch {
      if (active === request) status.textContent = "Chưa tải được danh sách. Hãy thử lại.";
    } finally {
      if (active === request) active = undefined;
    }
  }

  picker.addEventListener("toggle", () => {
    if (picker.open) void loadPage(search.value.trim(), 0);
    else {
      active?.abort();
      active = undefined;
    }
  });
  find.addEventListener("click", () => void loadPage(search.value.trim(), 0));
  search.addEventListener("keydown", (event) => {
    if (event.key !== "Enter" || event.isComposing) return;
    event.preventDefault();
    find.click();
  });
  previous.addEventListener("click", () => {
    if (previousOffset !== null) void loadPage(searchTerm, previousOffset);
  });
  next.addEventListener("click", () => {
    if (nextOffset !== null) void loadPage(searchTerm, nextOffset);
  });
  choice.addEventListener("change", updateSelection);
  attach.addEventListener("click", () => {
    const dataset = datasets.find(({ id }) => id === choice.value);
    if (!dataset) return;
    status.textContent = frozen.add(dataset.id, dataset.name)
      ? "Đã gắn vào bản đang soạn. Lưu nháp hoặc xuất bản để lưu thay đổi."
      : "Đã đủ số bộ ẩn cố định. Hãy bỏ một bộ nếu muốn thay thế.";
  });
  return showChoices;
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
  appendDatasetPreview(details, result, "Kết quả câu SQL đáp án");
  return details;
}

function appendDatasetPreview(output, result, answerHeading) {
  output.append(element("h4", "Dữ liệu trước khi chạy đáp án"));
  for (const { schema, name, sample } of result.tables) {
    output.append(element("h5", schema + "." + name));
    const table = element("div");
    if (sample.fields.length) {
      renderResults(table, { tables: [sample], tableCount: 1, affectedRows: 0 });
    } else {
      table.append(element("p", "Bảng không có cột để hiển thị.", "muted small"));
    }
    output.append(table);
  }
  if (!result.tableCount) output.append(element("p", "Không có bảng dữ liệu.", "muted small"));
  if (result.tableCount > result.tables.length) {
    output.append(element("p", "Đang xem " + result.tables.length + "/" + result.tableCount + " bảng.", "muted small"));
  }
  const answer = element("div");
  if (result.answer) renderResults(answer, result.answer);
  else answer.append(element("p", "Nhập câu SQL đáp án để xem kết quả trên bộ này.", "muted small"));
  output.append(element("h4", answerHeading), answer);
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
