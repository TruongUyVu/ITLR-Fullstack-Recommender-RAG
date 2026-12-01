const { element, renderResults } = await import("./sql-lab-ui.mjs" + new URL(import.meta.url).search);

function renderCase(result, open) {
  const details = element("details", undefined, "admin-sql-preview-case");
  details.open = open;
  const summary = "Bộ ngẫu nhiên " + result.number + (result.error || result.answer?.error ? " · Có lỗi" : "");
  details.append(element("summary", summary));
  if (result.error) {
    details.append(element("p", result.error, "alert"));
    return details;
  }

  if (result.csvUrl) {
    const download = element("a", "Tải CSV (ZIP)", "btn-ghost xs");
    download.href = result.csvUrl;
    download.setAttribute("aria-label", "Tải CSV (ZIP) cho bộ ngẫu nhiên " + result.number);
    details.append(download);
  } else if (result.csvError) {
    details.append(element("p", result.csvError, "muted small"));
  }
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

export function attachRandomSqlPreview(panel, inputs, read) {
  const form = panel.closest("form");
  const button = panel.querySelector("[data-random-preview-run]");
  const status = panel.querySelector("[data-random-preview-status]");
  const output = panel.querySelector("[data-random-preview-output]");
  let active;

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
        headers: { "Content-Type": "application/json", "X-CSRF-Token": form.querySelector('[name="_csrf"]').value },
        body: JSON.stringify(read()),
        signal: AbortSignal.any([request.signal, AbortSignal.timeout(155000)]),
      });
      const result = await response.json();
      if (active !== request) return;
      if (!response.ok) {
        status.textContent = result.error || "Chưa tạo được phần xem trước.";
        return;
      }
      output.replaceChildren(...result.cases.map((item, index) => renderCase(item, index === 0)));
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
  const count = panel.closest("form").querySelector('[name="sqlRandomCaseCount"]');
  const update = () => { panel.hidden = count.value === "0"; };
  count.addEventListener("change", update);
  update();
  attachRandomSqlPreview(panel, [count], () => ({ randomCaseCount: Number(count.value) }));
}
