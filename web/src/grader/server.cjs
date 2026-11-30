const http = require("node:http");
const { join } = require("node:path");
const { Worker } = require("node:worker_threads");

const maxBodyBytes = 128 * 1024;
const maxRunning = 2;
const timeoutMs = 12000;
let running = 0;
let sandbox;

function json(res, status, data) {
  if (res.destroyed || res.headersSent || res.writableEnded) return;
  res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
  res.end(JSON.stringify(data));
}

function launchWorker(workerData) {
  const worker = new Worker(join(__dirname, "worker.cjs"), {
    workerData,
    env: { TZ: "UTC" },
    resourceLimits: { maxOldGenerationSizeMb: 64 },
    stdout: true,
    stderr: true,
  });
  worker.stdout.resume();
  worker.stderr.resume();
  return worker;
}

function initialize() {
  const worker = launchWorker({ bootstrap: true });
  const fail = () => {
    console.error("Không khởi tạo được dữ liệu mẫu cho dịch vụ SQL.");
    process.exit(1);
  };
  const timer = setTimeout(fail, 45000);
  worker.once("message", (data) => {
    sandbox = data;
    clearTimeout(timer);
  });
  worker.once("error", fail);
  worker.once("exit", () => { if (!sandbox) fail(); });
}

function execute(res, input) {
  running += 1;
  const worker = launchWorker({ ...input, sandbox });
  const timeout = setTimeout(() => {
    json(res, 200, { actual: { error: "Câu SQL chạy quá lâu. Hãy thu gọn truy vấn và thử lại." }, comparisonData: null });
    void worker.terminate();
  }, timeoutMs);
  res.once("close", () => { void worker.terminate(); });
  worker.once("message", (result) => json(res, 200, result));
  worker.once("error", () => json(res, 503, { error: "Chưa thể chạy SQL lúc này." }));
  worker.once("exit", () => {
    clearTimeout(timeout);
    running -= 1;
    if (!res.headersSent) json(res, 503, { error: "Chưa thể chạy SQL lúc này." });
  });
}

const server = http.createServer((req, res) => {
  if (req.method === "GET" && req.url === "/health") return json(res, sandbox ? 200 : 503, { ok: !!sandbox });
  if (req.method !== "POST" || req.url !== "/run") return json(res, 404, { error: "Not found" });
  if (!sandbox) return json(res, 503, { error: "Dịch vụ thực hành SQL đang khởi động." });
  const chunks = [];
  let bytes = 0;
  req.on("data", (chunk) => {
    bytes += chunk.length;
    if (bytes <= maxBodyBytes) chunks.push(chunk);
    else {
      json(res, 413, { error: "Dữ liệu SQL vượt giới hạn." });
      req.destroy();
    }
  });
  req.on("end", () => {
    if (res.headersSent) return;
    let input;
    try { input = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch {}
    if (typeof input?.setup !== "string" || input.setup.length > 16000 ||
        typeof input.sql !== "string" || input.sql.length > 8000 || !input.sql.trim() ||
        input.setup.includes("\0") || input.sql.includes("\0")) {
      return json(res, 400, { error: "Câu SQL không hợp lệ." });
    }
    if (running >= maxRunning) return json(res, 429, { error: "Đang xử lý các lượt chạy khác. Hãy thử lại." });
    try { execute(res, { setup: input.setup, sql: input.sql }); }
    catch {
      running -= 1;
      json(res, 503, { error: "Chưa thể chạy SQL lúc này." });
    }
  });
});

initialize();
server.requestTimeout = 18000;
server.listen(8091, process.env.SQL_GRADER_HOST || "127.0.0.1");
