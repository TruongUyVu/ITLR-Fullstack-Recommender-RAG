import { executeLabSql } from "./sql-grader";
import type { SqlComparisonData } from "./sql-exercise";
import type { SeededSqlExercise } from "./sql-lab";

const references = new Map<string, Promise<SqlComparisonData>>();

export function sqlExerciseReference(exercise: Pick<SeededSqlExercise, "setup" | "answer" | "version">): Promise<SqlComparisonData> {
  const cached = references.get(exercise.version);
  if (cached) return cached;

  const reference = executeLabSql(exercise.setup, exercise.answer).then(({ actual, comparisonData }) => {
    if (actual.error || !comparisonData?.length) throw new Error("Không tạo được dữ liệu đối chiếu SQL.");
    return comparisonData;
  }).catch((error) => {
    references.delete(exercise.version);
    throw error;
  });
  references.set(exercise.version, reference);
  return reference;
}
