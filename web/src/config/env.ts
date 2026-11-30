import dotenv from "dotenv";

dotenv.config();

function required(name: string, fallback?: string): string {
  const v = process.env[name] ?? fallback;
  if (v === undefined || v === "") {
    throw new Error(`Thiếu biến môi trường ${name}. Hãy tạo web/.env từ .env.example.`);
  }
  return v;
}

const isProd = process.env.NODE_ENV === "production";

const jwtSecret = required("JWT_SECRET", "dev-secret-change-me");
if (isProd && (jwtSecret === "dev-secret-change-me" || jwtSecret.length < 32)) {
  throw new Error("JWT_SECRET phải đặt mạnh (≥ 32 ký tự) khi chạy production.");
}
const appUrl = process.env.APP_ORIGIN ? new URL(process.env.APP_ORIGIN) : null;
if (appUrl && (appUrl.username || appUrl.password || appUrl.pathname !== "/" || appUrl.search || appUrl.hash ||
  (appUrl.protocol !== "https:" && (isProd || appUrl.protocol !== "http:")))) {
  throw new Error("APP_ORIGIN phải là địa chỉ gốc của ứng dụng, dùng HTTPS khi triển khai.");
}

export const env = {
  port: parseInt(process.env.PORT || "3000", 10),
  databaseUrl: required(
    "DATABASE_URL",
    "postgresql://postgres:postgres@localhost:5432/it_learning",
  ),
  jwtSecret,
  recommenderUrl: (process.env.RECOMMENDER_URL || "http://localhost:8000").replace(/\/$/, ""),
  appOrigin: appUrl?.origin,
  isProd,
};
