import nodemailer from "nodemailer";

const user = process.env.SMTP_USER;
const pass = process.env.SMTP_PASS;
const host = process.env.SMTP_HOST;
const port = parseInt(process.env.SMTP_PORT || "587", 10);

export const mailConfigured = !!(user && pass);

const transporter = mailConfigured
  ? nodemailer.createTransport(
      host
        ? { host, port, secure: port === 465, auth: { user, pass } }
        : { service: "gmail", auth: { user: user as string, pass: pass as string } },
    )
  : null;

export async function sendPasswordReset(to: string, url: string): Promise<void> {
  if (!transporter) return;
  await transporter.sendMail({
    from: process.env.SMTP_FROM || "IT Learning <" + user + ">",
    to,
    subject: "IT Learning — Liên kết đặt lại mật khẩu",
    text: "Mở liên kết này để đặt lại mật khẩu trong 20 phút:\n" + url +
      "\n\nNếu bạn không gửi yêu cầu này, hãy bỏ qua email.",
  });
}
