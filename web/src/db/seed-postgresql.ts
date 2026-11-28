import { readFileSync } from "node:fs";
import { join } from "node:path";
import { pool } from "./pool";
import { parseSqlCourseFixture } from "../services/sql-lab";

// The generated catalog and admin uploads use positive IDs.
const courseId = -1;
const platform = "IT Learning · Thực hành";
const title = "PostgreSQL thực hành: Quản lý ghi danh khóa học";

async function seedPostgreSQL() {
  const content = readFileSync(join(__dirname, "fixtures", "postgresql-course.md"), "utf8");
  const lessons = parseSqlCourseFixture(content).map(({ title, body_markdown }) => ({ title, markdown: body_markdown }));
  if (!lessons.length || lessons.some((lesson) => !lesson.markdown)) {
    throw new Error("Nội dung khóa PostgreSQL chưa đầy đủ.");
  }

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock($1, $2)", [58146, courseId]);
    await client.query(
      `INSERT INTO courses (item_id, title, type, level, description, category, topics, instructor, platform)
       VALUES ($1, $2, 'Khóa học', 'Cơ bản', $3, 'Cơ sở dữ liệu', $4, 'IT Learning', $5)
       ON CONFLICT (item_id) DO NOTHING`,
      [
        courseId,
        title,
        "Dựng cơ sở dữ liệu ghi danh trên PostgreSQL, kết hợp bảng, lập báo cáo tiến độ và thử cập nhật trong một giao dịch. Khóa học gồm 4 bài đọc có dữ liệu mẫu, bài tập và đáp án.",
        "PostgreSQL, SQL, khóa ngoại, JOIN, GROUP BY, giao dịch",
        platform,
      ],
    );
    const course = await client.query("SELECT platform FROM courses WHERE item_id = $1", [courseId]);
    if (course.rows[0]?.platform !== platform) {
      throw new Error("ID khóa học thực hành đang được sử dụng bởi một mục khác.");
    }
    for (const lesson of lessons) {
      const updated = await client.query(
        `UPDATE lessons SET body_markdown = $3
         WHERE course_id = $1 AND title = $2 AND added_by IS NULL AND body_markdown IS NOT NULL`,
        [courseId, lesson.title, lesson.markdown],
      );
      if (!updated.rowCount) {
        await client.query(
          "INSERT INTO lessons (course_id, title, body_markdown, approved) VALUES ($1, $2, $3, true)",
          [courseId, lesson.title, lesson.markdown],
        );
      }
    }
    await client.query("COMMIT");
    console.log(`[seed:postgresql] Đã chuẩn bị ${lessons.length} bài tại /courses/${courseId}`);
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
}

seedPostgreSQL()
  .catch((error: unknown) => {
    console.error("[seed:postgresql]", error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
