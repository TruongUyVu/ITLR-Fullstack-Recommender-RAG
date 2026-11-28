const { runSqlWorker, renderResults } = await import("./sql-lab-ui.mjs" + new URL(import.meta.url).search);

for (const panel of document.querySelectorAll("[data-sql-author]")) {
  const form = panel.closest("form");
  const toggle = panel.querySelector('[name="sqlEnabled"]');
  const fields = panel.querySelector("[data-sql-fields]");
  const setup = panel.querySelector('[name="sqlSetup"]');
  const answer = panel.querySelector('[name="sqlAnswer"]');
  const reference = panel.querySelector('[name="sqlReference"]');
  const verifyButton = panel.querySelector("[data-sql-verify]");
  const publishButton = form.querySelector('[name="intent"][value="publish"]');
  const status = panel.querySelector("[data-sql-author-status]");
  const output = panel.querySelector("[data-sql-author-output]");
  let checked = null;
  let running = false;

  function resetCheck() {
    checked = null;
    reference.value = "";
    status.textContent = "";
    output.hidden = true;
    output.replaceChildren();
  }

  function showFields() {
    fields.hidden = fields.disabled = !toggle.checked;
    resetCheck();
  }

  function currentSources() {
    return { setup: setup.value.trim(), sql: answer.value.trim() };
  }

  function isCurrent(sources) {
    return checked && checked.setup === sources.setup && checked.sql === sources.sql;
  }

  async function verify() {
    if (running || !toggle.checked) return false;
    const sources = currentSources();
    if (isCurrent(sources)) return true;
    resetCheck();
    if (!sources.sql) {
      status.textContent = "Nhập câu SQL đáp án trước khi chạy thử.";
      answer.focus();
      return false;
    }
    running = true;
    verifyButton.disabled = publishButton.disabled = true;
    status.textContent = "Đang chạy câu SQL đáp án…";
    try {
      const result = await runSqlWorker(panel.dataset.worker, { ...sources, collect: true });
      const latest = currentSources();
      if (!toggle.checked || latest.setup !== sources.setup || latest.sql !== sources.sql) {
        if (toggle.checked) status.textContent = "Dữ liệu mẫu hoặc đáp án đã thay đổi. Hãy chạy thử lại.";
        return false;
      }
      output.hidden = false;
      renderResults(output, result.actual);
      if (result.actual.error) status.textContent = "Dữ liệu mẫu hoặc câu SQL đáp án có lỗi.";
      else if (!result.comparisonData) status.textContent = "Kết quả vượt giới hạn chấm bài. Dùng dữ liệu mẫu nhỏ hơn.";
      else if (!result.comparisonData.length) status.textContent = "Đáp án cần tạo bảng kết quả bằng SELECT hoặc RETURNING.";
      else {
        checked = sources;
        reference.value = JSON.stringify(result.comparisonData);
        status.textContent = "Đáp án chạy thành công. Có thể xuất bản bài tập.";
      }
      return Boolean(checked);
    } catch (error) {
      status.textContent = error.message;
      return false;
    } finally {
      running = false;
      verifyButton.disabled = publishButton.disabled = false;
    }
  }

  toggle.addEventListener("change", showFields);
  setup.addEventListener("input", resetCheck);
  answer.addEventListener("input", resetCheck);
  verifyButton.addEventListener("click", () => void verify());
  form.addEventListener("submit", async (event) => {
    if (event.submitter !== publishButton || !toggle.checked || isCurrent(currentSources())) return;
    event.preventDefault();
    if (await verify()) form.requestSubmit(publishButton);
  });
  showFields();
}
