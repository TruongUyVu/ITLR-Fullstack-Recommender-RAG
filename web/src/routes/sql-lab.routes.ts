import { Router } from "express";
import { z } from "zod";
import { pool, query } from "../db/pool";
import { requireAuth } from "../middleware/auth";
import { findPostgreSQLLab } from "../services/sql-lab";
import { sqlExerciseReference } from "../services/sql-lab-reference";
import { getSqlLessonActivity } from "../services/lesson-progress";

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
  const lab = await findPostgreSQLLab(pool, id.data);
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
  const lesson = await findPostgreSQLLab(pool, id.data);
  if (!lesson?.lab.examples[choice]) return res.status(404).json({ error: "Không tìm thấy bài thực hành SQL này." });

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

sqlLabRouter.get("/lessons/:id/sql-reference", requireAuth, async (req, res) => {
  const id = lessonId.safeParse(req.params.id);
  const choice = exampleIndex.safeParse(req.query.example);
  if (!id.success || !choice.success) return res.status(400).json({ error: "Câu thực hành không hợp lệ." });

  const lesson = await findPostgreSQLLab(pool, id.data);
  const reference = lesson?.lab.examples[choice.data] && !lesson.lab.starters[choice.data]
    ? sqlExerciseReference(lesson.fixtureKey, choice.data) : null;
  if (!reference) return res.status(404).json({ error: "Không tìm thấy bài tập SQL này." });

  res.set("Cache-Control", "private, no-store").type("json").send(await reference);
});
