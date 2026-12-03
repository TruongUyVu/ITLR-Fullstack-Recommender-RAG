import { describe, expect, it } from "vitest";
import { organizeCourseFolder } from "./course-folder-import";

const setup = "CREATE TABLE items (id int); INSERT INTO items VALUES (4);";
const answer = "SELECT id AS private_reference FROM items;";
const hidden = "CREATE TABLE items (id int); INSERT INTO items VALUES (8);";
const prompt = "Liệt kê mã hàng từ danh sách.";
const code = (sql: string) => "~~~sql\n" + sql + "\n~~~";
const sqlExercise = (title: string, includeHidden = false) => [
  "## Bài tập SQL " + title, "### Đề bài", prompt, "### Dữ liệu mẫu", code(setup),
  "### Câu SQL đáp án", code(answer), "### Gợi ý", "- Chọn cột mã hàng.",
  ...(includeHidden ? ["### Dữ liệu ẩn", code(hidden)] : []),
].join("\n\n");

async function imported(entries: Record<string, string>) {
  return organizeCourseFolder(Object.keys(entries), Object.values(entries).map(buffer =>
    ({ buffer: Buffer.from(buffer) }) as Express.Multer.File));
}

describe("SQL exercises imported from course folders", () => {
  it("creates multiple SQL drafts while keeping reference material out of the reading", async () => {
    const result = await imported({
      "Khóa/01.md": ["# Nội dung", sqlExercise("1", true), sqlExercise("2"), "## Tóm tắt", "Đọc thêm."].join("\n\n"),
    });
    expect(result.sqlExerciseCount).toBe(2);
    expect(result.needsHiddenCount).toBe(1);
    expect(result.review).toEqual([]);
    expect(result.lessons).toHaveLength(1);
    expect(result.lessons[0].sqlExercises?.[0]).toMatchObject({
      setup, answer, prompt, hints: "Chọn cột mã hàng.", hiddenSetups: [hidden],
    });
    expect(result.lessons[0].markdown).toBe("# Nội dung\n\n## Tóm tắt\n\nĐọc thêm.");
  });

  it("pairs files within each exercise directory and keeps SQL files out of reading lessons", async () => {
    const result = await imported({
      "Khóa/01 JOIN/de-bai.md": prompt,
      "Khóa/01 JOIN/schema.sql": "CREATE TABLE items (id int);",
      "Khóa/01 JOIN/data.sql": "INSERT INTO items VALUES (4);",
      "Khóa/01 JOIN/answer.sql": answer,
      "Khóa/01 JOIN/hidden-2.sql": hidden,
      "Khóa/02 Thiếu/de-bai.md": prompt,
      "Khóa/02 Thiếu/answer.sql": "SELECT 'SECOND_PRIVATE';",
      "Khóa/03 Demo.sql": "SELECT 'UNKNOWN_PRIVATE';",
    });
    expect(result.sqlExerciseCount).toBe(1);
    expect(result.importedFiles).toBe(5);
    expect(result.review).toHaveLength(1);
    expect(result.skipped).toHaveLength(1);
    expect(result.lessons).toEqual([expect.objectContaining({
      title: "01 JOIN", markdown: "", sqlExercises: [expect.objectContaining({
        setup: "CREATE TABLE items (id int);\nINSERT INTO items VALUES (4);", answer, hiddenSetups: [hidden],
      })],
    })]);
  });

  it("keeps incomplete SQL sections out of the reading and reports them to the administrator", async () => {
    const result = await imported({
      "Khóa/01.txt": ["Giới thiệu.", "Bài tập SQL", "Đề bài: " + prompt,
        "Câu SQL đáp án: " + answer, "FROM private_tail;"].join("\n"),
    });
    expect(result.sqlExerciseCount).toBe(0);
    expect(result.review[0].reason).toContain("dữ liệu mẫu");
    expect(result.lessons[0].markdown).toContain("Giới thiệu.");
    expect(result.lessons[0].markdown).not.toMatch(/private_(?:reference|tail)/);
  });

  it("saves sample and answer as a draft when the prompt is missing or repeats the answer", async () => {
    const result = await imported({
      "Khóa/01 Thiếu đề/setup.sql": setup,
      "Khóa/01 Thiếu đề/answer.sql": "-- Nội bộ\n" + answer,
      "Khóa/02 Có đáp án trong đề/de-bai.md": "Hãy chạy " + answer,
      "Khóa/02 Có đáp án trong đề/setup.sql": setup,
      "Khóa/02 Có đáp án trong đề/answer.sql": "-- Nội bộ\n" + answer,
    });
    expect(result.sqlExerciseCount).toBe(2);
    expect(result.review).toHaveLength(2);
    expect(result.lessons.every(lesson => lesson.sqlExercises?.[0].prompt === "")).toBe(true);
    expect(result.lessons.every(lesson => lesson.markdown === "")).toBe(true);
  });

  it("leaves a non-SQL exercise as reading and omits its marked solution", async () => {
    const result = await imported({
      "Khóa/01.md": "# Bài tập\n\n## Dữ liệu mẫu\n\nMột bảng số liệu.\n\n## Đáp án\n\nBí mật.\n\n## Kết bài\n\nTự ôn.",
    });
    expect(result.review).toEqual([]);
    expect(result.sqlExerciseCount).toBe(0);
    expect(result.lessons[0].markdown).toContain("Một bảng số liệu.");
    expect(result.lessons[0].markdown).toContain("Tự ôn.");
    expect(result.lessons[0].markdown).not.toContain("Bí mật.");
  });
});
