import { anfrage } from "../utils/anfrage.ts";
import { fristSignal } from "../utils/zeitquelle.ts";
const BREVO_API_BASE = "https://api.brevo.com/v3";
const MAIL_SENDEN_FRIST_MS = 10_000;
const KONTO_PRUEFEN_FRIST_MS = 5_000;

export function makeBrevoMailer(config, { _fetch = anfrage } = {}) {
  return {
    async sendMail({ to, subject, text, html, idempotencyKey }) {
      const res = await _fetch(`${BREVO_API_BASE}/smtp/email`, {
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
  const res = await _fetch(`${BREVO_API_BASE}/account`, {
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
