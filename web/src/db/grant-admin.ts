import { pool } from "./pool";

async function grantAdmin(): Promise<void> {
  const email = process.argv[2]?.trim();
  if (!email || process.argv.length !== 3) throw new Error("Nhập email của tài khoản đã đăng ký.");
  const result = await pool.query("UPDATE users SET role = 'admin' WHERE email = $1", [email]);
  if (!result.rowCount) throw new Error("Không tìm thấy tài khoản.");
  console.log("Đã cấp quyền admin cho tài khoản được chỉ định.");
}

grantAdmin()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => pool.end());
