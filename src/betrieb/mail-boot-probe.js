import nodemailer from "nodemailer";
import { buildTransporter } from "./smtp-mail.js";
import { anfrage } from "../utils/eingang.ts";
import { verifyBrevoAccount } from "./brevo-mail.js";

const NICHT_KONFIGURIERT =
  "[mail] nicht konfiguriert (weder BREVO_API_KEY noch SMTP_HOST gesetzt) - " +
  "Kuendigungsbestaetigungen bleiben offen vermerkt, ein spaeterer Sweep versucht sie erneut.";

async function pruefeUndMelde({ art, info, pruefen, log, logError }) {
  try {
    await pruefen();
    log(`[mail] ${art} konfiguriert (${info}) - Verbindung/Anmeldung ok`);
  } catch (err) {
    const code = Reflect.get(Object(err), "code") ?? "?";
    const name = Reflect.get(Object(err), "name");
    logError(
      `[mail] ${art} konfiguriert (${info}) - Verbindung/Anmeldung fehlgeschlagen ` +
        `(code=${String(code)}, name=${String(name)})`,
    );
  }
}

export async function probeMailBoot(
  config,
  { _nodemailer = nodemailer, _fetch = anfrage, log = console.log, logError = console.error } = {},
) {
  const { brevoApiKey, smtpHost, smtpPort, mailFrom } = config.mail;
  const von = `from=${mailFrom === "" ? "fehlt" : mailFrom}`;

  if (brevoApiKey) {
    await pruefeUndMelde({
      art: "Brevo (HTTP)",
      info: von,
      pruefen: () => verifyBrevoAccount(config, { _fetch }),
      log,
      logError,
    });
  } else if (smtpHost) {
    await pruefeUndMelde({
      art: "SMTP",
      info: `host=${smtpHost}:${String(smtpPort)}, ${von}`,
      pruefen: () => buildTransporter(config, _nodemailer).verify(),
      log,
      logError,
    });
  } else {
    log(NICHT_KONFIGURIERT);
  }
}
