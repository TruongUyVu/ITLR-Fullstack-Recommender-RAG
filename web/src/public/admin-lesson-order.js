(function () {
  "use strict";

  const editor = document.querySelector("[data-order-editor]");
  if (!editor) return;
  const list = editor.querySelector("tbody");
  const save = editor.querySelector("[data-order-save]");
  const reset = editor.querySelector("[data-order-reset]");
  const status = editor.querySelector("[data-order-status]");
  const rows = () => [...list.querySelectorAll("[data-order-id]")];
  const order = () => rows().map((row) => Number(row.dataset.orderId));
  let savedOrder = order();
  let saving = false;
  let dragged = null;
  let dropTarget = null;

  function update() {
    const displayed = rows();
    const changed = displayed.some((row, i) => Number(row.dataset.orderId) !== savedOrder[i]);
    displayed.forEach((row, i) => {
      row.querySelector("[data-order-position]").textContent = i + 1;
      row.querySelector('[data-order-move="-1"]').disabled = saving || i === 0;
      row.querySelector('[data-order-move="1"]').disabled = saving || i === displayed.length - 1;
      row.querySelector("[data-order-handle]").draggable = !saving;
    });
    save.disabled = reset.disabled = saving || !changed;
  }

  function move(row, target, after) {
    if (row === target) return;
    if (after) target.after(row);
    else target.before(row);
    update();
    status.textContent = "Đã chuyển “" + row.dataset.orderTitle + "” đến vị trí " + (rows().indexOf(row) + 1) + ".";
  }

  function showDropTarget(target, after) {
    dropTarget?.classList.remove("order-drop-before", "order-drop-after");
    dropTarget = target;
    if (target) target.classList.add(after ? "order-drop-after" : "order-drop-before");
  }

  function finishDrag() {
    dragged?.classList.remove("order-dragging");
    dragged = null;
    showDropTarget(null);
  }

  list.addEventListener("dragstart", (event) => {
    const handle = event.target.closest("[data-order-handle]");
    if (!handle || saving) return;
    dragged = handle.closest("[data-order-id]");
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", dragged.dataset.orderId);
    dragged.classList.add("order-dragging");
  });

  list.addEventListener("dragover", (event) => {
    const target = event.target.closest("[data-order-id]");
    if (!dragged || !target || target === dragged) {
      showDropTarget(null);
      return;
    }
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    const bounds = target.getBoundingClientRect();
    showDropTarget(target, event.clientY >= bounds.top + bounds.height / 2);
  });

  list.addEventListener("drop", (event) => {
    const target = event.target.closest("[data-order-id]");
    if (dragged && target && target === dropTarget) {
      event.preventDefault();
      move(dragged, target, target.classList.contains("order-drop-after"));
    }
    finishDrag();
  });
  list.addEventListener("dragend", finishDrag);

  list.addEventListener("click", (event) => {
    const button = event.target.closest("[data-order-move]");
    if (!button || saving) return;
    const row = button.closest("[data-order-id]");
    const direction = Number(button.dataset.orderMove);
    const displayed = rows();
    const target = displayed[displayed.indexOf(row) + direction];
    if (!target) return;
    move(row, target, direction > 0);
    const focus = button.disabled ? row.querySelector('[data-order-move="' + -direction + '"]') : button;
    focus.focus({ preventScroll: true });
  });

  reset.addEventListener("click", () => {
    const displayed = rows();
    const next = displayed.at(-1).nextElementSibling;
    const byId = new Map(displayed.map((row) => [Number(row.dataset.orderId), row]));
    for (const id of savedOrder) list.insertBefore(byId.get(id), next);
    update();
    status.textContent = "Đã khôi phục thứ tự đã lưu.";
  });

  save.addEventListener("click", async () => {
    const desiredOrder = order();
    saving = true;
    update();
    status.textContent = "Đang lưu thứ tự…";
    try {
      const response = await fetch(editor.dataset.saveOrderUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": editor.dataset.csrf },
        body: JSON.stringify({ previous: savedOrder, order: desiredOrder }),
        signal: AbortSignal.timeout(15000),
      });
      if (response.redirected) throw new Error("Phiên quản trị đã hết hạn. Đăng nhập lại để lưu.");
      const result = await response.json();
      if (!response.ok) throw new Error(result.error);
      savedOrder = desiredOrder;
      status.textContent = "Đã lưu thứ tự bài học.";
    } catch (error) {
      status.textContent = error instanceof SyntaxError || error.name === "TimeoutError" || error instanceof TypeError
        ? "Chưa lưu được thứ tự. Hãy thử lại." : error.message || "Chưa lưu được thứ tự. Hãy thử lại.";
    } finally {
      saving = false;
      update();
    }
  });

  editor.querySelector("[data-order-actions]").hidden = false;
  for (const row of rows()) row.querySelector("[data-order-controls]").hidden = false;
  update();
})();
