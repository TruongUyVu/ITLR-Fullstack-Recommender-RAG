import { Router } from "express";
import { query } from "../db/pool";
import { requireAuth, requireAdmin } from "../middleware/auth";
import { recommender, RecItem } from "../services/recommender";
import { renderMd } from "../services/markdown";
import { fetchPosts } from "../services/posts";
import { csvDownloadHeaders, sendCsv } from "../services/csv-download";
import { LessonRow } from "../db/types";
import { getSeededSqlLab, getSeededSqlExercise, splitSqlLessonAnswer, type SqlDraft } from "../services/sql-lab";
import type { PublicSqlExercise } from "../services/sql-exercise";
import { getSqlLessonActivity, summarizeLessonProgress } from "../services/lesson-progress";
import { auditCsvExport } from "../services/sql-frozen-datasets";
import { COURSE_LEVELS, courseResourceLink, visibleCourseRecommendations } from "../services/course-catalog";

export const pagesRouter = Router();

interface Course {
  item_id: number;
  title: string;
  type: string;
  level: string | null;
  description: string;
  category: string;
  topics: string;
  instructor: string;
  platform: string;
  link: string;
}

async function savedIdSet(userId?: number): Promise<Set<number>> {
  if (!userId) return new Set<number>();
  const rows = await query<{ course_id: number }>(
    `SELECT course_id FROM enrollments e JOIN courses c ON c.item_id = e.course_id
       WHERE e.user_id = $1 AND c.publication_state = 'published'`,
    [userId],
  );
  return new Set(rows.map((r) => r.course_id));
}

async function getSavedStudy(userId: number) {
  const enrollments = await query<Course & { status: string; progress: number; total: number; done: number; tracked: boolean; authored: boolean }>(
    `SELECT c.*, e.status, e.progress, lp.total, lp.done, lp.tracked, lp.authored
       FROM enrollments e JOIN courses c ON c.item_id = e.course_id
       CROSS JOIN LATERAL (
         SELECT count(*) FILTER (WHERE l.publication_state = 'published')::int AS total,
                count(p.lesson_id) FILTER (WHERE l.publication_state = 'published')::int AS done,
                count(p.lesson_id) > 0 AS tracked, bool_or(l.sql_exercise IS NOT NULL) AS authored
           FROM lessons l
           LEFT JOIN lesson_progress p ON p.lesson_id = l.id AND p.user_id = e.user_id
          WHERE l.course_id = c.item_id AND l.approved
       ) lp
      WHERE e.user_id = $1 AND c.publication_state = 'published'
      ORDER BY e.updated_at DESC`,
    [userId],
  );
  return enrollments.map(({ total, done, tracked, authored, ...course }) =>
    tracked || authored || (course.item_id < -1 && total > 0)
      ? { ...course, ...summarizeLessonProgress(total, done) } : course,
  );
}

function trackedStudy(saved: Awaited<ReturnType<typeof getSavedStudy>>) {
  return saved.filter((course) => course.status !== "saved" || course.progress > 0);
}

async function getStudy(userId: number) {
  const saved = await getSavedStudy(userId);
  let forYou: RecItem[] = [];
  let recError = false;
  try {
    const personas = await recommender.personas();
    const persona = personas[0]?.uid ?? 0;
    const interested = saved.map((c) => c.item_id);
    forYou = (await visibleCourseRecommendations((await recommender.forYou(persona, interested)).recs)).slice(0, 8);
  } catch {
    recError = true;
  }
  const savedIds = new Set(saved.map((c) => c.item_id));
  return { saved, savedIds, forYou, recError };
}

pagesRouter.get("/", requireAuth, async (req, res) => {
  const [categories, study] = await Promise.all([
    query<{ category: string; n: number }>(
      `SELECT category, count(*)::int AS n FROM courses WHERE category IS NOT NULL
        AND publication_state = 'published' GROUP BY category ORDER BY n DESC, category LIMIT 8`,
    ),
    getStudy(req.user!.id),
  ]);
  const continueCourse = study.saved.find((course) => course.status === "in_progress");
  res.render("home", { title: "Tổng quan", categories, continueCourse, ...study });
});

pagesRouter.get("/search", async (req, res) => {
  const param = (name: string) => {
    const value = req.query[name];
    return typeof value === "string" ? value.trim().normalize("NFC") : "";
  };
  const q = param("q");
  const type = param("type");
  const level = param("level");
  let minPct = parseInt(param("min_pct") || "90", 10);
  if (Number.isNaN(minPct)) minPct = 90;
  minPct = Math.min(100, Math.max(85, minPct));
  const savedIds = await savedIdSet(req.user?.id);
  const base = { q, type, level, levels: COURSE_LEVELS, minPct, savedIds };
  if (!q) {
    const pageSize = 24;
    const page = Math.max(1, Math.min(100000, parseInt(param("page"), 10) || 1));
    const items = await query<Course>(
      `SELECT * FROM courses
        WHERE publication_state = 'published' AND ($1 = '' OR type = $1) AND ($2 = '' OR level = $2)
        ORDER BY item_id LIMIT $3 OFFSET $4`,
      [type, level, pageSize + 1, (page - 1) * pageSize],
    );
    return res.render("search", {
      title: "Khám phá",
      data: null,
      recError: false,
      catalog: { items: items.slice(0, pageSize), page, hasNext: items.length > pageSize },
      ...base,
    });
  }
  // Match current course details even when the recommender predates an admin edit.
  const localItems = await query<Course>(
    `SELECT * FROM courses
      WHERE publication_state = 'published' AND (item_id < 0 OR admin_edited)
        AND strpos(lower(concat_ws(' ', title, category, topics)), lower($1)) > 0
        AND ($2 = '' OR type = $2) AND ($3 = '' OR level = $3)
      ORDER BY item_id LIMIT 24`,
    [q, type, level],
  );
  try {
    const data = await recommender.search(q, type || null, minPct);
    const localIds = new Set(localItems.map((item) => item.item_id));
    data.results = await visibleCourseRecommendations(data.results.filter((item) => !localIds.has(item.item_id)));
    if (level)
      data.results = data.results.filter((r) => (r.level || "").normalize("NFC") === level);
    res.render("search", { title: `Tìm: ${q}`, data, recError: false, localItems, ...base });
  } catch {
    res.render("search", { title: `Tìm: ${q}`, data: null, recError: true, localItems, ...base });
  }
});

pagesRouter.get("/courses/:id", async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (Number.isNaN(id))
    return res.status(404).render("error", { title: "404", message: "Khóa học không tồn tại." });

  res.set("Cache-Control", "private, no-store");
  const rows = await query<Course>("SELECT * FROM courses WHERE item_id = $1 AND publication_state = 'published'", [id]);
  const course = rows[0];
  if (!course)
    return res
      .status(404)
      .render("error", { title: "404", message: "Không tìm thấy khóa học này." });

  let related: RecItem[] = [];
  try {
    const items = (await recommender.search(course.title, null, 88)).results.filter((r) => r.item_id !== id);
    related = (await visibleCourseRecommendations(items)).slice(0, 4);
  } catch {}

  let enrollment: { status: string; progress: number; tracked?: boolean } | null = null;
  if (req.user) {
    const er = await query<{ status: string; progress: number; tracked: boolean }>(
      `SELECT status, progress, EXISTS (
         SELECT 1 FROM lesson_progress lp JOIN lessons l ON l.id = lp.lesson_id
          WHERE lp.user_id = $1 AND l.course_id = $2 AND l.approved
       ) AS tracked FROM enrollments WHERE user_id = $1 AND course_id = $2`,
      [req.user.id, id],
    );
    enrollment = er[0] || null;
  }
  const savedIds = await savedIdSet(req.user?.id);
  const attachments = await query(
    `SELECT id, filename, mime, size,
            (extracted_text IS NOT NULL AND extracted_text <> '') AS has_text
       FROM attachments WHERE course_id = $1 AND approved ORDER BY id DESC`,
    [id],
  );
  type Practice = Pick<PublicSqlExercise, "id" | "title" | "prompt" | "hints" | "guidance" | "version">;
  const lessons = await query<LessonRow & { exercises: Practice[] | null }>(
    "SELECT l.id, l.title, l.youtube_id, l.added_by, l.body_markdown, l.sql_fixture_key, " +
    "(SELECT jsonb_agg(jsonb_build_object(" +
      "'id', e.item->'id', 'title', e.item->'title', 'prompt', e.item->'prompt', " +
      "'hints', e.item->'hints', 'guidance', e.item->'guidance', 'version', e.item->'version' " +
     ") ORDER BY e.position) FROM jsonb_array_elements(l.sql_exercise) WITH ORDINALITY AS e(item, position)) AS exercises, " +
    "EXISTS(SELECT 1 FROM lesson_progress lp WHERE lp.lesson_id = l.id AND lp.user_id = $2) AS done " +
    "FROM lessons l WHERE l.course_id = $1 AND l.approved AND l.publication_state = 'published' " +
    "ORDER BY l.sort_order NULLS LAST, l.id", [id, req.user?.id ?? 0],
  );
  const hasLessonStats = course.type === "Khóa học" && lessons.length > 0;
  const sqlLessonIds = lessons.filter(lesson => lesson.exercises?.length || getSeededSqlExercise(lesson.sql_fixture_key)).map(lesson => lesson.id);
  const hasSqlLabs = sqlLessonIds.length > 0;
  const [drafts, activity, marks] = req.user && hasSqlLabs
    ? await Promise.all([
        query<SqlDraft>(
          "SELECT lesson_id, example_index, sql_text, revision FROM lesson_sql_drafts " +
          "WHERE user_id = $1 AND lesson_id = ANY($2::int[]) ORDER BY updated_at DESC, example_index",
          [req.user.id, sqlLessonIds],
        ),
        getSqlLessonActivity(req.user.id, sqlLessonIds),
        query<{ lesson_id: number; example_index: number; version: string }>(
          "SELECT lesson_id, example_index, exercise_version::text AS version FROM lesson_sql_completions " +
          "WHERE user_id = $1 AND lesson_id = ANY($2::int[])", [req.user.id, sqlLessonIds],
        ),
      ])
    : [[], [], []];
  const passed = new Set(marks.map(mark => [mark.lesson_id, mark.example_index, mark.version].join(":")));
  const labs = lessons.map((lesson) => {
    const lab = getSeededSqlLab(lesson.sql_fixture_key);
    const seeded = getSeededSqlExercise(lesson.sql_fixture_key);
    const exercises: Practice[] = lesson.exercises?.length ? lesson.exercises : seeded ? [seeded] : [];
    if (!exercises.length) return null;
    const choices = exercises.map(({ id, title, prompt, hints, guidance, version }, index) => ({
      id, prompt, hints, guidance, version, label: title || "Bài tập " + (index + 1),
      passed: passed.has([lesson.id, id, version].join(":")),
    }));
    const demos = lab?.starters.flatMap((sql, index) => sql ? [{ id: index, sql }] : []) ?? [];
    return { choices, demos, demoSetup: lab?.setup ?? "", legacyCompletion: lesson.done && choices.some(choice => !choice.passed) };
  });
  const activityByLesson = new Map(activity.map((row) => [row.lessonId, row]));
  const labByLesson = new Map(lessons.map((lesson, index) => [lesson.id, labs[index]]));
  const validDrafts = drafts.filter((draft) =>
    labByLesson.get(draft.lesson_id)?.choices.some((choice) => choice.id === draft.example_index),
  );
  if (enrollment && (enrollment.tracked || hasSqlLabs || (id < -1 && lessons.length))) {
    enrollment = summarizeLessonProgress(lessons.length, lessons.filter((lesson) => lesson.done).length);
  }
  res.render("course", {
    title: course.title,
    course,
    resourceLink: courseResourceLink(course.link),
    related,
    enrollment,
    savedIds,
    attachments,
    hasLessonStats,
    hasSqlLabs,
    resumeLessonId: validDrafts[0]?.lesson_id,
    lessons: lessons.map((lesson, index) => {
      const lab = labs[index];
      const markdown = lesson.body_markdown || "";
      const content = lab ? splitSqlLessonAnswer(markdown).lesson
        .replace("Bấm **Chạy SQL** để tạo các bảng và nạp dữ liệu ngay trong bài.", "Dùng mục **Ví dụ minh họa** để xem cách tạo bảng và nạp dữ liệu.") : markdown;
      return {
        ...lesson,
        html: content ? renderMd(content) : null,
        lab,
        sqlActivity: activityByLesson.get(lesson.id),
        drafts: validDrafts.filter((draft) => draft.lesson_id === lesson.id),
      };
    }),
  });
});

pagesRouter.get("/dashboard", requireAuth, async (req, res) => {
  const study = await getStudy(req.user!.id);
  res.render("dashboard", {
    title: "Học tập của tôi", ...study, tracked: trackedStudy(study.saved),
    adminAccessDenied: req.user!.role === "user" && req.query.adminAccess === "denied",
  });
});

pagesRouter.get("/dashboard/progress.csv", requireAuth, async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  const filename = "tien-do-hoc-tap.csv";
  if (req.method === "HEAD") return csvDownloadHeaders(res, filename).end();
  if (res.destroyed) return;
  const actor = req.user!;
  async function* progressRows() {
    yield trackedStudy(await getSavedStudy(actor.id));
  }
  await auditCsvExport(actor, { kind: "study_progress", filters: {} }, () => sendCsv(
    res, filename, progressRows(), ["Nội dung", "Loại", "Trạng thái", "Tiến độ (%)"], (course) => [
      course.title, course.type || "",
      course.status === "completed" ? "Hoàn thành" : course.status === "in_progress" ? "Đang học" : "Đã lưu",
      String(course.progress),
    ],
  ));
});

pagesRouter.get("/blog", requireAdmin, async (req, res) => {
  const posts = await fetchPosts(req.user!.id);
  res.render("blog", { title: "Cộng đồng IT", posts });
});

pagesRouter.get("/blog/:id", requireAdmin, async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (Number.isNaN(id))
    return res.status(404).render("error", { title: "404", message: "Bài viết không hợp lệ." });
  const posts = await fetchPosts(req.user!.id, undefined, id);
  if (!posts.length)
    return res
      .status(404)
      .render("error", { title: "404", message: "Bài viết không tồn tại hoặc đã bị xóa." });
  res.render("blog", { title: "Bài viết cộng đồng", posts, single: true });
});

pagesRouter.get("/chat", requireAuth, async (req, res) => {
  const uid = req.user!.id;
  let prompts: string[] = [];
  try {
    prompts = (await recommender.suggested()).prompts;
  } catch {}

  const conversations = await query(
    "SELECT id, title, updated_at FROM conversations WHERE user_id = $1 ORDER BY updated_at DESC LIMIT 50",
    [uid],
  );

  let messages: { role: string; html: string | null; content: string }[] = [];
  let activeId: number | null = null;
  const c = parseInt(req.query.c as string, 10);
  if (!Number.isNaN(c)) {
    const own = await query("SELECT 1 FROM conversations WHERE id = $1 AND user_id = $2", [c, uid]);
    if (own.length) {
      activeId = c;
      const rows = await query<{ role: string; content: string }>(
        "SELECT role, content FROM messages WHERE conversation_id = $1 ORDER BY id",
        [c],
      );
      messages = rows.map((m) => ({
        role: m.role,
        content: m.content,
        html: m.role === "assistant" ? renderMd(m.content) : null,
      }));
    }
  }
  res.render("chat", { title: "Trợ lý CNTT", prompts, conversations, messages, activeId });
});
