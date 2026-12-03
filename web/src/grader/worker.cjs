const { parentPort, workerData } = require("node:worker_threads");
const { readFile } = require("node:fs/promises");
const { join, dirname } = require("node:path");
const { createHash, randomInt } = require("node:crypto");
const { PGlite } = require("@electric-sql/pglite");
const { createPreviewCsv, maxCsvFiles } = require("./preview-csv.cjs");

const memoryOptions = { dataDir: "memory://" };
const maxRandomSnapshotBytes = 12 * 1024 * 1024;
const previewLimits = { tables: 8, rows: 20, columns: 15, cellLength: 160 };

async function bootstrap() {
  const modulePath = join(dirname(require.resolve("@electric-sql/pglite")), "pglite.wasm");
  const module = await WebAssembly.compile(await readFile(modulePath));
  const db = await PGlite.create({ ...memoryOptions, pgliteWasmModule: module });
  try {
    const snapshot = await db.dumpDataDir();
    parentPort.postMessage({ module, snapshot });
  } finally {
    await db.close();
  }
}

async function readPreviewTables(db, displayResult, csv) {
  await db.exec("BEGIN READ ONLY");
  try {
    const { rows: tables } = await db.query(
      `SELECT c.oid::text AS id, n.nspname AS schema, c.relname AS name,
              pg_catalog.quote_ident(n.nspname) || '.' || pg_catalog.quote_ident(c.relname) AS qualified,
              count(*) OVER ()::int AS total
         FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relkind IN ('r', 'p') AND NOT c.relispartition
          AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
        ORDER BY n.nspname, c.relname LIMIT $1`,
      [csv ? maxCsvFiles + 1 : previewLimits.tables],
    );
    const data = [];
    for (const table of tables.slice(0, previewLimits.tables)) {
      const { rows: columns } = await db.query(
        `SELECT pg_catalog.quote_ident(attname) AS name, count(*) OVER ()::int AS total
           FROM pg_catalog.pg_attribute
          WHERE attrelid = $1::oid AND attnum > 0 AND NOT attisdropped
          ORDER BY attnum LIMIT $2`,
        [table.id, previewLimits.columns],
      );
      const fields = columns.map(({ name }) => name).join(", ") || "*";
      const result = await db.query(
        `SELECT ${fields} FROM ${table.qualified} LIMIT $1`, [previewLimits.rows + 1], { rowMode: "array" },
      );
      const [sample] = displayResult({ tables: [result], affectedRows: 0 }, previewLimits).tables;
      sample.fieldCount = columns[0]?.total ?? 0;
      sample.hasMoreRows = sample.rowCount > previewLimits.rows;
      sample.rowCount = sample.rows.length;
      data.push({ schema: table.schema, name: table.name, sample });
    }
    if (csv) {
      if (tables.length > maxCsvFiles) csv.limit();
      try {
        for (const [index, table] of tables.entries()) {
          if (!csv.available) break;
          await csv.addInput(db, table, index);
        }
      } catch {
        csv.fail();
      }
    }
    return { tables: data, tableCount: tables[0]?.total ?? 0 };
  } finally {
    await db.exec("ROLLBACK");
  }
}

async function randomSnapshot(setup, options, displayPreview, csv) {
  const db = await PGlite.create(options);
  try {
    const precision = 2 ** 47;
    await db.query("SELECT setseed($1::double precision)", [randomInt(1, precision) / precision]);
    await db.exec(setup);
    const { rows: [tables] } = await db.query(
      "SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_class WHERE relnamespace = pg_catalog.pg_my_temp_schema()) AS temporary",
    );
    if (tables.temporary) return { state: "temporary-setup" };
    await db.exec("CHECKPOINT");
    const preview = csv ? await readPreviewTables(db, displayPreview, csv) : undefined;
    const snapshot = await db.dumpDataDir();
    if (snapshot.size > maxRandomSnapshotBytes) return { state: "large-setup" };
    return { snapshot, preview };
  } catch {
    return { state: "invalid-setup" };
  } finally {
    await db.close().catch(() => {});
  }
}

async function readPreviewAnswer(sql, options, readSqlResult, sqlExecutionError) {
  const db = await PGlite.create(options);
  try {
    const { rows } = await db.query("SELECT oid FROM pg_catalog.pg_type");
    const parsers = Object.fromEntries(rows.map(({ oid }) => [oid, (value) => value]));
    return await readSqlResult(db, sql, { parsers });
  } catch (error) {
    return sqlExecutionError(error);
  } finally {
    await db.close().catch(() => {});
  }
}

async function hiddenMutations(options, replacing) {
  const db = await PGlite.create(options);
  try {
    const { rows: tables } = await db.query(
      `SELECT pg_catalog.quote_ident(n.nspname) || '.' || pg_catalog.quote_ident(c.relname) AS table_name,
              ARRAY(SELECT pg_catalog.quote_ident(a.attname)
                      FROM pg_catalog.pg_attribute a
                     WHERE a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
                       AND a.attgenerated = '' AND a.attidentity = ''
                       AND a.atttypid IN ('int2'::regtype, 'int4'::regtype, 'int8'::regtype,
                                           'numeric'::regtype, 'float4'::regtype, 'float8'::regtype)
                     ORDER BY a.attnum LIMIT 4) AS numeric_columns
         FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
        WHERE c.relkind = 'r' AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
        ORDER BY (SELECT count(*) FROM pg_catalog.pg_constraint k WHERE k.contype = 'f' AND k.confrelid = c.oid),
                 n.nspname, c.relname LIMIT 5`,
    );
    const first = [], last = [], numeric = [], additional = [], extraRows = [];
    for (const { table_name: table, numeric_columns: columns } of tables) {
      const oneRow = "SELECT ctid FROM ONLY " + table + " ORDER BY ctid";
      first.push("DELETE FROM ONLY " + table + " WHERE ctid = (" + oneRow + " LIMIT 1)");
      if (columns.length) numeric.push("UPDATE ONLY " + table + " SET " + columns[0] + " = " + columns[0] + " + 11");
      last.push("DELETE FROM ONLY " + table + " WHERE ctid = (" + oneRow + " DESC LIMIT 1)");
      if (replacing) extraRows.push(
        "DELETE FROM ONLY " + table + " WHERE ctid IN (" + oneRow + " LIMIT 2)",
        "INSERT INTO " + table + " SELECT * FROM ONLY " + table + " ORDER BY ctid LIMIT 1",
      );
      for (const column of columns.slice(1)) {
        additional.push("UPDATE ONLY " + table + " SET " + column + " = " + column + " + 11");
      }
    }
    return (replacing ? [...last, ...first, ...extraRows, ...numeric, ...additional]
      : [...first, ...numeric, ...last, ...additional]).slice(0, 15);
  } finally {
    await db.close().catch(() => {});
  }
}

async function hiddenFingerprint(db) {
  const { rows: tables } = await db.query(
    `SELECT pg_catalog.quote_ident(n.nspname) || '.' || pg_catalog.quote_ident(c.relname) AS qualified
       FROM pg_catalog.pg_class c JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
      WHERE c.relkind = 'r' AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
      ORDER BY n.nspname, c.relname`,
  );
  const hash = createHash("sha256");
  for (const { qualified } of tables) {
    // Hash row values in sorted order so file metadata or physical row order cannot make a duplicate appear different.
    const { rows: [table] } = await db.query(
      `SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
                coalesce(pg_catalog.string_agg(row_hash, '' ORDER BY row_hash), ''), 'UTF8')), 'hex') AS data_hash
         FROM (SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.to_jsonb(r)::text, 'UTF8')), 'hex') AS row_hash
                 FROM ONLY ${qualified} r) AS row_hashes`,
    );
    hash.update(JSON.stringify([qualified, table.data_hash]));
  }
  return hash.digest("hex");
}

async function mutateHiddenSnapshot(options, mutation, previousFingerprint) {
  const db = await PGlite.create(options);
  try {
    const [changed] = await db.exec(mutation);
    if (!changed?.affectedRows) return undefined;
    if (previousFingerprint && await hiddenFingerprint(db) === previousFingerprint) return undefined;
    await db.exec("CHECKPOINT");
    const snapshot = await db.dumpDataDir();
    return snapshot.size <= maxRandomSnapshotBytes ? snapshot : undefined;
  } catch {
    // A generated change can violate a constraint. Another independent candidate may work.
    return undefined;
  } finally {
    await db.close().catch(() => {});
  }
}

async function execute() {
  const { canonicalResults, comparisonPayloadLimit, compareCanonicalResults } = await import("../public/sql-lab-compare.mjs");
  const { executeSql, displayResult, readSqlResult, sqlExecutionError } = await import("../public/sql-lab-result.mjs");
  const { setup, sql, referenceSql, previewRandom, previewFrozen, frozenSnapshot, generateHidden, previousSnapshot, sandbox } = workerData;
  const options = {
    ...memoryOptions, pgliteWasmModule: sandbox.module,
    loadDataDir: frozenSnapshot ? new Blob([Buffer.from(frozenSnapshot, "base64")]) : sandbox.snapshot,
  };
  function bounded(result) {
    const canonical = result.error ? null : canonicalResults(result.tables);
    return canonical && encodeURIComponent(JSON.stringify(canonical)).length <= comparisonPayloadLimit ? canonical : null;
  }
  if (previewFrozen) {
    const db = await PGlite.create(options);
    let data;
    try {
      data = await readPreviewTables(db, displayResult);
    } finally {
      await db.close();
    }
    const answer = sql ? await readPreviewAnswer(sql, options, readSqlResult, sqlExecutionError) : undefined;
    return parentPort.postMessage({ ...data, answer: answer && displayResult(answer, previewLimits) });
  }
  if (generateHidden) {
    const sample = await randomSnapshot(setup, options, displayResult);
    if (!sample.snapshot) return parentPort.postMessage(sample);
    const sampleOptions = { ...options, loadDataDir: sample.snapshot };
    const baseline = bounded(await executeSql(PGlite, "", referenceSql, sampleOptions));
    if (!baseline?.length) return parentPort.postMessage({ state: "invalid-reference" });
    let previousFingerprint;
    if (previousSnapshot) {
      const previousDb = await PGlite.create({ ...options, loadDataDir: new Blob([Buffer.from(previousSnapshot, "base64")]) });
      try {
        previousFingerprint = await hiddenFingerprint(previousDb);
      } finally {
        await previousDb.close().catch(() => {});
      }
    }
    for (const mutation of await hiddenMutations(sampleOptions, Boolean(previousFingerprint))) {
      const snapshot = await mutateHiddenSnapshot(sampleOptions, mutation, previousFingerprint);
      if (!snapshot) continue;
      const candidate = { ...options, loadDataDir: snapshot };
      const result = bounded(await executeSql(PGlite, "", referenceSql, candidate));
      if (!result?.length || compareCanonicalResults(baseline, result).state !== "different") continue;
      const repeat = bounded(await executeSql(PGlite, "", referenceSql, candidate));
      if (repeat?.length && compareCanonicalResults(result, repeat).state === "correct") {
        return parentPort.postMessage({ state: "generated", snapshot: Buffer.from(await snapshot.arrayBuffer()).toString("base64") });
      }
    }
    return parentPort.postMessage({ state: "no-distinct-case" });
  }
  if (referenceSql) {
    const csv = previewRandom ? createPreviewCsv() : undefined;
    const data = await randomSnapshot(setup, options, displayResult, csv);
    if (!data.snapshot) return parentPort.postMessage(data);
    // Both queries start from independent copies, including for SQL that writes rows or commits.
    const snapshotOptions = { ...options, loadDataDir: data.snapshot };
    if (csv) {
      const answer = await readPreviewAnswer(referenceSql, snapshotOptions, readSqlResult, sqlExecutionError);
      return parentPort.postMessage({
        state: "preview", ...data.preview, answer: displayResult(answer, previewLimits), ...await csv.finish(answer),
        ...(!answer.error && answer.tables.length ? { snapshot: Buffer.from(await data.snapshot.arrayBuffer()).toString("base64") } : {}),
      });
    }
    const referenceResult = await executeSql(PGlite, "", referenceSql, snapshotOptions);
    const expected = bounded(referenceResult);
    if (!expected?.length) return parentPort.postMessage({ state: "invalid-reference" });
    const actual = bounded(await executeSql(PGlite, "", sql ?? referenceSql, snapshotOptions));
    const correct = actual && compareCanonicalResults(expected, actual).state === "correct";
    return parentPort.postMessage(sql === undefined
      ? correct ? { state: "valid", comparisonData: expected } : { state: "invalid-reference" }
      : { state: correct ? "correct" : "different" });
  }
  const result = await executeSql(PGlite, setup, sql, options);
  parentPort.postMessage({
    actual: displayResult(result),
    comparisonData: bounded(result),
  });
}

(workerData.bootstrap ? bootstrap() : execute()).catch(() => process.exit(1));
