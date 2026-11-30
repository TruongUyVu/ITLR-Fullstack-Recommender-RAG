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

export class SqlGraderUnavailable extends Error {
  constructor(readonly status: 429 | 503, message: string) {
    super(message);
  }
}

export async function executeLabSql(setup: string, sql: string): Promise<SqlRunResult> {
  const origin = process.env.SQL_GRADER_URL || "http://127.0.0.1:8091";
  let response: Response;
  try {
    response = await fetch(new URL("/run", origin), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ setup, sql }),
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw new SqlGraderUnavailable(503, "Dịch vụ thực hành SQL chưa sẵn sàng. Hãy thử lại.");
  }
  if (!response.ok) {
    if (response.status === 429) throw new SqlGraderUnavailable(429, "Đang xử lý các lượt chạy khác. Hãy thử lại.");
    throw new SqlGraderUnavailable(503, "Chưa thể chạy SQL lúc này. Hãy thử lại.");
  }
  return await response.json() as SqlRunResult;
}
