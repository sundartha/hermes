import assert from "node:assert/strict";
import { test } from "node:test";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { oeffneFassadeAufPglite } from "../pg-helpers.js";

const FREMDER_MANDANT = "t_bericht_json_ohne_eintrag";

const { speicher, db } = await oeffneFassadeAufPglite();
await db.query(`INSERT INTO tenant (id, status) VALUES ($1, 'active')`, [FREMDER_MANDANT]);
const anrufe = [BOOTSTRAP_TENANT_ID, FREMDER_MANDANT].map((tenantId) =>
  speicher.createCall({ direction: "outbound", from: "+4930111111", to: "+4930222222", tenantId }),
);
for (const anruf of anrufe) await speicher.persistCall(anruf.id);
const bereiche = speicher.speicherBereiche(speicher);

test("BERICHT-JSON: der Berichts-Leser liefert alle Anrufe, auch die eines Mandanten ohne Eintrag", async () => {
  const gelesen = await bereiche.berichtAnrufe.anrufeFuerBericht();
  assert.deepEqual(gelesen.map((anruf) => anruf.id).sort(), anrufe.map((anruf) => anruf.id).sort());
});

test("BERICHT-JSON: der Abgleich-Zustand enthaelt dieselben Anrufe", async () => {
  assert.ok(bereiche.kostenkorrektur, "der Abgleich-Zustand liegt im Bereich kostenkorrektur");
  const zustand = await bereiche.kostenkorrektur.abgleichZustand();
  assert.equal(zustand.calls.length, 2);
});
