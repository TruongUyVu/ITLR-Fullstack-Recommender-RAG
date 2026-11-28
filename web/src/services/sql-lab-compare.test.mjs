import { describe, expect, it } from "vitest";
import { canonicalResults, compareCanonicalResults, compareResults } from "../public/sql-lab-compare.mjs";

const table = (names, rows, types = []) => ({
  fields: names.map((name, index) => ({ name, dataTypeID: types[index] ?? 25 })),
  rows,
});

describe("SQL lab result comparison", () => {
  it("grades authored results across a JSON round trip and returns only mismatch positions", () => {
    const roundTrip = (result) => JSON.parse(JSON.stringify(canonicalResults([result])));
    const expected = roundTrip(table(["count", "title"], [[2n, "Private answer"]], [20, 25]));
    const actual = roundTrip(table(["count", "title"], [["2.00", "Other"]], [1700, 25]));
    expect(compareCanonicalResults(expected, actual)).toEqual({
      state: "different",
      issues: [{ index: 0, kind: "rows", missing: [], extra: [], different: [{ expected: 0, actual: 0, columns: [1] }] }],
    });
  });

  it("accepts reordered rows and equivalent numeric values with different aliases", () => {
    const expected = table(["title", "pct"], [["A", "100.0"], ["B", "0.0"]], [25, 1700]);
    const actual = table(["course", "result"], [["B", 0n], ["A", 100]], [25, 20]);
    expect(compareResults([expected], [actual])).toEqual({ state: "correct", issues: [] });
  });

  it("identifies missing, extra and changed rows and reports exact column positions", () => {
    const expected = table(["course", "total", "done"], [["A", 2, 2], ["B", 2, 1], ["C", 1, 0]], [25, 23, 23]);
    const actual = table(["course", "total", "done"], [["B", 2, 2], ["A", 2, 2], ["D", 3, 3]], [25, 23, 23]);
    expect(compareResults([expected], [actual])).toEqual({
      state: "different",
      issues: [{ index: 0, kind: "rows", missing: [2], extra: [2], different: [{ expected: 1, actual: 0, columns: [2] }] }],
    });
  });

  it("counts duplicates and keeps unrelated rows separate", () => {
    const expected = table(["name"], [["An"], ["An"], ["Bình"]]);
    const actual = table(["name"], [["Chi"], ["An"], ["Chi"]]);
    expect(compareResults([expected], [actual]).issues[0]).toEqual({
      index: 0, kind: "rows", missing: [1, 2], extra: [0, 2], different: [],
    });
  });

  it("matches a row by the remaining column when a shared surname is ambiguous", () => {
    const expected = table(["name", "course", "date"], [["Bình", "SQL", "2026-01-01"], ["Bình", "Git", "2026-01-01"]]);
    const actual = table(["name", "course", "date"], [["Bình", "Git", "2026-01-03"], ["Bình", "SQL", "2026-01-02"]]);
    expect(compareResults([expected], [actual]).issues[0].different).toEqual([
      { expected: 0, actual: 1, columns: [2] }, { expected: 1, actual: 0, columns: [2] },
    ]);
  });

  it("distinguishes NULL, text, precise numeric values and text beyond the display cap", () => {
    const long = "a".repeat(500);
    const scenarios = [
      [null, "NULL", 25, 25],
      [1n, "1", 20, 25],
      [9007199254740993n, 9007199254740992, 20, 701],
      [long + "x", long + "y", 25, 25],
    ];
    for (const [left, right, leftType, rightType] of scenarios) {
      const expected = table(["x"], [[left]], [leftType]);
      const actual = table(["x"], [[right]], [rightType]);
      expect(compareResults([expected], [actual]).issues[0].different).toEqual([
        { expected: 0, actual: 0, columns: [0] },
      ]);
    }
  });

  it("reports missing or extra result tables and mismatched column counts", () => {
    const single = table(["x"], [["one"]]);
    const wide = table(["x", "y"], [["one", "two"]]);
    expect(compareResults([single, single], [wide]).issues).toEqual([
      { index: 0, kind: "columns", expected: 1, actual: 2 },
      { index: 1, kind: "missing-table" },
    ]);
    expect(compareResults([single], [single, single]).issues).toEqual([{ index: 1, kind: "extra-table" }]);
  });

  it("does not grade a truncated result as correct", () => {
    const oversized = table(["x"], Array.from({ length: 101 }, () => ["x"]));
    expect(compareResults([oversized], [oversized])).toEqual({ state: "limit" });
  });
});
