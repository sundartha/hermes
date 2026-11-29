import assert from "node:assert/strict";
import { test } from "node:test";

import { REIFE } from "../../src/begriffe/abrechnung.ts";
import { KOSTENART } from "../../src/billing/kostenarten.ts";
import { belegeUebernehmen, macheKostenbelegeSql } from "../../src/store/kostenbelege-sql.ts";
import { legeMandantAn, makePgTestStore } from "../pg-helpers.js";

const MANDANT = "tenant_beleg_a";
const ANDERER = "tenant_beleg_b";
const FEHLER_LOG = "[pg] kostenbelege fehlgeschlagen:";
const SIP = KOSTENART.TELNYX_SIP;
const ZEILEN_SQL = "SELECT count(*)::int AS anzahl FROM call_cost_evidence";

const belegt = (betrag) => ({ traeger: SIP, reife: REIFE.BELEGT, betragMikroCents: betrag, waehrung: "EUR", quelle: "test" });

test("Der Beleg eines Mandanten steht unter seinem Mandanten und der Nachbar liest ihn nicht", async () => {
  const { store: a, runner, db } = await makePgTestStore();
  await legeMandantAn(a, MANDANT);
  await legeMandantAn(a, ANDERER);
  await a.ensureTenant(MANDANT);
  await a.ensureTenant(ANDERER);
  const callId = a.createCall({ direction: "outbound", from: "+49123", to: "+49456", tenantId: MANDANT }).id;
  const fremderCall = a.createCall({ direction: "outbound", from: "+49123", to: "+49456", tenantId: ANDERER }).id;
  a.recordCallCostEvidence({ callId, ...belegt(1) });
  a.recordCallCostEvidence({ callId: fremderCall, ...belegt(2) });
  await a.drainFlushes();
  const { rows } = await db.query(ZEILEN_SQL);
  assert.equal(rows[0].anzahl, 2);
  const sql = macheKostenbelegeSql({ einreihen: (arbeit) => runner.withClient(arbeit) });
  const eigene = await sql.nachladen(MANDANT, callId);
  assert.deepEqual(eigene.map((zeile) => zeile.betragMikroCents), [1]);
  assert.deepEqual(await sql.nachladen(MANDANT, fremderCall), []);
  assert.deepEqual((await sql.nachladen(ANDERER, fremderCall)).map((zeile) => zeile.tenantId), [ANDERER]);
});

test("Ein Fehler beim Schreiben und beim Nachladen steht als Fehlerzeile im Log und wirft nicht", async () => {
  const meldungen = [];
  const sql = macheKostenbelegeSql({
    einreihen: () => Promise.reject(new Error("db weg")),
    protokoll: { error: (...teile) => meldungen.push(teile) },
  });
  assert.equal(await sql.schreiben({ tenantId: MANDANT, callId: "c", traeger: SIP, reife: REIFE.ERWARTET }), null);
  assert.equal(await sql.nachladen(MANDANT, "c"), null);
  assert.deepEqual(meldungen, [
    [FEHLER_LOG, "db weg"],
    [FEHLER_LOG, "db weg"],
  ]);
});

const zeile = (reife, betrag) => ({ callId: "c1", traeger: SIP, reife, betragMikroCents: betrag });

test("Uebernehmen: die Datenbank gilt nur, wenn sie nicht hinter der Kopie liegt", () => {
  const tabelle = [
    ["Kopie ohne die Zeile nimmt sie auf", [], [zeile(REIFE.BELEGT, 5)], [[REIFE.BELEGT, 5]]],
    ["Datenbank weiter nimmt die Kopie mit", [zeile(REIFE.ERWARTET, null)], [zeile(REIFE.BELEGT, 5)], [[REIFE.BELEGT, 5]]],
    ["Datenbank gleich weit nimmt die Kopie mit", [zeile(REIFE.VORLAEUFIG, 1)], [zeile(REIFE.VORLAEUFIG, 2)], [[REIFE.VORLAEUFIG, 2]]],
    ["Datenbank zurueck laesst die Kopie", [zeile(REIFE.BELEGT, 5)], [zeile(REIFE.ERWARTET, null)], [[REIFE.BELEGT, 5]]],
  ];
  for (const [name, kopie, gelesen, erwartet] of tabelle) {
    belegeUebernehmen(kopie, gelesen);
    assert.deepEqual(kopie.map((eintrag) => [eintrag.reife, eintrag.betragMikroCents]), erwartet, name);
  }
});
