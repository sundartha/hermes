import assert from "node:assert/strict";
import { test } from "node:test";

import { isoVor } from "../_iel-inbound-harness.js";
import { makeTelnyxSigner } from "../helpers.js";
import { BOOTSTRAP_TENANT_ID } from "../pg-helpers.js";
import { mitInstanzenAufEchtemPostgres } from "./instanzen-auf-echtem-postgres.js";
import { ENDE_SQL, LEBT, OHNE_ANGABE, VERBUNDEN_SQL, beendetUm, calleeVon, nachfrageUmgebung, starteTelnyxUndElevenLabs } from "./leitung-nachfrage-attrappe.js";

const ZEITGRENZE_MS = 180_000;
const TAKT_MS = 40;
const VIELE_TAKTE_MS = 50 * TAKT_MS;
const LESE_ABSTAND_MS = 100;
const SPAETESTENS_MS = 20_000;
const ANZAHL = 30;

const lebende = Array.from({ length: ANZAHL }, (_leer, nr) => `call_9011_zwei_lebt_${nr}`);
const beendete = Array.from({ length: ANZAHL }, (_leer, nr) => `call_9011_zwei_weg_${nr}`);
const LEITUNG_WEG_UM = isoVor(30);

function verstrichen(ms) {
  const signal = AbortSignal.timeout(ms);
  return new Promise((weiter) => signal.addEventListener("abort", weiter, { once: true }));
}

async function spaetestens(bedingung) {
  const grenze = AbortSignal.timeout(SPAETESTENS_MS);
  while (!grenze.aborted && !(await bedingung())) await verstrichen(LESE_ABSTAND_MS);
}

const zeile = (id) => ({ id, tenant_id: BOOTSTRAP_TENANT_ID, begonnen: isoVor(125), abgehoben: isoVor(120), verbunden: isoVor(120), dauer: 36_000 });

test("9011 Nachfrage K8: laufen zwei Instanzen auf derselben Datenbank, wird jede Leitung innerhalb einer Minute nur einmal abgefragt, und jeder Anruf mit beendeter Leitung endet und bucht genau einmal", { timeout: ZEITGRENZE_MS }, async (t) => {
  const attrappe = await starteTelnyxUndElevenLabs();
  t.after(() => attrappe.close());
  for (const id of lebende) attrappe.antworte(calleeVon(id), LEBT);
  for (const id of beendete) attrappe.antworte(calleeVon(id), beendetUm(LEITUNG_WEG_UM));
  attrappe.antworteSonst(OHNE_ANGABE);
  const env = nachfrageUmgebung({ attrappe, signer: makeTelnyxSigner(), kennung: "9011_zwei", taktMs: TAKT_MS });

  await mitInstanzenAufEchtemPostgres(t, { env }, async ({ sql }) => {
    await sql(VERBUNDEN_SQL, [JSON.stringify([...lebende, ...beendete].map(zeile))]);

    const ende = async (id) => (await sql(ENDE_SQL, [id])).rows[0];
    const nichtBeendet = async () => {
      const staende = await Promise.all(beendete.map(async (id) => ({ id, ...(await ende(id)) })));
      return staende.filter(({ status, buchungen }) => status === "active" || buchungen === 0).map(({ id }) => id);
    };
    await spaetestens(async () => lebende.every((id) => attrappe.gefragt(calleeVon(id)) >= 1) && (await nichtBeendet()).length === 0);
    assert.deepEqual(await nichtBeendet(), [], "jeder Anruf mit beendeter Leitung endet und wird gebucht");
    await verstrichen(VIELE_TAKTE_MS);

    assert.deepEqual(
      [...lebende, ...beendete].filter((id) => attrappe.gefragt(calleeVon(id)) !== 1),
      [],
      "keine Leitung wird innerhalb einer Minute von beiden Instanzen oder mehrfach abgefragt",
    );
    for (const id of beendete) {
      const { status, ended_at: beendetUmZeit, minuten, buchungen } = await ende(id);
      assert.deepEqual(
        { status, ende: new Date(beendetUmZeit).toISOString(), minuten, buchungen },
        { status: "completed", ende: LEITUNG_WEG_UM, minuten: 2, buchungen: 1 },
        `${id}: ein Ende, eine Buchung`,
      );
    }
  });
});
