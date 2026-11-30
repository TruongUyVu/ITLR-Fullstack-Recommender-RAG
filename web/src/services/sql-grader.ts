import type { SqlComparisonData } from "./sql-exercise";

interface DisplayTable {
  fields: string[];
  fieldTypes: number[];
  rows: (string | null)[][];
  rowCount: number;
  fieldCount: number;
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

export class SqlGraderUnavailable extends Error {
  constructor(readonly status: 429 | 503, message: string) {
    super(message);
  }
}

async function callSqlGrader<T>(endpoint: "/run" | "/random", body: object, timeout: number): Promise<T> {
  const origin = process.env.SQL_GRADER_URL || "http://127.0.0.1:8091";
  let response: Response;
  try {
    response = await fetch(new URL(endpoint, origin), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeout),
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

export function executeRandomLabSql(setup: string, referenceSql: string, sql?: string): Promise<RandomSqlResult> {
  return callSqlGrader("/random", { setup, referenceSql, sql }, 30000);
}
