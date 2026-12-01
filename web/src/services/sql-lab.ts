import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { PoolClient } from "pg";
import type { LessonRow } from "../db/types";
import { publishedSqlHiddenCases, type PublishedSqlExercise, type SqlHiddenCase } from "./sql-exercise";
import { postgreSqlHiddenCases, postgreSqlRandomSetups } from "./postgresql-hidden-fixtures";

export const POSTGRESQL_COURSE_ID = -1;

export interface SqlDraft {
  lesson_id: number;
  example_index: number;
  sql_text: string;
  revision: number;
}

interface SqlLab {
  setup: string;
  practiceSetup: string;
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
      practiceSetup: setup,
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

export type SeededSqlExercise = Omit<PublishedSqlExercise, "reference" | "hiddenCases"> & {
  reference?: undefined;
  hiddenCases: (Omit<SqlHiddenCase, "reference"> & { reference?: undefined })[];
};

const seededExercises = new Map([
  ["Thiết kế bảng và nạp dữ liệu", {
    id: 1, version: "3e6a6762-7529-49fc-829a-252a088dfe38",
    prompt: "Liệt kê mã học viên và ngày ghi danh của tất cả lượt ghi danh. Trả về hai cột theo thứ tự student_id, enrolled_on.",
    hints: ["Mỗi lượt ghi danh là một dòng trong bảng lab_enrollments.", "Chọn đúng hai cột trong đề, theo thứ tự đã nêu."],
    answer: "SELECT student_id, enrolled_on FROM lab_enrollments ORDER BY enrolled_on;",
  }],
  ["Lọc dữ liệu và kết hợp bảng", {
    id: 1, version: "a7c3768c-2947-4a5f-9019-5260a8d09cf5",
    prompt: "Tìm học viên chưa đăng ký khóa nào. Trả về một cột họ và tên.",
    hints: ["Bắt đầu từ danh sách học viên, kể cả người chưa có lượt ghi danh.", "Xem giá trị ở phía bảng ghi danh khi không tìm được bản ghi tương ứng."],
    answer: undefined,
  }],
  ["Thống kê tiến độ theo khóa", {
    id: 1, version: "f734ce15-9810-4b86-9afa-ffc331b9dec7",
    prompt: "Chỉ giữ các khóa có ít nhất hai lượt ghi danh. Trả về tên khóa, tổng lượt ghi danh, số lượt hoàn thành và tỷ lệ hoàn thành, theo thứ tự đó.",
    hints: ["Tính tổng lượt ghi danh của từng khóa trước khi lọc.", "Điều kiện ở đây áp dụng cho kết quả tính theo nhóm."],
    answer: undefined,
  }],
  ["Bài tổng kết — cập nhật và kiểm tra giao dịch", {
    id: 0, version: "cf3f1004-4807-4b0e-81b4-156876d8d97d",
    prompt: "Cập nhật trạng thái của An trong khóa SQL phân tích rồi hoàn tác. Trả về lần lượt bản ghi đã cập nhật, tổng số lượt hoàn thành trong giao dịch và trạng thái của An sau khi hoàn tác.",
    hints: ["Xác định đúng một lượt ghi danh theo cả học viên và khóa học.", "Kiểm tra trạng thái ở hai thời điểm, trước và sau khi hoàn tác."],
    answer: undefined,
  }],
]);

export function getSeededSqlExercise(key: string | null, randomCaseCount = 1): SeededSqlExercise | undefined {
  if (!key) return undefined;
  const exercise = seededExercises.get(key);
  const lab = getSeededSqlLab(key);
  const hiddenCases = postgreSqlHiddenCases.get(key);
  const randomSetup = postgreSqlRandomSetups.get(key);
  const answer = exercise?.answer ?? (exercise && lab?.examples[exercise.id]);
  if (!exercise || !lab || !answer || !hiddenCases?.length || !randomSetup) return undefined;
  return { ...exercise, answer, title: "Bài tập tự thực hành", setup: lab.practiceSetup,
    hiddenCases: hiddenCases.map((sql) => ({ setup: lab.practiceSetup + "\n" + sql })),
    randomCaseCount, randomSetup: lab.practiceSetup.replaceAll("CREATE TEMP TABLE ", "CREATE TABLE ") + "\n" + randomSetup,
    guidance: getSeededSqlWritingGuidance(key) };
}

export async function findLessonSqlLab(client: Pick<PoolClient, "query">, lessonId: number) {
  const { rows: [lesson] } = await client.query<{
    course_id: number; sql_fixture_key: string | null; sql_random_case_count: number | null; sql_exercise: PublishedSqlExercise[] | null;
    sql_frozen_cases: PublishedSqlExercise["frozenCases"] | null;
  }>(
    "SELECT l.course_id, l.sql_fixture_key, l.sql_random_case_count, l.sql_exercise, l.sql_frozen_cases " +
    "FROM lessons l JOIN courses c ON c.item_id = l.course_id " +
    "WHERE l.id = $1 AND l.approved AND l.publication_state = 'published' AND c.publication_state = 'published' " +
    "FOR SHARE OF l, c", [lessonId],
  );
  if (!lesson) return null;
  const seeded = getSeededSqlExercise(lesson.sql_fixture_key, lesson.sql_random_case_count ?? undefined);
  const exercises = lesson.sql_exercise?.length
    ? lesson.sql_exercise.map((exercise) => ({ ...exercise, hiddenCases: publishedSqlHiddenCases(exercise) }))
    : seeded ? [{ ...seeded, frozenCases: lesson.sql_frozen_cases ?? [] }] : [];
  if (!exercises.length) return null;
  return { courseId: lesson.course_id, exercises, exampleIds: exercises.map(({ id }) => id) };
}
