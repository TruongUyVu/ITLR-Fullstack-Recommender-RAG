import { query } from "../db/pool";
import type { RecItem } from "./recommender";

export const COURSE_LEVELS = ["Cơ bản", "Trung cấp", "Nâng cao"] as const;

export type PublicationState = "draft" | "published" | "hidden";

export function courseResourceLink(value: string | null | undefined) {
  const input = value?.trim() || "";
  if (!input || /[\s\\]/.test(input) || input.startsWith("/") && !input.startsWith("//")) return null;
  try {
    const explicit = /^[a-z][a-z\d+.-]*:\/\//i.test(input);
    const absolute = explicit ? input : "https://" + input.replace(/^\/\//, "");
    const url = new URL(absolute);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
        (!explicit && !url.hostname.includes(".") && url.hostname !== "localhost" && !url.hostname.startsWith("["))) return null;
    const youtube = url.hostname === "youtu.be" || url.hostname === "youtube.com" ||
      url.hostname.endsWith(".youtube.com");
    return { url: url.href, label: youtube ? "Mở khóa học trên YouTube" : "Mở khóa học trên website" };
  } catch {
    return null;
  }
}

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
