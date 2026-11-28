import { PGlite } from "@electric-sql/pglite";
import { getSeededSqlLab } from "./sql-lab";

const references = new Map<string, Promise<string>>();
let queue: Promise<unknown> = Promise.resolve();

export function sqlExerciseReference(fixtureKey: string, example: number) {
  const lab = getSeededSqlLab(fixtureKey);
  const sql = lab?.examples[example];
  if (!lab || !sql || lab.starters[example]) return null;

  const key = JSON.stringify([fixtureKey, example]);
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
