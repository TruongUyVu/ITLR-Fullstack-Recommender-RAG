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

async function execute(setup, sql) {
  let db;
  try {
    db = await PGlite.create();
    if (setup) await db.exec(setup);
    const results = await db.exec(sql, { rowMode: "array" });
    return {
      tables: results.filter((result) => result.fields.length > 0),
      affectedRows: results.filter((result) => !result.fields.length)
        .reduce((total, result) => total + (result.affectedRows || 0), 0),
    };
  } catch (error) {
    return { error: String(error?.message || error).slice(0, 800), code: error?.code, position: Number(error?.position) || undefined };
  } finally {
    if (db) await db.close().catch(() => {});
  }
}

function displayResult(result, resultLimits) {
  if (result.error) return result;
  return {
    tables: result.tables.slice(0, resultLimits.tables).map((table) => ({
      fields: table.fields.slice(0, resultLimits.columns).map((field) => field.name),
      rows: table.rows.slice(0, resultLimits.rows).map((row) =>
        row.slice(0, resultLimits.columns).map((value, index) => displayValue(value, table.fields[index].dataTypeID)),
      ),
      fieldTypes: table.fields.slice(0, resultLimits.columns).map((field) => field.dataTypeID),
      rowCount: table.rows.length,
      fieldCount: table.fields.length,
    })),
    tableCount: result.tables.length,
    affectedRows: result.affectedRows,
  };
}

function referenceTables(tables) {
  const dateTypes = new Set([1082, 1114, 1184]);
  return tables.map(({ fields, rows }) => ({
    fields,
    rows: rows.map((row) => row.map((value, index) =>
      value !== null && dateTypes.has(fields[index].dataTypeID) ? new Date(value) : value,
    )),
  }));
}

self.addEventListener("message", async ({ data: { setup, sql, answerSQL, reference, collect } }) => {
  const { canonicalResults, compareResults, comparisonPayloadLimit, resultLimits } =
    await import("./sql-lab-compare.mjs" + new URL(import.meta.url).search);
  const actual = await execute(setup, sql);
  const display = (result) => displayResult(result, resultLimits);
  if (collect) {
    const comparison = actual.error ? null : canonicalResults(actual.tables);
    self.postMessage({
      actual: display(actual),
      comparisonData: comparison && encodeURIComponent(JSON.stringify(comparison)).length <= comparisonPayloadLimit
        ? comparison : null,
    });
    return;
  }
  if (answerSQL === undefined && reference === undefined) {
    self.postMessage(display(actual));
    return;
  }

  const expected = reference === undefined ? await execute(setup, answerSQL) : { tables: referenceTables(reference) };
  const comparison = expected.error ? { state: "answer-error" }
    : actual.error ? { state: "sql-error" }
    : compareResults(expected.tables, actual.tables);
  self.postMessage({ actual: display(actual), expected: reference === undefined ? display(expected) : undefined, comparison });
}, { once: true });
