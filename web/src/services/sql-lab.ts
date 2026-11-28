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

export async function findPostgreSQLLab(client: Pick<PoolClient, "query">, lessonId: number) {
  const { rows } = await client.query<{ id: number; title: string; body_markdown: string | null }>(
    "SELECT id, title, body_markdown FROM lessons WHERE course_id = $1 AND approved ORDER BY id",
    [POSTGRESQL_COURSE_ID],
  );
  const index = rows.findIndex((lesson) => lesson.id === lessonId);
  const lab = getPostgreSQLLabs(POSTGRESQL_COURSE_ID, rows)[index];
  return lab ? { lab, title: rows[index].title } : null;
}
