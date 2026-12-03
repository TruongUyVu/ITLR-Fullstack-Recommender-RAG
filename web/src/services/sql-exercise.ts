import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { PoolClient } from "pg";
import { executeLabSql, executeRandomLabSql, SqlGraderUnavailable, type SqlDisplayResult } from "./sql-grader";
import { frozenSqlDatasetsExist, getImportedHiddenReviews, importedHiddenReviewKey, prepareFrozenSqlCases,
  type FrozenSqlCase, type ImportedHiddenReview } from "./sql-frozen-datasets";

const referenceLimit = 160000;
export const maxSqlExercises = 12;
export const maxHiddenSqlCases = 5;
export const frozenSqlCaseIdsInput = z.array(z.string().uuid().transform((value) => value.toLowerCase()))
  .max(maxHiddenSqlCases).refine((ids) => new Set(ids).size === ids.length);
export const maxRandomSqlCases = 5;
export const randomSqlCaseCountInput = z.number().int().min(0).max(maxRandomSqlCases);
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
  hiddenSetup?: string;
  hiddenSetups?: string[];
  frozenCaseIds?: string[];
  randomEnabled?: boolean;
  randomCaseCount?: number;
  randomSetup?: string;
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
  hiddenSetup?: string;
  hiddenReference?: SqlComparisonData;
  hiddenCases?: SqlHiddenCase[];
  frozenCases?: FrozenSqlCase[];
  randomEnabled?: boolean;
  randomCaseCount?: number;
  randomSetup?: string;
}

export interface SqlHiddenCase {
  setup: string;
  reference: SqlComparisonData;
}

export function randomSqlCaseCount(exercise: { randomCaseCount?: number; randomEnabled?: boolean }): number {
  return exercise.randomCaseCount ?? Number(Boolean(exercise.randomEnabled));
}

export function publishedSqlHiddenCases(exercise: PublishedSqlExercise): SqlHiddenCase[] {
  if (exercise.hiddenCases) return exercise.hiddenCases;
  return exercise.hiddenSetup && exercise.hiddenReference?.length
    ? [{ setup: exercise.hiddenSetup, reference: exercise.hiddenReference }]
    : [];
}

export function editableSqlExercises(exercises: PublishedSqlExercise[] | null): SqlExerciseDraft[] {
  return (exercises ?? []).map((exercise) => {
    const { id, title, prompt, guidance = "", setup, answer, hints, hiddenSetup, hiddenCases, randomSetup } = exercise;
    const hiddenSetups = hiddenCases?.map((item) => item.setup) ?? (hiddenSetup ? [hiddenSetup] : []);
    return { id, title, prompt, guidance, setup, hiddenSetups, frozenCaseIds: exercise.frozenCases?.map((item) => item.id),
      randomCaseCount: randomSqlCaseCount(exercise),
      randomSetup, answer, hints: hints.join("\n") };
  });
}

export const splitSqlExerciseHints = (text: string) => text.split(/\r?\n/).map((hint) => hint.trim()).filter(Boolean);

type PendingExercise = Omit<PublishedSqlExercise, "id"> & { id: number | null };
type ReferenceCheck = { actual?: SqlDisplayResult; error: string } |
  { actual?: SqlDisplayResult; reference: SqlComparisonData; hiddenCases: SqlHiddenCase[]; frozenCases: FrozenSqlCase[];
    hiddenCount: number };
const sqlText = (limit: number) => z.string().trim().max(limit).refine((value) => !value.includes("\u0000"));
export const randomSqlPreviewCount = randomSqlCaseCountInput.min(1);
export const sqlRandomPreviewInput = z.object({
  randomCaseCount: randomSqlPreviewCount,
  randomSetup: sqlText(16000).refine(Boolean),
  answer: sqlText(8000).refine(Boolean),
});
function normalizeHiddenSetups<T extends {
  hiddenSetup?: string; hiddenSetups?: string[]; randomEnabled?: boolean; randomCaseCount?: number;
}>(
  { hiddenSetup, hiddenSetups, randomEnabled, randomCaseCount: count, ...fields }: T,
) {
  return { ...fields, hiddenSetups: hiddenSetups ?? (hiddenSetup ? [hiddenSetup] : []),
    randomCaseCount: randomSqlCaseCount({ randomCaseCount: count, randomEnabled }) };
}

export const sqlReferenceInput = z.object({
  setup: sqlText(16000),
  hiddenSetup: sqlText(16000).optional(),
  hiddenSetups: z.array(sqlText(16000)).max(maxHiddenSqlCases).optional(),
  frozenCaseIds: frozenSqlCaseIdsInput.default([]),
  randomEnabled: z.boolean().optional(),
  randomCaseCount: randomSqlCaseCountInput.optional(),
  randomSetup: sqlText(16000).default(""),
  answer: sqlText(8000),
}).transform(normalizeHiddenSetups);

export async function checkSqlExerciseReference(
  { setup, hiddenSetups, frozenCaseIds, randomCaseCount: count, randomSetup, answer }: z.infer<typeof sqlReferenceInput>,
  previous?: PublishedSqlExercise,
  allowPendingFrozen = false,
): Promise<ReferenceCheck> {
  if (!answer) return { error: "Nhập câu SQL đáp án trước khi chạy thử." };
  if (hiddenSetups.length + frozenCaseIds.length > maxHiddenSqlCases) {
    return { error: "Mỗi bài SQL hỗ trợ tối đa " + maxHiddenSqlCases + " bộ ẩn cố định." };
  }
  if ((!hiddenSetups.length && !frozenCaseIds.length && count === 0) || hiddenSetups.some((value) => !value)) {
    return { error: "Nhập đầy đủ SQL cho ít nhất một bộ dữ liệu kiểm tra ẩn." };
  }
  if (count > 0 && !randomSetup) return { error: "Nhập SQL tạo dữ liệu ngẫu nhiên hoặc chọn số bộ là 0." };
  if (new Set([setup, ...hiddenSetups]).size !== hiddenSetups.length + 1) {
    return { error: "SQL tạo dữ liệu của các bộ mẫu và ẩn phải khác nhau." };
  }

  let reference = previous?.reference;
  let actual: SqlDisplayResult | undefined;
  if (!reference?.length) {
    const sample = await executeLabSql(setup, answer);
    actual = sample.actual;
    if (actual.error) return { actual, error: "Đáp án có lỗi trên dữ liệu mẫu." };
    if (!sample.comparisonData?.length) {
      return { actual, error: "Đáp án trên dữ liệu mẫu cần trả bảng kết quả trong giới hạn chấm." };
    }
    reference = sample.comparisonData;
  }

  const saved = new Map((previous ? publishedSqlHiddenCases(previous) : []).map((item) => [item.setup, item.reference]));
  const hiddenCases: SqlHiddenCase[] = [];
  let differsFromSample = false;
  for (const [index, caseSetup] of hiddenSetups.entries()) {
    let expected = saved.get(caseSetup);
    if (!expected?.length) {
      const hidden = await executeLabSql(caseSetup, answer);
      const label = "Bộ dữ liệu ẩn " + (index + 1) + ". ";
      if (hidden.actual.error) return { actual, error: label + "Đáp án có lỗi. Kiểm tra lại dữ liệu và truy vấn." };
      if (!hidden.comparisonData?.length) {
        return { actual, error: label + "Đáp án cần trả bảng kết quả trong giới hạn chấm." };
      }
      expected = hidden.comparisonData;
    }
    hiddenCases.push({ setup: caseSetup, reference: expected });
    if (!differsFromSample && (await compareSqlExercise(reference, expected)).state === "different") differsFromSample = true;
  }
  const frozen = await prepareFrozenSqlCases(frozenCaseIds, answer, previous?.frozenCases, allowPendingFrozen);
  if (!frozen.cases) return { actual, error: frozen.error };
  for (const item of frozen.cases) {
    if (!differsFromSample && (await compareSqlExercise(reference, item.reference)).state === "different") differsFromSample = true;
  }
  if (count > 0) {
    if (previous && randomSqlCaseCount(previous) >= count && previous.randomSetup === randomSetup &&
        (differsFromSample || (!publishedSqlHiddenCases(previous).length && !previous.frozenCases?.length))) {
      differsFromSample = true;
    } else {
      const draws = Math.max(count, 2);
      for (let index = 0; index < draws; index++) {
        if (index >= count && differsFromSample) break;
        const random = await executeRandomLabSql(randomSetup, answer);
        if (random.state !== "valid") {
          const errors: Partial<Record<typeof random.state, string>> = {
            "temporary-setup": "Bộ ngẫu nhiên cần dùng CREATE TABLE để giữ dữ liệu cho cả hai truy vấn. Hãy bỏ TEMP hoặc TEMPORARY.",
            "invalid-setup": "SQL tạo dữ liệu ngẫu nhiên có lỗi. Kiểm tra câu tạo bảng, nạp dữ liệu và giao dịch.",
            "large-setup": "Bộ dữ liệu ngẫu nhiên quá lớn. Hãy giảm số bản ghi được tạo.",
            "invalid-reference": "Câu SQL đáp án cần trả kết quả ổn định trên cùng bộ dữ liệu ngẫu nhiên.",
          };
          return { actual, error: errors[random.state] ?? "Chưa chạy thử được bộ dữ liệu ngẫu nhiên." };
        }
        if (!differsFromSample) differsFromSample = (await compareSqlExercise(reference, random.comparisonData)).state === "different";
      }
    }
  }
  if (!differsFromSample) {
    return { actual, error: "Ít nhất một bộ dữ liệu ẩn phải cho kết quả khác dữ liệu mẫu để phát hiện đáp án ghi sẵn." };
  }
  return { actual, reference, hiddenCases, frozenCases: frozen.cases, hiddenCount: hiddenCases.length + frozen.cases.length + count };
}

const draftInput = z.object({
  id: z.number().int().min(0).max(2147483647).nullable(),
  title: z.string(), prompt: z.string(), guidance: z.string().default(""),
  setup: z.string(), hiddenSetup: z.string().optional(),
  randomEnabled: z.boolean().optional(), randomCaseCount: randomSqlCaseCountInput.optional(), randomSetup: z.string().default(""),
  hiddenSetups: z.array(z.string()).max(maxHiddenSqlCases).optional(), answer: z.string(), hints: z.string(),
  frozenCaseIds: frozenSqlCaseIdsInput.default([]),
}).transform(normalizeHiddenSetups);

async function prepareSqlExercise(
  draft: z.infer<typeof draftInput>, publish: boolean, previous: PublishedSqlExercise | undefined,
  reviews: Map<string, ImportedHiddenReview>, lessonId?: number,
): Promise<{ exercise?: PendingExercise; error?: string }> {
  const { hiddenSetups, frozenCaseIds, hints: hintText, ...fieldsToSave } = draft;
  const fields = [
    [draft.title, "Tên bài tập SQL", 150],
    [draft.prompt, "Đề bài SQL", 4000], [draft.guidance ?? "", "Hướng dẫn viết câu lệnh SQL", 1600],
    [draft.setup, "Dữ liệu mẫu SQL", 16000],
    [draft.answer, "Câu SQL đáp án", 8000], [hintText, "Gợi ý SQL", 1600],
    [draft.randomSetup, "SQL tạo dữ liệu ngẫu nhiên", 16000],
    ...hiddenSetups.map((value, index) => [value, "Bộ dữ liệu ẩn " + (index + 1), 16000] as const),
  ] as const;
  const invalid = fields.find(([value, , max]) => value.length > max || value.includes("\u0000"));
  if (invalid) return { error: invalid[1] + " có ký tự không hợp lệ hoặc vượt quá " + invalid[2] + " ký tự." };
  const hints = splitSqlExerciseHints(hintText);
  if (hints.length > 3 || hints.some((hint) => hint.length > 500)) {
    return { error: "Nhập tối đa 3 gợi ý, mỗi gợi ý một dòng và tối đa 500 ký tự." };
  }
  if (hiddenSetups.length + frozenCaseIds.length > maxHiddenSqlCases) {
    return { error: "Mỗi bài SQL hỗ trợ tối đa " + maxHiddenSqlCases + " bộ ẩn cố định." };
  }
  if (!await frozenSqlDatasetsExist(frozenCaseIds)) return { error: "Bộ dữ liệu cố định đã lưu không còn khả dụng." };
  if (!publish) return {};
  if (!draft.prompt.trim() || !draft.answer.trim()) {
    return { error: "Nhập đề bài và câu SQL đáp án trước khi xuất bản." };
  }
  const setup = draft.setup.trim();
  const answer = draft.answer.trim();
  if (frozenCaseIds.some(id => {
    const review = reviews.get(id);
    return review && (!review.key || (lessonId === review.lessonId && review.key !== importedHiddenReviewKey(setup, answer)));
  })) return { error: "Hãy lưu nháp, xem trước và duyệt bộ dữ liệu ẩn tự sinh với câu SQL hiện tại trước khi xuất bản." };
  const sameSample = previous && previous.setup === setup && previous.answer === answer ? previous : undefined;
  try {
    const randomSetup = draft.randomSetup.trim();
    const checked = await checkSqlExerciseReference({
      setup, hiddenSetups: hiddenSetups.map((value) => value.trim()), frozenCaseIds,
      randomCaseCount: draft.randomCaseCount, randomSetup, answer,
    }, sameSample);
    if ("error" in checked) return { error: checked.error };
    const { reference, hiddenCases, frozenCases } = checked;
    // Hidden cases affect new submissions. Keep credit already awarded for the same exercise.
    const version = sameSample?.version ?? randomUUID();
    return { exercise: { ...fieldsToSave, setup, answer, randomSetup, hints, reference, hiddenCases, frozenCases, version } };
  } catch (error) {
    if (error instanceof SqlGraderUnavailable) return { error: error.message };
    throw error;
  }
}

export async function prepareSqlExercises(
  encoded: unknown, publish: boolean, published: PublishedSqlExercise[] = [], saved: SqlExerciseDraft[] = [],
  lessonId?: number,
) {
  const values: z.infer<typeof draftInput>[] = [];
  const exercises: PendingExercise[] = [];
  if (encoded === undefined) return { values, exercises };
  let raw: unknown;
  if (typeof encoded === "string") {
    try { raw = JSON.parse(encoded); } catch {}
  }
  const parsed = z.array(draftInput).max(maxSqlExercises).safeParse(raw);
  if (!parsed.success) return { values, exercises, error: "Danh sách bài tập SQL không hợp lệ. Tối đa " +
    maxSqlExercises + " bài tập mỗi bài học, " + maxHiddenSqlCases + " bộ ẩn cố định và " +
    maxRandomSqlCases + " bộ ẩn ngẫu nhiên mỗi bài tập." };

  const known = new Set([...published, ...saved].map(({ id }) => id));
  const seen = new Set<number>();
  values.push(...parsed.data);
  const reviews = publish
    ? await getImportedHiddenReviews([...new Set(values.flatMap(draft => draft.frozenCaseIds))])
    : new Map<string, ImportedHiddenReview>();
  for (const [index, draft] of values.entries()) {
    if (draft.id !== null && (!known.has(draft.id) || seen.has(draft.id))) {
      return { values, exercises, error: "Danh sách bài tập đã thay đổi. Tải lại trang rồi thử lại." };
    }
    if (draft.id !== null) seen.add(draft.id);
    const result = await prepareSqlExercise(draft, publish, published.find(({ id }) => id === draft.id), reviews, lessonId);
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
