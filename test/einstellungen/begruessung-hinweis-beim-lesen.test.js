import assert from "node:assert/strict";
import { test } from "node:test";

import { speicherBereiche } from "../../src/store/eingang.js";
import { withInboundNotice } from "../../src/i18n/eingang.ts";
import { LOCALES } from "../../src/i18n/locales.ts";
import { makePgStoreMitSperre, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";
import { starteSelfServiceApp } from "../gemeinsam/self-service-app.js";
import { withConfigNamespaces } from "../config-namespaces-helper.js";
import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { WEB_SITZUNGS_GEHEIMNIS } from "../gemeinsam/erfundene-geheimnisse.js";

const HTTP_OK = 200;
const OHNE_HINWEIS = "Hallo, hier ist Hermes.";
let laufendeNummer = 0;

function runnerFuer(db) {
  const client = { query: (text, params) => db.query(text, params), exec: (sql) => db.exec(sql) };
  return { withClient: (fn) => fn(client) };
}

async function instanz(runner) {
  const speicher = makePgStoreMitSperre(runner);
  await speicher.init();
  return speicher;
}

const alsMandant = (db, tenantId) => db.query(`SELECT set_config('app.current_tenant', $1, false)`, [tenantId]);

async function neueDatenbankMitKunde() {
  laufendeNummer += 1;
  const sub = `sub-begruessung-${laufendeNummer}`;
  const tenant = `t_${sub}`;
  const db = await testdatenbankAlsRolleOhneSuperuser();
  const runner = runnerFuer(db);
  await instanz(runner);
  await db.query(`INSERT INTO tenant (id, status, idp_subject, country) VALUES ($1, 'active', $2, 'DE')`, [tenant, sub]);
  await alsMandant(db, tenant);
  await db.query(
    `INSERT INTO settings (tenant_id, agent_name, greeting, allow_calendar, allow_booking, allow_summaries, allow_personal_data, allow_bank_data)
     VALUES ($1, 'Hermes', 'Guten Tag', false, false, true, false, false)`,
    [tenant],
  );
  return { db, runner, tenant, sub };
}

async function begruessungPerSql(db, tenant, text) {
  await alsMandant(db, tenant);
  await db.query(`UPDATE settings SET greeting = $1 WHERE tenant_id = $2`, [text, tenant]);
}

async function begruessungInDerZeile(db, tenant) {
  await alsMandant(db, tenant);
  const { rows } = await db.query(`SELECT greeting FROM settings WHERE tenant_id = $1`, [tenant]);
  return rows[0].greeting;
}

async function begruessungImPortal(store, runner, { tenant, sub }) {
  const app = await starteSelfServiceApp({
    store,
    runner,
    secret: WEB_SITZUNGS_GEHEIMNIS,
    sub,
    tenantId: tenant,
    email: `${sub}@kunde.de`,
    aktiv: true,
    audit: () => {},
    config: withConfigNamespaces({ paymentEnabled: false, publicUrl: "https://agent.test" }),
    billing: {},
    provision: async () => {},
  });
  try {
    const antwort = await abrufMitFrist(`${app.base}/api/self-service/state`, { headers: { Cookie: app.cookie } });
    assert.equal(antwort.status, HTTP_OK);
    const zustand = await antwort.json();
    return zustand.settings.greeting;
  } finally {
    await app.close();
  }
}

function pruefeHinweisVorn(begruessung, wo) {
  assert.ok(begruessung.startsWith(LOCALES.en.inboundNotice), `${wo}: der englische KI-Hinweis steht nicht vorn: ${begruessung}`);
  assert.ok(begruessung.endsWith(OHNE_HINWEIS), `${wo}: der Text des Kunden fehlt: ${begruessung}`);
}

test("Kriterium 10: steht in settings.greeting ein Text ohne KI-Hinweis, zeigt das Portal ihn mit vorangestelltem englischen Hinweis", async () => {
  const kunde = await neueDatenbankMitKunde();
  const speicher = await instanz(kunde.runner);
  await begruessungPerSql(kunde.db, kunde.tenant, OHNE_HINWEIS);

  pruefeHinweisVorn(await begruessungImPortal(speicher, kunde.runner, kunde), "GET /api/self-service/state");
});

test("Kriterium 10: auch der Kundenkontext und die Kundenlesung liefern die Begrüßung ohne Hinweis mit vorangestelltem Hinweis", async () => {
  const { db, runner, tenant } = await neueDatenbankMitKunde();
  const bereiche = speicherBereiche(await instanz(runner));
  await begruessungPerSql(db, tenant, OHNE_HINWEIS);

  const kontext = await bereiche.mandant.tenantContext(tenant);
  const kunde = await bereiche.mandant.kunde(tenant);

  pruefeHinweisVorn(kontext.settings.greeting, "mandant.tenantContext");
  pruefeHinweisVorn(kunde.settings.greeting, "mandant.kunde");
});

test("Kriterium 10: der Start schreibt die Begrüßung nicht nach, die Zeile behält den Text des Kunden", async () => {
  const { db, runner, tenant } = await neueDatenbankMitKunde();
  await begruessungPerSql(db, tenant, OHNE_HINWEIS);

  await instanz(runner);

  assert.equal(await begruessungInDerZeile(db, tenant), OHNE_HINWEIS);
});

const HINWEIS = "Please note: you are speaking to an AI, and this call is transcribed and summarised.";

for (const [lage, begruessung, gelesen] of [
  [
    "mit deutschem KI-Hinweis bleibt, wie sie ist",
    "Hinweis: Sie sprechen mit einer KI, das Gespräch wird transkribiert und zusammengefasst. Hallo, hier ist Hermes.",
    "Hinweis: Sie sprechen mit einer KI, das Gespräch wird transkribiert und zusammengefasst. Hallo, hier ist Hermes.",
  ],
  [
    "mit englischem KI-Hinweis bleibt, wie sie ist",
    "Please note: you are speaking to an AI, and this call is transcribed and summarised. Hallo, hier ist Hermes.",
    "Please note: you are speaking to an AI, and this call is transcribed and summarised. Hallo, hier ist Hermes.",
  ],
  [
    "mit französischem KI-Hinweis bleibt, wie sie ist",
    "Information : vous parlez à une IA, cet appel est transcrit et résumé. Hallo, hier ist Hermes.",
    "Information : vous parlez à une IA, cet appel est transcrit et résumé. Hallo, hier ist Hermes.",
  ],
  [
    "ohne KI-Hinweis bekommt ihn vorangestellt",
    "Hallo, hier ist Hermes.",
    "Please note: you are speaking to an AI, and this call is transcribed and summarised. Hallo, hier ist Hermes.",
  ],
]) {
  test(`Kriterium 10 (Schutz): eine Begrüßung ${lage}`, () => {
    assert.equal(withInboundNotice(begruessung, HINWEIS), gelesen);
  });
}
