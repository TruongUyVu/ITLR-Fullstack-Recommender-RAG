const { parentPort, workerData } = require("node:worker_threads");
const { readFile } = require("node:fs/promises");
const { join, dirname } = require("node:path");
const { randomInt } = require("node:crypto");
const { PGlite } = require("@electric-sql/pglite");

const memoryOptions = { dataDir: "memory://" };
const maxRandomSnapshotBytes = 12 * 1024 * 1024;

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

async function randomSnapshot(setup, options) {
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
    const snapshot = await db.dumpDataDir();
    if (snapshot.size > maxRandomSnapshotBytes) return { state: "large-setup" };
    return { snapshot };
  } catch {
    return { state: "invalid-setup" };
  } finally {
    await db.close().catch(() => {});
  }
}

async function execute() {
  const { canonicalResults, comparisonPayloadLimit, compareCanonicalResults } = await import("../public/sql-lab-compare.mjs");
  const { executeSql, displayResult } = await import("../public/sql-lab-result.mjs");
  const { setup, sql, referenceSql, sandbox } = workerData;
  const options = {
    ...memoryOptions, pgliteWasmModule: sandbox.module, loadDataDir: sandbox.snapshot,
  };
  function bounded(result) {
    const canonical = result.error ? null : canonicalResults(result.tables);
    return canonical && encodeURIComponent(JSON.stringify(canonical)).length <= comparisonPayloadLimit ? canonical : null;
  }
  if (referenceSql) {
    const data = await randomSnapshot(setup, options);
    if (!data.snapshot) return parentPort.postMessage(data);
    // Both queries start from independent copies, including for SQL that writes rows or commits.
    const snapshotOptions = { ...options, loadDataDir: data.snapshot };
    const expected = bounded(await executeSql(PGlite, "", referenceSql, snapshotOptions));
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
