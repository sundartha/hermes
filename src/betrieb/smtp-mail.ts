import nodemailer from "nodemailer";
import type { Transporter } from "nodemailer";
import type SMTPTransport from "nodemailer/lib/smtp-transport/index.js";

const IMPLICIT_TLS_PORT = 465;

interface Mail {
  to: string;
  subject: string;
  text: string;
  html?: string | null | undefined;
  anhang?: { name: string; inhalt: string } | null | undefined;
  idempotencyKey?: string | undefined;
}

export interface Mailversand {
  sendMail: (mail: Mail) => Promise<{ messageId: string | null }>;
}

interface SmtpZugang {
  mail: { smtpHost: string; smtpPort: number | undefined; smtpUser: string; smtpPassword: string };
}

interface SmtpKonfiguration {
  mail: SmtpZugang["mail"] & { mailFrom: string };
}

type Smtpversand = Transporter<SMTPTransport.SentMessageInfo, SMTPTransport.Options>;

interface Smtpbibliothek {
  createTransport: (zugang: SMTPTransport.Options) => Smtpversand;
}

export function buildTransporter(config: SmtpZugang, _nodemailer: Smtpbibliothek): Smtpversand {
  const port = config.mail.smtpPort;
  return _nodemailer.createTransport({
    host: config.mail.smtpHost,
    port,
    secure: port === IMPLICIT_TLS_PORT,
    requireTLS: port !== IMPLICIT_TLS_PORT,
    auth: { user: config.mail.smtpUser, pass: config.mail.smtpPassword },
  });
}

export function makeSmtpMailer(config: SmtpKonfiguration, { _nodemailer = nodemailer }: { _nodemailer?: Smtpbibliothek } = {}): Mailversand {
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
      return { messageId: info.messageId };
    },
  };
}
