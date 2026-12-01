import { Router } from "express";
import { z } from "zod";
import { pool, query } from "../db/pool";
import { requireAuth } from "../middleware/auth";
import { findLessonSqlLab } from "../services/sql-lab";
import { sqlExerciseReference } from "../services/sql-lab-reference";
import { executeFrozenLabSql, executeLabSql, executeRandomLabSql, SqlGraderUnavailable } from "../services/sql-grader";
import { getFrozenSqlSnapshot } from "../services/sql-frozen-datasets";
import { getSqlLessonActivity, setLessonCompletion, withCourseProgress } from "../services/lesson-progress";
import { compareSqlExercise, randomSqlCaseCount } from "../services/sql-exercise";

export const sqlLabRouter = Router();
const lessonId = z.coerce.number().int().positive().max(2147483647);
const exampleIndex = z.coerce.number().int().nonnegative().max(2147483647);
const attemptId = z.string().uuid();
const text = (maximum: number) => z.string().max(maximum).refine((value) => !value.includes("\u0000"));
const attemptInput = z.object({
  exampleIndex,
  sql: text(8000).refine((value) => value.trim().length > 0),
  action: z.enum(["run", "check"]),
  outcome: z.enum(["ran", "correct", "different", "sql-error", "limit", "unavailable"]),
  feedback: text(2800),
  hints: z.array(text(500)).max(3),
});

interface AttemptRow {
  id: string;
  exampleIndex: number;
  sql: string;
  action: string;
  outcome: string;
  feedback: string;
  hints: string[];
  createdAt: Date;
}

sqlLabRouter.get("/lessons/:id/sql-attempts", requireAuth, async (req, res) => {
  const id = lessonId.safeParse(req.params.id);
  const cursor = attemptId.optional().safeParse(req.query.before);
  if (!id.success || !cursor.success) return res.status(400).json({ error: "Yêu cầu lịch sử không hợp lệ." });
  const lab = await findLessonSqlLab(pool, id.data);
  if (!lab) return res.status(404).json({ error: "Không tìm thấy bài thực hành SQL này." });

  const rows = await query<AttemptRow>(
    `SELECT a.attempt_id AS id, a.example_index AS "exampleIndex", a.sql_text AS sql,
            a.action, a.outcome, a.feedback, a.hints, a.created_at AS "createdAt"
       FROM lesson_sql_attempts a
      WHERE a.user_id = $1 AND a.lesson_id = $2 AND ($3::uuid IS NULL OR
        (a.created_at, a.attempt_id) < (
          SELECT created_at, attempt_id FROM lesson_sql_attempts
           WHERE user_id = $1 AND lesson_id = $2 AND attempt_id = $3
        ))
      ORDER BY a.created_at DESC, a.attempt_id DESC LIMIT 11`,
    [req.user!.id, id.data, cursor.data ?? null],
  );
  res.set("Cache-Control", "private, no-store").json({
    attempts: rows.slice(0, 10),
    next: rows.length > 10 ? rows[9].id : null,
  });
});

sqlLabRouter.put("/lessons/:id/sql-attempts/:attempt", requireAuth, async (req, res) => {
  const id = lessonId.safeParse(req.params.id);
  const attempt = attemptId.safeParse(req.params.attempt);
  const input = attemptInput.safeParse(req.body);
  if (!id.success || !attempt.success || !input.success) {
    return res.status(400).json({ error: "Lần chạy SQL không hợp lệ." });
  }

  const { exampleIndex: choice, sql, action, outcome, feedback, hints } = input.data;
  const lesson = await findLessonSqlLab(pool, id.data);
  if (!lesson?.exampleIds.includes(choice)) return res.status(404).json({ error: "Không tìm thấy bài thực hành SQL này." });

  const userId = req.user!.id;
  const [{ createdAt }] = await query<{ createdAt: Date }>(
    `INSERT INTO lesson_sql_attempts (user_id, lesson_id, attempt_id, example_index, sql_text, action, outcome, feedback, hints)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     ON CONFLICT (user_id, lesson_id, attempt_id) DO UPDATE SET hints =
       CASE WHEN cardinality(EXCLUDED.hints) > cardinality(lesson_sql_attempts.hints)
         THEN EXCLUDED.hints ELSE lesson_sql_attempts.hints END
     RETURNING created_at AS "createdAt"`,
    [userId, id.data, attempt.data, choice, sql, action, outcome, feedback, hints],
  );
  const [activity] = await getSqlLessonActivity(userId, [id.data]);
  res.json({ createdAt, activity });
});

const activeGraders = new Set<number>();
const attemptSql = z.object({
  exerciseId: exampleIndex,
  version: z.string().uuid(),
  sql: z.string().trim().min(1).max(8000).refine((value) => !value.includes("\u0000")),
});

sqlLabRouter.post("/lessons/:id/sql-check", requireAuth, async (req, res) => {
  const id = lessonId.safeParse(req.params.id);
  const input = attemptSql.safeParse(req.body);
  if (!id.success || !input.success) return res.status(400).json({ error: "Nhập câu SQL hợp lệ trước khi chạy." });

  const target = await findLessonSqlLab(pool, id.data);
  if (!target) return res.status(404).json({ error: "Không tìm thấy bài thực hành SQL này." });
  const { exerciseId, version, sql } = input.data;
  const exercise = target.exercises.find((value) => value.id === exerciseId && value.version === version);
  const changed = "Bài tập đã được cập nhật. Tải lại trang để dùng dữ liệu mới.";
  if (!exercise) return res.status(409).json({ error: changed });
  const randomCount = randomSqlCaseCount(exercise);
  const frozen = exercise.frozenCases ?? [];
  const randomSetup = randomCount > 0 ? (exercise.randomSetup ?? "") : null;
  if (randomSetup === "" || (!exercise.hiddenCases.length && !frozen.length && !randomSetup)) {
    return res.status(503).json({ error: "Bài tập đang chờ quản trị viên bổ sung bộ dữ liệu kiểm tra ẩn." });
  }

  const userId = req.user!.id;
  if (activeGraders.has(userId)) return res.status(429).json({ error: "Một câu SQL của bạn đang chạy. Hãy đợi kết quả." });
  activeGraders.add(userId);
  res.set("Cache-Control", "private, no-store");
  try {
    const sample = await executeLabSql(exercise.setup, sql);
    const datasets = [{ setup: exercise.setup, reference: exercise.reference }, ...exercise.hiddenCases];
    let passedDatasets = 0;
    for (const [index, dataset] of datasets.entries()) {
      const result = index === 0 ? sample : await executeLabSql(dataset.setup, sql);
      if (result.actual.error || !result.comparisonData?.length) continue;
      const expected = dataset.reference ?? await sqlExerciseReference(exercise, index, dataset.setup);
      if ((await compareSqlExercise(expected, result.comparisonData)).state === "correct") passedDatasets += 1;
    }
    for (const item of frozen) {
      const snapshot = await getFrozenSqlSnapshot(item.id);
      if (!snapshot) return res.status(503).json({ error: "Chưa đối chiếu được bài tập SQL. Hãy thử lại hoặc báo quản trị viên." });
      const result = await executeFrozenLabSql(snapshot, sql);
      if (!result.actual.error && result.comparisonData?.length &&
          (await compareSqlExercise(item.reference, result.comparisonData)).state === "correct") passedDatasets += 1;
    }
    if (randomSetup) {
      for (let index = 0; index < randomCount; index++) {
        const result = await executeRandomLabSql(randomSetup, exercise.answer, sql);
        if (result.state === "correct") passedDatasets += 1;
        else if (result.state !== "different") {
          return res.status(503).json({ error: "Chưa đối chiếu được bài tập SQL. Hãy thử lại hoặc báo quản trị viên." });
        }
      }
    }
    const counts = { passed: passedDatasets, total: datasets.length + frozen.length + randomCount };
    if (passedDatasets < counts.total) {
      return res.json({ comparison: { state: "failed", datasets: counts } });
    }

    const { courseId } = target;
    const lesson = id.data;
    const outcome = await withCourseProgress(userId, courseId, async (client) => {
      const current = await findLessonSqlLab(client, lesson);
      const currentExercise = current?.exercises.find((e) => e.id === exerciseId && e.version === version);
      if (current?.courseId !== courseId || !currentExercise ||
          randomSqlCaseCount(currentExercise) !== randomCount ||
          (randomCount > 0 && currentExercise.randomSetup !== randomSetup) ||
          JSON.stringify((currentExercise.frozenCases ?? []).map(({ id }) => id)) !== JSON.stringify(frozen.map(({ id }) => id)) ||
          currentExercise.hiddenCases.length !== exercise.hiddenCases.length ||
          currentExercise.hiddenCases.some((item, index) => item.setup !== exercise.hiddenCases[index].setup)) return null;
      await client.query(
        "INSERT INTO lesson_sql_completions (user_id, lesson_id, example_index, exercise_version) " +
        "VALUES ($1,$2,$3,$4) ON CONFLICT (user_id, lesson_id, example_index) " +
        "DO UPDATE SET exercise_version = EXCLUDED.exercise_version", [userId, lesson, exerciseId, version],
      );
      const { rows: saved } = await client.query<{ id: number; version: string }>(
        "SELECT example_index AS id, exercise_version::text AS version FROM lesson_sql_completions " +
        "WHERE lesson_id = $1 AND user_id = $2", [lesson, userId],
      );
      const versions = new Map(saved.map(({ id, version }) => [id, version]));
      const passed = current.exercises.filter((e) => versions.get(e.id) === e.version).map((e) => e.id);
      const previous = await client.query("SELECT 1 FROM lesson_progress WHERE lesson_id = $1 AND user_id = $2", [lesson, userId]);
      const progress = await setLessonCompletion(client, userId, courseId, lesson,
        !!previous.rowCount || passed.length === current.exercises.length);
      return { state: "correct", datasets: counts, passed, progress };
    });
    return outcome ? res.json({ actual: sample.actual, comparison: outcome }) : res.status(409).json({ error: changed });
  } catch (error) {
    if (error instanceof SqlGraderUnavailable) return res.status(error.status).json({ error: error.message });
    throw error;
  } finally {
    activeGraders.delete(userId);
  }
});
