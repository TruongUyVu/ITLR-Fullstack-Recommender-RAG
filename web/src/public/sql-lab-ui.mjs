export function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}

export function runSqlWorker(workerUrl, options) {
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
    worker.postMessage(options);
  });
}

export function renderResults(output, result) {
  output.replaceChildren();
  if (result.error) {
    output.append(element("p", result.error + (result.code ? " (SQLSTATE " + result.code + ")" : ""), "alert"));
    return;
  }

  for (const [index, item] of result.tables.entries()) {
    const frame = element("div", undefined, "sql-lab-table");
    const table = element("table");
    const count = item.hasMoreRows ? item.rows.length + " dòng đầu" : item.rowCount > item.rows.length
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
