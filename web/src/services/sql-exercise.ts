import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { PoolClient } from "pg";

const referenceLimit = 160000;
const maxExercises = 12;
const cell = z.string().max(referenceLimit).nullable();
const comparisonResult = z.object({
  columns: z.number().int().min(1).max(30),
  rows: z.array(z.array(cell).max(30)).max(100),
}).refine((table) => table.rows.every((row) => row.length === table.columns));

export const sqlComparisonData = z.array(comparisonResult).max(10).refine(
  (data) => encodeURIComponent(JSON.stringify(data)).length <= referenceLimit,
);
export type SqlComparisonData = z.infer<typeof sqlComparisonData>;

const loadComparison: () => Promise<{
  compareCanonicalResults(expected: SqlComparisonData, actual: SqlComparisonData):
    { state: "correct" | "different"; issues: unknown[] };
}> = require("../public/sql-lab-compare-loader.cjs");

export async function compareSqlExercise(expected: SqlComparisonData, actual: SqlComparisonData) {
  return (await loadComparison()).compareCanonicalResults(expected, actual);
}

export interface SqlExerciseDraft {
  id: number | null;
  title: string;
  prompt: string;
  guidance?: string;
  setup: string;
  answer: string;
  hints: string;
}

export interface PublicSqlExercise {
  id: number;
  title: string;
  prompt: string;
  guidance?: string;
  setup: string;
  hints: string[];
  version: string;
  passed?: boolean;
}

export interface PublishedSqlExercise extends PublicSqlExercise {
  answer: string;
  reference: SqlComparisonData;
}

export function editableSqlExercises(exercises: PublishedSqlExercise[] | null): SqlExerciseDraft[] {
  return (exercises ?? []).map(({ id, title, prompt, guidance = "", setup, answer, hints }) =>
    ({ id, title, prompt, guidance, setup, answer, hints: hints.join("\n") }),
  );
}

export const splitSqlExerciseHints = (text: string) => text.split(/\r?\n/).map((hint) => hint.trim()).filter(Boolean);

type PendingExercise = Omit<PublishedSqlExercise, "id"> & { id: number | null };
const draftInput = z.object({
  id: z.number().int().min(0).max(2147483647).nullable(),
  title: z.string(), prompt: z.string(), guidance: z.string().default(""),
  setup: z.string(), answer: z.string(), hints: z.string(),
  reference: z.unknown().optional(),
});

function prepareSqlExercise(
  draft: SqlExerciseDraft, publish: boolean, reference: unknown, previous: PublishedSqlExercise | undefined,
): { exercise?: PendingExercise; error?: string } {
  const fields = [
    [draft.title, "Tên bài tập SQL", 150],
    [draft.prompt, "Đề bài SQL", 4000], [draft.guidance ?? "", "Hướng dẫn viết câu lệnh SQL", 1600],
    [draft.setup, "Dữ liệu mẫu SQL", 16000],
    [draft.answer, "Câu SQL đáp án", 8000], [draft.hints, "Gợi ý SQL", 1600],
  ] as const;
  const invalid = fields.find(([value, , max]) => value.length > max || value.includes("\u0000"));
  if (invalid) return { error: invalid[1] + " có ký tự không hợp lệ hoặc vượt quá " + invalid[2] + " ký tự." };
  const hints = splitSqlExerciseHints(draft.hints);
  if (hints.length > 3 || hints.some((hint) => hint.length > 500)) {
    return { error: "Nhập tối đa 3 gợi ý, mỗi gợi ý một dòng và tối đa 500 ký tự." };
  }
  if (!publish) return {};
  if (!draft.prompt || !draft.answer) {
    return { error: "Nhập đề bài và câu SQL đáp án trước khi xuất bản." };
  }
  const parsed = sqlComparisonData.safeParse(reference);
  if (!parsed.success || !parsed.data.length) {
    return { error: "Chạy thử đáp án trong trang quản trị để tạo bảng kết quả dùng chấm bài." };
  }
  const unchanged = previous && previous.setup === draft.setup && previous.answer === draft.answer
    && previous.reference.length === parsed.data.length && parsed.data.every((table, index) =>
      table.columns === previous.reference[index].columns &&
      JSON.stringify(table.rows) === JSON.stringify(previous.reference[index].rows));
  return { exercise: { ...draft, hints, reference: parsed.data, version: unchanged ? previous.version : randomUUID() } };
}

export function prepareSqlExercises(
  encoded: unknown, publish: boolean, published: PublishedSqlExercise[] = [], saved: SqlExerciseDraft[] = [],
) {
  const values: SqlExerciseDraft[] = [];
  const exercises: PendingExercise[] = [];
  if (encoded === undefined) return { values, exercises };
  let raw: unknown;
  if (typeof encoded === "string") {
    try { raw = JSON.parse(encoded); } catch {}
  }
  const parsed = z.array(draftInput).max(maxExercises).safeParse(raw);
  if (!parsed.success) return { values, exercises, error: "Danh sách bài tập SQL không hợp lệ. Tối đa " + maxExercises + " bài tập." };

  const known = new Set([...published, ...saved].map(({ id }) => id));
  const seen = new Set<number>();
  for (const { reference, ...draft } of parsed.data) {
    values.push(draft);
  }
  for (const [index, draft] of values.entries()) {
    if (draft.id !== null && (!known.has(draft.id) || seen.has(draft.id))) {
      return { values, exercises, error: "Danh sách bài tập đã thay đổi. Tải lại trang rồi thử lại." };
    }
    if (draft.id !== null) seen.add(draft.id);
    const result = prepareSqlExercise(draft, publish, parsed.data[index].reference,
      published.find(({ id }) => id === draft.id));
    if (result.error) return { values, exercises, error: "Bài tập " + (index + 1) + ". " + result.error };
    if (result.exercise) exercises.push(result.exercise);
  }
  return { values, exercises };
}

export async function assignSqlExerciseIds(client: Pick<PoolClient, "query">, exercises: PendingExercise[]) {
  if (!exercises.length) return null;
  const missing = exercises.filter(({ id }) => id === null).length;
  const { rows } = missing ? await client.query<{ id: number }>(
    "SELECT nextval('sql_exercise_ids')::int AS id FROM generate_series(1, $1::int)", [missing],
  ) : { rows: [] };
  let index = 0;
  return exercises.map((exercise) => ({ ...exercise, id: exercise.id ?? rows[index++].id }));
}

export async function reconcileSqlLessonCompletion(
  client: Pick<PoolClient, "query">, lessonId: number, exercises: PublishedSqlExercise[] | null,
) {
  if (!exercises?.length) return;
  const versions = JSON.stringify(exercises.map(({ id, version }) => ({ id, version })));
  await client.query(
    `DELETE FROM lesson_progress p WHERE p.lesson_id = $1 AND EXISTS (
       SELECT 1 FROM jsonb_to_recordset($2::jsonb) AS e(id int, version uuid)
        WHERE NOT EXISTS (
          SELECT 1 FROM lesson_sql_completions s WHERE s.lesson_id = $1 AND s.user_id = p.user_id
            AND s.example_index = e.id AND s.exercise_version = e.version
        )
     )`, [lessonId, versions],
  );
  await client.query(
    `INSERT INTO lesson_progress (user_id, lesson_id)
       SELECT s.user_id, $1 FROM lesson_sql_completions s
         JOIN jsonb_to_recordset($2::jsonb) AS e(id int, version uuid)
           ON s.example_index = e.id AND s.exercise_version = e.version
        WHERE s.lesson_id = $1 GROUP BY s.user_id HAVING count(*) = $3
       ON CONFLICT DO NOTHING`, [lessonId, versions, exercises.length],
  );
}
