import { anfrage, fristSignal } from "../utils/eingang.ts";
const MAIL_SENDEN_FRIST_MS = 10_000;
const KONTO_PRUEFEN_FRIST_MS = 5_000;
const BREVO_ORIGIN = "https://api.brevo.com";
const LASTTEST_DOMAIN = "@last.invalid";

export function makeBrevoMailer(config, { _fetch = anfrage } = {}) {
  return {
    async sendMail({ to, subject, text, html, anhang, idempotencyKey }) {
      if (config.mail.brevoApiBase === BREVO_ORIGIN && to.endsWith(LASTTEST_DOMAIN)) {
        throw Object.assign(new Error("Empfänger aus dem Lasttest"), { code: "EMPFAENGER_AUS_LASTTEST" });
      }
      const res = await _fetch(`${config.mail.brevoApiBase}/v3/smtp/email`, {
        method: "POST",
        headers: {
          "api-key": config.mail.brevoApiKey,
          "content-type": "application/json",
          accept: "application/json",
        },
        body: JSON.stringify({
          sender: { email: config.mail.mailFrom },
          to: [{ email: to }],
          subject,
          textContent: text,
          ...(html && { htmlContent: html }),
          ...(anhang && { attachment: [{ name: anhang.name, content: anhang.inhalt }] }),
          ...(idempotencyKey ? { headers: { IdempotencyKey: idempotencyKey } } : {}),
        }),
        signal: fristSignal(MAIL_SENDEN_FRIST_MS),
        fristMs: MAIL_SENDEN_FRIST_MS,
      });
      if (!res.ok) {
        const err = new Error("brevo sendMail fehlgeschlagen");
        err.code = `http_${res.status}`;
        throw err;
      }
      const antwort = await res.json?.().catch(() => null);
      return { messageId: typeof antwort?.messageId === "string" ? antwort.messageId : null };
    },
  };
}

export async function verifyBrevoAccount(config, { _fetch = anfrage } = {}) {
  const res = await _fetch(`${config.mail.brevoApiBase}/v3/account`, {
    headers: { "api-key": config.mail.brevoApiKey, accept: "application/json" },
    signal: fristSignal(KONTO_PRUEFEN_FRIST_MS),
    fristMs: KONTO_PRUEFEN_FRIST_MS,
  });
  if (!res.ok) {
    const err = new Error("brevo account check fehlgeschlagen");
    err.code = `http_${res.status}`;
    throw err;
  }
}
