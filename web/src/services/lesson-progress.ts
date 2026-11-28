import { PoolClient } from "pg";
import { pool, query } from "../db/pool";

type Connection = Pick<PoolClient, "query">;

export function getSqlLessonActivity(userId: number, lessonIds: number[]) {
  return query<{ lessonId: number; attempts: number; hints: number }>(
    `SELECT lesson_id AS "lessonId", count(*)::int AS attempts,
            sum(cardinality(hints))::int AS hints
       FROM lesson_sql_attempts
      WHERE user_id = $1 AND lesson_id = ANY($2::int[])
      GROUP BY lesson_id`,
    [userId, lessonIds],
  );
}

export async function withCourseProgress<T>(
  userId: number,
  courseId: number,
  operation: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock($1, $2)", [userId, courseId]);
    const result = await operation(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

export function summarizeLessonProgress(total: number, done: number) {
  const completed = total > 0 && done === total;
  const progress = completed ? 100 : total ? Math.min(99, Math.round((done / total) * 100)) : 0;
  const status = completed ? "completed" : done > 0 ? "in_progress" : "saved";
  return { status, progress };
}

export async function recomputeProgress(client: Connection, userId: number, courseId: number) {
  const { rows: [{ total, done }] } = await client.query<{ total: number; done: number }>(
    `SELECT count(*)::int AS total, count(lp.lesson_id)::int AS done
       FROM lessons l
       LEFT JOIN lesson_progress lp ON lp.lesson_id = l.id AND lp.user_id = $1
      WHERE l.course_id = $2 AND l.approved AND l.publication_state = 'published'`,
    [userId, courseId],
  );
  const { status, progress } = summarizeLessonProgress(total, done);
  const { rows: [{ version }] } = await client.query<{ version: string }>(
    `INSERT INTO enrollments (user_id, course_id, status, progress, updated_at)
       VALUES ($1, $2, $3, $4, clock_timestamp())
     ON CONFLICT (user_id, course_id) DO UPDATE
       SET status = EXCLUDED.status, progress = EXCLUDED.progress, updated_at = EXCLUDED.updated_at
     RETURNING extract(epoch from updated_at)::text AS version`,
    [userId, courseId, status, progress],
  );
  return { progress, status, progressVersion: Number(version) };
}

export async function setLessonCompletion(
  client: Connection,
  userId: number,
  courseId: number,
  lessonId: number,
  done: boolean,
) {
  if (done) {
    await client.query(
      "INSERT INTO lesson_progress (user_id, lesson_id) VALUES ($1, $2) ON CONFLICT DO NOTHING",
      [userId, lessonId],
    );
  } else {
    await client.query(
      "DELETE FROM lesson_progress WHERE user_id = $1 AND lesson_id = $2",
      [userId, lessonId],
    );
  }
  return { done, ...(await recomputeProgress(client, userId, courseId)) };
}
