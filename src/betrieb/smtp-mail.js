import nodemailer from "nodemailer";

const IMPLICIT_TLS_PORT = 465;

export function buildTransporter(config, _nodemailer) {
  const port = config.mail.smtpPort;
  return _nodemailer.createTransport({
    host: config.mail.smtpHost,
    port,
    secure: port === IMPLICIT_TLS_PORT,
    requireTLS: port !== IMPLICIT_TLS_PORT,
    auth: { user: config.mail.smtpUser, pass: config.mail.smtpPassword },
  });
}

export function makeSmtpMailer(config, { _nodemailer = nodemailer } = {}) {
  const transporter = buildTransporter(config, _nodemailer);

  return {
    async sendMail({ to, subject, text, html, anhang }) {
      const info = await transporter.sendMail({
        from: config.mail.mailFrom,
        to,
        subject,
        text,
        ...(html && { html }),
        ...(anhang && { attachments: [{ filename: anhang.name, content: anhang.inhalt, encoding: "base64" }] }),
      });
      return { messageId: info.messageId ?? null };
    },
  };
}
