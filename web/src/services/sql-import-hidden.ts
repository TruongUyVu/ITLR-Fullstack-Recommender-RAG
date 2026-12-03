import { randomUUID } from "node:crypto";
import { generateHiddenLabSql, SqlGraderUnavailable } from "./sql-grader";
import type { SqlExerciseDraft } from "./sql-exercise";

const reasons = {
  "invalid-setup": "SQL dữ liệu mẫu chưa chạy được.",
  "temporary-setup": "Bộ tự sinh cần bảng thường. Có thể dùng CREATE TABLE hoặc thêm bộ ẩn thủ công.",
  "large-setup": "Dữ liệu mẫu vượt giới hạn tạo bộ tự sinh.",
  "invalid-reference": "Câu SQL đáp án chưa trả được bảng kết quả trên dữ liệu mẫu.",
  "no-distinct-case": "Chưa tìm được bộ tự sinh có kết quả khác dữ liệu mẫu.",
};
const maxSnapshotCharacters = Math.ceil(12 * 1024 * 1024 / 3) * 4;
const maxImportSnapshotBytes = 48 * 1024 * 1024;

export async function createImportedHiddenSnapshot(
  setup: string, answer: string, signal: AbortSignal, previous?: Buffer,
): Promise<{ snapshot: Buffer } | { error: string; status: number }> {
  try {
    const result = await generateHiddenLabSql(setup, answer, signal, previous);
    if (result.state !== "generated") {
      return { error: previous && result.state === "no-distinct-case"
        ? "Chưa tìm được bộ có dữ liệu khác bộ đang xem và kết quả khác bộ mẫu."
        : reasons[result.state], status: 422 };
    }
    if (result.snapshot.length <= maxSnapshotCharacters) {
      const snapshot = Buffer.from(result.snapshot, "base64");
      if (snapshot.length) return { snapshot };
    }
    return { error: "Bộ dữ liệu tự sinh vượt giới hạn kích thước hoặc chưa đọc được.", status: 422 };
  } catch (error) {
    if (!(error instanceof SqlGraderUnavailable)) throw error;
    return { error: error.message, status: error.status };
  }
}

export async function generateImportedHiddenCases(
  lessons: { title: string; sqlExercises?: SqlExerciseDraft[] }[],
  review: { path: string; reason: string }[],
  cancelled: AbortSignal,
) {
  const snapshots = new Map<string, Buffer>();
  const signal = AbortSignal.any([cancelled, AbortSignal.timeout(65_000)]);
  let bytes = 0;
  let missing = 0;
  for (const lesson of lessons) {
    for (const [index, draft] of (lesson.sqlExercises ?? []).entries()) {
      if (draft.hiddenSetups?.some(Boolean) || draft.frozenCaseIds?.length || draft.randomCaseCount) continue;
      let reason = "Đã hết thời gian tự sinh trong lượt nhập. Có thể bổ sung bộ ẩn trong màn hình sửa bài.";
      if (!signal.aborted && bytes < maxImportSnapshotBytes) {
        const result = await createImportedHiddenSnapshot(draft.setup, draft.answer, signal);
        if ("snapshot" in result) {
          if (bytes + result.snapshot.length <= maxImportSnapshotBytes) {
            const id = randomUUID();
            snapshots.set(id, result.snapshot);
            draft.frozenCaseIds = [id];
            bytes += result.snapshot.length;
            continue;
          }
          reason = "Các bộ đã tạo trong lượt nhập đạt giới hạn kích thước.";
        } else if (!signal.aborted) {
          reason = result.error;
        }
      } else if (!signal.aborted) reason = "Các bộ đã tạo trong lượt nhập đạt giới hạn kích thước.";
      if (cancelled.aborted) break;
      review.push({ path: lesson.title, reason: (draft.title || "Bài SQL " + (index + 1)) + " · " + reason });
      missing += 1;
    }
    if (cancelled.aborted) break;
  }
  return { snapshots, missing };
}
