const http = require("node:http");
const { join } = require("node:path");
const { Worker } = require("node:worker_threads");

const maxBodyBytes = 128 * 1024;
const maxFrozenSnapshotChars = 16 * 1024 * 1024;
const maxRunning = 2;
const timeoutMs = 12000;
const randomTimeoutMs = 27000;
let running = 0;
let generating = false;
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
  if (input.generateHidden) generating = true;
  const worker = launchWorker({ ...input, sandbox });
  const longRun = Boolean(input.referenceSql || input.previewFrozen || input.generateHidden);
  let status = 503;
  let body = { error: "Chưa thể chạy SQL lúc này." };
  let finished = false;
  function finish(code, data) {
    if (finished) return;
    finished = true;
    status = code;
    body = data;
    void worker.terminate();
  }
  const timeout = setTimeout(() => {
    if (longRun) finish(503, { error: "Không hoàn tất được lượt xem trước hoặc kiểm tra." });
    else finish(200, { actual: { error: "Câu SQL chạy quá lâu. Hãy thu gọn truy vấn và thử lại." }, comparisonData: null });
  }, longRun ? randomTimeoutMs : timeoutMs);
  res.once("close", () => { void worker.terminate(); });
  worker.once("message", (result) => {
    clearTimeout(timeout);
    finish(200, result);
  });
  // Report only after the worker exits so the released slot is available to the caller's next query.
  worker.once("error", () => {});
  worker.once("exit", () => {
    clearTimeout(timeout);
    running -= 1;
    if (input.generateHidden) generating = false;
    json(res, status, body);
  });
}

const server = http.createServer((req, res) => {
  if (req.method === "GET" && req.url === "/health") return json(res, sandbox ? 200 : 503, { ok: !!sandbox });
  const previewRandom = req.url === "/random-preview";
  const random = previewRandom || req.url === "/random";
  const previewFrozen = req.url === "/frozen-preview";
  const frozen = previewFrozen || req.url === "/frozen";
  const generateHidden = req.url === "/generate-hidden";
  if (req.method !== "POST" || (!random && !frozen && !generateHidden && req.url !== "/run")) return json(res, 404, { error: "Not found" });
  if (!sandbox) return json(res, 503, { error: "Dịch vụ thực hành SQL đang khởi động." });
  const chunks = [];
  let bytes = 0;
  req.on("data", (chunk) => {
    bytes += chunk.length;
    if (bytes <= maxBodyBytes + (frozen || generateHidden ? maxFrozenSnapshotChars : 0)) chunks.push(chunk);
    else {
      json(res, 413, { error: "Dữ liệu SQL vượt giới hạn." });
      req.destroy();
    }
  });
  req.on("end", () => {
    if (res.headersSent) return;
    let input;
    try { input = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch {}
    const validQuery = (sql) => typeof sql === "string" && sql.length <= 8000 && sql.trim() && !sql.includes("\0");
    const validSnapshot = (value) => typeof value === "string" && value.length > 0 && value.length <= maxFrozenSnapshotChars;
    const validSetup = frozen
      ? validSnapshot(input?.snapshot)
      : typeof input?.setup === "string" && input.setup.length <= 16000 && !input.setup.includes("\0");
    if (!validSetup ||
        ((random || generateHidden) && (!input.setup.trim() || !validQuery(input.referenceSql))) ||
        (generateHidden && input.previousSnapshot !== undefined && !validSnapshot(input.previousSnapshot)) ||
        (previewRandom && input.sql !== undefined) ||
        ((input?.sql !== undefined || (!random && !previewFrozen && !generateHidden)) && !validQuery(input?.sql))) {
      return json(res, 400, { error: "Câu SQL không hợp lệ." });
    }
    if (running >= maxRunning || (generateHidden && generating)) return json(res, 429, { error: "Đang xử lý các lượt chạy khác. Hãy thử lại." });
    try { execute(res, { setup: frozen ? "" : input.setup, sql: input.sql, referenceSql: random || generateHidden ? input.referenceSql : undefined,
      previewRandom, previewFrozen, generateHidden, frozenSnapshot: frozen ? input.snapshot : undefined,
      previousSnapshot: generateHidden ? input.previousSnapshot : undefined }); }
    catch {
      running -= 1;
      if (generateHidden) generating = false;
      json(res, 503, { error: "Chưa thể chạy SQL lúc này." });
    }
  });
});

initialize();
server.requestTimeout = 18000;
server.listen(8091, process.env.SQL_GRADER_HOST || "127.0.0.1");
