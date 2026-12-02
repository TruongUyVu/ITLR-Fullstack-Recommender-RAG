import { createHash } from "node:crypto";
import { posix } from "node:path";
import { z } from "zod";
import { extractText } from "./dataset";

export const courseImportExtensions = [".pdf", ".docx", ".xlsx", ".xls", ".md", ".txt", ".csv"];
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

function headingKey(value: string) {
  return value.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replaceAll("đ", "d");
}

const exerciseLabel = /^(?:bai tap(?: thuc hanh)?|cau hoi(?: on tap)?|luyen tap|thuc hanh|exercises?|practice|quiz)(?:$|[\s:])/u;
const solutionLabel = /^(?:dap an|loi giai|answer key|answers?|solutions?|huong dan giai)(?:$|[\s:])/u;

function readHeading(line: string) {
  const heading = /^\s{0,3}(#{1,6})[ \t]+(.+?)\s*#*\s*$/u.exec(line);
  const value = (heading?.[2] ?? line).trim().replace(/^[-*]\s+|^>\s*/u, "").replace(/\*\*|__/gu, "");
  const key = headingKey(value);
  const solution = solutionLabel.test(key) && (Boolean(heading) ||
    /^(?:dap an|loi giai|answer key|answers?|solutions?|huong dan giai)(?:\s+(?:bai|cau)?\s*\d+)?(?:\s*:.*)?$/u.test(key));
  const exercise = exerciseLabel.test(key);
  if (heading || solution || exercise && /^(?:[^:]{1,55}:?)$/u.test(value)) {
    return { level: heading?.[1].length ?? 1, text: value, solution, exercise, inline: !heading && /:\s*\S/u.test(value) };
  }
  return null;
}

function readFence(line: string, open: RegExpExecArray | null) {
  const mark = /^\s{0,3}((?:\x60{3,}|~{3,}))(.*)$/u.exec(line);
  if (!mark) return open;
  if (!open) return mark;
  return mark[1][0] === open[1][0] && mark[1].length >= open[1].length && !mark[2].trim() ? null : open;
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
}

function lessonDrafts(path: string, text: string): LessonDraft[] {
  const filename = posix.basename(path, posix.extname(path)).replace(/_/gu, " ").trim() || "Bài học";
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
    const markdown = hasExercise ? section
      : fromExerciseFile ? "## Bài tập thực hành\n\n" + section : section + practice;
    return { title: filename.slice(0, 200 - suffix.length).replace(/[\uD800-\uDBFF]$/u, "") + suffix, markdown, url: "" };
  });
}

export async function organizeCourseFolder(paths: string[], files: Express.Multer.File[]) {
  const ordered = paths.map((path, index) => ({ path, file: files[index] }))
    .sort((a, b) => collator.compare(a.path, b.path) || (a.path < b.path ? -1 : 1));
  const hash = createHash("sha256");
  const lessons: LessonDraft[] = [];
  const skipped: { path: string; reason: string }[] = [];
  let importedFiles = 0;

  for (const { path, file } of ordered) {
    const ext = posix.extname(path).toLowerCase();
    if (!courseImportExtensions.includes(ext)) {
      skipped.push({ path, reason: "Định dạng chưa được hỗ trợ." });
      continue;
    }
    const name = headingKey(posix.basename(path, posix.extname(path)).replace(/_/gu, " ").trim()
      .replace(/^\d+[\s.-]+/u, ""));
    if (solutionLabel.test(name) || /[-–—(]\s*(?:dap an|loi giai|answer key|solutions?)\)?$/u.test(name)) {
      skipped.push({ path, reason: "Tên tệp cho biết đây là đáp án hoặc lời giải." });
      continue;
    }
    let raw: string;
    try {
      raw = [".md", ".txt", ".csv"].includes(ext)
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
    const text = removeSolutions(normalized);
    if (!text) {
      skipped.push({ path, reason: "Tệp không có nội dung bài đọc hoặc đề bài sau khi bỏ mục đáp án." });
      continue;
    }
    hash.update(JSON.stringify([path, createHash("sha256").update(file.buffer).digest("hex")]));
    lessons.push(...lessonDrafts(path, text));
    importedFiles++;
  }
  return { key: hash.digest("hex"), lessons, skipped, importedFiles };
}
