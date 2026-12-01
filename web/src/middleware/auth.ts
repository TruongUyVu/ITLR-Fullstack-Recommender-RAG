import { createHmac } from "node:crypto";
import { Request, Response, NextFunction } from "express";
import jwt from "jsonwebtoken";
import { env } from "../config/env";
import { query } from "../db/pool";

export interface AuthUser {
  id: number;
  email: string;
  name: string;
  role: "user" | "admin";
  mustChangePassword: boolean;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
    }
  }
}

type TokenPurpose = "session" | "password-reset";
const COOKIE = "token";

function accountVersion(passwordHash: string, purpose: TokenPurpose): string {
  return createHmac("sha256", env.jwtSecret).update(purpose + ":" + passwordHash).digest("base64url");
}

export function signAccountToken(id: number, passwordHash: string, purpose: TokenPurpose): string {
  return jwt.sign({ id, version: accountVersion(passwordHash, purpose), purpose }, env.jwtSecret, {
    algorithm: "HS256",
    expiresIn: purpose === "session" ? "7d" : "20m",
  });
}

export async function findTokenAccount(token: unknown, purpose: TokenPurpose) {
  if (typeof token !== "string" || !token || token.length > 2048) return undefined;
  let claims: string | jwt.JwtPayload;
  try {
    claims = jwt.verify(token, env.jwtSecret, { algorithms: ["HS256"] });
  } catch {
    return undefined;
  }
  if (typeof claims === "string" || claims.purpose !== purpose || !Number.isInteger(claims.id)) return undefined;
  const [account] = await query<AuthUser & { password_hash: string }>(
    'SELECT id, email, name, role, password_hash, must_change_password AS "mustChangePassword" FROM users WHERE id = $1', [claims.id],
  );
  return account && claims.version === accountVersion(account.password_hash, purpose) ? account : undefined;
}

export function setAuthCookie(res: Response, token: string): void {
  res.cookie(COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: env.isProd,
    maxAge: 7 * 24 * 60 * 60 * 1000,
  });
}

export function clearAuthCookie(res: Response): void {
  res.clearCookie(COOKIE, { httpOnly: true, sameSite: "lax", secure: env.isProd });
}

export async function loadUser(req: Request, res: Response, next: NextFunction): Promise<void> {
  const account = await findTokenAccount(req.cookies?.[COOKIE], "session");
  if (account) {
    const { id, email, name, role, mustChangePassword } = account;
    req.user = { id, email, name, role, mustChangePassword };
  }
  res.locals.user = req.user || null;
  res.locals.path = req.path;
  res.locals.isAdmin = req.user?.role === "admin";
  next();
}

const passwordChangePath = "/change-password";
const learnerHomeFromAdmin = "/dashboard?adminAccess=denied";
const startPaths = new Set(["/login", "/register", "/logout", "/forgot", "/reset-password", passwordChangePath, "/admin/login", "/admin/logout"]);
const normalPath = (path: string) => path.toLowerCase().replace(/\/+$/, "") || "/";

export function safeNext(raw: unknown, fallback = "/dashboard"): string {
  const base = "http://local.invalid";
  if (typeof raw !== "string" || !raw.startsWith("/") || !URL.canParse(raw, base)) return fallback;
  const target = new URL(raw, base);
  if (target.origin !== base || target.pathname.startsWith("//") || startPaths.has(normalPath(target.pathname))) return fallback;
  return target.pathname + target.search + target.hash;
}

export function safeAccountNext(raw: unknown, role: AuthUser["role"], fallback = "/dashboard"): string {
  const next = safeNext(raw, fallback);
  return role === "user" && /^\/admin(?:[/?#]|$)/i.test(next) ? learnerHomeFromAdmin : next;
}

export function passwordChangeUrl(next: string): string {
  return passwordChangePath + "?next=" + encodeURIComponent(next);
}

export function enforcePasswordChange(req: Request, res: Response, next: NextFunction): void {
  if (!req.user?.mustChangePassword) return next();
  const path = normalPath(req.path);
  const navigation = req.method === "GET" || req.method === "HEAD";
  if ((path === passwordChangePath && (navigation || req.method === "POST")) ||
      (path === "/logout" && req.method === "POST")) return next();

  res.set("Cache-Control", "no-store");
  if (path === "/api" || path.startsWith("/api/")) {
    res.status(403).json({ error: "Bạn cần đổi mật khẩu trước khi tiếp tục.", code: "PASSWORD_CHANGE_REQUIRED",
      redirect: passwordChangePath });
    return;
  }
  const fallback = req.user.role === "admin" ? "/admin" : "/dashboard";
  res.redirect(navigation ? 302 : 303, passwordChangeUrl(safeAccountNext(
    navigation ? req.originalUrl : undefined, req.user.role, fallback,
  )));
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  if (req.user) return next();
  if (req.originalUrl.startsWith("/api/")) {
    res.status(401).json({ error: "Cần đăng nhập." });
    return;
  }
  res.redirect("/login?next=" + encodeURIComponent(req.originalUrl));
}

export function requireAdmin(req: Request, res: Response, next: NextFunction): void {
  if (req.user?.role === "admin") return next();
  if (!req.user) return requireAuth(req, res, next);
  const message = "Chức năng này dành cho tài khoản quản trị.";
  if (req.baseUrl.toLowerCase() === "/admin" && (req.method === "GET" || req.method === "HEAD") &&
      !/^\/sql-exercises(?:\/|$)/i.test(req.path) &&
      req.get("accept")?.includes("text/html") && req.accepts(["html", "json"]) === "html") {
    res.set("Cache-Control", "private, no-store").redirect(302, learnerHomeFromAdmin);
    return;
  }
  if (req.originalUrl.startsWith("/api/")) {
    res.status(403).json({ error: message });
    return;
  }
  res.status(403).render("error", { title: "403", message });
}
