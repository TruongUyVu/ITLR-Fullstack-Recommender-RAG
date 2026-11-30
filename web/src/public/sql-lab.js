import { sqlHintSteps } from "./sql-lab-hints.mjs";
const version = new URL(import.meta.url).search;
const { element, renderResults, runSqlWorker } = await import("./sql-lab-ui.mjs" + version);
const { createSqlHistory } = await import("./sql-lab-history.mjs" + version);

function diffValue(value) {
  if (value === null) return "NULL";
  return value === "" || value === "NULL" ? JSON.stringify(value) : value;
}

function describeRow(table, index) {
  return table.rows[index].map((value, column) => table.fields[column] + " = " + diffValue(value)).join(" · ");
}

function appendRowIssue(list, label, text) {
  const item = element("li");
  item.append(element("strong", label));
  if (text) item.append(element("p", text));
  list.append(item);
}

function renderComparison(feedback, { actual, comparison }) {
  switch (comparison.state) {
    case "correct": return "Đúng trên cả dữ liệu mẫu và dữ liệu kiểm tra ẩn.";
    case "hidden-different": return "Đúng trên dữ liệu mẫu. Câu lệnh chưa đạt trên dữ liệu kiểm tra ẩn.";
    case "sql-error": return "Chưa đúng. PostgreSQL báo lỗi trong câu lệnh của bạn.";
    case "limit": return "Kết quả vượt giới hạn đối chiếu. Mỗi lần chạy hỗ trợ 10 bảng, 100 dòng và 30 cột mỗi bảng.";
  }

  feedback.hidden = false;
  feedback.append(element("h4", "Chi tiết đối chiếu"));
  for (const issue of comparison.issues) {
    const number = issue.index + 1;
    const actualTable = actual.tables[issue.index];
    if (issue.kind === "missing-table") {
      feedback.append(element("p", "Thiếu bảng " + number + "."));
      continue;
    }
    if (issue.kind === "extra-table") {
      feedback.append(element("p", "Thừa bảng " + number + " (" + actualTable.rowCount + " dòng trong kết quả của bạn)."));
      continue;
    }
    if (issue.kind === "columns") {
      feedback.append(element("p", "Bảng " + number + " có " + issue.actual + " cột. Đáp án có " + issue.expected + " cột."));
      continue;
    }
    const section = element("div", undefined, "sql-lab-difference");
    section.append(element("h5", "Bảng " + number + " · Thiếu " + issue.missing.length +
      " · Thừa " + issue.extra.length + " · Khác " + issue.different.length));
    const list = element("ul");
    for (const row of issue.missing) appendRowIssue(list, "Thiếu dòng " + (row + 1) + " của đáp án");
    for (const row of issue.extra) {
      appendRowIssue(list, "Thừa dòng " + (row + 1) + " trong kết quả của bạn", describeRow(actualTable, row));
    }
    for (const change of issue.different) {
      const columns = change.columns.map(column => actualTable.fields[column]);
      appendRowIssue(list, "Khác ở dòng " + (change.actual + 1) + " trong kết quả của bạn",
        (columns.length === 1 ? "Kiểm tra cột " : "Kiểm tra các cột ") + columns.join(", ") + ".");
    }
    if (list.childElementCount) section.append(list);
    feedback.append(section);
  }
  return "Chưa đúng. Xem các điểm khác bên dưới.";
}

for (const lab of document.querySelectorAll(".sql-lab")) {
  const choices = JSON.parse(lab.dataset.choices);
  const byId = new Map(choices.map(choice => [choice.id, choice]));
  const labels = new Map(choices.map(({ id, label }) => [id, label]));
  const editor = lab.querySelector(".sql-lab-editor");
  const picker = lab.querySelector(".sql-lab-example");
  const drafts = window.createSqlLabDrafts(lab, choices, editor, picker);
  const prompt = lab.querySelector("[data-exercise-prompt]");
  const guidance = lab.querySelector("[data-exercise-guidance]");
  const count = lab.querySelector("[data-exercise-count]");
  const legacy = lab.querySelector("[data-legacy-completion]");
  const status = lab.querySelector(".sql-lab-status");
  const feedback = lab.querySelector(".sql-lab-feedback");
  const hintButton = lab.querySelector("[data-sql-hint]");
  const hints = lab.querySelector(".sql-lab-hints");
  const hintList = hints.querySelector("ol");
  const output = lab.querySelector('[data-sql-output="run"]');
  const runButton = lab.querySelector('[data-sql-action="run"]');
  const resetButton = lab.querySelector('[data-sql-action="reset"]');
  const demoLabels = new Map();
  let running = false;
  let hintSteps = [];
  let activeAttempt = null;

  const currentChoice = () => byId.get(Number(picker?.value ?? choices[0].id));
  const history = createSqlHistory(lab, labels, (attempt) => {
    if (running || !byId.has(attempt.exampleIndex)) return;
    if (picker) picker.value = String(attempt.exampleIndex);
    drafts.select(attempt.exampleIndex);
    editor.value = attempt.sql;
    drafts.stage();
    resetResults();
    editor.focus();
  }, demoLabels);

  for (const demo of lab.querySelectorAll("[data-sql-demo]")) {
    demoLabels.set(Number(demo.dataset.demoId), "Ví dụ minh họa");
    const button = demo.querySelector("button");
    const result = demo.querySelector("div");
    button.addEventListener("click", async () => {
      button.disabled = true;
      result.replaceChildren(element("p", "Đang chạy ví dụ…"));
      try {
        renderResults(result, await runSqlWorker(lab.dataset.worker, JSON.parse(demo.dataset.example)));
      } catch (error) {
        renderResults(result, { error: error.message });
      } finally {
        button.disabled = false;
      }
    });
  }

  function clearCheck() {
    feedback.hidden = true;
    feedback.replaceChildren();
    delete status.dataset.check;
    status.textContent = "";
    hintSteps = [];
    activeAttempt = null;
    hintList.replaceChildren();
    hints.hidden = true;
    hintButton.hidden = true;
    hintButton.setAttribute("aria-expanded", "false");
    hintButton.disabled = false;
    hintButton.textContent = "Gợi ý";
  }

  function updateExerciseText() {
    const choice = currentChoice();
    prompt.textContent = choice.prompt;
    guidance.textContent = choice.guidance ?? "";
    guidance.hidden = !choice.guidance;
  }

  function resetResults() {
    clearCheck();
    updateExerciseText();
    output.replaceChildren(element("p", "Chưa chạy câu lệnh.", "muted small"));
  }

  hintButton.addEventListener("click", () => {
    const step = hintSteps[hintList.children.length];
    if (!step) return;
    hints.hidden = false;
    hintButton.setAttribute("aria-expanded", "true");
    hintList.append(element("li", step));
    if (activeAttempt) history.addHint(activeAttempt, step);
    hintButton.disabled = hintList.children.length === hintSteps.length;
    hintButton.textContent = hintButton.disabled ? "Đã xem hết gợi ý" : "Gợi ý tiếp";
  });

  picker?.addEventListener("change", () => {
    drafts.select(Number(picker.value));
    resetResults();
  });
  updateExerciseText();

  async function run() {
    if (running) return;
    const sql = editor.value.trim();
    if (!sql) {
      status.textContent = "Gõ hoặc dán câu SQL trước khi chạy.";
      editor.focus();
      return;
    }
    clearCheck();
    const { id, version, hints: authoredHints } = currentChoice();
    void drafts.save(undefined, true);
    running = true;
    runButton.disabled = resetButton.disabled = editor.readOnly = true;
    if (picker) picker.disabled = true;
    status.textContent = "Đang chạy và đối chiếu SQL…";
    output.setAttribute("aria-busy", "true");
    output.replaceChildren();
    try {
      const csrf = document.cookie.match(/(?:^|;\s*)csrf=([a-f0-9]+)/)?.[1] || "";
      const response = await fetch("/api/lessons/" + lab.dataset.lessonId + "/sql-check", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
        body: JSON.stringify({ exerciseId: id, version, sql }),
        signal: AbortSignal.timeout(60000),
      });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Chưa đối chiếu được bài tập SQL.");
      renderResults(output, result.actual);
      const { comparison } = result;
      status.dataset.check = comparison.state;
      status.textContent = renderComparison(feedback, result);
      if (comparison.state !== "correct") {
        hintSteps = comparison.state === "hidden-different"
          ? ["Dùng bảng và cột trong đề để tính kết quả cho dữ liệu bất kỳ. Kiểm tra các giá trị hoặc danh sách bạn đã nhập cố định.", ...authoredHints].slice(0, 3)
          : authoredHints.length ? authoredHints : sqlHintSteps({ ...result, sql });
        hintButton.hidden = !hintSteps.length;
      }
      const detail = result.actual.error ? output.textContent
        : comparison.state === "different" ? feedback.innerText : status.textContent;
      const outcome = comparison.state === "hidden-different" ? "different" : comparison.state;
      activeAttempt = history.record({ action: "run", outcome, sql, exampleIndex: id, feedback: detail.slice(0, 2800) });

      if (comparison.progress) {
        const { passed, progress } = comparison;
        const correct = new Set(passed);
        for (const option of picker?.options ?? []) {
          const choiceId = Number(option.value);
          option.textContent = labels.get(choiceId) + (correct.has(choiceId) ? " ✓" : "");
        }
        count.textContent = correct.size + "/" + choices.length + " bài tập SQL đã đúng";
        if (legacy && correct.size === choices.length) legacy.hidden = true;
        document.dispatchEvent(new CustomEvent("course:lesson-progress", {
          detail: { lessonId: lab.dataset.lessonId, progress },
        }));
        status.textContent = correct.size === choices.length
          ? "Đúng trên cả hai bộ dữ liệu. Đã hoàn thành bài học."
          : "Đúng trên cả hai bộ dữ liệu. Còn " + (choices.length - correct.size) + " bài tự thực hành cần làm đúng.";
      }
    } catch (error) {
      renderResults(output, { error: error.message });
      history.record({ action: "run", outcome: "unavailable", sql, exampleIndex: id, feedback: error.message });
      status.textContent = "Chưa chạy được câu lệnh. Hãy thử lại.";
    } finally {
      output.removeAttribute("aria-busy");
      runButton.disabled = resetButton.disabled = editor.readOnly = false;
      if (picker) picker.disabled = false;
      running = false;
    }
  }

  runButton.addEventListener("click", () => void run());
  resetButton.addEventListener("click", () => {
    editor.value = "";
    drafts.stage();
    resetResults();
    editor.focus();
  });
  editor.addEventListener("input", () => {
    drafts.stage();
    clearCheck();
  });
  editor.addEventListener("keydown", (event) => {
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
      event.preventDefault();
      void run();
    }
  });
}
