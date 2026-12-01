import { resultLimits } from "./sql-lab-compare.mjs";

function displayValue(value, type, limit) {
  if (value === null) return null;
  if (value instanceof Date && Number.isFinite(value.getTime())) {
    const iso = value.toISOString();
    return type === 1082 ? iso.slice(0, 10) : iso;
  }
  const text = value && typeof value === "object"
    ? JSON.stringify(value, (_, item) => typeof item === "bigint" ? String(item) : item)
    : String(value);
  return text.length > limit ? text.slice(0, limit) + "…" : text;
}

export async function readSqlResult(db, sql, options) {
  const results = await db.exec(sql, { ...options, rowMode: "array" });
  return {
    tables: results.filter((result) => result.fields.length > 0),
    affectedRows: results.filter((result) => !result.fields.length)
      .reduce((total, result) => total + (result.affectedRows || 0), 0),
  };
}

export function sqlExecutionError(error) {
  return { error: String(error?.message || error).slice(0, 800), code: error?.code, position: Number(error?.position) || undefined };
}

export async function executeSql(PGlite, setup, sql, options = { dataDir: "memory://" }) {
  let db;
  try {
    db = await PGlite.create(options);
    if (setup) await db.exec(setup);
    return await readSqlResult(db, sql);
  } catch (error) {
    return sqlExecutionError(error);
  } finally {
    if (db) await db.close().catch(() => {});
  }
}

export function displayResult(result, limits = resultLimits) {
  if (result.error) return result;
  return {
    tables: result.tables.slice(0, limits.tables).map((table) => ({
      fields: table.fields.slice(0, limits.columns).map((field) => field.name),
      rows: table.rows.slice(0, limits.rows).map((row) =>
        row.slice(0, limits.columns).map((value, index) => displayValue(value, table.fields[index].dataTypeID, limits.cellLength ?? 500)),
      ),
      fieldTypes: table.fields.slice(0, limits.columns).map((field) => field.dataTypeID),
      rowCount: table.rows.length,
      fieldCount: table.fields.length,
    })),
    tableCount: result.tables.length,
    affectedRows: result.affectedRows,
  };
}
