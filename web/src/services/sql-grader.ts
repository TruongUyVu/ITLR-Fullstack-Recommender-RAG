import type { SqlComparisonData } from "./sql-exercise";

interface DisplayTable {
  fields: string[];
  fieldTypes: number[];
  rows: (string | null)[][];
  rowCount: number;
  fieldCount: number;
  hasMoreRows?: boolean;
}

export type SqlDisplayResult = {
  tables: DisplayTable[];
  tableCount: number;
  affectedRows: number;
  error?: never;
} | { error: string; code?: string; position?: number };

interface SqlRunResult {
  actual: SqlDisplayResult;
  comparisonData: SqlComparisonData | null;
}

type RandomSqlResult =
  | { state: "valid"; comparisonData: SqlComparisonData }
  | { state: "correct" | "different" | "invalid-setup" | "temporary-setup" | "large-setup" | "invalid-reference" };

interface SqlDatasetPreview {
  tables: { schema: string; name: string; sample: DisplayTable }[];
  tableCount: number;
  answer?: SqlDisplayResult;
}

type RandomSqlPreview =
  | (SqlDatasetPreview & { state: "preview"; answer: SqlDisplayResult; snapshot?: string; archive?: string;
      csvError?: "answer" | "large" | "unavailable" })
  | { state: "invalid-setup" | "temporary-setup" | "large-setup" };

export class SqlGraderUnavailable extends Error {
  constructor(readonly status: 429 | 503, message: string) {
    super(message);
  }
}

async function callSqlGrader<T>(
  endpoint: "/run" | "/random" | "/random-preview" | "/frozen" | "/frozen-preview" | "/generate-hidden",
  body: object, timeout: number, cancelled?: AbortSignal,
): Promise<T> {
  const origin = process.env.SQL_GRADER_URL || "http://127.0.0.1:8091";
  const deadline = AbortSignal.timeout(timeout);
  let response: Response;
  try {
    response = await fetch(new URL(endpoint, origin), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: cancelled ? AbortSignal.any([deadline, cancelled]) : deadline,
    });
  } catch {
    throw new SqlGraderUnavailable(503, "Dịch vụ thực hành SQL chưa sẵn sàng. Hãy thử lại.");
  }
  if (!response.ok) {
    if (response.status === 429) throw new SqlGraderUnavailable(429, "Đang xử lý các lượt chạy khác. Hãy thử lại.");
    throw new SqlGraderUnavailable(503, "Chưa thể chạy SQL lúc này. Hãy thử lại.");
  }
  return await response.json() as T;
}

export function executeLabSql(setup: string, sql: string): Promise<SqlRunResult> {
  return callSqlGrader("/run", { setup, sql }, 15000);
}

type GeneratedHiddenCase = { state: "generated"; snapshot: string } |
  { state: "invalid-setup" | "temporary-setup" | "large-setup" | "invalid-reference" | "no-distinct-case" };

export function generateHiddenLabSql(
  setup: string, referenceSql: string, cancelled: AbortSignal, previous?: Buffer,
): Promise<GeneratedHiddenCase> {
  return callSqlGrader("/generate-hidden", { setup, referenceSql, previousSnapshot: previous?.toString("base64") }, 30000, cancelled);
}

export function executeFrozenLabSql(snapshot: Buffer, sql: string): Promise<SqlRunResult> {
  return callSqlGrader("/frozen", { snapshot: snapshot.toString("base64"), sql }, 15000);
}

export function previewFrozenLabSql(snapshot: Buffer, sql?: string, cancelled?: AbortSignal): Promise<SqlDatasetPreview> {
  return callSqlGrader("/frozen-preview", { snapshot: snapshot.toString("base64"), sql }, 30000, cancelled);
}
export function executeRandomLabSql(setup: string, referenceSql: string, sql?: string): Promise<RandomSqlResult> {
  return callSqlGrader("/random", { setup, referenceSql, sql }, 30000);
}

export function previewRandomLabSql(setup: string, referenceSql: string, cancelled?: AbortSignal): Promise<RandomSqlPreview> {
  return callSqlGrader("/random-preview", { setup, referenceSql }, 30000, cancelled);
}
