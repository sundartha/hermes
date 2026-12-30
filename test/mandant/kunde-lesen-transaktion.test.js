import assert from "node:assert/strict";
import { test } from "node:test";

import { speicherBereiche } from "../../src/store/eingang.js";
import { eigeneNummerVerbinden } from "../helpers/eigene-nummer-verbinden.js";
import { legeMandantAn, makePgStoreMitSperre, testdatenbankAlsRolleOhneSuperuser } from "../pg-helpers.js";

const FREMDER_KONTEXT = "t_fremd";
const NUMMER = "+4915100000002";
const KUNDE_VORHER = { country: "DE", timezone: "Europe/Berlin", settings: { agentName: "Iris", allowBankData: true } };

const db = await testdatenbankAlsRolleOhneSuperuser();
const speicher = makePgStoreMitSperre({
  withClient: (arbeit) => arbeit({ query: (text, werte) => db.query(text, werte), exec: (sql) => db.exec(sql) }),
});
await speicher.init();

const alsMandant = (tenantId) => db.query(`SELECT set_config('app.current_tenant', $1, false)`, [tenantId]);

async function kontextDerVerbindung() {
  const { rows } = await db.query(`SELECT current_setting('app.current_tenant', true) AS kontext`);
  return rows[0].kontext;
}

const spalte = (name) => async (tenantId) => {
  const { rows } = await db.query(`SELECT ${name} AS wert FROM tenant WHERE id = $1`, [tenantId]);
  return rows[0].wert;
};

const WEGE = [
  {
    name: "Lesen des Kunden",
    kunde: { ownerName: "Ada Lovelace", firstName: "Ada" },
    weg: (tenantId) => speicher.kunde(tenantId),
    wirkung: (_tenantId, { settings, ownerName, firstName, country, timezone, privateNumber }) =>
      ({ agentName: settings.agentName, allowBankData: settings.allowBankData, ownerName, firstName, country, timezone, privateNumber }),
    erwartet: {
      agentName: "Iris",
      allowBankData: true,
      ownerName: "Ada Lovelace",
      firstName: "Ada",
      country: "DE",
      timezone: "Europe/Berlin",
      privateNumber: null,
    },
  },
  {
    name: "Speichern der eigenen Nummer",
    weg: (tenantId) => eigeneNummerVerbinden(speicher, tenantId, NUMMER),
    wirkung: spalte("private_number"),
    erwartet: NUMMER,
  },
  {
    name: "Speichern der Zeitzone",
    weg: (tenantId) => speicher.setTenantGeo(tenantId, { timezone: "Europe/Vienna" }),
    wirkung: spalte("timezone"),
    erwartet: "Europe/Vienna",
  },
  {
    name: "Speichern des Namens",
    weg: (tenantId) => speicherBereiche(speicher).mandantProfil.identitaetSetzen(tenantId, { firstName: "Grace", lastName: "Hopper" }),
    wirkung: spalte("owner_name"),
    erwartet: "Grace Hopper",
  },
];

for (const [nummer, { name, kunde, weg, wirkung, erwartet }] of WEGE.entries()) {
  test(`${name} gilt dem Kunden des Aufrufs, auch wenn an der Verbindung ein anderer steht, und lässt diesen stehen`, async () => {
    const tenantId = `t_kunde_weg_${nummer}`;
    await legeMandantAn(db, tenantId, { ...KUNDE_VORHER, ...kunde });
    await alsMandant(FREMDER_KONTEXT);

    const ergebnis = await weg(tenantId);

    assert.equal(await kontextDerVerbindung(), FREMDER_KONTEXT);
    assert.deepEqual(await wirkung(tenantId, ergebnis), erwartet);
  });
}
