import { LessonRow } from "../db/types";

interface SqlLab {
  setup: string;
  examples: string[];
}

export function getPostgreSQLLabs(courseId: number, lessons: LessonRow[]): (SqlLab | null)[] {
  if (courseId !== -1) return [];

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
