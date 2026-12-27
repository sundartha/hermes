import assert from "node:assert/strict";
import { test } from "node:test";

import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";
import { starteSelfServiceApp } from "../gemeinsam/self-service-app.js";
import { anruferImFenster } from "../helpers/eigene-nummer-verbinden.js";
import { aufbau } from "../nummern/zwei-server-hilfen.js";
import { makePgStoreMitSperre, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";

const HTTP_OK = 200;
const SUB = "sub-newsletter-bestand";
const TENANT = `t_${SUB}`;
const NEUER_KUNDE = "t_neu_ohne_newsletter";
const NUMMER_ALT = "+4915100000001";
const NUMMER_NEU = "+4915100000002";

const GESPEICHERT = {
  newsletter_consent: true,
  newsletter_consent_at: "2026-08-14T10:00:00.000Z",
  newsletter_recipients: [
    {
      email: "bestaetigt@example.test",
      status: "confirmed",
      createdAt: "2026-08-14T10:00:00.000Z",
      confirmedAt: "2026-08-14T11:00:00.000Z",
      tokenHash: null,
      tokenExpiresAt: null,
      unsubToken: "abmelden-1",
    },
    {
      email: "offen@example.test",
      status: "pending",
      createdAt: "2026-08-15T10:00:00.000Z",
      confirmedAt: null,
      tokenHash: "hash-2",
      tokenExpiresAt: "2026-08-17T10:00:00.000Z",
      unsubToken: "abmelden-2",
    },
  ],
  newsletter_confirm_mail_log: ["2026-08-14T10:00:00.000Z", "2026-08-15T10:00:00.000Z"],
};
const NEWSLETTER_SPALTEN = Object.keys(GESPEICHERT).join(", ");

function runnerFuer(db) {
  const client = { query: (text, werte) => db.query(text, werte), exec: (sql) => db.exec(sql) };
  return { withClient: (fn) => fn(client) };
}

async function hermesStarten(db) {
  const speicher = makePgStoreMitSperre(runnerFuer(db));
  await speicher.init();
  return speicher;
}

async function datenbankMitNewsletterKunde() {
  const db = await pgliteAlsRolleOhneSuperuser();
  await hermesStarten(db);
  await db.query(
    `INSERT INTO tenant (id, status, idp_subject, country, timezone, private_number, ${NEWSLETTER_SPALTEN})
     VALUES ($1, 'active', $2, 'DE', 'Europe/Berlin', $3, $4, $5, $6::jsonb, $7::jsonb)`,
    [
      TENANT,
      SUB,
      NUMMER_ALT,
      GESPEICHERT.newsletter_consent,
      GESPEICHERT.newsletter_consent_at,
      JSON.stringify(GESPEICHERT.newsletter_recipients),
      JSON.stringify(GESPEICHERT.newsletter_confirm_mail_log),
    ],
  );
  return db;
}

async function kundeAendertNummerUndEinstellungen(db, store) {
  const app = await starteSelfServiceApp({
    store,
    runner: runnerFuer(db),
    secret: WEB_SITZUNGS_GEHEIMNIS,
    sub: SUB,
    tenantId: TENANT,
    email: `${SUB}@kunde.de`,
    aktiv: true,
    audit: () => {},
    config: withConfigNamespaces({ paymentEnabled: false, publicUrl: "https://agent.test" }),
    billing: {},
    provision: async () => {},
  });
  const senden = async (pfad, angaben) => {
    const antwort = await abrufMitFrist(`${app.base}${pfad}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: app.cookie },
      body: JSON.stringify(angaben),
    });
    assert.equal(antwort.status, HTTP_OK, await antwort.text());
  };
  try {
    await anruferImFenster(store, TENANT, NUMMER_NEU);
    await senden("/api/self-service/private-number/confirm", { privateNumber: NUMMER_NEU });
    await senden("/api/self-service/settings", { agentName: "Iris" });
  } finally {
    await app.close();
  }
}

test("Gespeicherte Newsletter-Zustimmung, Empfänger und Mail-Protokoll überstehen Änderungen des Kunden und einen Neustart unverändert", async () => {
  const db = await datenbankMitNewsletterKunde();
  const newsletterDaten = async () => (await db.query(`SELECT ${NEWSLETTER_SPALTEN} FROM tenant WHERE id = $1`, [TENANT])).rows[0];

  const store = await hermesStarten(db);
  await kundeAendertNummerUndEinstellungen(db, store);
  await store.schreibvorgaengeAbwarten();
  assert.deepEqual(await newsletterDaten(), GESPEICHERT, "nach den Änderungen des Kunden");

  const nachNeustart = await hermesStarten(db);

  assert.deepEqual(await newsletterDaten(), GESPEICHERT, "nach dem Neustart");
  const kunde = await nachNeustart.kunde(TENANT);
  assert.equal(kunde.privateNumber, NUMMER_NEU, "die Änderung der eigenen Nummer ist gespeichert");
  assert.equal(kunde.settings.agentName, "Iris", "die Änderung der Einstellungen ist gespeichert");
});

test("Meldet sich ein neuer Kunde an, entsteht seine Zeile ohne Newsletter-Zustimmung und ohne Empfänger", async (t) => {
  const umgebung = await aufbau(t);
  const server = await umgebung.server();

  const antwort = await server.anmelden({ tenantId: NEUER_KUNDE, firstName: "Ada", lastName: "Lovelace", privateNumber: NUMMER_ALT, country: "DE" });

  assert.equal(antwort.status, HTTP_OK, JSON.stringify(antwort));
  const zeilen = await umgebung.lesen(
    `SELECT status, owner_name, country, private_number, ${NEWSLETTER_SPALTEN} FROM tenant WHERE id = '${NEUER_KUNDE}'`,
    NEUER_KUNDE,
  );
  assert.deepEqual(zeilen, [
    {
      status: "active",
      owner_name: "Ada Lovelace",
      country: "DE",
      private_number: NUMMER_ALT,
      newsletter_consent: null,
      newsletter_consent_at: null,
      newsletter_recipients: null,
      newsletter_confirm_mail_log: null,
    },
  ]);
});
