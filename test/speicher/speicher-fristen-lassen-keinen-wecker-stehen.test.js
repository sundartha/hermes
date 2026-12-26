import assert from "node:assert/strict";
import { test } from "node:test";

import { legeLaufendenAnrufAn } from "../anrufe/laufender-anruf.js";
import { BOOTSTRAP_TENANT_ID, oeffneFassadeAufPglite } from "../pg-helpers.js";

const BELEGUNGEN = 3;
const LESUNGEN = 3;
const HOECHSTDAUER_S = 60;
const MANDANT = "tenant_wecker";

const { speicher, db } = await oeffneFassadeAufPglite();

const laufendeWecker = () => process.getActiveResourcesInfo().filter((art) => art === "Timeout").length;

async function belegenUndFreigeben(callId) {
  await legeLaufendenAnrufAn((text, werte) => db.query(text, werte), { callId, tenantId: MANDANT });
  const { entscheidung } = await speicher.leitungsplaetze.belegenAusgehend({
    callId,
    tenantId: MANDANT,
    weg: "elevenlabs",
    maxDauerS: HOECHSTDAUER_S,
    hoechstzahlKunde: BELEGUNGEN,
  });
  assert.equal(entscheidung, speicher.LEITUNGSPLATZ_ENTSCHEIDUNG.FREI, "die Belegung gelingt");
  await speicher.leitungsplaetze.freigeben(callId);
}

test("Leitungsplaetze: nach fertigen Belegungen und Freigaben bleibt kein Wecker der Frist stehen, der den Prozess beim Abschalten aufhaelt", async () => {
  await belegenUndFreigeben("call_wecker_aufwaermen");
  const vorher = laufendeWecker();
  for (let nr = 0; nr < BELEGUNGEN; nr += 1) await belegenUndFreigeben(`call_wecker_${nr}`);
  const nachher = laufendeWecker();
  assert.ok(
    nachher <= vorher,
    `nach ${BELEGUNGEN} fertigen Belegungen und Freigaben laeuft kein zusaetzlicher Wecker der Frist mehr (vorher ${vorher}, nachher ${nachher})`,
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
