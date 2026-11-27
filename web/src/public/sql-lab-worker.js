import { PGlite } from "/vendor/pglite/index.js";

function displayValue(value, type) {
  if (value === null) return null;
  if (value instanceof Date && Number.isFinite(value.getTime())) {
    const iso = value.toISOString();
    return type === 1082 ? iso.slice(0, 10) : iso;
  }
  const text = value && typeof value === "object"
    ? JSON.stringify(value, (_, item) => typeof item === "bigint" ? String(item) : item)
    : String(value);
  return text.length > 500 ? text.slice(0, 500) + "…" : text;
}

self.addEventListener("message", async ({ data: { setup, sql } }) => {
  let db;
  try {
    db = await PGlite.create();
    if (setup) await db.exec(setup);
    const results = await db.exec(sql, { rowMode: "array" });
    const tables = results.filter((result) => result.fields.length > 0);
    self.postMessage({
      tables: tables.slice(0, 10).map((result) => ({
        fields: result.fields.slice(0, 30).map((field) => field.name),
        rows: result.rows.slice(0, 100).map((row) => row.slice(0, 30).map((value, index) => displayValue(value, result.fields[index].dataTypeID))),
        rowCount: result.rows.length,
        fieldCount: result.fields.length,
      })),
      tableCount: tables.length,
      affectedRows: results.filter((result) => !result.fields.length)
        .reduce((total, result) => total + (result.affectedRows || 0), 0),
    });
  } catch (error) {
    self.postMessage({
      error: String(error?.message || error).slice(0, 800),
      code: error?.code,
    });
  } finally {
    await db?.close();
  }
}, { once: true });
