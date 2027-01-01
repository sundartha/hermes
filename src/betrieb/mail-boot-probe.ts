import nodemailer from "nodemailer";
import { buildTransporter, type makeSmtpMailer } from "./smtp-mail.ts";
import { anfrage } from "../utils/eingang.ts";
import { verifyBrevoAccount, type makeBrevoMailer } from "./brevo-mail.ts";

const NICHT_KONFIGURIERT =
  "[mail] nicht konfiguriert (weder BREVO_API_KEY noch SMTP_HOST gesetzt) - " +
  "Kuendigungsbestaetigungen bleiben offen vermerkt, ein spaeterer Sweep versucht sie erneut.";

type Melder = (zeile: string) => void;

interface Pruefung {
  art: string;
  info: string;
  pruefen: () => Promise<unknown>;
  log: Melder;
  logError: Melder;
}

type Mailkonfiguration = Parameters<typeof makeBrevoMailer>[0] & Parameters<typeof makeSmtpMailer>[0];

interface Zugaenge {
  _nodemailer?: Parameters<typeof buildTransporter>[1];
  _fetch?: typeof anfrage;
  log?: Melder;
  logError?: Melder;
}

async function pruefeUndMelde({ art, info, pruefen, log, logError }: Pruefung): Promise<void> {
  try {
    await pruefen();
    log(`[mail] ${art} konfiguriert (${info}) - Verbindung/Anmeldung ok`);
  } catch (err) {
    const code: unknown = Reflect.get(Object(err), "code") ?? "?";
    const name: unknown = Reflect.get(Object(err), "name");
    logError(
      `[mail] ${art} konfiguriert (${info}) - Verbindung/Anmeldung fehlgeschlagen ` +
        `(code=${String(code)}, name=${String(name)})`,
    );
  }
}

export async function probeMailBoot(
  config: Mailkonfiguration,
  { _nodemailer = nodemailer, _fetch = anfrage, log = console.log, logError = console.error }: Zugaenge = {},
): Promise<void> {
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
