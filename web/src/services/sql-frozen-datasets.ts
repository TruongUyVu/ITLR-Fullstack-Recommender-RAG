import { query } from "../db/pool";
import { executeFrozenLabSql } from "./sql-grader";
import type { SqlComparisonData } from "./sql-exercise";

export interface FrozenSqlCase {
  id: string;
  reference: SqlComparisonData;
}

export async function storeFrozenSqlDataset(id: string, owner: number, snapshot?: Buffer) {
  if (snapshot) {
    await query("INSERT INTO sql_frozen_datasets (id, owner_id, snapshot) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING",
      [id, owner, snapshot]);
  }
  const [saved] = await query<{ id: string }>("SELECT id FROM sql_frozen_datasets WHERE id = $1 AND owner_id = $2", [id, owner]);
  return saved?.id;
}

export async function frozenSqlDatasetsExist(ids: string[]): Promise<boolean> {
  if (!ids.length) return true;
  const rows = await query("SELECT id FROM sql_frozen_datasets WHERE id = ANY($1::uuid[])", [ids]);
  return rows.length === ids.length;
}

export async function getFrozenSqlSnapshot(id: string): Promise<Buffer | undefined> {
  const [dataset] = await query<{ snapshot: Buffer }>("SELECT snapshot FROM sql_frozen_datasets WHERE id = $1", [id]);
  return dataset?.snapshot;
}

export async function prepareFrozenSqlCases(ids: string[], answer: string, previous: FrozenSqlCase[] = []) {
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
