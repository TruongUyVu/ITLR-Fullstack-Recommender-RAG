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
}

export function getPostgreSQLLabs(courseId: number, lessons: Pick<LessonRow, "body_markdown">[]): (SqlLab | null)[] {
  if (courseId !== POSTGRESQL_COURSE_ID) return [];

  const blocks = lessons.map((lesson) =>
    Array.from(
      (lesson.body_markdown || "").matchAll(/^~~~sql[ \t]*\r?\n([\s\S]*?)^~~~[ \t]*\r?$/gm),
      ([, sql]) => sql.trim(),
    ).filter((sql) => sql && !/^HAVING\b/i.test(sql)),
  );
  const setup = blocks.flat().find((sql) => sql.startsWith("CREATE TEMP TABLE lab_students"));
  if (!setup) return [];

  return blocks.map((examples) =>
    examples.length ? { setup: examples.includes(setup) ? "" : setup, examples } : null,
  );
}
