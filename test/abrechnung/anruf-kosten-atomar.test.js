import assert from "node:assert/strict";
import { test } from "node:test";

import { MANDANT_A, MANDANT_B, KOSTEN_CENT, abzugMit, instanz, offenerAnruf } from "./nachbuchlauf-hilfen.js";

const ZEITGRENZE_MS = 120_000;
const MANDANT_SETZEN_SQL = "SELECT set_config('app.current_tenant', $1, false)";
const NUTZUNG_ANLEGEN_SQL = "INSERT INTO usage (tenant_id) VALUES ($1) ON CONFLICT (tenant_id) DO NOTHING";
const USAGE_STOERUNG = "CREATE TRIGGER usage_weg BEFORE UPDATE ON usage FOR EACH ROW EXECUTE FUNCTION schreiben_weg()";
const USAGE_HEILUNG = "DROP TRIGGER usage_weg ON usage";
const abrechnungLog = (callId) => `[terminateAndBillCall] Settlement fehlgeschlagen (call=${callId}):`;

async function aufbau({ speicher, db }) {
  const a = await offenerAnruf(speicher, { mandant: MANDANT_A, kosten: null, beendet: false, endeVorStunden: 0 });
  const b = await offenerAnruf(speicher, { mandant: MANDANT_B, kosten: null, beendet: false, endeVorStunden: 0 });
  await speicher.drainFlushes();
  for (const mandant of [MANDANT_A, MANDANT_B]) {
    await db.query(MANDANT_SETZEN_SQL, [mandant]);
    await db.query(NUTZUNG_ANLEGEN_SQL, [mandant]);
  }
  return { a, b };
}

const abschliessen = (hermes, anruf) =>
  hermes.ruf(`/voice/status?callId=${anruf.callId}`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ CallStatus: "completed" }).toString(),
  });

const stand = async (hermes, anruf) => ({
  kosten: (await hermes.anrufZeile(anruf)).kosten,
  abgerechnet: (await hermes.anrufZeile(anruf)).abgerechnet,
  nutzung: await hermes.nutzung(anruf.mandant),
});

test("Gutfall: Anrufzeile und Nutzung tragen denselben Betrag, ein zweiter Abschluss und der Flush eines anderen Mandanten ändern nichts", { timeout: ZEITGRENZE_MS }, async (t) => {
  const lauf = await abzugMit(aufbau);
  const hermes = await instanz(t, lauf);
  const { a, b } = lauf.anrufe;

  await abschliessen(hermes, a);
  await hermes.abgerechnet(t, a);
  assert.deepEqual(await stand(hermes, a), { kosten: KOSTEN_CENT, abgerechnet: true, nutzung: KOSTEN_CENT });
  assert.equal(await hermes.nutzung(MANDANT_B), 0);

  await abschliessen(hermes, a);
  await abschliessen(hermes, b);
  await hermes.abgerechnet(t, b);

  assert.deepEqual(await stand(hermes, a), { kosten: KOSTEN_CENT, abgerechnet: true, nutzung: KOSTEN_CENT });
  assert.deepEqual(await stand(hermes, b), { kosten: KOSTEN_CENT, abgerechnet: true, nutzung: KOSTEN_CENT });
});

test("Scheitert das Schreiben der Nutzung, bleibt die Anrufzeile leer; nach hartem Neustart bucht der Abschluss die Kosten genau einmal", { timeout: ZEITGRENZE_MS }, async (t) => {
  const lauf = await abzugMit(aufbau, { stoerung: USAGE_STOERUNG });
  const { a } = lauf.anrufe;
  const erste = await instanz(t, lauf);

  await abschliessen(erste, a);
  await erste.warteBis(t, () => erste.ausgabe().includes(abrechnungLog(a.callId)));

  assert.deepEqual(await stand(erste, a), { kosten: null, abgerechnet: false, nutzung: 0 });

  await erste.zieheAb();
  await erste.hartBeenden();
  const zweite = await instanz(t, lauf);
  await zweite.fuehreAus(USAGE_HEILUNG);
  await abschliessen(zweite, a);
  await zweite.abgerechnet(t, a);

  assert.deepEqual(await stand(zweite, a), { kosten: KOSTEN_CENT, abgerechnet: true, nutzung: KOSTEN_CENT });
});
