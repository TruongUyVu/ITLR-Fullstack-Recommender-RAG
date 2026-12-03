import type { PoolClient } from "pg";
import { createHash } from "node:crypto";
import { pool, query } from "../db/pool";
import type { AuthUser } from "../middleware/auth";
import { executeFrozenLabSql } from "./sql-grader";
import type { SqlComparisonData } from "./sql-exercise";

export interface FrozenSqlCase {
  id: string;
  reference: SqlComparisonData;
}

export interface ImportedHiddenReview {
  lessonId: number;
  key?: string;
  approvedBy?: number;
  approvedAt?: string;
}

export function importedHiddenReviewKey(setup: string, answer: string) {
  return createHash("sha256").update(JSON.stringify([setup.trim(), answer.trim()])).digest("hex");
}

export async function getImportedHiddenReviews(ids: string[]) {
  if (!ids.length) return new Map<string, ImportedHiddenReview>();
  const rows = await query<{ id: string; import_review: ImportedHiddenReview }>(
    "SELECT id, import_review FROM sql_frozen_datasets WHERE id = ANY($1::uuid[]) AND snapshot IS NOT NULL AND import_review IS NOT NULL",
    [ids],
  );
  return new Map(rows.map(row => [row.id, row.import_review]));
}

export async function storeImportedHiddenCase(client: PoolClient, id: string, owner: number, lessonId: number, snapshot: Buffer) {
  await client.query(
    "INSERT INTO sql_frozen_datasets (id, owner_id, snapshot, name, import_review) VALUES ($1,$2,$3,$4,$5)",
    [id, owner, snapshot, "Bộ ẩn tự sinh từ tài liệu", { lessonId }],
  );
}

export async function recordHiddenReviewEvent(
  client: Pick<PoolClient, "query">, action: "regenerated" | "approved", datasetId: string,
  previousId: string | null, lessonId: number, actorId: number,
) {
  await client.query(
    `INSERT INTO sql_hidden_review_events
      (action,dataset_id,previous_dataset_id,actor_id,actor_name,actor_email,course_id,course_title,lesson_id,lesson_title,exercise_title)
     SELECT $1,$2::uuid,$3::uuid,u.id,u.name,u.email,c.item_id,COALESCE(c.draft_content->>'title',c.title),
            l.id,COALESCE(l.draft_content->>'title',l.title),
            COALESCE(NULLIF(e.value->>'title',''),'Bài SQL ' || e.position::text)
       FROM lessons l JOIN courses c ON c.item_id=l.course_id JOIN users u ON u.id=$5
       CROSS JOIN LATERAL jsonb_array_elements(l.draft_content->'sqlExercises') WITH ORDINALITY e(value,position)
      WHERE l.id=$4 AND e.value->'frozenCaseIds' @> jsonb_build_array($2::uuid::text)`,
    [action,datasetId,previousId,lessonId,actorId],
  );
}

export async function approveImportedHiddenCase(id: string, lessonId: number, key: string, actorId: number, draft: object) {
  return inDatasetTransaction(async client => {
  const locked = await client.query("SELECT id FROM lessons WHERE id=$1 AND draft_content IS NOT DISTINCT FROM $2::jsonb FOR UPDATE", [lessonId,draft]);
  if (!locked.rowCount) return false;
  const { rows } = await client.query(
    `UPDATE sql_frozen_datasets AS d
       SET import_review = jsonb_build_object('lessonId', l.id, 'key', $3::text, 'approvedBy', $4::int, 'approvedAt', clock_timestamp())
      FROM lessons AS l
     WHERE d.id = $1 AND d.snapshot IS NOT NULL AND d.import_review->>'lessonId' = l.id::text
       AND l.id = $2 AND l.draft_content IS NOT DISTINCT FROM $5::jsonb
     RETURNING d.id`,
    [id, lessonId, key, actorId, draft],
  );
  if (rows.length) await recordHiddenReviewEvent(client, "approved", id, null, lessonId, actorId);
  return Boolean(rows.length);
  });
}

export async function storeFrozenSqlDataset(id: string, owner: number, snapshot?: Buffer) {
  if (snapshot) {
    await query("INSERT INTO sql_frozen_datasets (id, owner_id, snapshot) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING",
      [id, owner, snapshot]);
  }
  const [saved] = await query<{ id: string }>(
    "SELECT id FROM sql_frozen_datasets WHERE id = $1 AND owner_id = $2 AND snapshot IS NOT NULL", [id, owner],
  );
  return saved?.id;
}

export async function frozenSqlDatasetsExist(ids: string[]): Promise<boolean> {
  if (!ids.length) return true;
  const rows = await query("SELECT id FROM sql_frozen_datasets WHERE id = ANY($1::uuid[]) AND snapshot IS NOT NULL", [ids]);
  return rows.length === ids.length;
}

export async function frozenSqlDatasetNames(ids: string[]) {
  if (!ids.length) return {};
  const datasets = await query<{ id: string; name: string }>(
    "SELECT id, name FROM sql_frozen_datasets WHERE id = ANY($1::uuid[]) AND name IS NOT NULL AND snapshot IS NOT NULL", [ids],
  );
  return Object.fromEntries(datasets.map(({ id, name }) => [id, name]));
}

export async function listFrozenSqlDatasets(search: string, offset: number) {
  const pageSize = 25;
  const rows = await query<{ id: string; name: string | null; pending: boolean }>(
    `SELECT id, name, import_review IS NOT NULL AND import_review->>'key' IS NULL AS pending FROM sql_frozen_datasets
      WHERE snapshot IS NOT NULL AND ($1 = '' OR strpos(lower(name), lower($1)) > 0 OR starts_with(id::text, lower($1)))
      ORDER BY lower(name) NULLS LAST, id LIMIT $2 OFFSET $3`, [search, pageSize + 1, offset],
  );
  return {
    datasets: rows.slice(0, pageSize),
    previousOffset: offset ? Math.max(0, offset - pageSize) : null,
    nextOffset: rows.length > pageSize ? offset + pageSize : null,
  };
}

interface FrozenSqlUsage {
  version: "saved" | "draft";
  position: number;
  exercise_id: number | null;
  exercise_title: string;
  seeded: boolean;
  course_id: number;
  course_title: string;
  lesson_id: number;
  lesson_title: string;
  active: boolean;
}

export async function getFrozenSqlDatasetUsage(id: string) {
  const [dataset] = await query<{ id: string; name: string | null }>(
    "SELECT id, name FROM sql_frozen_datasets WHERE id = $1 AND snapshot IS NOT NULL", [id],
  );
  if (!dataset) return null;
  const usages = await query<FrozenSqlUsage>(
    `SELECT u.version, u.position, u.exercise_id, u.exercise_title, u.seeded,
            c.item_id AS course_id,
            CASE WHEN u.version = 'draft' THEN coalesce(nullif(c.draft_content->>'title', ''), c.title)
                 ELSE c.title END AS course_title,
            l.id AS lesson_id,
            CASE WHEN u.version = 'draft' THEN coalesce(nullif(l.draft_content->>'title', ''), l.title)
                 ELSE l.title END AS lesson_title,
            l.approved AND l.publication_state = 'published' AND c.publication_state = 'published' AS active
       FROM lessons l JOIN courses c ON c.item_id = l.course_id
       JOIN LATERAL (
         SELECT 'saved' AS version, e.ordinality::int AS position, (e.value->>'id')::int AS exercise_id,
                e.value->>'title' AS exercise_title, false AS seeded
           FROM jsonb_array_elements(l.sql_exercise) WITH ORDINALITY e
          WHERE e.value->'frozenCases' @> jsonb_build_array(jsonb_build_object('id', $1::text))
         UNION ALL
         SELECT 'draft', e.ordinality::int, (e.value->>'id')::int, e.value->>'title', false
           FROM jsonb_array_elements(l.draft_content->'sqlExercises') WITH ORDINALITY e
          WHERE e.value->'frozenCaseIds' @> jsonb_build_array($1::text)
         UNION ALL
         SELECT 'saved', 1, NULL, 'Bài tập tự thực hành', true
          WHERE l.sql_fixture_key IS NOT NULL AND coalesce(jsonb_array_length(l.sql_exercise), 0) = 0
            AND l.sql_frozen_cases @> jsonb_build_array(jsonb_build_object('id', $1::text))
         UNION ALL
         SELECT 'draft', 1, NULL, 'Bài tập tự thực hành', true
          WHERE l.sql_fixture_key IS NOT NULL AND l.draft_content->'sqlFrozenCaseIds' @> jsonb_build_array($1::text)
       ) u ON true
      WHERE c.type = 'Khóa học'
      ORDER BY u.version DESC, active DESC, course_title, c.item_id, l.sort_order NULLS LAST, l.id, u.position`, [dataset.id],
  );
  return { dataset, usages };
}

async function inDatasetTransaction<T>(operation: (client: PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN ISOLATION LEVEL READ COMMITTED");
    const result = await operation(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

export async function withFrozenSqlDatasets<T>(ids: string[], write: (client: PoolClient) => Promise<T>) {
  return inDatasetTransaction(async (client) => {
    if (ids.length) {
      const locked = await client.query(
        "SELECT id FROM sql_frozen_datasets WHERE id = ANY($1::uuid[]) AND snapshot IS NOT NULL ORDER BY id FOR KEY SHARE", [ids],
      );
      if (locked.rowCount !== ids.length) return undefined;
    }
    return write(client);
  });
}

interface FrozenDatasetDeletion {
  dataset_id: string;
  dataset_name: string | null;
  deleted_by_name: string;
  deleted_by_email: string;
  deleted_at: Date;
}

export const frozenDeletionHistoryTimeZone = "Asia/Ho_Chi_Minh";

type FrozenDatasetDeletionFilters = { name: string; admin: string; from: string; to: string };

export const frozenHistoryExportKinds = ["deletion_history", "export_audit", "study_progress", "hidden_history"] as const;
type FrozenHistoryExportKind = (typeof frozenHistoryExportKinds)[number];
type FrozenHistoryExportStatus = "started" | "completed" | "interrupted";
type FrozenHistoryExportFilters = {
  admin: string; from: string; to: string; status: FrozenHistoryExportStatus | ""; kind: FrozenHistoryExportKind | "";
  role: AuthUser["role"] | "";
  action: "" | "regenerated" | "approved";
  exercise: string;
};
type FrozenHistoryExportRequest =
  | { kind: "deletion_history"; filters: FrozenDatasetDeletionFilters }
  | { kind: "export_audit"; filters: FrozenHistoryExportFilters }
  | { kind: "study_progress"; filters: Record<string, never> }
  | { kind: "hidden_history"; filters: { admin: string; action: "" | "regenerated" | "approved"; exercise: string; from: string; to: string; dataset?: string; previous?: string } };

type FrozenHistoryExport = FrozenHistoryExportRequest & {
  actor_name: string;
  actor_email: string;
  actor_role: AuthUser["role"];
  requested_at: Date;
  status: FrozenHistoryExportStatus;
  row_count: string | null;
};

function frozenHistoryExportQuery({ admin, from, to, status, kind, role, action, exercise }: FrozenHistoryExportFilters, excludeId: string | null = null) {
  return {
    sql: `SELECT actor_name, actor_email, COALESCE(actor_role, 'admin') AS actor_role,
                 filters, requested_at, status, export_kind AS kind, row_count::text AS row_count
            FROM sql_frozen_history_exports
           WHERE ($1 = '' OR strpos(lower(actor_name), lower($1)) > 0 OR strpos(lower(actor_email), lower($1)) > 0)
             AND ($2::date IS NULL OR requested_at >= ($2::date::timestamp AT TIME ZONE $5::text))
             AND ($3::date IS NULL OR requested_at < (($3::date + 1)::timestamp AT TIME ZONE $5::text))
             AND ($4 = '' OR status = $4)
             AND ($6 = '' OR export_kind = $6)
             AND ($7::uuid IS NULL OR id <> $7::uuid)
             AND ($8 = '' OR COALESCE(actor_role, 'admin') = $8)
             AND ($9 = '' OR (export_kind = 'hidden_history' AND filters->>'action' = $9))
             AND ($10 = '' OR (export_kind = 'hidden_history' AND strpos(lower(coalesce(filters->>'exercise','')),lower($10)) > 0))
           ORDER BY requested_at DESC, id DESC`,
    values: [admin, from || null, to || null, status, frozenDeletionHistoryTimeZone, kind, excludeId, role, action, exercise],
  };
}

export async function listFrozenHistoryExports(filters: FrozenHistoryExportFilters, page: number, pageSize: number) {
  const { sql, values } = frozenHistoryExportQuery(filters);
  const rows = await query<FrozenHistoryExport>(sql + " LIMIT $11 OFFSET $12", [...values, pageSize + 1, (page - 1) * pageSize]);
  return { entries: rows.slice(0, pageSize), hasNextPage: rows.length > pageSize };
}

export function readFrozenHistoryExportBatches(filters: FrozenHistoryExportFilters, excludeId: string) {
  return readFrozenHistoryBatches<FrozenHistoryExport>(frozenHistoryExportQuery(filters, excludeId));
}

export async function auditCsvExport(
  actor: Pick<AuthUser, "id" | "name" | "email" | "role">,
  { kind, filters }: FrozenHistoryExportRequest,
  send: (exportId: string) => Promise<number | null>,
) {
  const [entry] = await query<{ id: string }>(
    `INSERT INTO sql_frozen_history_exports (actor_id, actor_name, actor_email, export_kind, filters, actor_role)
     VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [actor.id, actor.name, actor.email, kind, filters, actor.role],
  );
  let rowCount: number | null = null;
  try {
    rowCount = await send(entry.id);
  } finally {
    await query("UPDATE sql_frozen_history_exports SET status = $2, row_count = $3 WHERE id = $1 AND status = 'started'",
      [entry.id, rowCount === null ? "interrupted" : "completed", rowCount]);
  }
}

function frozenDatasetDeletionQuery({ name, admin, from, to }: FrozenDatasetDeletionFilters) {
  return {
    sql: `SELECT dataset_id, dataset_name, deleted_by_name, deleted_by_email, deleted_at
            FROM sql_frozen_dataset_deletions
           WHERE ($1 = '' OR strpos(lower(coalesce(dataset_name, 'Bộ chưa đặt tên')), lower($1)) > 0)
             AND ($2 = '' OR strpos(lower(deleted_by_name), lower($2)) > 0 OR strpos(lower(deleted_by_email), lower($2)) > 0)
             AND ($3::date IS NULL OR deleted_at >= ($3::date::timestamp AT TIME ZONE $5::text))
             AND ($4::date IS NULL OR deleted_at < (($4::date + 1)::timestamp AT TIME ZONE $5::text))
           ORDER BY deleted_at DESC, dataset_id DESC`,
    values: [name, admin, from || null, to || null, frozenDeletionHistoryTimeZone],
  };
}

export async function listFrozenDatasetDeletions(
  filters: FrozenDatasetDeletionFilters, page: number, pageSize: number,
) {
  const { sql, values } = frozenDatasetDeletionQuery(filters);
  const rows = await query<FrozenDatasetDeletion>(sql + " LIMIT $6 OFFSET $7", [...values, pageSize + 1, (page - 1) * pageSize]);
  return { deletions: rows.slice(0, pageSize), hasNextPage: rows.length > pageSize };
}

export function readFrozenDatasetDeletionBatches(filters: FrozenDatasetDeletionFilters) {
  return readFrozenHistoryBatches<FrozenDatasetDeletion>(frozenDatasetDeletionQuery(filters));
}

export async function* readFrozenHistoryBatches<Row extends object>({ sql, values }: { sql: string; values: unknown[] }) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN READ ONLY");
    await client.query("DECLARE frozen_history_csv NO SCROLL CURSOR FOR " + sql, values);
    const batchSize = 256;
    for (;;) {
      const { rows } = await client.query<Row>("FETCH FORWARD " + batchSize + " FROM frozen_history_csv");
      if (rows.length) yield rows;
      if (rows.length < batchSize) break;
    }
  } finally {
    // Ending the read-only transaction also closes its cursor after a canceled download.
    const closed = await client.query("ROLLBACK").then(() => true, () => false);
    client.release(!closed);
  }
}

export function removeUnusedFrozenSqlDataset(id: string, actor: { id: number; name: string; email: string }) {
  return inDatasetTransaction(async (client) => {
    const { rows: [dataset] } = await client.query<{ id: string; name: string | null }>(
      "SELECT id, name FROM sql_frozen_datasets WHERE id = $1 AND snapshot IS NOT NULL FOR UPDATE", [id],
    );
    if (!dataset) return "missing";
    const [{ inUse }] = (await client.query<{ inUse: boolean }>(
      `WITH target AS (
         SELECT jsonb_build_array(jsonb_build_object('id', $1::text)) AS cases, jsonb_build_array($1::text) AS ids
       )
       SELECT EXISTS (
         SELECT 1 FROM lessons l CROSS JOIN target
          WHERE l.sql_frozen_cases @> target.cases
             OR l.sql_exercise @> jsonb_build_array(jsonb_build_object('frozenCases', target.cases))
             OR l.draft_content->'sqlFrozenCaseIds' @> target.ids
             OR l.draft_content->'sqlExercises' @> jsonb_build_array(jsonb_build_object('frozenCaseIds', target.ids))
       ) AS "inUse"`, [id.toLowerCase()],
    )).rows;
    if (inUse) return "in-use";
    // Keep the identifier reserved while dropping the snapshot and its metadata.
    await client.query("UPDATE sql_frozen_datasets SET snapshot = NULL, name = NULL, owner_id = NULL WHERE id = $1", [dataset.id]);
    await client.query(
      `INSERT INTO sql_frozen_dataset_deletions (dataset_id, dataset_name, deleted_by_id, deleted_by_name, deleted_by_email)
       VALUES ($1,$2,$3,$4,$5)`, [dataset.id, dataset.name, actor.id, actor.name, actor.email],
    );
    return "removed";
  });
}

export async function renameFrozenSqlDataset(id: string, name: string) {
  const [dataset] = await query<{ name: string }>(
    "UPDATE sql_frozen_datasets SET name = $2 WHERE id = $1 AND snapshot IS NOT NULL RETURNING name", [id, name],
  );
  return dataset?.name;
}

export async function getFrozenSqlSnapshot(id: string): Promise<Buffer | undefined> {
  const [dataset] = await query<{ snapshot: Buffer }>("SELECT snapshot FROM sql_frozen_datasets WHERE id = $1 AND snapshot IS NOT NULL", [id]);
  return dataset?.snapshot;
}

export async function prepareFrozenSqlCases(ids: string[], answer: string, previous: FrozenSqlCase[] = [], allowPending = false) {
  if (!allowPending && [...(await getImportedHiddenReviews(ids)).values()].some(review => !review.key)) {
    return { error: "Hãy xem trước và duyệt bộ dữ liệu ẩn tự sinh trước khi xuất bản." };
  }
  const cases: FrozenSqlCase[] = [];
  const saved = new Map(previous.map(({ id, reference }) => [id, reference]));
  for (const [index, id] of ids.entries()) {
    const existing = saved.get(id);
    if (existing) {
      cases.push({ id, reference: existing });
      continue;
    }
    const snapshot = await getFrozenSqlSnapshot(id);
    if (!snapshot) return { error: "Bộ dữ liệu cố định đã lưu không còn khả dụng." };
    const { actual, comparisonData } = await executeFrozenLabSql(snapshot, answer);
    if (actual.error || !comparisonData?.length) {
      return { error: "Đáp án chưa trả được bảng kết quả hợp lệ trên bộ đã lưu thứ " + (index + 1) + "." };
    }
    cases.push({ id, reference: comparisonData });
  }
  return { cases };
}
