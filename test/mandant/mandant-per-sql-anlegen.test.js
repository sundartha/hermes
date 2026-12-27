import assert from "node:assert/strict";
import { test } from "node:test";

import { speicherBereiche } from "../../src/store/eingang.js";
import { legeMandantAn, makePgStoreMitSperre, makePgTestStore, pgliteAlsRolleOhneSuperuser } from "../pg-helpers.js";

const TENANT = "t_per_sql";
const NUMMER = "+4915112345678";
const ZEILE_SQL = "SELECT status, idp_subject, stripe_customer_id, private_number, country FROM tenant WHERE id = $1";
const EINSTELLUNGEN_SQL = "SELECT count(*)::int AS anzahl FROM settings WHERE tenant_id = $1";

async function einstellungenZeilen(db, tenantId) {
  const { rows } = await db.query(EINSTELLUNGEN_SQL, [tenantId]);
  return rows[0].anzahl;
}

async function zeile(db, tenantId) {
  return (await db.query(ZEILE_SQL, [tenantId])).rows[0];
}

const FAELLE = [
  {
    name: "Ohne Felder entsteht ein aktiver Kunde ohne weitere Angaben und ohne Einstellungen",
    felder: undefined,
    zeile: { status: "active", idp_subject: null, stripe_customer_id: null, private_number: null, country: null },
    einstellungenZeilen: 0,
  },
  {
    name: "Kundenfelder, Stammdaten und Einstellungen landen in der Datenbank und im Leseweg",
    felder: {
      idpSubject: "sub_x",
      stripeCustomerId: "cus_x",
      privateNumber: NUMMER,
      country: "DE",
      settings: { agentName: "Iris", allowCallMemory: true },
    },
    zeile: { status: "active", idp_subject: "sub_x", stripe_customer_id: "cus_x", private_number: NUMMER, country: "DE" },
    kunde: { privateNumber: NUMMER, country: "DE" },
    einstellungen: { agentName: "Iris", allowCallMemory: true },
    einstellungenZeilen: 1,
  },
  {
    name: "Ein abweichender Status wird geschrieben",
    felder: { status: "inactive" },
    zeile: { status: "inactive", idp_subject: null, stripe_customer_id: null, private_number: null, country: null },
    einstellungenZeilen: 0,
  },
  {
    name: "Leere Einstellungen schreiben keine Einstellungszeile",
    felder: { settings: {} },
    zeile: { status: "active", idp_subject: null, stripe_customer_id: null, private_number: null, country: null },
    einstellungenZeilen: 0,
  },
];

for (const fall of FAELLE) {
  test(`legeMandantAn: ${fall.name}`, async () => {
    const { store, db } = await makePgTestStore();

    await legeMandantAn(store, TENANT, fall.felder);

    assert.deepEqual({ ...(await zeile(db, TENANT)) }, fall.zeile);
    assert.equal(await einstellungenZeilen(db, TENANT), fall.einstellungenZeilen);
    const kunde = await speicherBereiche(store).mandant.kunde(TENANT);
    for (const [feld, wert] of Object.entries(fall.kunde ?? {})) assert.equal(kunde[feld], wert, feld);
    for (const [feld, wert] of Object.entries(fall.einstellungen ?? {})) assert.equal(kunde.settings[feld], wert, `settings.${feld}`);
  });
}

const UNBEKANNT = [
  { name: "ein unbekanntes Kundenfeld", felder: { defaultLanguage: "de" }, feld: "defaultLanguage" },
  { name: "ein unbekannter Schlüssel in den Einstellungen", felder: { settings: { agentNmae: "Iris" } }, feld: "agentNmae" },
];

for (const fall of UNBEKANNT) {
  test(`legeMandantAn wirft bei ${fall.name} mit dessen Namen und legt keinen Kunden an`, async () => {
    const { store, db } = await makePgTestStore();

    await assert.rejects(() => legeMandantAn(store, TENANT, fall.felder), (fehler) => fehler.message.includes(fall.feld));

    assert.equal(await zeile(db, TENANT), undefined);
  });
}

test("legeMandantAn schreibt in eine übergebene Datenbank ohne Superuser, die ein Speicher danach liest", async () => {
  const db = await pgliteAlsRolleOhneSuperuser();
  const client = { query: (text, params) => db.query(text, params), exec: (sql) => db.exec(sql) };
  const speicher = makePgStoreMitSperre({ withClient: (fn) => fn(client) });
  await speicher.init();

  await legeMandantAn(db, TENANT, { country: "AT", settings: { agentName: "Iris" } });

  assert.equal((await zeile(db, TENANT)).country, "AT");
  const kunde = await speicherBereiche(speicher).mandant.kunde(TENANT);
  assert.equal(kunde.country, "AT");
  assert.equal(kunde.settings.agentName, "Iris");
});
