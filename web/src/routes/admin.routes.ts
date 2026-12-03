import path from "node:path";
import { createHash, createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { Router, type Request, type Response } from "express";
import bcrypt from "bcryptjs";
import multer from "multer";
import type { PoolClient } from "pg";
import { z } from "zod";
import { pool, query } from "../db/pool";
import { env } from "../config/env";
import { clearAuthCookie, requireAdmin, safeAccountNext } from "../middleware/auth";
import { closeUserStreams } from "../services/realtime";
import { csvDownloadHeaders, sendCsv } from "../services/csv-download";
import { newPasswordSchema } from "../services/password";
import { parseYouTubeId } from "../services/social";
import { extractText, appendCatalogRow } from "../services/dataset";
import { courseImportExtensions, courseImportLimits, organizeCourseFolder, readCourseImportPaths } from "../services/course-folder-import";
import { createImportedHiddenSnapshot, generateImportedHiddenCases } from "../services/sql-import-hidden";
import { COURSE_LEVELS, courseResourceLink, type PublicationState } from "../services/course-catalog";
import { renderMd } from "../services/markdown";
import { getSeededSqlExercise, splitSqlLessonAnswer } from "../services/sql-lab";
import { assignSqlExerciseIds, checkSqlExerciseReference, editableSqlExercises, frozenSqlCaseIdsInput, maxHiddenSqlCases, maxRandomSqlCases, prepareSqlExercises,
  randomSqlCaseCount, randomSqlCaseCountInput,
  randomSqlPreviewCount, reconcileSqlLessonCompletion, splitSqlExerciseHints, sqlRandomPreviewInput, sqlReferenceInput,
  type PublishedSqlExercise, type SqlExerciseDraft } from "../services/sql-exercise";
import { previewFrozenLabSql, previewRandomLabSql, SqlGraderUnavailable } from "../services/sql-grader";
import { getSqlPreview, removeSqlPreview, storeSqlPreview } from "../services/sql-preview-downloads";
import { approveImportedHiddenCase, auditCsvExport, frozenDeletionHistoryTimeZone, frozenHistoryExportKinds, frozenSqlDatasetNames, frozenSqlDatasetsExist, getFrozenSqlDatasetUsage, getFrozenSqlSnapshot,
  getImportedHiddenReviews, importedHiddenReviewKey,
  listFrozenDatasetDeletions, listFrozenHistoryExports, listFrozenSqlDatasets, prepareFrozenSqlCases,
  readFrozenDatasetDeletionBatches, readFrozenHistoryExportBatches, readFrozenHistoryBatches,
  removeUnusedFrozenSqlDataset, renameFrozenSqlDataset, storeFrozenSqlDataset, storeImportedHiddenCase, withFrozenSqlDatasets, recordHiddenReviewEvent,
  type FrozenSqlCase } from "../services/sql-frozen-datasets";
import { AdminStats, AdminFileRow, AdminUserRow, AdminPostRow, BlobRow } from "../db/types";

export const adminRouter = Router();

const DOC_EXT = new Set([".pdf", ".doc", ".docx", ".xls", ".xlsx"]);
const extOf = (name: string) => path.extname(name || "").toLowerCase();
const utf8name = (name: string) => Buffer.from(name, "latin1").toString("utf8");
const adminUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 20 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => cb(null, DOC_EXT.has(extOf(file.originalname))),
});
const folderUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: courseImportLimits.fileBytes, files: courseImportLimits.files, fields: 4, fieldSize: 64 * 1024 },
}).array("documents", courseImportLimits.files);
const PAGE_SIZE = 40;
const backTo = (req: { get(h: string): string | undefined }, fallback: string) =>
  req.get("referer") || fallback;

function formText(value: unknown): string {
  return typeof value === "string" ? value.trim().normalize("NFC") : "";
}

const boundedText = (label: string, max: number, required = false) =>
  z.string()
    .min(required ? 1 : 0, "Vui lòng nhập " + label + ".")
    .max(max, label + " có tối đa " + max + " ký tự.")
    .refine((value) => !value.includes("\u0000"), label + " có ký tự không hợp lệ.");

const courseDraftSchema = z.object({
  title: boundedText("tên khóa học", 200),
  category: boundedText("chuyên mục", 100),
  level: z.enum(["", ...COURSE_LEVELS], { errorMap: () => ({ message: "Chọn cấp độ của khóa học." }) }),
  description: boundedText("mô tả", 8000),
  instructor: boundedText("tên giảng viên", 120),
  topics: boundedText("chủ đề", 300),
  link: boundedText("link tài nguyên", 2000).refine(
    (value) => !value || courseResourceLink(value) !== null,
    "Link tài nguyên phải là địa chỉ HTTP hoặc HTTPS hợp lệ.",
  ),
});

const courseSchema = courseDraftSchema.extend({
  title: boundedText("tên khóa học", 200, true),
  category: boundedText("chuyên mục", 100, true),
  level: z.enum(COURSE_LEVELS, { errorMap: () => ({ message: "Chọn cấp độ của khóa học." }) }),
  description: boundedText("mô tả", 8000, true),
});

const lessonDraftSchema = z.object({
  title: boundedText("tên bài học", 200),
  markdown: boundedText("nội dung bài đọc", 60000),
  url: boundedText("link YouTube", 2000),
});

type CourseDraft = z.infer<typeof courseDraftSchema>;
type LessonDraft = z.infer<typeof lessonDraftSchema> & {
  sqlExercises?: SqlExerciseDraft[]; sqlRandomCaseCount?: number; sqlFrozenCaseIds?: string[];
};
const lessonRandomCountInput = z.preprocess(
  (value) => typeof value === "string" && /^[0-9]+$/.test(value) ? Number(value) : value,
  randomSqlCaseCountInput.optional(),
);

function editorIntent(req: Request) {
  const intent = req.body?.intent;
  if (intent === undefined || intent === "publish") return "publish";
  return intent === "preview" ? "preview" : "draft";
}

function adminDestination(value: unknown) {
  if (typeof value !== "string" || !value.startsWith("/")) return "/admin";
  const base = new URL("http://local.invalid");
  if (!URL.canParse(value, base)) return "/admin";
  const next = new URL(value, base);
  return next.origin === base.origin && (next.pathname === "/admin" || next.pathname.startsWith("/admin/"))
    && next.pathname !== "/admin/login" ? next.pathname + next.search + next.hash : "/admin";
}

adminRouter.get("/login", (req, res) => {
  const next = adminDestination(req.query.next);
  res.redirect(req.user ? safeAccountNext(next, req.user.role) : "/login?next=" + encodeURIComponent(next));
});

adminRouter.use(requireAdmin);
adminRouter.use((_req, res, next) => {
  res.locals.maxHiddenSqlCases = maxHiddenSqlCases;
  res.locals.maxRandomSqlCases = maxRandomSqlCases;
  next();
});

adminRouter.post("/logout", (req, res) => {
  closeUserStreams(req.user!.id);
  clearAuthCookie(res);
  res.redirect("/login");
});

adminRouter.get("/", async (_req, res) => {
  const [[stats], files, posts] = await Promise.all([
    query<AdminStats>(`SELECT
        (SELECT count(*) FROM users)::int          AS users,
        (SELECT count(*) FROM courses)::int        AS courses,
        (SELECT count(*) FROM enrollments)::int    AS enrollments,
        (SELECT count(*) FROM conversations)::int  AS conversations,
        (SELECT count(*) FROM messages)::int       AS messages,
        (SELECT count(*) FROM posts)::int          AS posts,
        (SELECT count(*) FROM post_comments)::int  AS comments,
        (SELECT count(*) FROM attachments)::int    AS attachments`),
    query<AdminFileRow>(
      `SELECT 'attachment' AS kind, a.id, a.filename AS name, a.mime, octet_length(a.data) AS bytes,
              u.email AS uploader, a.created_at, ('Khóa #' || a.course_id) AS context
         FROM attachments a LEFT JOIN users u ON u.id = a.user_id
       UNION ALL
       SELECT 'post-image', p.id, 'ảnh bài viết', p.image_mime, octet_length(p.image_data),
              u.email, p.created_at, ('Bài #' || p.id)
         FROM posts p JOIN users u ON u.id = p.user_id WHERE p.image_data IS NOT NULL
       UNION ALL
       SELECT 'post-doc', p.id, p.doc_original, p.doc_mime, octet_length(p.doc_data),
              u.email, p.created_at, ('Bài #' || p.id)
         FROM posts p JOIN users u ON u.id = p.user_id WHERE p.doc_data IS NOT NULL
       ORDER BY created_at DESC`,
    ),
    query<AdminPostRow>(
      `SELECT p.id, u.name AS author, left(p.content, 60) AS content, p.created_at,
              (p.image_data IS NOT NULL) AS img, p.doc_original AS doc
         FROM posts p JOIN users u ON u.id = p.user_id ORDER BY p.id DESC`,
    ),
  ]);
  res.render("admin", { title: "Quản trị", stats, files, posts });
});

adminRouter.get("/file/:kind/:id/download", async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const kind = req.params.kind;
  if (Number.isNaN(id)) return res.status(404).send("Not found");
  let row: BlobRow | undefined;
  if (kind === "attachment") {
    row = (
      await query<BlobRow>("SELECT filename, mime, data FROM attachments WHERE id=$1", [id])
    )[0];
  } else if (kind === "post-image") {
    row = (
      await query<BlobRow>(
        "SELECT 'image' AS filename, image_mime AS mime, image_data AS data FROM posts WHERE id=$1",
        [id],
      )
    )[0];
  } else if (kind === "post-doc") {
    row = (
      await query<BlobRow>(
        "SELECT doc_original AS filename, doc_mime AS mime, doc_data AS data FROM posts WHERE id=$1",
        [id],
      )
    )[0];
  }
  if (!row || !row.data) return res.status(404).send("Not found");
  res.setHeader("Content-Type", row.mime || "application/octet-stream");
  res.setHeader(
    "Content-Disposition",
    `attachment; filename*=UTF-8''${encodeURIComponent(row.filename || "file")}`,
  );
  res.send(row.data);
});

adminRouter.post("/file/:kind/:id/delete", async (req, res) => {
  const id = parseInt(req.params.id, 10);
  const kind = req.params.kind;
  if (!Number.isNaN(id)) {
    if (kind === "attachment") await query("DELETE FROM attachments WHERE id=$1", [id]);
    else if (kind === "post-image")
      await query("UPDATE posts SET image_data=NULL, image_mime=NULL WHERE id=$1", [id]);
    else if (kind === "post-doc")
      await query("UPDATE posts SET doc_data=NULL, doc_mime=NULL, doc_original=NULL WHERE id=$1", [
        id,
      ]);
  }
  res.redirect("/admin");
});

const accountId = z.coerce.number().int().positive().max(2147483647);
const accountRole = z.enum(["admin", "user"]);

const accountNotices = new Map([
  ["role", "Đã cập nhật vai trò tài khoản."],
  ["deleted", "Đã xóa tài khoản."],
  ["created", "Đã tạo tài khoản. Người dùng cần đổi mật khẩu ở lần đăng nhập đầu tiên."],
  ["password", "Đã đặt lại mật khẩu. Người dùng cần đổi mật khẩu khi đăng nhập lại."],
]);

adminRouter.get("/users", async (req, res) => {
  const roleFilter = accountRole.safeParse(req.query.role);
  const role = roleFilter.success ? roleFilter.data : "";
  const search = formText(req.query.q).slice(0, 254);
  const users = await query<AdminUserRow>(
    `SELECT id, name, email, role, must_change_password, created_at FROM users
      WHERE ($1 = '' OR role = $1)
        AND ($2 = '' OR strpos(lower(name), lower($2)) > 0 OR strpos(lower(email::text), lower($2)) > 0)
      ORDER BY id`, [role, search],
  );
  const notice = typeof req.query.notice === "string" ? accountNotices.get(req.query.notice) || "" : "";
  res.set("Cache-Control", "no-store").render("admin-users", { title: "Quản trị tài khoản", users, notice, role, search });
});

const adminPasswordFields = z.object({
  password: newPasswordSchema,
  confirm: z.string(),
});
const passwordsMatch = (values: { password: string; confirm: string }) => values.password === values.confirm;
const confirmPassword = { message: "Xác nhận mật khẩu không khớp.", path: ["confirm"] };
const createAccountSchema = adminPasswordFields.extend({
  name: boundedText("tên hiển thị", 80),
  email: z.string().email("Email không hợp lệ.").max(254),
  role: accountRole,
}).refine(passwordsMatch, confirmPassword);
const setPasswordSchema = adminPasswordFields.refine(passwordsMatch, confirmPassword);

function accountError(res: Response, status: number, message: string) {
  return res.status(status).render("error", { title: "Quản trị tài khoản", message });
}

async function writeAccount<T>(actorId: number, operation: (client: PoolClient) => Promise<T>) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // Serialize role changes and account writes to recheck authority before changing credentials.
    await client.query("LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE");
    const actingAdmin = await client.query("SELECT 1 FROM users WHERE id = $1 AND role = 'admin'", [actorId]);
    if (!actingAdmin.rowCount) {
      await client.query("ROLLBACK");
      return { authorized: false } as const;
    }
    const result = await operation(client);
    await client.query("COMMIT");
    return { authorized: true, result } as const;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

adminRouter.get("/users/new", (_req, res) => {
  res.set("Cache-Control", "no-store").render("admin-account-form", { title: "Tạo tài khoản",
    account: null, values: { name: "", email: "", role: "user" }, error: "" });
});

adminRouter.post("/users", async (req, res) => {
  const values = {
    name: formText(req.body?.name), email: formText(req.body?.email), role: formText(req.body?.role),
  };
  const reject = (status: number, error: string) => res.status(status).set("Cache-Control", "no-store")
    .render("admin-account-form", { title: "Tạo tài khoản", account: null, values, error });
  const parsed = createAccountSchema.safeParse({ ...values, password: req.body?.password, confirm: req.body?.confirm });
  if (!parsed.success) return reject(400, parsed.error.issues.map(issue => issue.message).join(" · "));

  const { email, role, password } = parsed.data;
  const name = parsed.data.name || email.split("@")[0].slice(0, 80);
  const hash = await bcrypt.hash(password, 10);
  try {
    const outcome = await writeAccount(req.user!.id, (client) => client.query(
      "INSERT INTO users (name, email, password_hash, role, must_change_password) VALUES ($1, $2, $3, $4, true)", [name, email, hash, role],
    ));
    if (!outcome.authorized) return accountError(res, 403, "Tài khoản không còn quyền quản trị.");
  } catch (error) {
    if ((error as { code?: string })?.code === "23505") return reject(409, "Email này đã được đăng ký.");
    throw error;
  }
  res.redirect(303, "/admin/users?notice=created");
});

async function findManagedAccount(id: number) {
  const [account] = await query<Pick<AdminUserRow, "id" | "name" | "email" | "role">>(
    "SELECT id, name, email, role FROM users WHERE id = $1", [id],
  );
  return account;
}

adminRouter.get("/user/:id/password", async (req, res) => {
  const id = accountId.safeParse(req.params.id);
  if (!id.success) return accountError(res, 400, "Mã tài khoản không hợp lệ.");
  if (id.data === req.user!.id) return res.redirect("/account#doi-mat-khau");
  const account = await findManagedAccount(id.data);
  if (!account) return accountError(res, 404, "Không tìm thấy tài khoản.");
  res.set("Cache-Control", "no-store").render("admin-account-form", { title: "Đổi mật khẩu tài khoản",
    account, error: "" });
});

adminRouter.post("/user/:id/password", async (req, res) => {
  const id = accountId.safeParse(req.params.id);
  if (!id.success) return accountError(res, 400, "Mã tài khoản không hợp lệ.");
  if (id.data === req.user!.id) return res.redirect(303, "/account#doi-mat-khau");
  const parsed = setPasswordSchema.safeParse(req.body);
  if (!parsed.success) {
    const account = await findManagedAccount(id.data);
    if (!account) return accountError(res, 404, "Không tìm thấy tài khoản.");
    return res.status(400).set("Cache-Control", "no-store").render("admin-account-form", { title: "Đổi mật khẩu tài khoản",
      account, error: parsed.error.issues.map(issue => issue.message).join(" · ") });
  }

  const hash = await bcrypt.hash(parsed.data.password, 10);
  const outcome = await writeAccount(req.user!.id, (client) => client.query(
    "UPDATE users SET password_hash = $1, must_change_password = true WHERE id = $2", [hash, id.data],
  ));
  if (!outcome.authorized) return accountError(res, 403, "Tài khoản không còn quyền quản trị.");
  if (!outcome.result.rowCount) return accountError(res, 404, "Không tìm thấy tài khoản.");
  closeUserStreams(id.data);
  return res.redirect(303, "/admin/users?notice=password");
});

async function changeAccount(req: Request, res: Response, remove: boolean) {
  const id = accountId.safeParse(req.params.id);
  const role = accountRole.safeParse(req.body?.role);
  if (!id.success || (!remove && !role.success)) return accountError(res, 400, "Thông tin tài khoản không hợp lệ.");
  if (id.data === req.user!.id) return accountError(res, 409, "Bạn không thể tự đổi vai trò hoặc xóa tài khoản đang dùng.");
  const outcome = await writeAccount(req.user!.id, (client) => remove ?
    client.query("DELETE FROM users WHERE id = $1", [id.data]) :
    client.query("UPDATE users SET role = $2 WHERE id = $1", [id.data, role.data]),
  );
  if (!outcome.authorized) return accountError(res, 403, "Tài khoản không còn quyền quản trị.");
  if (!outcome.result.rowCount) return accountError(res, 404, "Không tìm thấy tài khoản.");
  closeUserStreams(id.data);
  return res.redirect(303, "/admin/users?notice=" + (remove ? "deleted" : "role"));
}

adminRouter.post("/user/:id/role", (req, res) => changeAccount(req, res, false));
adminRouter.post("/user/:id/delete", (req, res) => changeAccount(req, res, true));

adminRouter.post("/post/:id/delete", async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isNaN(id)) await query("DELETE FROM posts WHERE id=$1", [id]);
  res.redirect("/admin");
});

interface CatalogItem {
  item_id: number;
  title: string;
  category: string;
  level: string | null;
  n: number;
  pending: number;
  publication_state: PublicationState;
  has_draft: boolean;
}

async function renderCatalog(
  req: Request,
  res: Response,
  kind: "course" | "doc",
) {
  const type = kind === "course" ? "Khóa học" : "Tài liệu";
  const q = String(req.query.q || "").trim();
  const page = Math.max(1, parseInt(String(req.query.page || "1"), 10) || 1);
  const params: unknown[] = [type];
  let where = "type = $1";
  if (q) {
    params.push("%" + q + "%");
    where += ` AND (title ILIKE $${params.length} OR draft_content->>'title' ILIKE $${params.length})`;
  }
  const [{ total }] = await query<{ total: number }>(
    `SELECT count(*)::int AS total FROM courses WHERE ${where}`,
    params,
  );
  const items = await query<CatalogItem>(
    `SELECT item_id, COALESCE(NULLIF(draft_content->>'title', ''), title) AS title, category, level,
            publication_state, draft_content IS NOT NULL AS has_draft
       FROM courses WHERE ${where} ORDER BY item_id LIMIT ${PAGE_SIZE} OFFSET ${(page - 1) * PAGE_SIZE}`,
    params,
  );
  const ids = items.map((i) => i.item_id);
  if (ids.length) {
    const tbl = kind === "course" ? "lessons" : "attachments";
    const counts = await query<{ course_id: number; n: number; pending: number }>(
      `SELECT course_id, count(*)::int AS n,
              count(*) FILTER (WHERE NOT approved${kind === "course" ? " AND publication_state = 'published'" : ""})::int AS pending
         FROM ${tbl} WHERE course_id = ANY($1::int[]) GROUP BY course_id`,
      [ids],
    );
    const map: Record<number, { n: number; pending: number }> = {};
    counts.forEach((c) => {
      map[c.course_id] = { n: c.n, pending: c.pending };
    });
    items.forEach((it) => {
      it.n = map[it.item_id]?.n || 0;
      it.pending = map[it.item_id]?.pending || 0;
    });
  }
  res.render("admin-catalog", {
    title: kind === "course" ? "Khóa học" : "Mục tài liệu",
    kind,
    items,
    q,
    page,
    pages: Math.max(1, Math.ceil(total / PAGE_SIZE)),
    total,
    frozenDeleted: kind === "course" && req.query.frozenDeleted === "1",
  });
}
adminRouter.get("/courses", (req, res) => renderCatalog(req, res, "course"));
adminRouter.get("/docs", (req, res) => renderCatalog(req, res, "doc"));

adminRouter.get("/courses/new", (_req, res) => {
  renderCourseEditor(res, null);
});

adminRouter.get("/courses/import", (_req, res) => {
  res.render("admin-course-import", {
    title: "Nhập thư mục tài liệu", extensions: courseImportExtensions, limits: courseImportLimits, levels: COURSE_LEVELS,
  });
});

function readCourseForm(req: Request) {
  const link = formText(req.body?.link);
  return {
    title: formText(req.body?.title),
    category: formText(req.body?.category),
    level: formText(req.body?.level),
    description: formText(req.body?.description),
    instructor: formText(req.body?.instructor),
    topics: formText(req.body?.topics),
    link: courseResourceLink(link)?.url ?? link,
  };
}

function renderCourseEditor(
  res: Response,
  courseId: number | null,
  values: Partial<Record<keyof z.input<typeof courseSchema>, string | null>> = {},
  error = "",
  state?: PublicationState,
) {
  res.render("admin-course-form", {
    title: courseId === null ? "Tạo khóa học" : "Sửa thông tin khóa học", levels: COURSE_LEVELS,
    courseId, values, error, state,
  });
}

async function insertManagedCourse(
  client: Pick<PoolClient, "query">, values: CourseDraft, publish: boolean, sourceKey: string | null = null,
) {
  const { title, category, level, description, instructor, topics, link } = values;
  // Older databases may already have locally inserted negative IDs.
  for (;;) {
    const { rows: [course] } = await client.query<{ item_id: number; title: string }>(
      `INSERT INTO courses (item_id, title, type, level, description, category, topics, instructor, link, platform,
                            publication_state, draft_content, material_import_key)
         VALUES (nextval('authored_course_ids'), $1, 'Khóa học', $2, $3, $4, $5, $6, $7, 'IT Learning', $8, $9, $10)
       ON CONFLICT DO NOTHING RETURNING item_id, title`,
      [title || "Khóa học chưa đặt tên", level || null, description || null, category || null,
        topics || null, instructor || null, link || null, publish ? "published" : "draft", publish ? null : values, sourceKey],
    );
    if (course) return { ...course, existing: false };
    if (sourceKey) {
      const { rows: [existing] } = await client.query<{ item_id: number; title: string }>(
        "SELECT item_id, COALESCE(NULLIF(draft_content->>'title', ''), title) AS title FROM courses WHERE material_import_key = $1",
        [sourceKey],
      );
      if (existing) return { ...existing, existing: true };
    }
  }
}

adminRouter.post("/courses", async (req, res) => {
  const intent = editorIntent(req);
  const values = readCourseForm(req);
  const publish = intent === "publish";
  const input = (publish ? courseSchema : courseDraftSchema).safeParse(values);
  if (!input.success) {
    return renderCourseEditor(res.status(400), null, values, input.error.issues[0].message);
  }

  const course = await insertManagedCourse(pool, input.data, publish);
  const url = "/admin/courses/" + course.item_id;
  return res.redirect(303, url + (intent === "preview" ? "/preview" : publish ? "?created=1" : "?courseDraft=1"));
});

adminRouter.post("/courses/import", async (req, res) => {
  const limits = courseImportLimits;
  const sizeError = "Mỗi lượt nhập tối đa 20 tệp, 5 MB mỗi tệp và 24 MB tổng cộng.";
  if (Number(req.get("Content-Length")) > limits.totalBytes + 128 * 1024) {
    return res.status(413).json({ error: sizeError });
  }
  const uploadError = await new Promise<unknown>(resolve => folderUpload(req, res, resolve));
  if (uploadError instanceof multer.MulterError) return res.status(413).json({ error: sizeError });
  if (uploadError) return res.status(400).json({ error: "Không đọc được dữ liệu tải lên." });
  const files = Array.isArray(req.files) ? req.files : [];
  if (files.reduce((total, file) => total + file.size, 0) > limits.totalBytes) {
    return res.status(413).json({ error: sizeError });
  }
  const folder = readCourseImportPaths(req.body?.paths, files);
  if (!folder) return res.status(400).json({ error: "Hãy chọn đúng một thư mục có tài liệu." });
  const candidateTitle = formText(req.body?.title) ||
    folder.root.replace(/_/gu, " ").trim().slice(0, 200).replace(/[\uD800-\uDBFF]$/u, "");
  const { key, lessons, skipped, review, importedFiles, sqlExerciseCount } =
    await organizeCourseFolder(folder.paths, files);
  if (!lessons.length) return res.status(422).json({ error: "Không có bài học đủ nội dung để nhập.", skipped, review });
  const courseInput = courseSchema.safeParse({
    title: candidateTitle,
    category: formText(req.body?.category) || "Khóa học từ tài liệu",
    level: formText(req.body?.level) || COURSE_LEVELS[0],
    description: "Khóa học được soạn từ thư mục “" + folder.root + "”, gồm " + lessons.length + " bài học.",
    instructor: "", topics: "", link: "",
  });
  if (!courseInput.success) return res.status(400).json({ error: courseInput.error.issues[0].message });

  const [existing] = await query<{ item_id: number; title: string }>(
    "SELECT item_id, COALESCE(NULLIF(draft_content->>'title', ''), title) AS title FROM courses WHERE material_import_key = $1", [key],
  );
  if (existing) return res.json({ course: { ...existing, existing: true }, skipped, review });
  const cancelled = new AbortController();
  res.once("close", () => cancelled.abort());
  const { snapshots, missing } = await generateImportedHiddenCases(lessons, review, cancelled.signal);
  if (res.destroyed) return;

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const course = await insertManagedCourse(client, courseInput.data, false, key);
    const hiddenReviews: { lessonId: number; id: string; title: string }[] = [];
    if (!course.existing) {
      for (const [index, lesson] of lessons.entries()) {
        const { rows: [saved] } = await client.query<{ id: number }>(
          `INSERT INTO lessons (course_id, title, approved, publication_state, draft_content, sort_order, added_by)
           VALUES ($1, $2, true, 'draft', $3, $4, $5) RETURNING id`,
          [course.item_id, lesson.title, lesson, index + 1, req.user!.id],
        );
        for (const [number, exercise] of (lesson.sqlExercises ?? []).entries()) {
          for (const id of exercise.frozenCaseIds ?? []) {
            const snapshot = snapshots.get(id);
            if (!snapshot) continue;
            await storeImportedHiddenCase(client, id, req.user!.id, saved.id, snapshot);
            hiddenReviews.push({ id, lessonId: saved.id, title: exercise.title || lesson.title + " · Bài SQL " + (number + 1) });
          }
        }
      }
    }
    await client.query("COMMIT");
    res.status(course.existing ? 200 : 201).json({
      course, importedFiles, lessonCount: lessons.length, skipped, review, sqlExerciseCount, needsHiddenCount: missing, hiddenReviews,
    });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
});

async function findCatalogItem(id: number, kind: "course" | "doc") {
  if (!Number.isInteger(id) || id < -2147483648 || id > 2147483647) return null;
  type ManagedItem = Record<keyof CourseDraft, string | null> &
    { item_id: number; title: string; type: string; platform: string | null; publication_state: PublicationState;
      draft_content: CourseDraft | null };
  const [item] = await query<ManagedItem>(
    `SELECT item_id, title, type, category, level, description, topics, instructor, link, platform,
            publication_state, draft_content
       FROM courses WHERE item_id = $1 AND type = $2`,
    [id, kind === "course" ? "Khóa học" : "Tài liệu"],
  );
  return item || null;
}

adminRouter.get("/courses/:id/edit", async (req, res) => {
  const course = await findCatalogItem(Number(req.params.id), "course");
  if (!course) return res.status(404).render("error", { title: "404", message: "Không tìm thấy khóa học." });
  renderCourseEditor(res, course.item_id, course.draft_content ?? course, "", course.publication_state);
});

adminRouter.post("/courses/:id/edit", async (req, res) => {
  const course = await findCatalogItem(Number(req.params.id), "course");
  if (!course) return res.status(404).render("error", { title: "404", message: "Không tìm thấy khóa học." });
  const values = readCourseForm(req);
  const intent = editorIntent(req);
  const publish = intent === "publish";
  const input = (publish ? courseSchema : courseDraftSchema).safeParse(values);
  if (!input.success) {
    return renderCourseEditor(res.status(400), course.item_id, values, input.error.issues[0].message, course.publication_state);
  }
  const { title, category, level, description, instructor, topics, link } = input.data;
  const [updated] = publish
    ? await query(
        `UPDATE courses SET title = $2, category = $3, level = $4, description = $5,
                instructor = $6, topics = $7, link = $8, admin_edited = true,
                publication_state = 'published', draft_content = NULL
           WHERE item_id = $1 AND type = 'Khóa học' RETURNING item_id`,
        [course.item_id, title, category, level, description, instructor || null, topics || null, link || null],
      )
    : await query(
        "UPDATE courses SET draft_content = $2, admin_edited = true WHERE item_id = $1 AND type = 'Khóa học' RETURNING item_id",
        [course.item_id, input.data],
      );
  if (!updated) return res.status(404).render("error", { title: "404", message: "Không tìm thấy khóa học." });
  const url = "/admin/courses/" + course.item_id;
  res.redirect(303, url + (intent === "preview" ? "/preview" : publish ? "?courseSaved=1" : "?courseDraft=1"));
});

adminRouter.post("/courses/:id/hide", async (req, res) => {
  const course = await findCatalogItem(Number(req.params.id), "course");
  if (!course) return res.status(404).render("error", { title: "404", message: "Không tìm thấy khóa học." });
  await query(
    `UPDATE courses SET publication_state = 'hidden', admin_edited = true
      WHERE item_id = $1 AND type = 'Khóa học' AND publication_state = 'published'`,
    [course.item_id],
  );
  res.redirect(303, "/admin/courses/" + course.item_id + "?courseHidden=1");
});

async function renderManage(
  req: Request,
  res: Response,
  kind: "course" | "doc",
  course: Awaited<ReturnType<typeof findCatalogItem>> = null,
  lessonForm: { values: LessonDraft; error: string } = { values: { title: "", markdown: "", url: "" }, error: "" },
) {
  course ??= await findCatalogItem(Number(req.params.id), kind);
  if (!course)
    return res.status(404).render("error", { title: "404", message: "Không tìm thấy mục này." });
  const id = course.item_id;
  let lessons: unknown[] = [],
    attachments: unknown[] = [];
  if (kind === "course") {
    lessons = await query(
      `SELECT id, COALESCE(NULLIF(draft_content->>'title', ''), title) AS title, youtube_id, approved,
              publication_state, draft_content IS NOT NULL AS has_draft,
              sql_fixture_key IS NOT NULL OR sql_exercise IS NOT NULL
                OR COALESCE(jsonb_array_length(draft_content->'sqlExercises'), 0) > 0 AS has_sql,
              body_markdown IS NOT NULL OR NULLIF(btrim(draft_content->>'markdown'), '') IS NOT NULL AS has_reading
         FROM lessons WHERE course_id = $1 ORDER BY approved DESC, sort_order NULLS LAST, id`,
      [id],
    );
  } else {
    attachments = await query(
      `SELECT a.id, a.filename, a.mime, a.size, a.approved, u.email AS uploader
         FROM attachments a LEFT JOIN users u ON u.id = a.user_id WHERE a.course_id = $1 ORDER BY a.approved, a.id DESC`,
      [id],
    );
  }
  res.render("admin-manage", {
    title: course.draft_content?.title || course.title, kind, course, lessons, attachments, lessonForm,
    frozenNames: await lessonFrozenNames(lessonForm.values),
    notice: req.method !== "GET" ? "" : req.query.created === "1" ? "Đã tạo khóa học. Bạn có thể thêm bài học bên dưới."
      : req.query.courseSaved === "1" ? "Đã xuất bản khóa học."
      : req.query.courseDraft === "1" ? "Đã lưu bản nháp khóa học."
      : req.query.courseHidden === "1" ? "Đã ẩn khóa học." : "",
    lessonNotice: req.query.added === "1" ? "Đã đăng bài học." :
      req.query.lessonSaved === "1" ? "Đã xuất bản bài học." :
      req.query.lessonDraft === "1" ? "Đã lưu bản nháp bài học." :
      req.query.lessonHidden === "1" ? "Đã ẩn bài học. Tiến độ đã lưu được giữ lại." : "",
  });
}
adminRouter.get("/courses/:id", (req, res) => renderManage(req, res, "course"));
adminRouter.get("/docs/:id", (req, res) => renderManage(req, res, "doc"));

adminRouter.post("/sql-exercises/verify", async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  const input = sqlReferenceInput.safeParse(req.body);
  if (!input.success) return res.status(400).json({ error: "Dữ liệu hoặc câu SQL đáp án không hợp lệ." });
  try {
    const checked = await checkSqlExerciseReference(input.data);
    if ("error" in checked) return res.status(400).json({ error: checked.error, actual: checked.actual });
    return res.json({ actual: checked.actual, hiddenCount: checked.hiddenCount });
  } catch (error) {
    if (error instanceof SqlGraderUnavailable) return res.status(error.status).json({ error: error.message });
    throw error;
  }
});

async function sendSqlRandomPreviews(res: Response, owner: number, count: number, setup: string, answer: string) {
  const cancelled = new AbortController();
  res.once("close", () => cancelled.abort());
  const errors = {
    "invalid-setup": "SQL tạo dữ liệu có lỗi. Kiểm tra câu tạo bảng và nạp dữ liệu.",
    "temporary-setup": "Dùng CREATE TABLE cho bộ ngẫu nhiên. Hãy bỏ TEMP hoặc TEMPORARY.",
    "large-setup": "Bộ dữ liệu quá lớn để xem trước. Hãy giảm số bản ghi được tạo.",
  };
  const csvErrors = {
    answer: "Sửa câu SQL đáp án để tải đủ dữ liệu và kết quả.",
    large: "Bộ dữ liệu vượt giới hạn 8 MiB hoặc 128 tệp CSV. Hãy giảm kích thước dữ liệu để tải bản đầy đủ.",
    unavailable: "Chưa tạo được tệp CSV đầy đủ. Hãy tạo lại phần xem trước.",
  };
  try {
    const cases = [];
    for (let number = 1; number <= count; number++) {
      if (res.destroyed) return;
      const preview = await previewRandomLabSql(setup, answer, cancelled.signal);
      if (preview.state !== "preview") {
        cases.push({ number, error: errors[preview.state] });
        continue;
      }
      const { downloadId, saveId } = storeSqlPreview(owner, number, preview.archive, preview.snapshot);
      cases.push({ number, tables: preview.tables, tableCount: preview.tableCount, answer: preview.answer,
        ...(saveId ? { saveId } : {}),
        ...(downloadId ? { csvUrl: "/admin/sql-exercises/random-preview/download/" + downloadId }
          : { csvError: csvErrors[preview.csvError ?? "unavailable"] }),
      });
    }
    return res.json({ cases });
  } catch (error) {
    if (res.destroyed) return;
    if (error instanceof SqlGraderUnavailable) return res.status(error.status).json({ error: error.message });
    throw error;
  }
}

adminRouter.post("/sql-exercises/random-preview", (req, res) => {
  res.set("Cache-Control", "private, no-store");
  const input = sqlRandomPreviewInput.safeParse(req.body);
  if (!input.success) return res.status(400).json({ error: "Chọn số bộ ngẫu nhiên và nhập SQL tạo dữ liệu cùng câu SQL đáp án." });
  return sendSqlRandomPreviews(res, req.user!.id, input.data.randomCaseCount, input.data.randomSetup, input.data.answer);
});

adminRouter.get("/sql-exercises/random-preview/download/:id", (req, res) => {
  res.set("Cache-Control", "private, no-store");
  const id = z.string().uuid().safeParse(req.params.id);
  const archive = id.success ? getSqlPreview(req.user!.id, id.data) : undefined;
  if (!archive?.content) return res.status(404).type("text").send("Tệp CSV không còn khả dụng. Hãy tạo lại phần xem trước.");
  res.attachment("bo-ngau-nhien-" + archive.number + "-csv.zip");
  res.set("Content-Length", String(archive.content.length));
  return res.end(archive.content);
});

adminRouter.post("/sql-exercises/random-preview/save/:id", async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  const id = z.string().uuid().safeParse(req.params.id);
  const owner = req.user!.id;
  if (id.success) {
    const saved = await storeFrozenSqlDataset(id.data, owner, getSqlPreview(owner, id.data)?.snapshot);
    if (saved) return res.json({ id: saved });
  }
  return res.status(404).json({ error: "Bộ xem trước đã hết hạn hoặc không khả dụng. Hãy tạo lại phần xem trước." });
});

const frozenDatasetId = z.string().uuid();
const frozenDatasetName = boundedText("tên bộ dữ liệu", 100, true);
const frozenLibraryQuery = z.object({
  q: boundedText("từ khóa", 100).default(""),
  offset: z.string().regex(/^\d{1,9}$/).transform(Number).default("0"),
});

adminRouter.get("/sql-exercises/frozen", async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  const filter = frozenLibraryQuery.safeParse(req.query);
  if (!filter.success) return res.status(400).json({ error: "Từ khóa hoặc trang kết quả không hợp lệ." });
  return res.json(await listFrozenSqlDatasets(filter.data.q.trim(), filter.data.offset));
});

const frozenHistoryPage = z.string().regex(/^[1-9]\d{0,6}$/).transform(Number).default("1");
const frozenHistoryDate = (message: string) => z.string().date(message)
  .refine((value) => !value.startsWith("0000-"), message).or(z.literal("")).default("");
const frozenHistoryDateRange = {
  from: frozenHistoryDate("Ngày bắt đầu không hợp lệ."),
  to: frozenHistoryDate("Ngày kết thúc không hợp lệ."),
};
const historyDatesInOrder = ({ from, to }: { from: string; to: string }) => !from || !to || from <= to;
const historyDateOrderError = { message: "Ngày bắt đầu phải trước hoặc bằng ngày kết thúc." };
const historyAdminFilter = boundedText("Tên hoặc email quản trị viên", 254).default("").transform(formText);
const deletionHistoryFilters = z.object({
  name: boundedText("Tên bộ", 100).default("").transform(formText),
  admin: historyAdminFilter,
  ...frozenHistoryDateRange,
}).refine(historyDatesInOrder, historyDateOrderError);
const exportStatusFilter = z.enum(["", "completed", "interrupted", "started"], {
  errorMap: () => ({ message: "Chọn trạng thái gửi hợp lệ." }),
}).default("");
const exportKindFilter = z.enum(["", ...frozenHistoryExportKinds], {
  errorMap: () => ({ message: "Chọn loại tệp hợp lệ." }),
}).default("");
const exportRoleFilter = z.enum(["", "admin", "user"], {
  errorMap: () => ({ message: "Chọn vai trò hợp lệ." }),
}).default("");
const exportActionFilter = z.enum(["", "regenerated", "approved"], {
  errorMap: () => ({ message: "Chọn thao tác hợp lệ." }),
}).default("");
const exportHistoryFilters = z.object({
  admin: boundedText("Tên hoặc email người xuất", 254).default("").transform(formText),
  ...frozenHistoryDateRange,
  status: exportStatusFilter,
  kind: exportKindFilter,
  role: exportRoleFilter,
  action: exportActionFilter,
  exercise: boundedText("Tên bài SQL", 200).default("").transform(formText),
}).refine(historyDatesInOrder, historyDateOrderError);
const exportStatusLabels = {
  completed: "Đã gửi", interrupted: "Gián đoạn", started: "Chưa xác nhận hoàn tất",
};
const exportKindLabels = {
  deletion_history: "CSV lịch sử xóa bộ ẩn",
  export_audit: "CSV nhật ký xuất",
  study_progress: "CSV tiến độ học tập",
  hidden_history: "CSV lịch sử bộ ẩn",
};
const exportRoleLabels = { admin: "Admin", user: "User" };
const deletionTime = new Intl.DateTimeFormat("vi-VN", {
  dateStyle: "short", timeStyle: "medium", timeZone: frozenDeletionHistoryTimeZone, hourCycle: "h23",
});

function frozenHistoryPageLinks(filters: Record<string, string>, page: number, hasNextPage: boolean) {
  const search = Object.entries(filters).filter(([, value]) => value);
  const pageUrl = (number: number) => "?" + new URLSearchParams([...search, ["page", String(number)]]).toString();
  return { previousUrl: page > 1 ? pageUrl(page - 1) : null, nextUrl: hasNextPage ? pageUrl(page + 1) : null };
}

function renderDeletionFilterError(req: Request, res: Response, error: z.ZodError, page = 1) {
  const issue = error.issues[0];
  return res.status(400).render("admin-frozen-sql-history", {
    title: "Lịch sử xóa bộ ẩn", entries: [], page, previousUrl: null, nextUrl: null,
    filters: {
      name: formText(req.query.name).slice(0, 100), admin: formText(req.query.admin).slice(0, 254),
      from: formText(req.query.from).slice(0, 10), to: formText(req.query.to).slice(0, 10),
    },
    error: issue.code === "invalid_union" ? "Nhập thông tin bộ lọc hợp lệ." : issue.message,
  });
}

adminRouter.get("/sql-exercises/frozen/history", async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  const page = frozenHistoryPage.safeParse(req.query.page);
  if (!page.success) return res.status(400).render("error", { title: "Lịch sử xóa bộ ẩn", message: "Số trang không hợp lệ." });
  const parsed = deletionHistoryFilters.safeParse(req.query);
  if (!parsed.success) return renderDeletionFilterError(req, res, parsed.error, page.data);
  const filters = parsed.data;
  const { deletions, hasNextPage } = await listFrozenDatasetDeletions(filters, page.data, PAGE_SIZE);
  const entries = deletions.map((deletion) => ({
    ...deletion, timestamp: deletion.deleted_at.toISOString(), localTime: deletionTime.format(deletion.deleted_at),
  }));
  return res.render("admin-frozen-sql-history", {
    title: "Lịch sử xóa bộ ẩn", entries, page: page.data, filters, error: "",
    ...frozenHistoryPageLinks(filters, page.data, hasNextPage),
  });
});

adminRouter.get("/sql-exercises/frozen/history/export.csv", async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  const parsed = deletionHistoryFilters.safeParse(req.query);
  if (!parsed.success) return renderDeletionFilterError(req, res, parsed.error);
  if (req.method === "HEAD") return csvDownloadHeaders(res, "lich-su-xoa-bo-an.csv").end();
  if (res.destroyed) return;

  const filters = parsed.data;
  await auditCsvExport(req.user!, { kind: "deletion_history", filters }, () => sendCsv(
    res, "lich-su-xoa-bo-an.csv", readFrozenDatasetDeletionBatches(filters),
    ["Tên bộ ẩn", "Quản trị viên", "Email quản trị viên", "Thời gian xóa (giờ Việt Nam)"],
    (entry) => [entry.dataset_name || "Bộ chưa đặt tên", entry.deleted_by_name, entry.deleted_by_email, deletionTime.format(entry.deleted_at)],
  ));
});

function renderExportFilterError(req: Request, res: Response, error: z.ZodError, page = 1) {
  const issue = error.issues[0];
  const status = exportStatusFilter.safeParse(req.query.status);
  const kind = exportKindFilter.safeParse(req.query.kind);
  const role = exportRoleFilter.safeParse(req.query.role);
  const action = exportActionFilter.safeParse(req.query.action);
  return res.status(400).render("admin-frozen-sql-export-log", {
    title: "Nhật ký xuất CSV", page, entries: [], statusLabels: exportStatusLabels, kindLabels: exportKindLabels,
    roleLabels: exportRoleLabels,
    previousUrl: null, nextUrl: null,
    filters: {
      admin: formText(req.query.admin).slice(0, 254),
      from: formText(req.query.from).slice(0, 10), to: formText(req.query.to).slice(0, 10),
      status: status.success ? status.data : "",
      kind: kind.success ? kind.data : "",
      role: role.success ? role.data : "",
      action: action.success ? action.data : "",
      exercise: formText(req.query.exercise).slice(0,200),
    },
    error: issue.code === "invalid_union" ? "Nhập thông tin bộ lọc hợp lệ." : issue.message,
  });
}

adminRouter.get("/sql-exercises/frozen/history/exports", async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  const title = "Nhật ký xuất CSV";
  const page = frozenHistoryPage.safeParse(req.query.page);
  if (!page.success) return res.status(400).render("error", { title, message: "Số trang không hợp lệ." });
  const parsed = exportHistoryFilters.safeParse(req.query);
  if (!parsed.success) return renderExportFilterError(req, res, parsed.error, page.data);
  const filters = parsed.data;
  const { entries, hasNextPage } = await listFrozenHistoryExports(filters, page.data, PAGE_SIZE);
  return res.render("admin-frozen-sql-export-log", {
    title, page: page.data, filters, statusLabels: exportStatusLabels, kindLabels: exportKindLabels,
    roleLabels: exportRoleLabels, error: "",
    ...frozenHistoryPageLinks(filters, page.data, hasNextPage),
    entries: entries.map((entry) => ({
      ...entry, timestamp: entry.requested_at.toISOString(), localTime: deletionTime.format(entry.requested_at),
    })),
  });
});

adminRouter.get("/sql-exercises/frozen/history/exports/export.csv", async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  const parsed = exportHistoryFilters.safeParse(req.query);
  if (!parsed.success) return renderExportFilterError(req, res, parsed.error);
  const filename = "nhat-ky-xuat-csv.csv";
  if (req.method === "HEAD") return csvDownloadHeaders(res, filename).end();
  if (res.destroyed) return;
  const filters = parsed.data;
  await auditCsvExport(req.user!, { kind: "export_audit", filters }, (exportId) => sendCsv(
    res, filename, readFrozenHistoryExportBatches(filters, exportId),
    ["Người xuất", "Email người xuất", "Thời gian xuất (giờ Việt Nam)",
      "Tên bộ đã lọc", "Tên hoặc email đã lọc", "Từ ngày đã lọc", "Đến ngày đã lọc", "Trạng thái gửi",
      "Loại tệp", "Trạng thái gửi đã lọc", "Loại tệp đã lọc", "Số dòng dữ liệu", "Vai trò", "Vai trò đã lọc", "Thao tác đã lọc", "Bài SQL đã lọc", "Mã bộ đã lọc", "Mã bộ trước đã lọc"],
    (entry) => [
      entry.actor_name, entry.actor_email, deletionTime.format(entry.requested_at),
      entry.kind === "deletion_history" ? entry.filters.name ?? "" : "",
      entry.filters.admin ?? "", entry.filters.from ?? "", entry.filters.to ?? "",
      exportStatusLabels[entry.status], exportKindLabels[entry.kind],
      entry.kind === "export_audit" && entry.filters.status ? exportStatusLabels[entry.filters.status] : "",
      entry.kind === "export_audit" && entry.filters.kind ? exportKindLabels[entry.filters.kind] : "",
      entry.row_count ?? "", exportRoleLabels[entry.actor_role],
      entry.kind === "export_audit" && entry.filters.role ? exportRoleLabels[entry.filters.role] : "",
      (entry.kind === "hidden_history" || entry.kind === "export_audit") && entry.filters.action
        ? (entry.filters.action === "regenerated" ? "Sinh lại" : "Duyệt") : "",
      entry.kind === "hidden_history" || entry.kind === "export_audit" ? entry.filters.exercise ?? "" : "",
      entry.kind === "hidden_history" ? entry.filters.dataset ?? "" : "",
      entry.kind === "hidden_history" ? entry.filters.previous ?? "" : "",
    ],
  ));
});

async function renderFrozenSqlDatasetUsage(req: Request, res: Response, error = "") {
  res.set("Cache-Control", "private, no-store");
  const id = frozenDatasetId.safeParse(req.params.datasetId);
  const result = id.success ? await getFrozenSqlDatasetUsage(id.data) : null;
  if (!result) return res.status(404).render("error", { title: "404", message: "Không tìm thấy bộ dữ liệu đã lưu." });
  const usages = result.usages.map((usage) => {
    const route = "/admin/courses/" + usage.course_id + "/lessons/" + usage.lesson_id;
    const draft = usage.version === "draft";
    const anchor = usage.seeded ? "seeded" : usage.exercise_id ?? "new-" + usage.position;
    return {
      courseTitle: usage.course_title, lessonTitle: usage.lesson_title,
      exerciseTitle: usage.exercise_title || "Bài tập " + usage.position,
      position: usage.position, seeded: usage.seeded,
      state: draft ? "Bản nháp" : usage.active ? "Đang chấm" : "Đã lưu · Chưa hiển thị",
      href: draft ? route + "/edit#sql-draft-" + anchor
        : route + "/preview?version=published#sql-preview-" + usage.lesson_id + "-" + anchor,
    };
  });
  return res.render("admin-frozen-sql-usage", { title: "Bài SQL dùng bộ ẩn", dataset: result.dataset, usages, error });
}

adminRouter.get("/sql-exercises/frozen/:datasetId/usage", (req, res) => renderFrozenSqlDatasetUsage(req, res));

adminRouter.post("/sql-exercises/frozen/:datasetId/delete", async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  const id = frozenDatasetId.safeParse(req.params.datasetId);
  if (!id.success) return res.status(404).render("error", { title: "404", message: "Không tìm thấy bộ dữ liệu đã lưu." });
  if (req.body?.confirmDelete !== "yes") {
    return renderFrozenSqlDatasetUsage(req, res.status(400), "Hãy bấm Xác nhận xóa để tiếp tục.");
  }
  const outcome = await removeUnusedFrozenSqlDataset(id.data, req.user!);
  if (outcome === "missing") return res.status(404).render("error", { title: "404", message: "Không tìm thấy bộ dữ liệu đã lưu." });
  if (outcome === "in-use") {
    return renderFrozenSqlDatasetUsage(req, res.status(409), "Bộ này vẫn còn gắn với bài SQL. Hãy gỡ khỏi các bài đang dùng trước khi xóa.");
  }
  removeSqlPreview(id.data.toLowerCase());
  return res.redirect(303, "/admin/courses?frozenDeleted=1");
});

adminRouter.post("/sql-exercises/frozen/:datasetId/name", async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  const id = frozenDatasetId.safeParse(req.params.datasetId);
  const name = frozenDatasetName.safeParse(formText(req.body?.name));
  if (!id.success) return res.status(404).json({ error: "Không tìm thấy bộ dữ liệu đã lưu." });
  if (!name.success) return res.status(400).json({ error: name.error.issues[0].message });
  const saved = await renameFrozenSqlDataset(id.data, name.data);
  return saved ? res.json({ name: saved }) : res.status(404).json({ error: "Không tìm thấy bộ dữ liệu đã lưu." });
});

async function sendFrozenPreview(res: Response, datasetId: string, answer?: string) {
  const id = frozenDatasetId.safeParse(datasetId);
  const snapshot = id.success ? await getFrozenSqlSnapshot(id.data) : undefined;
  if (!snapshot) return res.status(404).json({ error: "Không tìm thấy bộ dữ liệu đã lưu." });
  if (res.destroyed) return;
  const cancelled = new AbortController();
  res.once("close", () => cancelled.abort());
  try {
    const { tables, tableCount, answer: result } = await previewFrozenLabSql(snapshot, answer, cancelled.signal);
    return res.json({ tables, tableCount, answer: result });
  } catch (error) {
    if (res.destroyed) return;
    if (error instanceof SqlGraderUnavailable) return res.status(error.status).json({ error: error.message });
    throw error;
  }
}

adminRouter.post("/sql-exercises/frozen/:datasetId/preview", (req, res) => {
  res.set("Cache-Control", "private, no-store");
  const input = boundedText("câu SQL đáp án", 8000).safeParse(req.body?.answer);
  if (!input.success) return res.status(400).json({ error: "Câu SQL đáp án không hợp lệ." });
  return sendFrozenPreview(res, req.params.datasetId, input.data.trim() || undefined);
});

function readSeededFrozenIds(value: unknown, lesson: ManagedLesson) {
  if (value === undefined) {
    return lesson.draft_content?.sqlFrozenCaseIds ?? lesson.sql_frozen_cases?.map(({ id }) => id) ?? [];
  }
  if (typeof value !== "string") return undefined;
  let payload: unknown;
  try { payload = JSON.parse(value); } catch { return undefined; }
  const parsed = frozenSqlCaseIdsInput.safeParse(payload);
  return parsed.success ? parsed.data : undefined;
}

async function readLessonForm(req: Request, publish: boolean, current?: ManagedLesson) {
  const published = current?.sql_exercise ?? [];
  const saved = current?.draft_content?.sqlExercises ?? [];
  const encoded = req.body?.sqlExercises ?? (published.length || saved.length ? null : undefined);
  const seeded = current ? getSeededSqlExercise(current.sql_fixture_key) : undefined;
  const selectedCount = lessonRandomCountInput.safeParse(seeded ? req.body?.sqlRandomCaseCount : undefined);
  const seedCount = current && seeded ? current.sql_random_case_count ?? randomSqlCaseCount(seeded) : undefined;
  const sqlRandomCaseCount = seeded
    ? (selectedCount.success ? selectedCount.data : undefined) ?? current?.draft_content?.sqlRandomCaseCount ?? seedCount
    : undefined;
  const sqlFrozenCaseIds = seeded && current ? readSeededFrozenIds(req.body?.sqlFrozenCaseIds, current) : undefined;
  let seedFrozenError = "";
  let sqlFrozenCases: FrozenSqlCase[] = [];
  if (seeded && current) {
    if (!sqlFrozenCaseIds || sqlFrozenCaseIds.length + seeded.hiddenCases.length > maxHiddenSqlCases) {
      seedFrozenError = "Chọn tối đa " + (maxHiddenSqlCases - seeded.hiddenCases.length) + " bộ đã lưu cho bài SQL cài sẵn.";
    } else if (!await frozenSqlDatasetsExist(sqlFrozenCaseIds)) {
      seedFrozenError = "Bộ dữ liệu cố định đã lưu không còn khả dụng.";
    } else if (publish) {
      try {
        const frozen = await prepareFrozenSqlCases(sqlFrozenCaseIds, seeded.answer, current.sql_frozen_cases ?? []);
        if (frozen.cases) sqlFrozenCases = frozen.cases;
        else seedFrozenError = frozen.error;
      } catch (error) {
        if (!(error instanceof SqlGraderUnavailable)) throw error;
        seedFrozenError = error.message;
      }
    }
  }
  const prepared = await prepareSqlExercises(seeded ? undefined : encoded, publish, published, saved, current?.id);
  const values: LessonDraft = {
    title: formText(req.body?.title),
    markdown: typeof req.body?.markdown === "string" ? req.body.markdown : "",
    url: formText(req.body?.url),
    sqlExercises: prepared.values,
    sqlRandomCaseCount,
    sqlFrozenCaseIds,
  };
  const hasReading = values.markdown.trim().length > 0;
  const ytId = parseYouTubeId(values.url);
  const input = lessonDraftSchema.safeParse({
    ...values, title: values.title || (publish && !current && req.body?.intent === undefined && ytId && !hasReading ? "Bài học video" : ""),
  });
  if (!input.success || !selectedCount.success || prepared.error || seedFrozenError ||
      (publish && (!input.data.title || (values.url && !ytId) || (!hasReading && !ytId && !seeded && !prepared.exercises.length)))) {
    const error = !input.success ? input.error.issues[0].message
      : !input.data.title ? "Vui lòng nhập tên bài học."
      : !selectedCount.success ? "Chọn từ 0 đến " + maxRandomSqlCases + " bộ dữ liệu ẩn ngẫu nhiên."
      : seedFrozenError || prepared.error || (values.url && !ytId ? "Link YouTube không hợp lệ."
        : "Nhập bài đọc, video YouTube hoặc tạo bài tập SQL.");
    return { values, error, lesson: null };
  }
  const { title, markdown } = input.data;
  return { values, error: "", lesson: { title, markdown: hasReading ? markdown : null, ytId,
    exercises: prepared.exercises, sqlRandomCaseCount, sqlFrozenCases } };
}

adminRouter.post("/courses/:id/lessons", async (req, res) => {
  const course = await findCatalogItem(Number(req.params.id), "course");
  if (!course) return res.status(404).render("error", { title: "404", message: "Không tìm thấy khóa học." });
  const intent = editorIntent(req);
  const publish = intent === "publish";
  const input = await readLessonForm(req, publish);
  if (!input.lesson) return renderManage(req, res.status(400), "course", course, input);
  const { title, markdown, ytId, exercises } = input.lesson;
  const lesson = await withFrozenSqlDatasets(lessonFrozenIds(input.values), async (client) => {
    const assigned = await assignSqlExerciseIds(client, exercises);
    const { rows: [saved] } = await client.query<{ id: number }>(
      `INSERT INTO lessons (course_id, title, youtube_id, body_markdown, approved, publication_state, draft_content, sql_exercise)
       VALUES ($1,$2,$3,$4,true,$5,$6,$7) RETURNING id`,
      [course.item_id, title || "Bài học chưa đặt tên", publish ? ytId : null, publish ? markdown : null,
        publish ? "published" : "draft", publish ? null : input.values, assigned ? JSON.stringify(assigned) : null],
    );
    return saved;
  });
  if (!lesson) return renderManage(req, res.status(409), "course", course, {
    values: input.values, error: frozenDatasetRemovedError,
  });
  const url = "/admin/courses/" + course.item_id;
  res.redirect(303, url + (intent === "preview" ? "/lessons/" + lesson.id + "/preview" :
    publish ? "?added=1#bai-hoc" : "?lessonDraft=1#bai-hoc"));
});

const lessonIdSchema = z.number().int().positive().max(2147483647);

async function findManagedLesson(req: Request, res: Response) {
  const course = await findCatalogItem(Number(req.params.id), "course");
  const id = lessonIdSchema.safeParse(Number(req.params.lessonId));
  if (course && id.success) {
    const [lesson] = await query<ManagedLesson>(
      `SELECT id, title, body_markdown, youtube_id, sql_fixture_key, sql_random_case_count, sql_frozen_cases,
              approved, publication_state, draft_content, sql_exercise
        FROM lessons WHERE course_id = $1 AND id = $2`,
      [course.item_id, id.data],
    );
    if (lesson) {
      res.locals.seededFixedCaseCount = getSeededSqlExercise(lesson.sql_fixture_key)?.hiddenCases.length ?? 0;
      return { course, lesson };
    }
  }
  res.status(404).render("error", { title: "404", message: "Không tìm thấy bài học trong khóa này." });
  return null;
}

interface ManagedLesson {
  id: number;
  title: string;
  body_markdown: string | null;
  youtube_id: string | null;
  sql_fixture_key: string | null;
  sql_random_case_count: number | null;
  sql_frozen_cases: FrozenSqlCase[] | null;
  approved: boolean;
  publication_state: PublicationState;
  draft_content: LessonDraft | null;
  sql_exercise: PublishedSqlExercise[] | null;
}

adminRouter.post("/courses/:id/lessons/:lessonId/sql-random-preview", async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  const item = await findManagedLesson(req, res);
  if (!item) return;
  const exercise = getSeededSqlExercise(item.lesson.sql_fixture_key);
  if (!exercise?.randomSetup) return res.status(404).json({ error: "Bài học này chưa có bộ sinh dữ liệu cài sẵn." });
  const count = randomSqlPreviewCount.safeParse(req.body?.randomCaseCount);
  if (!count.success) return res.status(400).json({ error: "Chọn từ 1 đến " + maxRandomSqlCases + " bộ dữ liệu ngẫu nhiên để xem trước." });
  return sendSqlRandomPreviews(res, req.user!.id, count.data, exercise.randomSetup, exercise.answer);
});

adminRouter.post("/courses/:id/lessons/:lessonId/sql-frozen-preview/:datasetId", async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  const item = await findManagedLesson(req, res);
  if (!item) return;
  const exercise = getSeededSqlExercise(item.lesson.sql_fixture_key);
  if (!exercise) return res.status(404).json({ error: "Không tìm thấy bài tập SQL cài sẵn." });
  return sendFrozenPreview(res, req.params.datasetId, exercise.answer);
});

const importedReviewRoute = "/courses/:id/lessons/:lessonId/hidden-review/:datasetId";
const hiddenHistoryDatasetId = z.string().transform(formText).pipe(
  z.union([z.literal(""), z.string().uuid("Nhập mã bộ UUID đầy đủ và hợp lệ.")]),
).default("").transform(value => value.toLowerCase());
const hiddenHistoryFilters = z.object({
  admin: historyAdminFilter,
  action: z.enum(["", "regenerated", "approved"], {
    errorMap: () => ({ message: "Chọn thao tác hợp lệ." }),
  }).default(""),
  exercise: boundedText("Tên bài SQL", 200).default("").transform(formText),
  dataset: hiddenHistoryDatasetId,
  previous: hiddenHistoryDatasetId,
  ...frozenHistoryDateRange,
}).refine(historyDatesInOrder, historyDateOrderError);

adminRouter.get("/sql-exercises/hidden-history", async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  const parsedPage = frozenHistoryPage.safeParse(req.query.page);
  const parsed = hiddenHistoryFilters.safeParse(req.query);
  const page = parsedPage.success ? parsedPage.data : 1;
  const filters: z.infer<typeof hiddenHistoryFilters> = parsed.success ? parsed.data : {
    admin: formText(req.query.admin).slice(0,254), action: "", exercise: formText(req.query.exercise).slice(0,200),
    from: formText(req.query.from).slice(0,10), to: formText(req.query.to).slice(0,10),
    dataset: formText(req.query.dataset).slice(0,36), previous: formText(req.query.previous).slice(0,36),
  };
  const error = !parsedPage.success ? "Số trang không hợp lệ." : !parsed.success ? parsed.error.issues[0].message : "";
  const statement = hiddenHistoryQuery(filters);
  const entries = error ? [] : await query(statement.sql + " LIMIT 41 OFFSET $8", [...statement.values,(page-1)*40]);
  if (error) res.status(400);
  res.render("admin-hidden-history", { title: "Lịch sử sinh lại và duyệt bộ ẩn",
    entries: entries.slice(0,40), page, filters, error,
    ...frozenHistoryPageLinks(filters, page, entries.length > 40),
    formatTime: (date: Date) => deletionTime.format(date),
  });
});

function hiddenHistoryQuery(filters: z.infer<typeof hiddenHistoryFilters>) {
  return { sql: `SELECT * FROM sql_hidden_review_events
      WHERE ($1 = '' OR strpos(lower(actor_name),lower($1)) > 0 OR strpos(lower(actor_email),lower($1)) > 0)
        AND ($2 = '' OR action = $2)
        AND ($3 = '' OR strpos(lower(exercise_title),lower($3)) > 0)
        AND ($4::date IS NULL OR created_at >= ($4::date::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'))
        AND ($5::date IS NULL OR created_at < (($5::date+1)::timestamp AT TIME ZONE 'Asia/Ho_Chi_Minh'))
        AND ($6::uuid IS NULL OR dataset_id = $6::uuid)
        AND ($7::uuid IS NULL OR previous_dataset_id = $7::uuid)
      ORDER BY created_at DESC,id DESC`,
    values: [filters.admin,filters.action,filters.exercise,filters.from || null,filters.to || null,
      filters.dataset || null,filters.previous || null] };
}

adminRouter.get("/sql-exercises/hidden-history/export.csv", async (req, res) => {
  res.set("Cache-Control", "private, no-store");
  const parsed = hiddenHistoryFilters.safeParse(req.query);
  if (!parsed.success) return res.status(400).render("error", { title: "Bộ lọc không hợp lệ", message: parsed.error.issues[0].message });
  const filename = "lich-su-bo-an.csv";
  if (req.method === "HEAD") return csvDownloadHeaders(res, filename).end();
  if (res.destroyed) return;
  type Event = { actor_name: string; actor_email: string; action: string; created_at: Date;
    course_title: string; lesson_title: string; exercise_title: string; dataset_id: string; previous_dataset_id: string | null };
  await auditCsvExport(req.user!, { kind: "hidden_history", filters: parsed.data }, () => sendCsv(res, filename, readFrozenHistoryBatches<Event>(hiddenHistoryQuery(parsed.data)),
    ["Quản trị viên", "Email quản trị viên", "Thao tác", "Thời gian (giờ Việt Nam)", "Khóa học", "Bài học", "Bài SQL", "Mã bộ", "Mã bộ trước"],
    entry => [entry.actor_name,entry.actor_email,entry.action === "regenerated" ? "Sinh lại" : "Duyệt",
      deletionTime.format(entry.created_at),entry.course_title,entry.lesson_title,entry.exercise_title,entry.dataset_id,entry.previous_dataset_id ?? ""],
  ));
});

async function findImportedHiddenReview(req: Request, res: Response) {
  res.set("Cache-Control", "private, no-store");
  const item = await findManagedLesson(req, res);
  if (!item) return null;
  const parsedId = frozenDatasetId.safeParse(req.params.datasetId);
  const id = parsedId.success ? parsedId.data.toLowerCase() : "";
  const draft = item.lesson.draft_content;
  const exercise = draft?.sqlExercises?.find(entry => entry.frozenCaseIds?.includes(id));
  const review = exercise && (await getImportedHiddenReviews([id])).get(id);
  if (!draft || !exercise || !review || review.lessonId !== item.lesson.id) {
    res.status(404).render("error", { title: "404", message: "Không tìm thấy bộ ẩn tự sinh trong bản nháp của bài này." });
    return null;
  }
  const edit = "/admin/courses/" + item.course.item_id + "/lessons/" + item.lesson.id + "/edit";
  const reviewBase = "/admin/courses/" + item.course.item_id + "/lessons/" + item.lesson.id + "/hidden-review/";
  const key = importedHiddenReviewKey(exercise.setup, exercise.answer);
  return { id, draft, exercise, key, edit, reviewBase, lessonId: item.lesson.id, approved: key === review.key };
}

function signImportedHiddenPreview(id: string, key: string, userId: number, expires: number) {
  return createHmac("sha256", env.jwtSecret).update(JSON.stringify(["hidden-import-review", id, key, userId, expires])).digest("hex");
}

adminRouter.get(importedReviewRoute, async (req, res) => {
  const item = await findImportedHiddenReview(req, res);
  if (item) return renderImportedHiddenReview(req, res, item);
});

async function renderImportedHiddenReview(
  req: Request, res: Response, item: NonNullable<Awaited<ReturnType<typeof findImportedHiddenReview>>>, actionError = "",
) {
  const snapshot = await getFrozenSqlSnapshot(item.id);
  const data = {
    title: "Duyệt bộ dữ liệu ẩn tự sinh", item, proof: "", error: "", actionError,
    preview: null as Awaited<ReturnType<typeof previewFrozenLabSql>> | null,
  };
  if (!snapshot) {
    return res.status(404).render("admin-import-hidden-review", { ...data, error: "Bộ dữ liệu vừa bị xóa." });
  }
  const cancelled = new AbortController();
  res.once("close", () => cancelled.abort());
  try {
    data.preview = await previewFrozenLabSql(snapshot, item.exercise.answer, cancelled.signal);
    if (res.destroyed) return;
    const checked = await checkSqlExerciseReference({
      setup: item.exercise.setup, answer: item.exercise.answer,
      frozenCaseIds: [item.id], hiddenSetups: [], randomCaseCount: 0, randomSetup: "",
    }, undefined, true);
    if ("error" in checked) data.error = checked.error;
    else if (!data.preview.answer || data.preview.answer.error) data.error = "Chưa xem được kết quả đáp án của bộ này.";
    else {
      const expires = Date.now() + 15 * 60_000;
      data.proof = expires + "." + signImportedHiddenPreview(item.id, item.key, req.user!.id, expires);
    }
    return res.render("admin-import-hidden-review", data);
  } catch (error) {
    if (res.destroyed) return;
    if (error instanceof SqlGraderUnavailable) {
      return res.status(error.status).render("admin-import-hidden-review", { ...data, error: error.message });
    }
    throw error;
  }
}

adminRouter.post(importedReviewRoute, async (req, res) => {
  const item = await findImportedHiddenReview(req, res);
  if (!item) return;
  const proof = typeof req.body?.proof === "string" ? /^(\d{13})\.([a-f0-9]{64})$/u.exec(req.body.proof) : null;
  const expires = proof && Number(proof[1]);
  const userId = req.user!.id;
  if (!proof || !expires || expires < Date.now() || !timingSafeEqual(
    Buffer.from(proof[2], "hex"), Buffer.from(signImportedHiddenPreview(item.id, item.key, userId, expires), "hex"),
  ) || !await approveImportedHiddenCase(item.id, item.lessonId, item.key, userId, item.draft)) {
    return res.status(409).render("error", { title: "Chưa duyệt được bộ ẩn",
      message: "Bản nháp đã thay đổi hoặc phiên xem trước đã hết hạn. Hãy mở lại phần xem trước để duyệt." });
  }
  return res.redirect(303, item.edit + "#import-hidden-reviews");
});

adminRouter.post(importedReviewRoute + "/regenerate", async (req, res) => {
  const item = await findImportedHiddenReview(req, res);
  if (!item) return;
  const previous = await getFrozenSqlSnapshot(item.id);
  if (!previous) {
    return res.status(404).render("error", { title: "404", message: "Bộ dữ liệu vừa bị xóa." });
  }
  const cancelled = new AbortController();
  res.once("close", () => cancelled.abort());
  const result = await createImportedHiddenSnapshot(item.exercise.setup.trim(), item.exercise.answer.trim(), cancelled.signal, previous);
  if (res.destroyed) return;
  if ("error" in result) return renderImportedHiddenReview(req, res.status(result.status), item, result.error);

  const id = randomUUID();
  const draft = { ...item.draft, sqlExercises: item.draft.sqlExercises?.map(exercise => exercise === item.exercise
    ? { ...exercise, frozenCaseIds: exercise.frozenCaseIds?.map(existing => existing === item.id ? id : existing) }
    : exercise) };
  const replaced = await withFrozenSqlDatasets([item.id], async client => {
    const updated = await client.query(
      `UPDATE lessons SET draft_content = $2, admin_edited = true
         WHERE id = $1 AND draft_content IS NOT DISTINCT FROM $3::jsonb RETURNING id`,
      [item.lessonId, draft, item.draft],
    );
    if (!updated.rowCount) return false;
    await storeImportedHiddenCase(client, id, req.user!.id, item.lessonId, result.snapshot);
    await recordHiddenReviewEvent(client, "regenerated", id, item.id, item.lessonId, req.user!.id);
    return true;
  });
  if (!replaced) {
    return res.status(409).render("error", { title: "Bản nháp đã thay đổi",
      message: "Hãy mở lại bài học để xem bộ ẩn đang được gắn." });
  }
  return res.redirect(303, item.reviewBase + id);
});

const frozenDatasetRemovedError = "Có bộ ẩn cố định vừa bị xóa. Hãy bỏ bộ đó hoặc chọn bộ khác trước khi lưu.";

function lessonFrozenIds(values: LessonDraft) {
  const ids = values.sqlFrozenCaseIds ?? values.sqlExercises?.flatMap(({ frozenCaseIds }) => frozenCaseIds ?? []) ?? [];
  return [...new Set(ids)];
}

function lessonFrozenNames(values: LessonDraft) {
  return frozenSqlDatasetNames(lessonFrozenIds(values));
}

async function renderLessonEditor(res: Response, course: NonNullable<Awaited<ReturnType<typeof findCatalogItem>>>,
  lesson: ManagedLesson, values: LessonDraft, error = "") {
  const saved = lesson.draft_content;
  const [frozenNames, reviews] = await Promise.all([lessonFrozenNames(values), getImportedHiddenReviews(saved ? lessonFrozenIds(saved) : [])]);
  const importedReviews = (saved?.sqlExercises ?? []).flatMap((exercise, index) => (exercise.frozenCaseIds ?? [])
    .filter(id => reviews.get(id)?.lessonId === lesson.id)
    .map(id => ({ id, title: exercise.title || "Bài SQL " + (index + 1),
      approved: reviews.get(id)?.key === importedHiddenReviewKey(exercise.setup, exercise.answer) })));
  return res.render("admin-lesson-edit", {
    title: "Sửa bài học", course, lesson, values, error, frozenNames, importedReviews, editRevision: lessonEditRevision(lesson),
  });
}

function lessonEditRevision(lesson: ManagedLesson) {
  return createHash("sha256").update(JSON.stringify([
    lesson.draft_content, lesson.sql_exercise, lesson.publication_state,
    lesson.title, lesson.body_markdown, lesson.youtube_id, lesson.sql_random_case_count, lesson.sql_frozen_cases,
  ])).digest("hex");
}

function editableLesson(lesson: ManagedLesson, publishedOnly = false) {
  const seeded = getSeededSqlExercise(lesson.sql_fixture_key);
  const values: LessonDraft = (!publishedOnly && lesson.draft_content) || {
    title: lesson.title, markdown: lesson.body_markdown || "",
    url: lesson.youtube_id ? "https://youtu.be/" + lesson.youtube_id : "",
    sqlExercises: editableSqlExercises(lesson.sql_exercise),
  };
  return seeded ? { ...values, sqlRandomCaseCount: values.sqlRandomCaseCount ??
    lesson.sql_random_case_count ?? randomSqlCaseCount(seeded),
    sqlFrozenCaseIds: values.sqlFrozenCaseIds ?? lesson.sql_frozen_cases?.map(({ id }) => id) ?? [],
  } : values;
}

adminRouter.get("/courses/:id/lessons/:lessonId/edit", async (req, res) => {
  const item = await findManagedLesson(req, res);
  if (!item) return;
  const { course, lesson } = item;
  return renderLessonEditor(res, course, lesson, editableLesson(lesson));
});

adminRouter.post("/courses/:id/lessons/:lessonId/edit", async (req, res) => {
  const item = await findManagedLesson(req, res);
  if (!item) return;
  const { course, lesson } = item;
  if (req.body?.editRevision !== undefined && req.body.editRevision !== lessonEditRevision(lesson)) {
    return renderLessonEditor(res.status(409), course, lesson, editableLesson(lesson),
      "Bài học hoặc bộ dữ liệu ẩn đã thay đổi. Mẫu bên dưới đã tải lại theo bản đang lưu.");
  }
  const intent = editorIntent(req);
  const publish = intent === "publish";
  const input = await readLessonForm(req, publish, lesson);
  if (!input.lesson) return renderLessonEditor(res.status(400), course, lesson, input.values, input.error);
  const { title, markdown, ytId, exercises, sqlRandomCaseCount, sqlFrozenCases } = input.lesson;
  const updated = await withFrozenSqlDatasets(lessonFrozenIds(input.values), async (client) => publish
    ? await publishManagedLesson(client, course.item_id, lesson, title, markdown, ytId, exercises, sqlRandomCaseCount, sqlFrozenCases)
    : await client.query(
        `UPDATE lessons SET draft_content = $3, admin_edited = true,
                publication_state = CASE WHEN NOT approved AND publication_state = 'published'
                                         THEN 'draft' ELSE publication_state END
           WHERE course_id = $1 AND id = $2 AND draft_content IS NOT DISTINCT FROM $4::jsonb
             AND sql_exercise IS NOT DISTINCT FROM $5::jsonb AND publication_state = $6 RETURNING id`,
        [course.item_id, lesson.id, input.values, lesson.draft_content,
          lesson.sql_exercise ? JSON.stringify(lesson.sql_exercise) : null, lesson.publication_state],
      ).then(({ rowCount }) => Boolean(rowCount)));
  if (!updated) return renderLessonEditor(res.status(409), course, lesson, input.values,
    updated === undefined ? frozenDatasetRemovedError : "Bài học đã thay đổi trong lúc lưu. Tải lại trang trước khi xuất bản.");
  const url = "/admin/courses/" + course.item_id;
  res.redirect(303, url + (intent === "preview" ? "/lessons/" + lesson.id + "/preview" :
    publish ? "?lessonSaved=1#bai-hoc" : "?lessonDraft=1#bai-hoc"));
});

async function publishManagedLesson(
  client: PoolClient, courseId: number, lesson: ManagedLesson, title: string, markdown: string | null, ytId: string | null,
  exercises: Parameters<typeof assignSqlExerciseIds>[1], sqlRandomCaseCount: number | undefined, sqlFrozenCases: FrozenSqlCase[],
) {
  const assigned = await assignSqlExerciseIds(client, exercises);
  const update = await client.query(
    `UPDATE lessons SET title = $3, body_markdown = $4, youtube_id = $5, admin_edited = true,
            approved = true, publication_state = 'published', draft_content = NULL, sql_exercise = $6,
            sql_random_case_count = $9, sql_frozen_cases = $11
       WHERE course_id = $1 AND id = $2 AND sql_exercise IS NOT DISTINCT FROM $7::jsonb
         AND draft_content IS NOT DISTINCT FROM $8::jsonb AND sql_random_case_count IS NOT DISTINCT FROM $10::smallint
         AND sql_frozen_cases IS NOT DISTINCT FROM $12::jsonb`,
    [courseId, lesson.id, title, markdown, ytId, assigned ? JSON.stringify(assigned) : null,
      lesson.sql_exercise ? JSON.stringify(lesson.sql_exercise) : null, lesson.draft_content,
      sqlRandomCaseCount ?? null, lesson.sql_random_case_count, sqlFrozenCases.length ? JSON.stringify(sqlFrozenCases) : null,
      lesson.sql_frozen_cases ? JSON.stringify(lesson.sql_frozen_cases) : null],
  );
  if (update.rowCount) await reconcileSqlLessonCompletion(client, lesson.id, assigned);
  return Boolean(update.rowCount);
}

function renderContentPreview(
  res: Response,
  course: NonNullable<Awaited<ReturnType<typeof findCatalogItem>>>,
  lessons: ManagedLesson[],
  singleLesson = false,
  publishedOnly = false,
) {
  const draft = publishedOnly ? course : { ...course, ...course.draft_content };
  const previewCourse = { ...draft, title: draft.title || "Khóa học chưa đặt tên" };
  const previewLessons = lessons.map((lesson) => {
    const values = editableLesson(lesson, publishedOnly);
    const seeded = getSeededSqlExercise(lesson.sql_fixture_key);
    const reading = lesson.sql_fixture_key || values.sqlExercises?.length
      ? splitSqlLessonAnswer(values.markdown).lesson : values.markdown;
    const exercises = (values.sqlExercises ?? []).map(({ id, title, prompt, guidance, hints }, index) => ({
      anchor: id ?? "new-" + (index + 1),
      title: title || "Bài tập " + (index + 1), prompt, guidance, hints: splitSqlExerciseHints(hints),
    }));
    if (seeded && !exercises.length) exercises.push({ anchor: "seeded", title: seeded.title, prompt: seeded.prompt,
      guidance: seeded.guidance, hints: seeded.hints });
    return {
      id: lesson.id, title: values.title || "Bài học chưa đặt tên", html: renderMd(reading),
      youtubeId: parseYouTubeId(values.url), state: lesson.publication_state, approved: lesson.approved,
      hasDraft: Boolean(lesson.draft_content),
      sqlExercises: exercises,
    };
  });
  res.set("Cache-Control", "private, no-store").render("admin-content-preview", {
    title: publishedOnly ? "Bài học đã lưu" : singleLesson ? "Xem trước bài học" : "Xem trước khóa học",
    course: previewCourse, resourceLink: courseResourceLink(previewCourse.link), lessons: previewLessons, singleLesson, publishedOnly,
  });
}

adminRouter.get("/courses/:id/preview", async (req, res) => {
  const course = await findCatalogItem(Number(req.params.id), "course");
  if (!course) return res.status(404).render("error", { title: "404", message: "Không tìm thấy khóa học." });
  const lessons = await query<ManagedLesson>(
    `SELECT id, title, body_markdown, youtube_id, sql_fixture_key, sql_random_case_count, sql_frozen_cases,
            approved, publication_state, draft_content, sql_exercise
       FROM lessons WHERE course_id = $1 ORDER BY sort_order NULLS LAST, id`,
    [course.item_id],
  );
  renderContentPreview(res, course, lessons);
});

adminRouter.get("/courses/:id/lessons/:lessonId/preview", async (req, res) => {
  const item = await findManagedLesson(req, res);
  if (item) renderContentPreview(res, item.course, [item.lesson], true, req.query.version === "published");
});

adminRouter.post("/courses/:id/lessons/:lessonId/hide", async (req, res) => {
  const item = await findManagedLesson(req, res);
  if (!item) return;
  await query(
    `UPDATE lessons SET publication_state = 'hidden'
      WHERE course_id = $1 AND id = $2 AND approved AND publication_state = 'published'`,
    [item.course.item_id, item.lesson.id],
  );
  res.redirect(303, "/admin/courses/" + item.course.item_id + "?lessonHidden=1#bai-hoc");
});

const lessonOrderSchema = z.object({
  previous: z.array(lessonIdSchema).min(2),
  order: z.array(lessonIdSchema).min(2),
}).refine(({ previous, order }) => {
  const original = new Set(previous);
  return order.length === previous.length && original.size === previous.length &&
    new Set(order).size === order.length && order.every((id) => original.has(id));
});

adminRouter.post("/courses/:id/lessons/order", async (req, res) => {
  const input = lessonOrderSchema.safeParse(req.body);
  if (!input.success) return res.status(400).json({ error: "Danh sách sắp xếp không hợp lệ." });
  const course = await findCatalogItem(Number(req.params.id), "course");
  if (!course) return res.status(404).json({ error: "Không tìm thấy khóa học." });
  const { previous, order } = input.data;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    // User IDs are positive. This key serializes reorders without taking student progress locks.
    await client.query("SELECT pg_advisory_xact_lock(0, $1)", [course.item_id]);
    const { rows } = await client.query<{ id: number }>(
      `SELECT id FROM lessons WHERE course_id = $1 AND approved
        ORDER BY sort_order NULLS LAST, id FOR UPDATE`,
      [course.item_id],
    );
    const matches = (ids: number[]) => ids.length === rows.length && ids.every((id, i) => id === rows[i].id);
    if (!matches(order) && !matches(previous)) {
      await client.query("ROLLBACK");
      return res.status(409).json({ error: "Danh sách bài học đã thay đổi. Tải lại trang rồi sắp xếp tiếp." });
    }
    if (!matches(order)) await client.query(
      `UPDATE lessons l SET sort_order = positions.position::int
         FROM unnest($2::int[]) WITH ORDINALITY AS positions(id, position)
        WHERE l.course_id = $1 AND l.id = positions.id`,
      [course.item_id, order],
    );
    await client.query("COMMIT");
    res.json({ ok: true });
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
});

adminRouter.post(
  "/docs/:id/attachments",
  adminUpload.single("file"),
  async (req, res) => {
    const id = parseInt(req.params.id, 10);
    if (!Number.isNaN(id) && req.file) {
      const original = utf8name(req.file.originalname);
      const text = await extractText(req.file.buffer, extOf(original));
      await query(
        `INSERT INTO attachments (course_id, user_id, filename, mime, size, data, extracted_text, approved)
         VALUES ($1,NULL,$2,$3,$4,$5,$6,true)`,
        [id, original, req.file.mimetype, req.file.size, req.file.buffer, text || null],
      );
      appendCatalogRow({
        title: original,
        description: text || original,
        type: "Tài liệu",
        category: "Tài liệu cộng đồng",
        instructor: "Admin",
        platform: `Khóa học #${id}`,
      }).catch((e) => console.error("[csv]", e.message));
    }
    res.redirect("/admin/docs/" + id);
  },
);

adminRouter.get("/pending", async (_req, res) => {
  const [lessons, attachments] = await Promise.all([
    query(`SELECT l.id, l.title, l.youtube_id, l.course_id, c.title AS course_title, u.email AS uploader
             FROM lessons l JOIN courses c ON c.item_id = l.course_id LEFT JOIN users u ON u.id = l.added_by
            WHERE NOT l.approved AND l.publication_state = 'published' ORDER BY l.id`),
    query(`SELECT a.id, a.filename, a.mime, a.size, a.course_id, c.title AS course_title, u.email AS uploader
             FROM attachments a JOIN courses c ON c.item_id = a.course_id LEFT JOIN users u ON u.id = a.user_id
            WHERE NOT a.approved ORDER BY a.id`),
  ]);
  res.render("admin-pending", { title: "Chờ duyệt", lessons, attachments });
});

adminRouter.post("/lessons/:id/approve", async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isNaN(id)) await query(
    "UPDATE lessons SET approved = true WHERE id = $1 AND publication_state = 'published'", [id],
  );
  res.redirect(backTo(req, "/admin/pending"));
});
adminRouter.post("/lessons/:id/delete", async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isNaN(id)) await query("DELETE FROM lessons WHERE id = $1", [id]);
  res.redirect(backTo(req, "/admin/pending"));
});
adminRouter.post("/attachments/:id/approve", async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isNaN(id)) {
    const r = await query<{ filename: string; course_id: number; extracted_text: string | null }>(
      "UPDATE attachments SET approved = true WHERE id = $1 RETURNING filename, course_id, extracted_text",
      [id],
    );
    if (r[0])
      appendCatalogRow({
        title: r[0].filename,
        description: r[0].extracted_text || r[0].filename,
        type: "Tài liệu",
        category: "Tài liệu cộng đồng",
        instructor: "Đóng góp",
        platform: `Khóa học #${r[0].course_id}`,
      }).catch((e) => console.error("[csv]", e.message));
  }
  res.redirect(backTo(req, "/admin/pending"));
});
adminRouter.post("/attachments/:id/delete", async (req, res) => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isNaN(id)) await query("DELETE FROM attachments WHERE id = $1", [id]);
  res.redirect(backTo(req, "/admin/pending"));
});
