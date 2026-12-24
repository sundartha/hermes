import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";

import { BETREIBER_MAIL, starteHermesMitPglite } from "../abrechnung/server-mit-testdatenbank.js";

Object.assign(process.env, { SELF_SERVICE_ENABLED: "true", MULTI_TENANT: "true", LOGIN_RATE_LIMIT_PER_MIN: "1000" });

const HTTP_OK = 200;
const HTTP_NOT_FOUND = 404;
const ZEITGRENZE_MS = 120_000;
const BESTAETIGUNGS_TOKEN = "a".repeat(64);
const ABMELDE_TOKEN = "b".repeat(64);
const EINGETRAGENE_ADRESSE = "freundin@example.test";
const NEUE_ADRESSE = "neu@example.test";

const WILLKOMMENSMAIL = new Set(["Willkommen bei Hermes", "Welcome to Hermes"]);

const GESPEICHERT = {
  newsletter_consent: true,
  newsletter_consent_at: "2026-08-14T10:00:00.000Z",
  newsletter_recipients: [
    {
      email: EINGETRAGENE_ADRESSE,
      status: "pending",
      createdAt: "2026-08-14T10:00:00.000Z",
      confirmedAt: null,
      tokenHash: createHash("sha256").update(BESTAETIGUNGS_TOKEN).digest("hex"),
      tokenExpiresAt: "2099-01-01T00:00:00.000Z",
      unsubToken: ABMELDE_TOKEN,
    },
  ],
  newsletter_confirm_mail_log: ["2026-08-14T10:00:00.000Z"],
};

const UEBRIGE_ZUSTANDSFELDER = [
  "accountEmail",
  "actionItems",
  "agent",
  "calendar",
  "calls",
  "currency",
  "formatLocale",
  "greetingTemplates",
  "hasCard",
  "language",
  "notifications",
  "numberSetupFeeCents",
  "personaStyleIds",
  "privateNumber",
  "quota",
  "settings",
  "statusLine",
  "subscription",
];

const laufendesHermes = await starteHermesMitPglite({ alarmPostfach: "postfach@kv2.invalid", ohneStartanruf: true });
const store = await import("../../src/store.js");

async function kundeMitGespeichertemNewsletter() {
  const hermes = laufendesHermes();
  const { sessionCookie } = await hermes.anmelden();
  const tenantId = await hermes.betreiberDarfAnrufen();
  await hermes.db.query(
    `UPDATE tenant SET newsletter_consent = $2, newsletter_consent_at = $3,
       newsletter_recipients = $4::jsonb, newsletter_confirm_mail_log = $5::jsonb WHERE id = $1`,
    [
      tenantId,
      GESPEICHERT.newsletter_consent,
      GESPEICHERT.newsletter_consent_at,
      JSON.stringify(GESPEICHERT.newsletter_recipients),
      JSON.stringify(GESPEICHERT.newsletter_confirm_mail_log),
    ],
  );
  hermes.testPostfach.length = 0;

  const rufe = async (methode, pfad, koerper) => {
    const antwort = await hermes.anfrage(pfad, {
      method: methode,
      headers: { cookie: sessionCookie, ...(koerper ? { "content-type": "application/json" } : {}) },
      ...(koerper ? { body: JSON.stringify(koerper) } : {}),
    });
    return { status: antwort.status, inhaltstyp: antwort.headers.get("content-type"), text: await antwort.text() };
  };
  const kundenbereich = await rufe("GET", "/api/self-service/state");
  assert.equal(kundenbereich.status, HTTP_OK, "Testaufbau: der Kunde ist angemeldet und der Kundenbereich eingeschaltet");
  const gespeichert = async () => {
    await store.schreibvorgaengeAbwarten();
    const { rows } = await hermes.db.query(
      "SELECT newsletter_consent, newsletter_consent_at, newsletter_recipients, newsletter_confirm_mail_log FROM tenant WHERE id = $1",
      [tenantId],
    );
    return rows[0];
  };
  return { rufe, gespeichert, mails: hermes.testPostfach };
}

const ENTFALLENE_ADRESSEN = [
  { methode: "POST", pfad: "/api/self-service/newsletter-consent", koerper: { consent: false } },
  { methode: "POST", pfad: "/api/self-service/newsletter-recipients", koerper: { email: NEUE_ADRESSE, sprache: "de" } },
  { methode: "DELETE", pfad: "/api/self-service/newsletter-recipients", koerper: { email: EINGETRAGENE_ADRESSE } },
  { methode: "GET", pfad: "/newsletter/confirm", abfrage: `?token=${BESTAETIGUNGS_TOKEN}&sprache=de` },
  { methode: "GET", pfad: "/newsletter/unsubscribe", abfrage: `?token=${ABMELDE_TOKEN}&sprache=de` },
];

for (const { methode, pfad, abfrage = "", koerper } of ENTFALLENE_ADRESSEN) {
  test(`${methode} ${pfad} gibt es nicht mehr: 404 wie eine unbekannte Adresse, keine Mail, gespeicherte Newsletter-Daten bleiben`, { timeout: ZEITGRENZE_MS }, async () => {
    const { rufe, gespeichert, mails } = await kundeMitGespeichertemNewsletter();
    const unbekannterPfad = pfad.replace(/[^/]+$/, "gibt-es-nicht");
    const unbekannt = await rufe(methode, unbekannterPfad + abfrage, koerper);
    assert.equal(unbekannt.status, HTTP_NOT_FOUND, "Testaufbau: die Vergleichsadresse ist unbekannt");

    const antwort = await rufe(methode, pfad + abfrage, koerper);

    assert.equal(antwort.status, HTTP_NOT_FOUND, `die Adresse antwortet noch: ${antwort.text}`);
    assert.equal(antwort.inhaltstyp, unbekannt.inhaltstyp, "gleicher Inhaltstyp wie bei einer unbekannten Adresse");
    assert.equal(antwort.text.replaceAll(pfad, unbekannterPfad), unbekannt.text, "gleicher Text wie bei einer unbekannten Adresse");
    assert.deepEqual(await gespeichert(), GESPEICHERT, "Zustimmung, Empfänger und Mail-Protokoll stehen unverändert in der Datenbank");
    assert.deepEqual(mails.filter(({ subject }) => !WILLKOMMENSMAIL.has(subject)), [], "außer der Willkommensmail zur Anmeldung geht keine Mail hinaus");
  });
}

test("Der Zustand im Kundenbereich nennt weder Newsletter-Zustimmung noch Empfänger, alle übrigen Felder bleiben", { timeout: ZEITGRENZE_MS }, async () => {
  const { rufe, gespeichert } = await kundeMitGespeichertemNewsletter();

  const antwort = await rufe("GET", "/api/self-service/state?sprache=de");

  assert.equal(antwort.status, HTTP_OK);
  const zustand = JSON.parse(antwort.text);
  assert.equal("newsletter" in zustand, false, "das Feld newsletter entfällt");
  assert.equal("newsletterRecipients" in zustand, false, "das Feld newsletterRecipients entfällt");
  assert.equal(antwort.text.includes(EINGETRAGENE_ADRESSE), false, "keine Empfängeradresse in der Antwort");
  assert.deepEqual(UEBRIGE_ZUSTANDSFELDER.filter((feld) => !(feld in zustand)), [], "kein übriges Feld fehlt");
  assert.equal(zustand.accountEmail, BETREIBER_MAIL);
  assert.deepEqual(await gespeichert(), GESPEICHERT, "Lesen ändert die gespeicherten Daten nicht");
});
