(function () {
  "use strict";

  function element(tag, text, className) {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    if (className) node.className = className;
    return node;
  }

  function runSQL(workerUrl, setup, sql) {
    return new Promise((resolve, reject) => {
      const worker = new Worker(workerUrl, { type: "module" });
      const timer = window.setTimeout(() => {
        finish(reject, new Error("Quá thời gian chạy. Thử câu lệnh nhỏ hơn hoặc thêm LIMIT."));
      }, 20000);
      function finish(callback, value) {
        window.clearTimeout(timer);
        worker.terminate();
        callback(value);
      }
      worker.addEventListener("message", (event) => finish(resolve, event.data), { once: true });
      worker.addEventListener("error", () => {
        finish(reject, new Error("Chưa tải được PostgreSQL trong trình duyệt. Hãy thử chạy lại."));
      }, { once: true });
      worker.postMessage({ setup, sql });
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

  for (const lab of document.querySelectorAll(".sql-lab")) {
    const examples = JSON.parse(lab.dataset.examples);
    const setup = JSON.parse(lab.dataset.setup);
    const editor = lab.querySelector(".sql-lab-editor");
    const picker = lab.querySelector(".sql-lab-example");
    const status = lab.querySelector(".sql-lab-status");
    const buttons = [...lab.querySelectorAll("[data-sql-action]")];
    const output = {
      run: lab.querySelector('[data-sql-output="run"]'),
      answer: lab.querySelector('[data-sql-output="answer"]'),
    };
    let running = false;

    const currentExample = () => examples[Number(picker?.value || 0)];
    function restoreExample() {
      editor.value = currentExample();
      output.run.replaceChildren(element("p", "Chưa chạy câu lệnh.", "muted small"));
      output.answer.replaceChildren(element("p", "Bấm Chạy đáp án để đối chiếu.", "muted small"));
      status.textContent = "";
    }
    picker?.addEventListener("change", restoreExample);

    async function run(action) {
      if (running) return;
      const sql = (action === "answer" ? currentExample() : editor.value).trim();
      if (!sql) {
        status.textContent = "Nhập câu lệnh SQL trước khi chạy.";
        editor.focus();
        return;
      }
      running = true;
      for (const button of buttons) button.disabled = true;
      if (picker) picker.disabled = true;
      editor.readOnly = true;
      status.textContent = action === "answer" ? "Đang chạy đáp án…" : "Đang chạy câu lệnh…";
      output[action].setAttribute("aria-busy", "true");
      output[action].replaceChildren();
      try {
        const result = await runSQL(lab.dataset.worker, setup, sql);
        renderResults(output[action], result);
        status.textContent = result.error ? "PostgreSQL báo lỗi. Xem chi tiết bên dưới." : "Đã chạy xong.";
      } catch (error) {
        renderResults(output[action], { error: error.message });
        status.textContent = "Chưa chạy được câu lệnh. Xem chi tiết bên dưới.";
      } finally {
        output[action].removeAttribute("aria-busy");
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
          restoreExample();
          editor.focus();
        } else {
          void run(action);
        }
      });
    }
    editor.addEventListener("keydown", (event) => {
      if ((event.ctrlKey || event.metaKey) && event.key === "Enter") {
        event.preventDefault();
        void run("run");
      }
    });
  }
})();
