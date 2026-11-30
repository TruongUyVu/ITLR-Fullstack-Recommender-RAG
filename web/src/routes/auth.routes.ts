import { Router } from "express";
import bcrypt from "bcryptjs";
import { z } from "zod";
import { query } from "../db/pool";
import {
  AuthUser,
  signAccountToken,
  findTokenAccount,
  setAuthCookie,
  clearAuthCookie,
  requireAuth,
} from "../middleware/auth";
import { PASSWORD_RE, PASSWORD_HINT } from "../services/password";
import { mailConfigured, sendPasswordReset } from "../services/mailer";
import { env } from "../config/env";
import { closeUserStreams } from "../services/realtime";
import { authLimiter } from "../middleware/security";

export const authRouter = Router();

const strongPassword = z.string().regex(PASSWORD_RE, PASSWORD_HINT).max(100);

const registerSchema = z.object({
  name: z.string().trim().min(1, "Vui lòng nhập tên").max(80),
  email: z.string().trim().email("Email không hợp lệ"),
  password: strongPassword,
});

const loginSchema = z.object({
  email: z.string().trim().email("Email không hợp lệ"),
  password: z.string().min(1, "Vui lòng nhập mật khẩu"),
});

function safeNext(raw: unknown): string {
  const n = typeof raw === "string" ? raw : "";
  if (!n.startsWith("/") || !URL.canParse(n, "http://local.invalid")) return "/dashboard";
  const target = new URL(n, "http://local.invalid");
  return target.origin === "http://local.invalid" ? target.pathname + target.search + target.hash : "/dashboard";
}

authRouter.get("/register", (req, res) => {
  if (req.user) return res.redirect("/dashboard");
  res.render("auth/register", { title: "Đăng ký", errors: [], values: {} });
});

authRouter.post("/register", authLimiter, async (req, res) => {
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).render("auth/register", {
      title: "Đăng ký",
      errors: parsed.error.issues.map((i) => i.message),
      values: req.body,
    });
  }
  const { name, email, password } = parsed.data;
  try {
    const hash = await bcrypt.hash(password, 10);
    const rows = await query<AuthUser>(
      "INSERT INTO users (name, email, password_hash, role) VALUES ($1, $2, $3, 'user') RETURNING id, email, name, role",
      [name, email, hash],
    );
    const user = rows[0];
    setAuthCookie(res, signAccountToken(user.id, hash, "session"));
    res.redirect("/dashboard");
  } catch (err: any) {
    const dup = err?.code === "23505";
    res.status(dup ? 409 : 500).render("auth/register", {
      title: "Đăng ký",
      errors: [dup ? "Email này đã được đăng ký." : "Lỗi hệ thống, thử lại sau."],
      values: req.body,
    });
  }
});

authRouter.get("/login", (req, res) => {
  if (req.user) return res.redirect(safeNext(req.query.next));
  res.render("auth/login", {
    title: "Đăng nhập",
    errors: [],
    values: {},
    next: req.query.next || "",
  });
});

authRouter.post("/login", authLimiter, async (req, res) => {
  const parsed = loginSchema.safeParse(req.body);
  const nextUrl = safeNext(req.body?.next);
  if (!parsed.success) {
    return res.status(400).render("auth/login", {
      title: "Đăng nhập",
      errors: parsed.error.issues.map((i) => i.message),
      values: req.body,
      next: req.body?.next || "",
    });
  }
  const { email, password } = parsed.data;
  const rows = await query<{
    id: number;
    email: string;
    name: string;
    role: "user" | "admin";
    password_hash: string;
  }>("SELECT id, email, name, role, password_hash FROM users WHERE email = $1", [email]);
  const u = rows[0];
  if (!u || !(await bcrypt.compare(password, u.password_hash))) {
    return res.status(401).render("auth/login", {
      title: "Đăng nhập",
      errors: ["Email hoặc mật khẩu không đúng."],
      values: req.body,
      next: req.body?.next || "",
    });
  }
  setAuthCookie(res, signAccountToken(u.id, u.password_hash, "session"));
  res.redirect(nextUrl);
});

authRouter.post("/logout", (req, res) => {
  if (req.user) closeUserStreams(req.user.id);
  clearAuthCookie(res);
  res.redirect("/");
});

function forgotView() {
  return { title: "Quên mật khẩu", error: "", done: false, resetAvailable: mailConfigured && !!env.appOrigin };
}

authRouter.get("/forgot", (req, res) => {
  if (req.user) return res.redirect("/account");
  res.render("auth/forgot", forgotView());
});

authRouter.post("/forgot", authLimiter, async (req, res) => {
  const email = z.string().trim().email().max(254).safeParse(req.body?.email);
  if (!email.success) return res.status(400).render("auth/forgot", { ...forgotView(), error: "Email không hợp lệ." });
  if (!mailConfigured || !env.appOrigin) return res.render("auth/forgot", forgotView());
  const [account] = await query<{ id: number; password_hash: string }>(
    "SELECT id, password_hash FROM users WHERE email = $1", [email.data],
  );
  if (account) {
    const link = new URL("/reset-password", env.appOrigin);
    link.searchParams.set("token", signAccountToken(account.id, account.password_hash, "password-reset"));
    try {
      await sendPasswordReset(email.data, link.href);
    } catch {
      console.error("[mail] Không gửi được liên kết đặt lại mật khẩu.");
    }
  }
  res.render("auth/forgot", { ...forgotView(), done: true });
});

const resetPasswordSchema = z.object({
  token: z.string().max(2048), password: strongPassword, confirm: z.string(),
}).refine((input) => input.password === input.confirm, "Xác nhận mật khẩu không khớp.");

authRouter.get("/reset-password", async (req, res) => {
  const token = typeof req.query.token === "string" ? req.query.token : "";
  const account = await findTokenAccount(token, "password-reset");
  res.set("Cache-Control", "no-store").set("Referrer-Policy", "no-referrer");
  res.status(account ? 200 : 400).render("auth/reset", { title: "Đặt lại mật khẩu", done: false,
    token: account ? token : "", error: account ? "" : "Liên kết không hợp lệ hoặc đã hết hạn." });
});

authRouter.post("/reset-password", authLimiter, async (req, res) => {
  res.set("Cache-Control", "no-store").set("Referrer-Policy", "no-referrer");
  const view = (token: string, error: string, done = false) => res.status(error ? 400 : 200)
    .render("auth/reset", { title: "Đặt lại mật khẩu", token, error, done });
  const token = typeof req.body?.token === "string" ? req.body.token : "";
  const account = await findTokenAccount(token, "password-reset");
  if (!account) return view("", "Liên kết không hợp lệ hoặc đã hết hạn.");
  const input = resetPasswordSchema.safeParse(req.body);
  if (!input.success) return view(token, input.error.issues.map((issue) => issue.message).join(" · "));
  const hash = await bcrypt.hash(input.data.password, 10);
  const rows = await query("UPDATE users SET password_hash = $1 WHERE id = $2 AND password_hash = $3 RETURNING id",
    [hash, account.id, account.password_hash]);
  if (!rows.length) return view("", "Liên kết đã được sử dụng.");
  closeUserStreams(account.id);
  if (req.user?.id === account.id) clearAuthCookie(res);
  return view("", "", true);
});

async function hasAvatar(userId: number): Promise<boolean> {
  const r = await query<{ a: boolean }>(
    "SELECT (avatar_data IS NOT NULL) AS a FROM users WHERE id = $1",
    [userId],
  );
  return !!r[0]?.a;
}

authRouter.get("/account", requireAuth, async (req, res) => {
  res.render("account", {
    title: "Tài khoản",
    error: "",
    ok: false,
    hasAvatar: await hasAvatar(req.user!.id),
  });
});

const changeSchema = z
  .object({
    current: z.string().min(1, "Nhập mật khẩu hiện tại"),
    password: strongPassword,
    confirm: z.string(),
  })
  .refine((d) => d.password === d.confirm, {
    message: "Xác nhận mật khẩu không khớp",
    path: ["confirm"],
  });

authRouter.post("/account/password", requireAuth, async (req, res) => {
  const av = await hasAvatar(req.user!.id);
  const view = (extra: object) =>
    res.render("account", { title: "Tài khoản", error: "", ok: false, hasAvatar: av, ...extra });
  const parsed = changeSchema.safeParse(req.body);
  if (!parsed.success)
    return view({ error: parsed.error.issues.map((i) => i.message).join(" · ") });

  const rows = await query<{ password_hash: string }>(
    "SELECT password_hash FROM users WHERE id = $1",
    [req.user!.id],
  );
  if (!rows.length || !(await bcrypt.compare(parsed.data.current, rows[0].password_hash))) {
    return view({ error: "Mật khẩu hiện tại không đúng." });
  }
  const hash = await bcrypt.hash(parsed.data.password, 10);
  const changed = await query("UPDATE users SET password_hash = $1 WHERE id = $2 AND password_hash = $3 RETURNING id",
    [hash, req.user!.id, rows[0].password_hash]);
  if (!changed.length) return view({ error: "Mật khẩu đã thay đổi. Hãy đăng nhập lại." });
  closeUserStreams(req.user!.id);
  setAuthCookie(res, signAccountToken(req.user!.id, hash, "session"));
  view({ ok: true });
});
