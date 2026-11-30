import { executeLabSql } from "./sql-grader";
import type { PublishedSqlExercise, SqlComparisonData } from "./sql-exercise";

const references = new Map<string, Promise<SqlComparisonData>>();

export function sqlExerciseReference(
  exercise: Pick<PublishedSqlExercise, "answer" | "version">, dataset: "sample" | "hidden", setup: string,
): Promise<SqlComparisonData> {
  const key = exercise.version + ":" + dataset;
  const cached = references.get(key);
  if (cached) return cached;

  const reference = executeLabSql(setup, exercise.answer).then(({ actual, comparisonData }) => {
    if (actual.error || !comparisonData?.length) throw new Error("Không tạo được dữ liệu đối chiếu SQL.");
    return comparisonData;
  }).catch((error) => {
    references.delete(key);
    throw error;
  });
  references.set(key, reference);
  return reference;
}
