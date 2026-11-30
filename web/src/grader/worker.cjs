const { parentPort, workerData } = require("node:worker_threads");
const { readFile } = require("node:fs/promises");
const { join, dirname } = require("node:path");
const { PGlite } = require("@electric-sql/pglite");

const memoryOptions = { dataDir: "memory://" };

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

async function execute() {
  const { canonicalResults, comparisonPayloadLimit } = await import("../public/sql-lab-compare.mjs");
  const { executeSql, displayResult } = await import("../public/sql-lab-result.mjs");
  const { setup, sql, sandbox } = workerData;
  const result = await executeSql(PGlite, setup, sql, {
    ...memoryOptions, pgliteWasmModule: sandbox.module, loadDataDir: sandbox.snapshot,
  });
  const canonical = result.error ? null : canonicalResults(result.tables);
  parentPort.postMessage({
    actual: displayResult(result),
    comparisonData: canonical && encodeURIComponent(JSON.stringify(canonical)).length <= comparisonPayloadLimit
      ? canonical : null,
  });
}

(workerData.bootstrap ? bootstrap() : execute()).catch(() => process.exit(1));
