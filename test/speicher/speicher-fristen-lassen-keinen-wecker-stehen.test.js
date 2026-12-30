import assert from "node:assert/strict";
import { test } from "node:test";

import { beendeAnrufOhneLeitung, legeLaufendenAnrufAn } from "../anrufe/laufender-anruf.js";
import { BOOTSTRAP_TENANT_ID, oeffneFassadeAufTestdatenbank } from "../pg-helpers.js";

const BELEGUNGEN = 3;
const LESUNGEN = 3;
const MANDANT = "tenant_wecker";

const { speicher, db } = await oeffneFassadeAufTestdatenbank();

const sql = (text, werte) => db.query(text, werte);
const laufendeWecker = () => process.getActiveResourcesInfo().filter((art) => art === "Timeout").length;

async function belegenUndBeenden(callId) {
  await legeLaufendenAnrufAn(sql, { callId, tenantId: MANDANT });
  const { entscheidung } = await speicher.leitungsplaetze.belegenAusgehend({
    callId,
    tenantId: MANDANT,
    weg: "elevenlabs",
    hoechstzahlKunde: BELEGUNGEN,
  });
  assert.equal(entscheidung, speicher.LEITUNGSPLATZ_ENTSCHEIDUNG.FREI, "die Belegung gelingt");
  await beendeAnrufOhneLeitung(sql, callId);
}

test("Leitungsplaetze: nach fertigen Belegungen bleibt kein Wecker der Frist stehen, der den Prozess beim Abschalten aufhaelt", async () => {
  await belegenUndBeenden("call_wecker_aufwaermen");
  const vorher = laufendeWecker();
  for (let nr = 0; nr < BELEGUNGEN; nr += 1) await belegenUndBeenden(`call_wecker_${nr}`);
  const nachher = laufendeWecker();
  assert.ok(
    nachher <= vorher,
    `nach ${BELEGUNGEN} fertigen Belegungen laeuft kein zusaetzlicher Wecker der Frist mehr (vorher ${vorher}, nachher ${nachher})`,
  );
});

test("Kundenlesung: nach fertigem Lesen bleibt kein Wecker der Frist stehen, der den Prozess beim Abschalten aufhaelt", async () => {
  assert.ok((await speicher.kunde(BOOTSTRAP_TENANT_ID)).settings, "das Aufwaermen liest den Kunden");
  const vorher = laufendeWecker();
  for (let nr = 0; nr < LESUNGEN; nr += 1) {
    assert.ok((await speicher.kunde(BOOTSTRAP_TENANT_ID)).settings, "das Lesen gelingt innerhalb der Frist");
  }
  const nachher = laufendeWecker();
  assert.ok(
    nachher <= vorher,
    `nach ${LESUNGEN} fertigen Kundenlesungen laeuft kein zusaetzlicher Wecker der Frist mehr (vorher ${vorher}, nachher ${nachher})`,
  );
});
