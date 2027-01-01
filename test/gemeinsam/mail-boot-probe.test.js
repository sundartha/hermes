import { test } from "node:test";
import assert from "node:assert/strict";
import { probeMailBoot } from "../../src/betrieb/eingang.ts";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";

const ZEITGRENZE_MS = 120_000;

function fakeLogger() {
  const logLines = [];
  const errorLines = [];
  return {
    logLines,
    errorLines,
    log: (m) => logLines.push(String(m)),
    logError: (m) => errorLines.push(String(m)),
  };
}

function fakeNodemailer({ verify }) {
  return { createTransport: () => ({ verify }) };
}

function fakeFetch(response) {
  const calls = [];
  const fn = async (url, opts) => {
    calls.push({ url, opts });
    return response;
  };
  fn.calls = calls;
  return fn;
}

function mailConfig(over = {}) {
  return withConfigNamespaces({
    brevoApiBase: "https://api.brevo.com",
    brevoApiKey: "",
    smtpHost: "",
    smtpPort: 465,
    smtpUser: "",
    smtpPassword: "",
    mailFrom: "",
    ...over,
  });
}

const SECRET_PASSWORD = "sk_smtp_should_never_leak_zoho9x";
const SECRET_API_KEY = "xkeysib-should-never-leak-brevo9x";
const HOST = "smtp.zoho.eu";
const PORT = 465;
const FROM = "kuendigung@sundartha.example";

const SMTP = { smtpHost: HOST, smtpPort: PORT, smtpUser: "u", smtpPassword: SECRET_PASSWORD, mailFrom: FROM };
const BREVO = { brevoApiKey: SECRET_API_KEY, mailFrom: FROM };

for (const { fall, zugang, smtpPruefungen, anfragen } of [
  { fall: "Ohne Mailzugang baut Hermes beim Start keine Verbindung auf", zugang: {}, smtpPruefungen: 0, anfragen: [] },
  { fall: "Nur mit SMTP-Zugang prüft Hermes beim Start einmal den SMTP-Server", zugang: SMTP, smtpPruefungen: 1, anfragen: [] },
  { fall: "Nur mit Brevo-Zugang fragt Hermes beim Start einmal das Brevo-Konto ab", zugang: BREVO, smtpPruefungen: 0, anfragen: ["https://api.brevo.com/v3/account"] },
  { fall: "Mit beiden Zugängen prüft Hermes beim Start nur Brevo", zugang: { ...SMTP, ...BREVO }, smtpPruefungen: 0, anfragen: ["https://api.brevo.com/v3/account"] },
]) {
  test(fall, async () => {
    let geprueft = 0;
    const _nodemailer = fakeNodemailer({ verify: async () => (geprueft += 1) });
    const _fetch = fakeFetch({ ok: true, status: 200 });
    await probeMailBoot(mailConfig(zugang), { _nodemailer, _fetch, log: () => {}, logError: () => {} });
    assert.deepEqual({ smtpPruefungen: geprueft, anfragen: _fetch.calls.map(({ url }) => url) }, { smtpPruefungen, anfragen });
  });
}

const abgelehnt = (fehler) => async () => {
  throw fehler;
};

for (const { fall, zugang, antwort = { ok: true, status: 200 }, verify = async () => true, erwartet } of [
  {
    fall: "Nimmt Brevo den Zugang an, liest der Betreiber beim Start den Absender und ok",
    zugang: BREVO,
    erwartet: { log: ["[mail] Brevo (HTTP) konfiguriert (from=kuendigung@sundartha.example) - Verbindung/Anmeldung ok"], logError: [] },
  },
  {
    fall: "Ist MAIL_FROM leer, liest der Betreiber beim Start, dass der Absender fehlt",
    zugang: { ...BREVO, mailFrom: "" },
    erwartet: { log: ["[mail] Brevo (HTTP) konfiguriert (from=fehlt) - Verbindung/Anmeldung ok"], logError: [] },
  },
  {
    fall: "Lehnt Brevo den Schlüssel ab, liest der Betreiber beim Start den Statuscode",
    zugang: BREVO,
    antwort: { ok: false, status: 401 },
    erwartet: {
      log: [],
      logError: ["[mail] Brevo (HTTP) konfiguriert (from=kuendigung@sundartha.example) - Verbindung/Anmeldung fehlgeschlagen (code=http_401, name=Error)"],
    },
  },
  {
    fall: "Scheitert die SMTP-Anmeldung mit Fehlercode, liest der Betreiber beim Start Server und Code",
    zugang: SMTP,
    verify: abgelehnt(Object.assign(new Error("abgelehnt"), { code: "EAUTH" })),
    erwartet: {
      log: [],
      logError: ["[mail] SMTP konfiguriert (host=smtp.zoho.eu:465, from=kuendigung@sundartha.example) - Verbindung/Anmeldung fehlgeschlagen (code=EAUTH, name=Error)"],
    },
  },
  {
    fall: "Scheitert die SMTP-Anmeldung ohne Fehlercode, liest der Betreiber beim Start ein Fragezeichen und den Fehlernamen",
    zugang: SMTP,
    verify: abgelehnt(new TypeError("kaputt")),
    erwartet: {
      log: [],
      logError: ["[mail] SMTP konfiguriert (host=smtp.zoho.eu:465, from=kuendigung@sundartha.example) - Verbindung/Anmeldung fehlgeschlagen (code=?, name=TypeError)"],
    },
  },
]) {
  test(fall, async () => {
    const { log, logError, logLines, errorLines } = fakeLogger();
    await probeMailBoot(mailConfig(zugang), { _nodemailer: fakeNodemailer({ verify }), _fetch: fakeFetch(antwort), log, logError });
    assert.deepEqual({ log: logLines, logError: errorLines }, erwartet);
  });
}

test("Pflichttest 6: SMTP-Passwort erscheint in keiner Zeile - weder bei Erfolg noch bei Fehlschlag", async () => {
  const passwordLeakingError = new Error(
    `535 authentication failed for user kuendigung@sundartha.example with password ${SECRET_PASSWORD} to smtp.zoho.eu`,
  );
  passwordLeakingError.code = "EAUTH";

  for (const verify of [async () => true, async () => { throw passwordLeakingError; }]) {
    const _nodemailer = fakeNodemailer({ verify });
    const { log, logError, logLines, errorLines } = fakeLogger();
    await probeMailBoot(
      mailConfig({ smtpHost: HOST, smtpPort: PORT, smtpUser: "u", smtpPassword: SECRET_PASSWORD, mailFrom: FROM }),
      { _nodemailer, log, logError },
    );
    const all = [...logLines, ...errorLines].join("\n");
    assert.doesNotMatch(all, new RegExp(SECRET_PASSWORD), "kein SMTP-Passwort im Log");
  }
});

test("Pflichttest 6b: Brevo-API-Key erscheint in keiner Zeile - weder bei Erfolg noch bei Fehlschlag", async () => {
  for (const _fetch of [
    fakeFetch({ ok: true, status: 200 }),
    async () => {
      const err = new Error(`unauthorized api-key=${SECRET_API_KEY}`);
      err.code = "http_401";
      throw err;
    },
  ]) {
    const { log, logError, logLines, errorLines } = fakeLogger();
    await probeMailBoot(mailConfig({ brevoApiKey: SECRET_API_KEY, mailFrom: FROM }), { _fetch, log, logError });
    const all = [...logLines, ...errorLines].join("\n");
    assert.doesNotMatch(all, new RegExp(SECRET_API_KEY), "kein Brevo-API-Key im Log");
  }
});

test("Boot-Integration: nur SMTP konfiguriert, Server nicht erreichbar -> Fehlschlag-Zeile mit Code, Boot laeuft TROTZDEM durch", { timeout: ZEITGRENZE_MS }, async (t) => {
  const srv = await starteHermesAufTestdatenbank({
    env: {
      SMTP_HOST: "127.0.0.1",
      SMTP_PORT: "1",
      SMTP_USER: "probe-test@example.test",
      SMTP_PASSWORD: "smtp-boot-probe-test-password-should-not-leak",
      MAIL_FROM: "probe-test@example.test",
    },
  });
  try {
    const res = await abrufMitFrist(`${srv.localUrl}/healthz`);
    assert.equal(res.status, 200);
    assert.doesNotMatch(srv.stdout, /Start abgebrochen/);

    await srv.warteBis(t, () => /\[mail\] SMTP konfiguriert .* Verbindung\/Anmeldung fehlgeschlagen \(code=/.test(srv.stdout));
    assert.doesNotMatch(
      srv.stdout,
      /smtp-boot-probe-test-password-should-not-leak/,
      "kein Passwort im echten Boot-Log",
    );
  } finally {
    await srv.stop();
  }
});
