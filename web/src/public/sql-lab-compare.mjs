export const resultLimits = { tables: 10, rows: 100, columns: 30 };
export const comparisonPayloadLimit = 160000;

const numericTypes = new Set([20, 21, 23, 700, 701, 1700]);

function normalizeNumber(value) {
  const match = /^([+-]?)(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(String(value));
  if (!match) return String(value);
  const [, sign, integer, fraction = "", exponent = "0"] = match;
  const digits = (integer + fraction).replace(/^0+/, "");
  if (!digits) return "0";
  const significant = digits.replace(/0+$/, "");
  const power = Number(exponent) - fraction.length + digits.length - significant.length;
  return (sign === "-" ? "-" : "") + significant + "e" + power;
}

function cellKey(value, type) {
  if (value === null) return null;
  if (numericTypes.has(type)) return "number:" + normalizeNumber(value);
  if (value instanceof Date) return type + ":" + (Number.isFinite(value.getTime()) ? value.toISOString() : String(value));
  if (typeof value === "object") {
    return "object:" + JSON.stringify(value, (_, item) => typeof item === "bigint" ? String(item) : item);
  }
  return typeof value + ":" + value;
}

function indexedRows(rows) {
  return rows.map((keys, index) => ({ index, keys, signature: JSON.stringify(keys) }));
}

function withoutExactMatches(expected, actual) {
  const positions = new Map();
  for (const row of actual) {
    if (!positions.has(row.signature)) positions.set(row.signature, []);
    positions.get(row.signature).push(row.index);
  }
  const used = new Set();
  const missing = [];
  for (const row of expected) {
    const index = positions.get(row.signature)?.shift();
    if (index === undefined) missing.push(row);
    else used.add(index);
  }
  return { missing, extra: actual.filter((row) => !used.has(row.index)) };
}

function uniquePairs(expected, actual, matches) {
  const candidates = expected.map((row) => actual.filter((other) => matches(row, other)));
  const counts = new Map();
  for (const list of candidates) {
    for (const row of list) counts.set(row, (counts.get(row) || 0) + 1);
  }
  return candidates.flatMap((list, index) =>
    list.length === 1 && counts.get(list[0]) === 1 ? [[expected[index], list[0]]] : [],
  );
}

function compareRows(expected, actual) {
  let { missing, extra } = withoutExactMatches(expected, actual);
  const different = [];

  function matchRows(matches) {
    const pairs = uniquePairs(missing, extra, matches);
    const foundExpected = new Set();
    const foundActual = new Set();
    for (const [left, right] of pairs) {
      different.push({
        expected: left.index,
        actual: right.index,
        columns: left.keys.flatMap((key, index) => key === right.keys[index] ? [] : [index]),
      });
      foundExpected.add(left);
      foundActual.add(right);
    }
    missing = missing.filter((row) => !foundExpected.has(row));
    extra = extra.filter((row) => !foundActual.has(row));
  }

  if (expected.length === 1 && actual.length === 1) {
    matchRows(() => true);
  } else {
    matchRows((left, right) => left.keys[0] !== null && left.keys[0] === right.keys[0]);
    matchRows((left, right) =>
      left.keys.some((key, index) => key !== null && key === right.keys[index]) &&
      left.keys.filter((key, index) => key !== right.keys[index]).length === 1,
    );
  }

  return { missing: missing.map((row) => row.index), extra: extra.map((row) => row.index), different };
}

export function canonicalResults(tables) {
  const oversized = tables.length > resultLimits.tables || tables.some((table) =>
    table.rows.length > resultLimits.rows || table.fields.length > resultLimits.columns,
  );
  if (oversized) return null;
  return tables.map((table) => ({
    columns: table.fields.length,
    rows: table.rows.map((row) => row.map((value, column) => cellKey(value, table.fields[column].dataTypeID))),
  }));
}

export function compareCanonicalResults(expected, actual) {
  const issues = [];
  for (let index = 0; index < Math.max(expected.length, actual.length); index += 1) {
    const left = expected[index];
    const right = actual[index];
    if (!left || !right) {
      issues.push({ index, kind: left ? "missing-table" : "extra-table" });
    } else if (left.columns !== right.columns) {
      issues.push({ index, kind: "columns", expected: left.columns, actual: right.columns });
    } else {
      const changes = compareRows(indexedRows(left.rows), indexedRows(right.rows));
      if (changes.missing.length || changes.extra.length || changes.different.length) {
        issues.push({ index, kind: "rows", ...changes });
      }
    }
  }
  return { state: issues.length ? "different" : "correct", issues };
}

export function compareResults(expected, actual) {
  const left = canonicalResults(expected);
  const right = canonicalResults(actual);
  return left && right ? compareCanonicalResults(left, right) : { state: "limit" };
}
