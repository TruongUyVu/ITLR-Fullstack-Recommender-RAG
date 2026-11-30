(function () {
  "use strict";

  function readPending(key) {
    try {
      return JSON.parse(sessionStorage.getItem(key));
    } catch {
      return null;
    }
  }

  window.createSqlLabDrafts = function (lab, choices, editor, picker) {
    const lessonId = lab.dataset.lessonId;
    const userId = document.body.dataset.userId;
    const notice = lab.querySelector(".sql-lab-save-status");
    const retry = lab.querySelector("[data-sql-save-retry]");
    const stored = new Map(JSON.parse(lab.dataset.drafts).map((draft) => [draft.example_index, draft]));
    const drafts = new Map(choices.map(({ id: index, starter }) => {
      const saved = stored.get(index);
      const key = "itlr:sql-draft:" + userId + ":" + lessonId + ":" + index;
      const pending = readPending(key);
      const savedSql = saved?.sql_text ?? starter;
      const revision = saved?.revision ?? 0;
      const recovered = typeof pending?.sql === "string";
      const sql = recovered ? pending.sql : savedSql;
      const sameVersion = pending?.revision === revision ||
        (pending?.revision + 1 === revision && pending?.sentSql === savedSql);
      const conflict = recovered && sql !== savedSql && !sameVersion ? revision : null;
      return [index, {
        index, key, sql, savedSql, revision, conflict,
        editedAt: recovered ? pending.editedAt || 0 : 0,
        verifiedSql: recovered && pending.complete ? sql : null,
        sentSql: null, saving: false, error: "", timer: 0, queue: Promise.resolve(),
      }];
    }));

    const recovered = Array.from(drafts.values()).reduce((latest, draft) =>
      draft.editedAt > (latest?.editedAt || 0) ? draft : latest, null);
    let selected = recovered?.index ?? Number(picker?.value ?? choices[0].id);
    if (picker) picker.value = String(selected);
    editor.value = drafts.get(selected).sql;

    function dirty(draft) {
      return draft.sql !== draft.savedSql || draft.verifiedSql !== null || draft.sentSql !== null;
    }

    function remember(draft) {
      try {
        if (!dirty(draft)) {
          sessionStorage.removeItem(draft.key);
          return;
        }
        sessionStorage.setItem(draft.key, JSON.stringify({
          sql: draft.sql, revision: draft.revision, sentSql: draft.sentSql,
          complete: draft.verifiedSql === draft.sql, editedAt: draft.editedAt,
        }));
      } catch {
        // Saving to the account still works when browser storage is unavailable.
      }
    }

    function render() {
      const draft = drafts.get(selected);
      retry.hidden = draft.conflict === null && !draft.error;
      retry.disabled = draft.saving;
      retry.textContent = draft.conflict === null ? "Thử lưu lại" : "Lưu bản trong ô";
      if (draft.conflict !== null) notice.textContent = "Bản nháp trên tài khoản đã thay đổi. Bạn có thể chọn lưu phiên bản trong ô.";
      else if (draft.error) notice.textContent = draft.error;
      else if (draft.saving) notice.textContent = "Đang lưu SQL…";
      else if (dirty(draft)) notice.textContent = "Chờ lưu SQL…";
      else if (draft.revision) notice.textContent = "Đã lưu SQL cho bài này.";
      else notice.textContent = "SQL sẽ tự lưu khi bạn chỉnh sửa.";
    }

    function save(index = selected, force = false) {
      const draft = drafts.get(index);
      window.clearTimeout(draft.timer);
      const operation = draft.queue.then(async () => {
        if (draft.conflict !== null) return false;
        if (!dirty(draft) && (!force || draft.revision)) return true;

        const sql = draft.sql;
        const complete = draft.verifiedSql === sql;
        draft.saving = true;
        draft.error = "";
        draft.sentSql = sql;
        remember(draft);
        render();
        try {
          const csrf = document.cookie.match(/(?:^|;\s*)csrf=([a-f0-9]+)/)?.[1] || "";
          const response = await fetch("/api/lessons/" + lessonId + "/sql-draft", {
            method: "PUT",
            headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf },
            body: JSON.stringify({ exampleIndex: index, sql, revision: draft.revision, complete }),
            keepalive: true,
            signal: AbortSignal.timeout(12000),
          });
          const result = await response.json();
          if (response.status === 409) {
            draft.conflict = result.revision;
            return false;
          }
          if (!response.ok) {
            draft.error = result.error || "Chưa lưu được SQL. Hãy thử lại.";
            return false;
          }
          draft.revision = result.revision;
          draft.savedSql = sql;
          draft.sentSql = null;
          if (complete && draft.verifiedSql === sql) draft.verifiedSql = null;
          if (result.progress) {
            document.dispatchEvent(new CustomEvent("course:lesson-progress", {
              detail: { lessonId, progress: result.progress },
            }));
            lab.dispatchEvent(new CustomEvent("sql-lab:draft-completed", { detail: { exampleIndex: index } }));
          }
          return true;
        } catch {
          draft.error = "Chưa lưu được SQL. Hãy thử lại khi có kết nối.";
          return false;
        } finally {
          draft.saving = false;
          remember(draft);
          render();
        }
      });
      draft.queue = operation;
      return operation;
    }

    function stage() {
      const draft = drafts.get(selected);
      draft.sql = editor.value;
      draft.editedAt = Date.now();
      if (draft.verifiedSql !== draft.sql) draft.verifiedSql = null;
      draft.error = "";
      remember(draft);
      render();
      window.clearTimeout(draft.timer);
      const index = selected;
      draft.timer = window.setTimeout(() => { void save(index); }, 500);
    }

    function select(index) {
      void save(selected);
      selected = index;
      editor.value = drafts.get(selected).sql;
      render();
    }

    function markCorrect() {
      const draft = drafts.get(selected);
      draft.verifiedSql = draft.sql;
      draft.editedAt = Date.now();
      remember(draft);
      return save();
    }

    function flushPending() {
      for (const draft of drafts.values()) {
        if (dirty(draft) && draft.conflict === null) void save(draft.index);
      }
    }

    retry.addEventListener("click", () => {
      const draft = drafts.get(selected);
      if (draft.conflict !== null) {
        draft.revision = draft.conflict;
        draft.conflict = null;
      }
      void save(selected, true);
    });
    editor.addEventListener("blur", () => { void save(); });
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") flushPending();
    });
    window.addEventListener("pagehide", flushPending);
    window.addEventListener("online", flushPending);
    for (const draft of drafts.values()) remember(draft);
    render();
    flushPending();
    return { select, stage, save, markCorrect };
  };
})();
