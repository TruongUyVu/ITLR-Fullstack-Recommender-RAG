import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PoolClient } from "pg";
import type { LessonRow } from "../db/types";

export const POSTGRESQL_COURSE_ID = -1;

export interface SqlDraft {
  lesson_id: number;
  example_index: number;
  sql_text: string;
  revision: number;
}

interface SqlLab {
  setup: string;
  examples: string[];
  starters: string[];
}

const answerHeading = /^### (?:Bài tập và đáp án|Đáp án)[ \t]*\r?$/m;

export function splitSqlLessonAnswer(markdown: string) {
  const heading = answerHeading.exec(markdown);
  if (!heading) return { lesson: markdown, answer: "" };
  return {
    lesson: markdown.slice(0, heading.index).trimEnd(),
    answer: markdown.slice(heading.index + heading[0].length).trim(),
  };
}

export function getPostgreSQLLabs(courseId: number, lessons: Pick<LessonRow, "body_markdown">[]): (SqlLab | null)[] {
  if (courseId !== POSTGRESQL_COURSE_ID) return [];

  const blocks = lessons.map(({ body_markdown }) => {
    const markdown = body_markdown || "";
    const answerStart = markdown.search(answerHeading);
    return Array.from(
      markdown.matchAll(/^~~~sql[ \t]*\r?\n([\s\S]*?)^~~~[ \t]*\r?$/gm),
      (match) => ({ sql: match[1].trim(), solved: answerStart >= 0 && (match.index ?? 0) > answerStart }),
    ).filter(({ sql }) => sql && !/^HAVING\b/i.test(sql));
  });
  const setup = blocks.flat().find(({ sql }) => sql.startsWith("CREATE TEMP TABLE lab_students"))?.sql;
  if (!setup) return [];

  return blocks.map((items) => {
    if (!items.length) return null;
    const examples = items.map(({ sql }) => sql);
    return {
      setup: examples.includes(setup) ? "" : setup,
      examples,
      starters: items.map(({ sql, solved }) => solved ? "" : sql),
    };
  });
}

export function parseSqlCourseFixture(content: string) {
  return Array.from(content.matchAll(/^## (.+)\r?\n([\s\S]*?)(?=^## |$(?![\s\S]))/gm),
    ([, heading, body]) => ({ title: heading.trim(), body_markdown: body.trim() }),
  );
}

let seededLabs: Map<string, SqlLab | null> | undefined;

export function getSeededSqlLab(key: string | null | undefined) {
  if (!key) return null;
  if (!seededLabs) {
    const content = readFileSync(join(__dirname, "../db/fixtures/postgresql-course.md"), "utf8");
    const lessons = parseSqlCourseFixture(content);
    const labs = getPostgreSQLLabs(POSTGRESQL_COURSE_ID, lessons);
    seededLabs = new Map(lessons.map((lesson, index) => [lesson.title, labs[index]]));
  }
  return seededLabs.get(key) ?? null;
}

const seededWritingGuidance = new Map([
  ["Thiết kế bảng và nạp dữ liệu", "Kiểm tra tên bảng, kiểu dữ liệu và khóa chính trước khi thêm bản ghi. Có thể chạy từng câu ngắn để kiểm tra dữ liệu sau mỗi bước."],
  ["Lọc dữ liệu và kết hợp bảng", "Xác định bảng chứa dữ liệu cần lấy, rồi tìm cột liên kết giữa các bảng. Thử kiểm tra kết quả trước khi thêm điều kiện lọc."],
  ["Thống kê tiến độ theo khóa", "Xác định mỗi dòng kết quả phải đại diện cho đối tượng nào. Sau đó quyết định cách nhóm các bản ghi và tính giá trị thống kê."],
  ["Bài tổng kết — cập nhật và kiểm tra giao dịch", "Kiểm tra các bản ghi mục tiêu trước khi cập nhật. Trong giao dịch, kiểm tra lại kết quả và cân nhắc khi nào cần hoàn tác."],
]);

export function getSeededSqlWritingGuidance(key: string | null): string {
  return key ? seededWritingGuidance.get(key) || "" : "";
}

export async function findLessonSqlLab(client: Pick<PoolClient, "query">, lessonId: number) {
  const { rows: [lesson] } = await client.query<{ course_id: number; sql_fixture_key: string | null; authored_ids: number[] }>(
    `SELECT l.course_id, l.sql_fixture_key, ARRAY(
        SELECT (exercise->>'id')::int FROM jsonb_array_elements(l.sql_exercise) AS exercise
      ) AS authored_ids
       FROM lessons l JOIN courses c ON c.item_id = l.course_id
      WHERE l.id = $1 AND l.approved AND l.publication_state = 'published' AND c.publication_state = 'published'
      FOR SHARE OF l, c`,
    [lessonId],
  );
  if (!lesson) return null;
  if (lesson.authored_ids.length) {
    return { courseId: lesson.course_id, exampleIds: lesson.authored_ids, starters: [], fixtureKey: null, authored: true };
  }
  const lab = getSeededSqlLab(lesson?.sql_fixture_key);
  return lab ? { courseId: lesson.course_id, exampleIds: lab.starters.map((_, i) => i),
    starters: lab.starters, fixtureKey: lesson.sql_fixture_key, authored: false } : null;
}
