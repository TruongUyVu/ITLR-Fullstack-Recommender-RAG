import { posix } from "node:path";
import type { SqlExerciseDraft } from "./sql-exercise";

export function headingKey(value: string) {
  return value.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").replaceAll("đ", "d");
}

export function readFence(line: string, open: RegExpExecArray | null) {
  const mark = /^\s{0,3}((?:\x60{3,}|~{3,}))(.*)$/u.exec(line);
  if (!mark) return open;
  if (!open) return mark;
  return mark[1][0] === open[1][0] && mark[1].length >= open[1].length && !mark[2].trim() ? null : open;
}

type SqlField = "prompt" | "setup" | "schema" | "answer" | "hints" | "hidden";
const fields: Record<SqlField, string[]> = {
  prompt: ["de bai", "de bai sql", "yeu cau", "prompt", "problem"],
  setup: ["du lieu mau", "sql du lieu mau", "du lieu mau sql", "sql tao du lieu mau", "setup", "sample", "sample data", "sample sql", "data"],
  schema: ["luoc do sql", "schema", "schema sql"],
  answer: ["dap an", "cau sql dap an", "cau lenh sql dap an", "sql dap an", "dap an sql", "loi giai", "loi giai sql", "answer", "answer sql", "solution"],
  hints: ["goi y", "goi y sql", "goi y loi giai", "hint", "hints"],
  hidden: ["du lieu an", "du lieu kiem tra an", "bo an", "hidden", "hidden data", "hidden setup"],
};
const byLabel = new Map(Object.entries(fields).flatMap(([field, names]) => names.map(name => [name, field as SqlField])));
const sqlExerciseTitle = /^(?:bai tap(?: thuc hanh)? sql|sql exercises?|exercises? sql)(?:$|[\s:#-])/u;

function fieldLabel(value: string) {
  const key = headingKey(value).replace(/[_-]+/gu, " ").replace(/\s+/gu, " ").trim();
  return byLabel.get(key) ?? (/^(?:du lieu (?:kiem tra )?an|bo an|hidden(?: data| setup)?) \d+$/u.test(key) ? "hidden" : undefined);
}

export function folderSqlFilename(path: string) {
  const extension = posix.extname(path);
  const basename = posix.basename(path, extension);
  const candidates = [
    { prefix: "", label: basename },
    ...Array.from(basename.matchAll(/[-_–—]/gu)).map(match => ({
      prefix: basename.slice(0, match.index).trim(),
      label: basename.slice(match.index + 1).trim(),
    })),
  ];
  for (const { prefix, label } of candidates) {
    const field = fieldLabel(label);
    if (!field) continue;
    const expectsSql = field !== "prompt" && field !== "hints";
    if (expectsSql !== (extension.toLowerCase() === ".sql")) continue;
    return { directory: posix.dirname(path), prefix, field,
      key: JSON.stringify([posix.dirname(path), headingKey(prefix)]) };
  }
  return null;
}

interface Marker {
  level: number;
  title?: string;
  field?: SqlField;
  sqlAnswer?: boolean;
  value: string;
}

function documentMarkers(lines: string[]) {
  let fence: RegExpExecArray | null = null;
  return lines.map((line): Marker | null => {
    const previous = fence;
    fence = readFence(line, fence);
    if (previous || fence) return null;
    const match = /^\s{0,3}(#{1,6})[ \t]+(.+?)\s*#*\s*$/u.exec(line);
    const raw = (match?.[2] ?? line).trim().replace(/^\*\*|^\s*>\s*/gu, "").replace(/\*\*/gu, "");
    const key = headingKey(raw).replace(/^\d+[\s.-]+/u, "");
    if (sqlExerciseTitle.test(key) && (match || raw.length <= 160)) {
      return { level: match?.[1].length ?? 6, title: raw, value: "" };
    }
    const colon = raw.indexOf(":");
    const label = colon < 0 ? raw : raw.slice(0, colon);
    const field = fieldLabel(label);
    return field || match ? { level: match?.[1].length ?? 6, field,
      sqlAnswer: field === "answer" && /\bsql\b/iu.test(label),
      value: colon < 0 ? "" : raw.slice(colon + 1).trim() } : null;
  });
}

export interface SqlCandidate {
  title: string;
  fields: Partial<Record<SqlField, string[]>>;
}

export function extractFolderSqlSections(text: string, fallbackTitle: string) {
  const lines = text.split("\n");
  const markers = documentMarkers(lines);
  const exercises: SqlCandidate[] = [];
  const reading: string[] = [];
  const hasExplicit = markers.some(marker => Boolean(marker?.title));
  const roles = new Set(markers.map(marker => marker?.field));
  const hasSqlAnswerLabel = markers.some(marker => marker?.sqlAnswer);
  const implicit = !hasExplicit && (hasSqlAnswerLabel ||
    (roles.has("setup") || roles.has("schema")) && roles.has("answer"));
  if (!hasExplicit && !implicit) return { reading: text, exercises };

  let candidate: SqlCandidate | null = null;
  let currentField: SqlField | null = null;
  let currentText: string[] = [];
  let level = 0;

  function endField() {
    if (candidate && currentField) (candidate.fields[currentField] ??= []).push(currentText.join("\n").trim());
    currentField = null;
    currentText = [];
  }

  function endExercise() {
    endField();
    if (candidate) exercises.push(candidate);
    candidate = null;
  }

  for (const [index, line] of lines.entries()) {
    const marker = markers[index];
    if (marker?.title) {
      endExercise();
      candidate = { title: marker.title, fields: {} };
      level = marker.level;
      continue;
    }
    if (!candidate && implicit && marker?.field) {
      candidate = { title: fallbackTitle, fields: {} };
      level = marker.level;
    }
    if (!candidate) {
      reading.push(line);
    } else if (marker?.field) {
      endField();
      currentField = marker.field;
      if (marker.value) currentText.push(marker.value);
    } else if (marker && marker.level <= level && !implicit) {
      endExercise();
      reading.push(line);
    } else if (currentField) {
      currentText.push(line);
    } else {
      currentField = "prompt";
      if (line.trim()) currentText.push(line);
    }
  }
  endExercise();
  if (implicit && !hasSqlAnswerLabel && !exercises.some(({ fields }) =>
    [...(fields.setup ?? []), ...(fields.schema ?? []), ...(fields.answer ?? [])].some(readSql))) {
    return { reading: text, exercises: [] };
  }
  return { reading: reading.join("\n").trim(), exercises };
}

function withoutLeadingSqlComments(text: string) {
  return text.replace(/^(?:\s+|--[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*/u, "");
}

function startsLikeSql(text: string) {
  return /^(?:SELECT|WITH|VALUES|TABLE|CREATE|INSERT|UPDATE|DELETE|ALTER|DROP|TRUNCATE|BEGIN|START|SET|DO|EXPLAIN)\b/iu
    .test(withoutLeadingSqlComments(text));
}

function readSql(text: string) {
  const blocks: string[] = [];
  let fence: RegExpExecArray | null = null;
  let block: string[] = [];
  for (const line of text.split("\n")) {
    const previous = fence;
    fence = readFence(line, fence);
    if (!previous && fence) {
      block = [];
    } else if (previous && !fence) {
      const sql = block.join("\n").trim();
      if (/^(?:sql|postgresql|pgsql)?$/iu.test(previous[2].trim()) && startsLikeSql(sql)) blocks.push(sql);
    } else if (previous && fence) {
      block.push(line);
    }
  }
  if (blocks.length) return blocks.join("\n");
  return !/^\s{0,3}(?:\x60{3,}|~{3,})/mu.test(text) && startsLikeSql(text) ? text.trim() : "";
}

function withoutSqlCodeBlocks(text: string) {
  let fence: RegExpExecArray | null = null;
  return text.split("\n").filter(line => {
    const previous = fence;
    fence = readFence(line, fence);
    return !previous && !fence;
  }).join("\n").trim();
}

export function buildFolderSqlDraft({ title, fields: input }: SqlCandidate) {
  const setup = [...(input.schema ?? []), ...(input.setup ?? [])].filter(Boolean).map(readSql);
  const answers = (input.answer ?? []).filter(Boolean).map(readSql);
  const hiddenSetups = (input.hidden ?? []).filter(Boolean).map(readSql);
  if (!setup.length || setup.some(value => !value) || answers.length !== 1 || !answers[0]) {
    return { error: "Cần SQL tạo dữ liệu mẫu và đúng một câu SQL đáp án có thể nhận diện." };
  }
  if (hiddenSetups.some(value => !value)) return { error: "Có bộ dữ liệu ẩn chưa đọc được dưới dạng SQL." };

  const answer = answers[0];
  const solutionText = (text: string) => text.toLowerCase().replace(/\s+/gu, " ").replace(/;\s*$/u, "").trim();
  const reference = solutionText(withoutLeadingSqlComments(answer));
  const containsAnswer = (text: string) => solutionText(text).includes(reference);
  const prompt = withoutSqlCodeBlocks((input.prompt ?? []).filter(Boolean).join("\n\n"));
  const hints = withoutSqlCodeBlocks((input.hints ?? []).join("\n")).split("\n").map(hint => hint.trim()
    .replace(/^(?:[-*]|\d+[.)])\s+/u, "")).filter(hint => hint && !containsAnswer(hint)).join("\n");
  const safeTitle = containsAnswer(title) ? "Bài tập SQL" : title;
  const defaultHint = "Xác định bảng và các cột cần trả về. Kiểm tra từng phần của câu lệnh với dữ liệu mẫu.";
  const draft: SqlExerciseDraft = { id: null, title: safeTitle.slice(0, 150).replace(/[\uD800-\uDBFF]$/u, ""),
    prompt: containsAnswer(prompt) ? "" : prompt, setup: setup.join("\n"), answer,
    hints: hints && !containsAnswer(hints) ? hints : defaultHint, hiddenSetups };
  return { draft };
}
