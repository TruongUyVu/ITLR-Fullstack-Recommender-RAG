import { randomUUID } from "node:crypto";

const lifetime = 15 * 60 * 1000;
const maxArchiveBytes = 9 * 1024 * 1024;
const maxSnapshotBytes = 12 * 1024 * 1024;
const capacity = 128 * 1024 * 1024;
const maxFiles = 256;
const archives = new Map<string, {
  owner: number; number: number; content?: Buffer; snapshot?: Buffer; size: number; expires: number;
}>();
let used = 0;

export function removeSqlPreview(id: string) {
  const entry = archives.get(id);
  if (entry && archives.delete(id)) used -= entry.size;
}

function removeExpired(now: number) {
  for (const [id, entry] of archives) {
    if (entry.expires > now) break;
    removeSqlPreview(id);
  }
}

setInterval(() => removeExpired(Date.now()), 60_000).unref();

function decode(value: string | undefined, limit: number) {
  if (!value || value.length > Math.ceil(limit / 3) * 4) return undefined;
  const content = Buffer.from(value, "base64");
  return content.length > 0 && content.length <= limit ? content : undefined;
}

export function storeSqlPreview(owner: number, number: number, archive?: string, source?: string) {
  const content = decode(archive, maxArchiveBytes);
  const snapshot = decode(source, maxSnapshotBytes);
  const size = (content?.length ?? 0) + (snapshot?.length ?? 0);
  if (!size) return {};
  const now = Date.now();
  removeExpired(now);
  while (used + size > capacity || archives.size >= maxFiles) {
    const oldest = archives.keys().next().value;
    if (!oldest) return {};
    removeSqlPreview(oldest);
  }
  const id = randomUUID();
  archives.set(id, { owner, number, content, snapshot, size, expires: now + lifetime });
  used += size;
  return { downloadId: content ? id : undefined, saveId: snapshot ? id : undefined };
}

export function getSqlPreview(owner: number, id: string) {
  removeExpired(Date.now());
  const archive = archives.get(id);
  return archive?.owner === owner ? archive : undefined;
}
