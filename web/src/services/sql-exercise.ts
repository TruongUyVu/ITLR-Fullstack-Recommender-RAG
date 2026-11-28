import { randomUUID } from "node:crypto";
import { z } from "zod";

const referenceLimit = 160000;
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
  compareCanonicalResults(expected: SqlComparisonData, actual: SqlComparisonData): unknown;
}> = require("../public/sql-lab-compare-loader.cjs");

export async function compareSqlExercise(expected: SqlComparisonData, actual: SqlComparisonData) {
  return (await loadComparison()).compareCanonicalResults(expected, actual);
}

export interface SqlExerciseDraft {
  prompt: string;
  setup: string;
  answer: string;
  hints: string;
}

export interface PublicSqlExercise {
  prompt: string;
  setup: string;
  hints: string[];
  version: string;
}

export interface PublishedSqlExercise extends PublicSqlExercise {
  answer: string;
  reference: SqlComparisonData;
}

export function editableSqlExercise(exercise: PublishedSqlExercise | null): SqlExerciseDraft | null {
  if (!exercise) return null;
  const { prompt, setup, answer, hints } = exercise;
  return { prompt, setup, answer, hints: hints.join("\n") };
}

export const splitSqlExerciseHints = (text: string) => text.split(/\r?\n/).map((hint) => hint.trim()).filter(Boolean);

export function prepareSqlExercise(
  draft: SqlExerciseDraft | null,
  publish: boolean,
  encodedReference: unknown,
): { exercise: PublishedSqlExercise | null; error?: string } {
  if (!draft) return { exercise: null };
  const fields = [
    [draft.prompt, "Đề bài SQL", 4000], [draft.setup, "Dữ liệu mẫu SQL", 16000],
    [draft.answer, "Câu SQL đáp án", 8000], [draft.hints, "Gợi ý SQL", 1600],
  ] as const;
  const invalid = fields.find(([value, , max]) => value.length > max || value.includes("\u0000"));
  if (invalid) return { exercise: null, error: invalid[1] + " phải hợp lệ và có tối đa " + invalid[2] + " ký tự." };
  const hints = splitSqlExerciseHints(draft.hints);
  if (hints.length > 3 || hints.some((hint) => hint.length > 500)) {
    return { exercise: null, error: "Nhập tối đa 3 gợi ý, mỗi gợi ý một dòng và tối đa 500 ký tự." };
  }
  if (!publish) return { exercise: null };
  if (!draft.prompt || !draft.answer) {
    return { exercise: null, error: "Nhập đề bài và câu SQL đáp án trước khi xuất bản." };
  }

  let reference: unknown;
  if (typeof encodedReference === "string" && encodedReference.length <= referenceLimit) {
    try { reference = JSON.parse(encodedReference); } catch {}
  }
  const parsed = sqlComparisonData.safeParse(reference);
  if (!parsed.success || !parsed.data.length) {
    return { exercise: null, error: "Chạy thử đáp án trong trang quản trị để tạo bảng kết quả dùng chấm bài." };
  }
  return { exercise: { ...draft, hints, reference: parsed.data, version: randomUUID() } };
}
