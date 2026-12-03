import { createHash } from "node:crypto";
import { posix } from "node:path";
import { z } from "zod";
import { extractText } from "./dataset";
import { maxSqlExercises, prepareSqlExercises, type SqlExerciseDraft } from "./sql-exercise";
import { buildFolderSqlDraft, extractFolderSqlSections, folderSqlFilename, headingKey, readFence,
  type SqlCandidate } from "./course-folder-sql";

export const courseImportExtensions = [".pdf", ".docx", ".xlsx", ".xls", ".md", ".txt", ".csv", ".sql"];
export const courseImportLimits = { files: 20, fileBytes: 5 * 1024 * 1024, totalBytes: 24 * 1024 * 1024 };
const maxDocumentCharacters = 300_000;
const maxLessonText = 50_000;
const collator = new Intl.Collator("vi", { numeric: true });

const folderPaths = z.array(z.string().min(3).max(500).transform(path => path.normalize("NFC"))
  .refine(path => !/[\u0000-\u001f\u007f\\]/u.test(path) && path.split("/").every(
    part => part.trim() && part !== "." && part !== "..",
  ))).min(1).max(courseImportLimits.files);

export function readCourseImportPaths(value: unknown, files: Express.Multer.File[]) {
  if (typeof value !== "string") return null;
  try {
    const parsed = folderPaths.safeParse(JSON.parse(value));
    if (!parsed.success || parsed.data.length !== files.length || new Set(parsed.data).size !== files.length) return null;
    const root = parsed.data[0].split("/")[0];
    return parsed.data.every(path => path.startsWith(root + "/")) ? { root, paths: parsed.data } : null;
  } catch {
    return null;
  }
}

const exerciseLabel = /^(?:bai tap(?: thuc hanh)?|cau hoi(?: on tap)?|luyen tap|thuc hanh|exercises?|practice|quiz)(?:$|[\s:])/u;
const solutionNames = "dap an|(?:cau(?: lenh)? sql|sql) dap an|loi giai|answer key|answers?|solutions?|huong dan giai";
const solutionLabel = new RegExp("^(?:" + solutionNames + ")(?:$|[\\s:])", "u");
const plainSolution = new RegExp("^(?:" + solutionNames + ")(?:\\s+(?:bai|cau)?\\s*\\d+)?(?:\\s*:.*)?$", "u");
const solutionSuffix = new RegExp("[-–—(]\\s*(?:" + solutionNames + ")\\)?$", "u");

function readHeading(line: string) {
  const heading = /^\s{0,3}(#{1,6})[ \t]+(.+?)\s*#*\s*$/u.exec(line);
  const value = (heading?.[2] ?? line).trim().replace(/^[-*]\s+|^>\s*/u, "").replace(/\*\*|__/gu, "");
  const key = headingKey(value);
  const solution = solutionLabel.test(key) && (Boolean(heading) || plainSolution.test(key));
  const exercise = exerciseLabel.test(key);
  if (heading || solution || exercise && /^(?:[^:]{1,55}:?)$/u.test(value)) {
    return { level: heading?.[1].length ?? 1, text: value, solution, exercise, inline: !heading && /:\s*\S/u.test(value) };
  }
  return null;
}

function removeSolutions(text: string) {
  let solutionLevel = 0;
  let fence: RegExpExecArray | null = null;
  return text.split("\n").filter(line => {
    const previousFence = fence;
    fence = readFence(line, fence);
    if (previousFence || fence) return solutionLevel === 0;
    const heading = readHeading(line);
    if (heading?.solution) {
      if (!heading.inline) solutionLevel = solutionLevel ? Math.min(solutionLevel, heading.level) : heading.level;
      return false;
    }
    if (heading && heading.level <= solutionLevel) solutionLevel = 0;
    return solutionLevel === 0;
  }).join("\n").trim();
}

function lessonParts(text: string) {
  const parts: string[] = [];
  let fence: RegExpExecArray | null = null;
  while (text) {
    const lineBreak = text.lastIndexOf("\n", maxLessonText);
    const boundary = text.length <= maxLessonText ? text.length
      : lineBreak >= maxLessonText / 2 ? lineBreak : maxLessonText;
    const splitSurrogate = /[\uD800-\uDBFF]/u.test(text[boundary - 1] ?? "");
    const end = splitSurrogate ? boundary - 1 : boundary;
    const chunk = text.slice(0, end);
    const prefix = fence ? fence[1].slice(0, 64) + fence[2].slice(0, 120) + "\n" : "";
    for (const line of chunk.split("\n")) fence = readFence(line, fence);
    parts.push(prefix + chunk.trimEnd() + (fence ? "\n" + fence[1].slice(0, 64) : ""));
    text = text.slice(end).replace(/^\n+/u, "");
  }
  return parts;
}

interface LessonDraft {
  title: string;
  markdown: string;
  url: "";
  sqlExercises?: SqlExerciseDraft[];
}

function documentTitle(path: string) {
  return posix.basename(path, posix.extname(path)).replace(/_/gu, " ").trim() || "Bài học";
}

function lessonDrafts(path: string, text: string, exercises: SqlExerciseDraft[]): LessonDraft[] {
  const filename = documentTitle(path);
  const lessonHeading = filename.replace(/^\d+[\s.-]+/u, "") || filename;
  const fromExerciseFile = exerciseLabel.test(headingKey(lessonHeading));
  const sections = lessonParts(text);
  return sections.map((section, index) => {
    const suffix = sections.length > 1 ? " (Phần " + (index + 1) + ")" : "";
    let fence: RegExpExecArray | null = null;
    let topic = "";
    const hasExercise = section.split("\n").some(line => {
      const previousFence = fence;
      fence = readFence(line, fence);
      if (previousFence || fence) return false;
      const heading = readHeading(line);
      if (heading?.exercise) return true;
      if (!topic && heading && !heading.solution) topic = heading.text;
      return false;
    });
    const practiceTopic = (topic || lessonHeading).slice(0, 110)
      .replace(/[\\\x60*_[\]<>!|]/gu, "").replace(/[\uD800-\uDBFF]$/u, "").trim();
    const practice = "\n\n## Bài tập thực hành\n\n" +
      ("1. Chọn một khái niệm hoặc quy trình" + (practiceTopic ? " liên quan đến “" + practiceTopic + "”" : " trong bài") +
        ". Giải thích lại bằng lời của bạn.\n") +
      "2. Đưa ra một tình huống mới có thể áp dụng nội dung vừa chọn. Mô tả các bước thực hiện và cách kiểm tra kết quả.";
    const markdown = hasExercise || exercises.length ? section
      : fromExerciseFile ? "## Bài tập thực hành\n\n" + section : section + practice;
    return { title: filename.slice(0, 200 - suffix.length).replace(/[\uD800-\uDBFF]$/u, "") + suffix, markdown, url: "" };
  });
}

type SqlFile = NonNullable<ReturnType<typeof folderSqlFilename>>;
type ImportDocument = { path: string; text: string; sqlFile: SqlFile | null };
type ImportNotice = { path: string; reason: string };

async function validateDrafts(candidates: SqlCandidate[], path: string, review: ImportNotice[]) {
  const drafts: SqlExerciseDraft[] = [];
  for (const candidate of candidates) {
    const built = buildFolderSqlDraft(candidate);
    if (!built.draft) {
      review.push({ path, reason: candidate.title + " · " + built.error });
      continue;
    }
    const validated = await prepareSqlExercises(JSON.stringify([built.draft]), false);
    if (validated.error) review.push({ path, reason: candidate.title + " · " + validated.error });
    else {
      drafts.push(built.draft);
      if (!built.draft.prompt) review.push({
        path, reason: candidate.title + " · Đã lưu nháp. Hãy nhập đề bài dành cho học viên trước khi xuất bản.",
      });
    }
  }
  return drafts;
}

function withSqlLessons(readings: LessonDraft[], title: string, sqlExercises: SqlExerciseDraft[]): LessonDraft[] {
  for (let index = 0; index < sqlExercises.length; index += maxSqlExercises) {
    const exercises = sqlExercises.slice(index, index + maxSqlExercises);
    if (index === 0 && readings[0]) readings[0].sqlExercises = exercises;
    else readings.push({ title: (index ? title.slice(0, 174) + " · Bài tập " + (index + 1) : title).slice(0, 200)
      .replace(/[\uD800-\uDBFF]$/u, ""), markdown: "", url: "", sqlExercises: exercises });
  }
  return readings;
}

export async function organizeCourseFolder(paths: string[], files: Express.Multer.File[]) {
  const ordered = paths.map((path, index) => ({ path, file: files[index] }))
    .sort((a, b) => collator.compare(a.path, b.path) || (a.path < b.path ? -1 : 1));
  const hash = createHash("sha256");
  const imported = new Map<string, LessonDraft[]>();
  const used = new Set<string>();
  const skipped: ImportNotice[] = [];
  const review: ImportNotice[] = [];
  const documents: ImportDocument[] = [];

  for (const { path, file } of ordered) {
    const ext = posix.extname(path).toLowerCase();
    if (!courseImportExtensions.includes(ext)) {
      skipped.push({ path, reason: "Định dạng chưa được hỗ trợ." });
      continue;
    }
    const sqlFile = folderSqlFilename(path);
    if (ext === ".sql" && !sqlFile) {
      skipped.push({ path, reason: "Chưa nhận diện vai trò của tệp SQL. Đặt tên như setup.sql, answer.sql hoặc hidden.sql." });
      continue;
    }
    let raw: string;
    try {
      raw = [".md", ".txt", ".csv", ".sql"].includes(ext)
        ? new TextDecoder("utf-8", { fatal: true }).decode(file.buffer)
        : await extractText(file.buffer, ext);
    } catch {
      skipped.push({ path, reason: "Không đọc được tệp. Tệp văn bản cần dùng mã hóa UTF-8." });
      continue;
    }
    const normalized = raw.replace(/\r\n?/gu, "\n").replace(/\u0000/gu, "").trim();
    if (!normalized) {
      skipped.push({ path, reason: "Không trích xuất được văn bản. PDF dạng ảnh cần OCR trước." });
      continue;
    }
    if (normalized.length > maxDocumentCharacters) {
      skipped.push({ path, reason: "Tài liệu quá dài. Hãy tách thành các tệp nhỏ hơn." });
      continue;
    }
    documents.push({ path, text: normalized, sqlFile });
  }

  const groups = new Map<string, ImportDocument[]>();
  for (const document of documents) {
    if (!document.sqlFile) continue;
    const group = groups.get(document.sqlFile.key) ?? [];
    group.push(document);
    groups.set(document.sqlFile.key, group);
  }
  const grouped = new Set<string>();
  for (const group of groups.values()) {
    if (!group.some(({ sqlFile }) => sqlFile && ["schema", "setup", "answer", "hidden"].includes(sqlFile.field))) continue;
    const meta = group[0].sqlFile!;
    const name = (meta.prefix || posix.basename(meta.directory)).replace(/_/gu, " ").trim();
    const prompt = group.find(({ sqlFile }) => sqlFile?.field === "prompt");
    const candidate: SqlCandidate = { title: name, fields: {} };
    for (const { path, text, sqlFile } of group) {
      grouped.add(path);
      const field = sqlFile!.field;
      (candidate.fields[field] ??= []).push(field === "prompt" || field === "hints" ? removeSolutions(text) : text);
    }
    if ((candidate.fields.prompt?.length ?? 0) > 1) {
      review.push({ path: prompt!.path, reason: "Có nhiều tệp đề bài cùng tên nhóm. Giữ một tệp đề cho mỗi bài SQL." });
      continue;
    }
    const path = prompt?.path ?? group[0].path;
    const drafts = await validateDrafts([candidate], path, review);
    if (drafts.length) {
      imported.set(path, withSqlLessons([], name, drafts));
      for (const document of group) used.add(document.path);
    }
  }

  for (const { path, text } of documents) {
    if (grouped.has(path)) continue;
    const name = headingKey(documentTitle(path).replace(/^\d+[\s.-]+/u, ""));
    if (solutionLabel.test(name) || solutionSuffix.test(name)) {
      skipped.push({ path, reason: "Tên tệp cho biết đây là đáp án hoặc lời giải." });
      continue;
    }
    const extracted = extractFolderSqlSections(text, documentTitle(path));
    const drafts = await validateDrafts(extracted.exercises, path, review);
    const reading = removeSolutions(extracted.reading);
    if (!reading && !drafts.length) {
      if (extracted.exercises.length) continue;
      skipped.push({ path, reason: "Tệp không có nội dung bài đọc hoặc đề bài sau khi bỏ mục đáp án." });
      continue;
    }
    const readings = reading ? lessonDrafts(path, reading, drafts) : [];
    imported.set(path, withSqlLessons(readings, documentTitle(path), drafts));
    used.add(path);
  }

  for (const { path, file } of ordered) {
    if (used.has(path)) hash.update(JSON.stringify([path, createHash("sha256").update(file.buffer).digest("hex")]));
  }
  const lessons = ordered.flatMap(({ path }) => imported.get(path) ?? []);
  const exercises = lessons.flatMap(({ sqlExercises }) => sqlExercises ?? []);
  return {
    key: hash.digest("hex"), lessons, skipped, review, importedFiles: used.size,
    sqlExerciseCount: exercises.length, needsHiddenCount: exercises.filter(draft => !draft.hiddenSetups?.length).length,
  };
}
