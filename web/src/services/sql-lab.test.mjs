import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { getPostgreSQLLabs, POSTGRESQL_COURSE_ID, splitSqlLessonAnswer } from "./sql-lab.ts";

const fixture = readFileSync(new URL("../db/fixtures/postgresql-course.md", import.meta.url), "utf8");
const lessons = fixture.split(/^## /m).slice(1).map((body_markdown) => ({ body_markdown }));

describe("SQL lesson solutions", () => {
  it("starts worked examples with SQL and keeps exercise solutions out of the editor", () => {
    const labs = getPostgreSQLLabs(POSTGRESQL_COURSE_ID, lessons);
    expect(labs.map((lab) => lab?.starters.map(Boolean))).toEqual([[true], [true, false], [true, false], [false]]);
    expect(labs.map((lab) => lab?.examples.length)).toEqual([1, 2, 2, 1]);
    expect(labs[3]?.examples[0]).toContain("ROLLBACK");
  });

  it("shows the problem before exposing the solution and supports legacy headings", () => {
    const { lesson, answer } = splitSqlLessonAnswer(lessons[1].body_markdown);
    expect(lesson).toContain("Tìm học viên chưa đăng ký khóa nào.");
    expect(lesson).not.toContain("WHERE e.student_id IS NULL");
    expect(answer).toContain("WHERE e.student_id IS NULL");
    expect(splitSqlLessonAnswer("Mục tiêu\r\n### Bài tập và đáp án\r\nlời giải")).toEqual({
      lesson: "Mục tiêu", answer: "lời giải",
    });
  });
});
