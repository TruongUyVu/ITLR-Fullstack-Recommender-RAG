import { sqlHintSteps } from "./sql-lab-hints.mjs";
const { createSqlHistory } = await import("./sql-lab-history.mjs" + new URL(import.meta.url).search);

(function () {
  "use strict";

  function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function runSQL(workerUrl, setup, sql, answerSQL, reference) {
    return new Promise((resolve, reject) => {
      const worker = new Worker(workerUrl, { type: "module" });
      const timer = window.setTimeout(() => {
        finish(reject, new Error("Quá thời gian chạy. Thử câu lệnh nhỏ hơn hoặc thêm LIMIT."));
      }, answerSQL === undefined ? 20000 : 35000);
      function finish(callback, value) {
        window.clearTimeout(timer);
        worker.terminate();
        callback(value);
      }
      worker.addEventListener("message", (event) => finish(resolve, event.data), { once: true });
      worker.addEventListener("error", () => {
        finish(reject, new Error("Chưa tải được PostgreSQL trong trình duyệt. Hãy thử chạy lại."));
      }, { once: true });
      worker.postMessage({ setup, sql, answerSQL, reference });
    });
  }

  function renderResults(output, result) {
    output.replaceChildren();
    if (result.error) {
      output.append(element("p", result.error + (result.code ? " (SQLSTATE " + result.code + ")" : ""), "alert"));
      return;
    }

    for (const [index, item] of result.tables.entries()) {
      const frame = element("div", undefined, "sql-lab-table");
      const table = element("table");
      const count = item.rowCount > item.rows.length
        ? item.rows.length + " / " + item.rowCount + " dòng"
        : item.rowCount + " dòng";
      const prefix = result.tableCount > 1 ? "Bảng " + (index + 1) + " · " : "";
      const suffix = item.fieldCount > item.fields.length ? " · " + item.fields.length + " / " + item.fieldCount + " cột" : "";
      table.createCaption().textContent = prefix + count + suffix;

      const heading = table.createTHead().insertRow();
      for (const name of item.fields) {
        const th = element("th", name);
        th.scope = "col";
        heading.append(th);
      }
      const body = table.createTBody();
      for (const values of item.rows) {
        const row = body.insertRow();
        for (const value of values) {
          const cell = row.insertCell();
          cell.textContent = value === null ? "NULL" : value;
          if (value === null) cell.classList.add("sql-null");
        }
      }
      if (!item.rows.length) {
        const cell = body.insertRow().insertCell();
        cell.colSpan = item.fields.length;
        cell.textContent = "Không có dòng nào.";
      }
      frame.append(table);
      output.append(frame);
    }
    if (result.affectedRows) {
      output.append(element("p", "Câu lệnh tác động đến " + result.affectedRows + " dòng.", "small muted"));
    } else if (!result.tables.length) {
      output.append(element("p", "Câu lệnh đã chạy. Không có bảng kết quả.", "small muted"));
    }
    if (result.tableCount > result.tables.length) {
      output.append(element("p", "Hiển thị " + result.tables.length + " / " + result.tableCount + " bảng.", "small muted"));
    }
  }

  const sqlTypeNames = new Map([
    [16, "boolean"], [20, "bigint"], [21, "smallint"], [23, "integer"], [25, "text"],
    [700, "real"], [701, "double precision"], [1043, "varchar"], [1082, "date"],
    [1114, "timestamp"], [1184, "timestamptz"], [1700, "numeric"],
  ]);

  function diffValue(value) {
    if (value === null) return "NULL";
    return value === "" || value === "NULL" ? JSON.stringify(value) : value;
  }

  function describeRow(table, index) {
    return table.rows[index].map((value, column) =>
      table.fields[column] + " = " + diffValue(value),
    ).join(" · ");
  }

  function appendRowIssue(list, label, text) {
    const item = element("li");
    item.append(element("strong", label));
    if (text) item.append(element("p", text));
    list.append(item);
  }

  function renderComparison(feedback, { actual, expected, comparison }, revealAnswer = false) {
    switch (comparison.state) {
      case "correct": return "Đúng. Kết quả khớp với đáp án.";
      case "sql-error": return "Chưa đúng. PostgreSQL báo lỗi trong câu lệnh của bạn.";
      case "answer-error": return "Chưa thể kiểm tra vì câu đáp án gặp lỗi.";
      case "limit": return "Kết quả vượt giới hạn đối chiếu. Mỗi lần kiểm tra hỗ trợ 10 bảng, 100 dòng và 30 cột mỗi bảng.";
    }

    feedback.hidden = false;
    feedback.append(element("h4", "Chi tiết đối chiếu"));
    for (const issue of comparison.issues) {
      const number = issue.index + 1;
      const actualTable = actual.tables[issue.index];
      const expectedTable = expected?.tables[issue.index];
      if (issue.kind === "missing-table") {
        const detail = revealAnswer ? " (" + expectedTable.rowCount + " dòng trong đáp án)" : "";
        feedback.append(element("p", "Thiếu bảng " + number + detail + "."));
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
      for (const row of issue.missing) {
        appendRowIssue(list, "Thiếu dòng " + (row + 1) + " của đáp án",
          revealAnswer ? describeRow(expectedTable, row) : undefined);
      }
      for (const row of issue.extra) {
        appendRowIssue(list, "Thừa dòng " + (row + 1) + " trong kết quả của bạn", describeRow(actualTable, row));
      }
      for (const change of issue.different) {
        if (!revealAnswer) {
          const columns = change.columns.map((column) => actualTable.fields[column]);
          appendRowIssue(list, "Khác ở dòng " + (change.actual + 1) + " trong kết quả của bạn",
            (columns.length === 1 ? "Kiểm tra cột " : "Kiểm tra các cột ") + columns.join(", ") + ".");
          continue;
        }
        const cells = change.columns.map((column) => {
          const obtained = diffValue(actualTable.rows[change.actual][column]);
          const wanted = diffValue(expectedTable.rows[change.expected][column]);
          const actualType = actualTable.fieldTypes[column];
          const expectedType = expectedTable.fieldTypes[column];
          const sameText = obtained === wanted && actualType !== expectedType;
          const showType = (type) => sameText ? " (" + (sqlTypeNames.get(type) || "kiểu " + type) + ")" : "";
          return expectedTable.fields[column] + " = " + obtained + showType(actualType) +
            ", cần " + wanted + showType(expectedType);
        });
        appendRowIssue(list, "Khác ở dòng " + (change.actual + 1) + " của bạn và dòng " +
          (change.expected + 1) + " trong đáp án", cells.join(" · "));
      }
      if (list.childElementCount) section.append(list);
      feedback.append(section);
    }
    return "Chưa đúng. Xem các điểm khác bên dưới.";
  }

  for (const lab of document.querySelectorAll(".sql-lab")) {
    const starters = JSON.parse(lab.dataset.starters);
    const setup = JSON.parse(lab.dataset.setup);
    const editor = lab.querySelector(".sql-lab-editor");
    const picker = lab.querySelector(".sql-lab-example");
    const drafts = window.createSqlLabDrafts(lab, starters, editor, picker);
    const status = lab.querySelector(".sql-lab-status");
    const feedback = lab.querySelector(".sql-lab-feedback");
    const hintButton = lab.querySelector("[data-sql-hint]");
    const hints = lab.querySelector(".sql-lab-hints");
    const hintList = hints.querySelector("ol");
    const answerPanel = lab.querySelector("[data-sql-answer]");
    const answerButton = lab.querySelector('[data-sql-action="answer"]');
    const resetButton = lab.querySelector('[data-sql-action="reset"]');
    const buttons = [...lab.querySelectorAll("[data-sql-action]")];
    const output = {
      run: lab.querySelector('[data-sql-output="run"]'),
      answer: lab.querySelector('[data-sql-output="answer"]'),
    };
    let running = false;
    let lastCheck = null;
    let hintSteps = [];
    let activeAttempt = null;
    const references = new Map();

    const currentIndex = () => Number(picker?.value || 0);
    const workedExample = () => starters[currentIndex()];
    const labels = picker ? [...picker.options].map((option) => option.textContent.trim())
      : [workedExample() ? "Ví dụ trong bài" : "Bài tập"];
    const history = createSqlHistory(lab, labels, (attempt) => {
      if (running || !Object.hasOwn(starters, attempt.exampleIndex)) return;
      if (picker) picker.value = String(attempt.exampleIndex);
      drafts.select(attempt.exampleIndex);
      editor.value = attempt.sql;
      drafts.stage();
      resetResults();
      editor.focus();
    });

    async function referenceForExercise() {
      const index = currentIndex();
      if (references.has(index)) return references.get(index);
      const url = "/api/lessons/" + lab.dataset.lessonId + "/sql-reference?example=" + index;
      const response = await fetch(url, { signal: AbortSignal.timeout(25000) });
      if (!response.ok) throw new Error("Chưa tải được dữ liệu để kiểm tra bài tập. Hãy thử lại.");
      const reference = await response.json();
      references.set(index, reference);
      return reference;
    }

    function recordAttempt(action, outcome, sql, detail = "") {
      if (action === "answer") return;
      activeAttempt = history.record({
        action, outcome, sql, exampleIndex: currentIndex(), feedback: detail.slice(0, 2800),
      });
    }
    lab.addEventListener("sql-lab:draft-completed", (event) => {
      if (status.dataset.check === "correct" && event.detail.exampleIndex === currentIndex()) {
        status.textContent = "Đúng. Kết quả khớp với đáp án. Đã hoàn thành bài này.";
      }
    });
    function resetHints() {
      hintSteps = [];
      activeAttempt = null;
      hintList.replaceChildren();
      hints.hidden = true;
      hintButton.hidden = true;
      hintButton.setAttribute("aria-expanded", "false");
      hintButton.disabled = false;
      hintButton.textContent = "Gợi ý";
    }

    function offerHints(result, sql) {
      hintSteps = sqlHintSteps({ ...result, sql });
      hintButton.hidden = !hintSteps.length;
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

    function clearCheck() {
      lastCheck = null;
      if (answerPanel) answerPanel.hidden = true;
      output.answer?.replaceChildren();
      feedback.hidden = true;
      feedback.replaceChildren();
      if (status.dataset.check) {
        delete status.dataset.check;
        status.textContent = "";
      }
    }
    function resetResults() {
      clearCheck();
      resetHints();
      if (answerButton) answerButton.hidden = !workedExample();
      resetButton.textContent = workedExample() ? "Khôi phục câu mẫu" : "Làm lại từ đầu";
      output.run.replaceChildren(element("p", "Chưa chạy câu lệnh.", "muted small"));
      status.textContent = "";
    }
    picker?.addEventListener("change", () => {
      drafts.select(Number(picker.value));
      resetResults();
    });

    async function run(action) {
      if (running || (action === "answer" && !workedExample())) return;
      if (action === "answer" && lastCheck?.expected && !lastCheck.expected.error) {
        answerPanel.hidden = false;
        renderResults(output.answer, lastCheck.expected);
        if (lastCheck.comparison.state === "different") {
          feedback.replaceChildren();
          renderComparison(feedback, lastCheck, true);
        }
        return;
      }
      const sql = (action === "answer" ? workedExample() : editor.value).trim();
      if (!sql) {
        status.textContent = "Nhập câu lệnh SQL trước khi chạy.";
        editor.focus();
        return;
      }
      clearCheck();
      resetHints();
      if (action === "answer") answerPanel.hidden = false;
      if (action !== "answer") void drafts.save(undefined, true);
      running = true;
      for (const button of buttons) button.disabled = true;
      if (picker) picker.disabled = true;
      editor.readOnly = true;
      const checking = action === "check";
      const targets = [output[checking ? "run" : action]];
      status.textContent = checking ? "Đang kiểm tra đáp án…"
        : action === "answer" ? "Đang chạy đáp án…" : "Đang chạy câu lệnh…";
      for (const target of targets) {
        target.setAttribute("aria-busy", "true");
        target.replaceChildren();
      }
      try {
        const reference = checking && !workedExample() ? await referenceForExercise() : undefined;
        const result = await runSQL(lab.dataset.worker, setup, sql, checking ? workedExample() || undefined : undefined, reference);
        if (checking) {
          renderResults(output.run, result.actual);
          lastCheck = workedExample() ? result : null;
          offerHints({ actual: result.actual, comparison: result.comparison }, sql);
          status.dataset.check = result.comparison.state;
          status.textContent = renderComparison(feedback, result);
          const outcome = result.comparison.state === "answer-error" ? "unavailable" : result.comparison.state;
          const detail = result.actual.error
            ? output.run.textContent
            : outcome === "different" ? feedback.innerText : status.textContent;
          recordAttempt(action, outcome, sql, detail);
          if (result.comparison.state === "correct") {
            status.textContent += " Đang lưu tiến độ…";
            const saved = await drafts.markCorrect();
            status.textContent = saved
              ? "Đúng. Kết quả khớp với đáp án. Đã hoàn thành bài này."
              : "Đúng. Tiến độ đang chờ lưu. Bạn có thể thử lưu lại.";
          }
        } else {
          renderResults(output[action], result);
          if (action === "run") {
            if (result.error) offerHints({ actual: result }, sql);
            recordAttempt(action, result.error ? "sql-error" : "ran", sql, result.error ? output.run.textContent : "");
          }
          status.textContent = result.error ? "PostgreSQL báo lỗi. Xem chi tiết bên dưới." : "Đã chạy xong.";
        }
      } catch (error) {
        renderResults(targets[0], { error: error.message });
        recordAttempt(action, "unavailable", sql, error.message);
        status.textContent = checking ? "Chưa kiểm tra được. Xem chi tiết bên dưới." : "Chưa chạy được câu lệnh. Xem chi tiết bên dưới.";
      } finally {
        for (const target of targets) target.removeAttribute("aria-busy");
        editor.readOnly = false;
        if (picker) picker.disabled = false;
        for (const button of buttons) button.disabled = false;
        running = false;
      }
    }

    for (const button of buttons) {
      button.addEventListener("click", () => {
        const action = button.dataset.sqlAction;
        if (action === "reset") {
          editor.value = starters[currentIndex()];
          drafts.stage();
          resetResults();
          editor.focus();
        } else {
          void run(action);
        }
      });
    }
    editor.addEventListener("input", () => {
      drafts.stage();
      clearCheck();
    });
    editor.addEventListener("keydown", (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
        event.preventDefault();
        void run("run");
      }
    });
  }
})();
