import { describe, expect, it } from "vitest";
import { sqlHintSteps } from "../public/sql-lab-hints.mjs";

describe("SQL lab hints", () => {
  it("locates a syntax error in the SQL instead of supplying a correction", () => {
    const sql = "SELECT 'ệ';\nSELECT FROM;";
    const steps = sqlHintSteps({ actual: { error: "syntax", code: "42601", position: 20 }, sql });
    expect(steps).toHaveLength(3);
    expect(steps[0]).toContain("dòng 2");
    expect(steps[0]).not.toContain("SELECT FROM");
    expect(steps[2]).toContain("thêm lại từng mệnh đề");
  });

  it("gives distinct, actionable steps for grouping and unknown columns", () => {
    const get = (code) => sqlHintSteps({ actual: { error: "broken", code }, sql: "query" });
    expect(get("42803")[1]).toContain("GROUP BY");
    expect(get("42703")[1]).toContain("bí danh");
    expect(get("23503")[1]).toContain("ID");
  });

  it("uses the learner's row and column labels, without expected values", () => {
    const steps = sqlHintSteps({
      actual: { tables: [{ fields: ["course", "completed"] }] },
      comparison: { issues: [{ index: 0, kind: "rows", different: [{ actual: 2, expected: 0, columns: [1] }], missing: [0], extra: [] }] },
      sql: "",
    });
    expect(steps[0]).toContain("dòng 3");
    expect(steps[1]).toContain("completed");
    expect(steps[2]).toContain("phép tính");
  });

  it("distinguishes missing and extra rows while keeping correct results quiet", () => {
    const get = (missing, extra) => sqlHintSteps({
      actual: { tables: [{ fields: ["course"] }] }, sql: "",
      comparison: { issues: [{ index: 0, kind: "rows", different: [], missing, extra }] },
    });
    expect(get([0], [])[1]).toContain("hàng không có bản ghi nối");
    expect(get([], [2])[0]).toContain("dòng 3");
    expect(sqlHintSteps({ actual: {}, comparison: { state: "correct", issues: [] }, sql: "" })).toEqual([]);
  });
});
