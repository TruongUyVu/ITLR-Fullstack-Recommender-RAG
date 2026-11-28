import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { getPostgreSQLLabs, parseSqlCourseFixture, POSTGRESQL_COURSE_ID } from "./sql-lab";

const references = new Map<string, Promise<string>>();
let queue: Promise<unknown> = Promise.resolve();

function readFixture() {
  const content = readFileSync(join(__dirname, "../db/fixtures/postgresql-course.md"), "utf8");
  const lessons = parseSqlCourseFixture(content);
  const labs = getPostgreSQLLabs(POSTGRESQL_COURSE_ID, lessons);
  return new Map(lessons.map((lesson, i) => [lesson.title, labs[i]]));
}

let trustedLabs: ReturnType<typeof readFixture> | undefined;

export function sqlExerciseReference(title: string, example: number) {
  const lab = (trustedLabs ??= readFixture()).get(title);
  const sql = lab?.examples[example];
  if (!lab || !sql || lab.starters[example]) return null;

  const key = JSON.stringify([title, example]);
  const cached = references.get(key);
  if (cached) return cached;

  // Only repository-authored SQL runs here. Learner SQL stays in the browser worker.
  const build = queue.then(async () => {
    const db = await PGlite.create();
    try {
      if (lab.setup) await db.exec(lab.setup);
      const results = await db.exec(sql, { rowMode: "array" });
      const tables = results.filter(({ fields }) => fields.length)
        .map(({ fields, rows }) => ({ fields, rows }));
      return JSON.stringify(tables, (_, value) => typeof value === "bigint" ? String(value) : value);
    } finally {
      await db.close();
    }
  });
  queue = build.catch(() => { references.delete(key); });
  references.set(key, build);
  return build;
}
