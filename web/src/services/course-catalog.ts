import { query } from "../db/pool";
import type { RecItem } from "./recommender";

export const COURSE_LEVELS = ["Cơ bản", "Trung cấp", "Nâng cao"] as const;

export type PublicationState = "draft" | "published" | "hidden";

export async function visibleCourseRecommendations(items: RecItem[]) {
  if (!items.length) return items;
  const rows = await query<RecItem & { publication_state: PublicationState; admin_edited: boolean }>(
    `SELECT item_id, title, type, level, description, category, topics, instructor, platform, link,
            publication_state, admin_edited
       FROM courses WHERE item_id = ANY($1::int[])`,
    [items.map((item) => item.item_id)],
  );
  const byId = new Map(rows.map((row) => [row.item_id, row]));
  return items.flatMap((item) => {
    const row = byId.get(item.item_id);
    if (!row) return [item];
    const { publication_state, admin_edited, ...metadata } = row;
    if (publication_state !== "published") return [];
    return [admin_edited ? { ...item, ...metadata } : item];
  });
}
