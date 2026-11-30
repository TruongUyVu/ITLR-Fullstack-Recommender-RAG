import { PGlite } from "/vendor/pglite/index.js";

const version = new URL(import.meta.url).search;
const { executeSql, displayResult } = await import("./sql-lab-result.mjs" + version);
const { canonicalResults, comparisonPayloadLimit } = await import("./sql-lab-compare.mjs" + version);

self.addEventListener("message", async ({ data: { setup, sql, collect } }) => {
  const actual = await executeSql(PGlite, setup, sql);
  if (!collect) {
    self.postMessage(displayResult(actual));
    return;
  }
  const comparison = actual.error ? null : canonicalResults(actual.tables);
  self.postMessage({
    actual: displayResult(actual),
    comparisonData: comparison && encodeURIComponent(JSON.stringify(comparison)).length <= comparisonPayloadLimit
      ? comparison : null,
  });
}, { once: true });
