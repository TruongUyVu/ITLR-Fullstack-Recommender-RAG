import { createReadStream } from "node:fs";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { from as copyFrom } from "pg-copy-streams";
import { pool } from "./pool";

const CSV = process.env.ITEMS_CSV || join(__dirname, "..", "..", "..", "data", "it_learning_items.csv");
const COLS = "item_id,title,type,level,description,category,topics,instructor,platform,link";

async function seed() {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const { rows } = await client.query("SELECT count(*)::int AS n FROM courses WHERE item_id >= 0");
    const n = rows[0].n as number;
    const force = process.argv.includes("--force") || process.env.FORCE === "1";

    if (n > 0 && !force) {
      await client.query("COMMIT");
      console.log(`[seed] courses đã có ${n} dòng — bỏ qua. Nạp lại: npm run seed -- --force`);
      return;
    }
    if (n > 0) {
      await client.query("DELETE FROM courses WHERE item_id >= 0 AND NOT admin_edited");
      console.log("[seed] Nạp lại danh mục CSV, giữ các khóa được tạo hoặc sửa trên web.");
    }

    await client.query("CREATE TEMP TABLE courses_stage (LIKE courses INCLUDING DEFAULTS, CHECK (item_id >= 0)) ON COMMIT DROP");
    const ingest = client.query(
      copyFrom(`COPY courses_stage (${COLS}) FROM STDIN WITH (FORMAT csv, HEADER true)`),
    );
    await pipeline(createReadStream(CSV), ingest);
    await client.query(
      `INSERT INTO courses (${COLS}) SELECT ${COLS} FROM courses_stage
       ON CONFLICT (item_id) DO NOTHING`,
    );

    const after = await client.query("SELECT count(*)::int AS n FROM courses");
    await client.query("COMMIT");
    console.log(`[seed] Đã nạp ${after.rows[0].n} courses từ ${CSV}`);
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

seed().catch((err) => {
  console.error("[seed] LỖI:", err.message);
  process.exit(1);
});
