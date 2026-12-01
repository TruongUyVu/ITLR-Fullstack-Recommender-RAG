import { randomUUID } from "node:crypto";

const lifetime = 15 * 60 * 1000;
const maxArchiveBytes = 9 * 1024 * 1024;
const capacity = 64 * 1024 * 1024;
const maxFiles = 256;
const archives = new Map<string, { owner: number; number: number; content: Buffer; expires: number }>();
let used = 0;

function remove(id: string) {
  const entry = archives.get(id);
  if (entry && archives.delete(id)) used -= entry.content.length;
}

function removeExpired(now: number) {
  for (const [id, entry] of archives) {
    if (entry.expires > now) break;
    remove(id);
  }
}

setInterval(() => removeExpired(Date.now()), 60_000).unref();

export function storeSqlPreviewDownload(owner: number, number: number, archive: string): string | undefined {
  if (!archive || archive.length > Math.ceil(maxArchiveBytes / 3) * 4) return undefined;
  const content = Buffer.from(archive, "base64");
  if (!content.length || content.length > maxArchiveBytes) return undefined;
  const now = Date.now();
  removeExpired(now);
  while (used + content.length > capacity || archives.size >= maxFiles) {
    const oldest = archives.keys().next().value;
    if (!oldest) return undefined;
    remove(oldest);
  }
  const id = randomUUID();
  archives.set(id, { owner, number, content, expires: now + lifetime });
  used += content.length;
  return id;
}

export function getSqlPreviewDownload(owner: number, id: string) {
  removeExpired(Date.now());
  const archive = archives.get(id);
  return archive?.owner === owner ? archive : undefined;
}
