import assert from "node:assert/strict";
import { test } from "node:test";

import { isoVor } from "../_iel-inbound-harness.js";
import { makeTelnyxSigner } from "../helpers.js";
import { uhrStellen, uhrVorstellen } from "../helpers/test-uhr.js";
import { BOOTSTRAP_TENANT_ID } from "../pg-helpers.js";
import { mitInstanzenAufEchtemPostgres } from "./instanzen-auf-echtem-postgres.js";
import { ENDE_SQL, LEBT, OHNE_ANGABE, VERBUNDEN_SQL, beendetUm, calleeVon, nachfrageUmgebung, starteTelnyxUndElevenLabs } from "./leitung-nachfrage-attrappe.js";

const ZEITGRENZE_MS = 180_000;
const TAKT_MS = 15_000;
const UEBER_EINE_MINUTE_MS = 61_000;
const ANZAHL = 30;

const lebende = Array.from({ length: ANZAHL }, (_leer, nr) => `call_9011_zwei_lebt_${nr}`);
const beendete = Array.from({ length: ANZAHL }, (_leer, nr) => `call_9011_zwei_weg_${nr}`);
const JETZT = isoVor(0);
const vorSekunden = (sekunden) => isoVor(sekunden, Date.parse(JETZT));
const LEITUNG_WEG_UM = vorSekunden(30);

const zeile = (id) => ({ id, tenant_id: BOOTSTRAP_TENANT_ID, begonnen: vorSekunden(125), abgehoben: vorSekunden(120), verbunden: vorSekunden(120), dauer: 36_000 });

test("9011 Nachfrage K8: laufen zwei Instanzen auf derselben Datenbank, wird jede Leitung innerhalb einer Minute nur einmal abgefragt, und jeder Anruf mit beendeter Leitung endet und bucht genau einmal", { timeout: ZEITGRENZE_MS }, async (t) => {
  const attrappe = await starteTelnyxUndElevenLabs();
  t.after(() => attrappe.close());
  for (const id of lebende) attrappe.antworte(calleeVon(id), LEBT);
  for (const id of beendete) attrappe.antworte(calleeVon(id), beendetUm(LEITUNG_WEG_UM));
  attrappe.antworteSonst(OHNE_ANGABE);
  const env = nachfrageUmgebung({ attrappe, signer: makeTelnyxSigner(), kennung: "9011_zwei", taktMs: TAKT_MS });

  await mitInstanzenAufEchtemPostgres(t, { env }, async ({ instanzen, sql }) => {
    const beideFragenGleichzeitig = () => Promise.all(instanzen.map((instanz) => instanz.hintergrund.starte("fristen")));
    const andersGefragt = (ids, anzahl) => ids.filter((id) => attrappe.gefragt(calleeVon(id)) !== anzahl).map((id) => `${id}: ${attrappe.gefragt(calleeVon(id))}`);
    for (const instanz of instanzen) {
      await instanz.hintergrund.anhalten();
      await uhrStellen(instanz, JETZT);
    }
    await sql(VERBUNDEN_SQL, [JSON.stringify([...lebende, ...beendete].map(zeile))]);

    await beideFragenGleichzeitig();
    assert.deepEqual(andersGefragt([...lebende, ...beendete], 1), [], "beide Instanzen zusammen fragen jede Leitung genau einmal ab");
    await beideFragenGleichzeitig();
    assert.deepEqual(andersGefragt([...lebende, ...beendete], 1), [], "innerhalb derselben Minute wird keine Leitung noch einmal abgefragt");

    for (const instanz of instanzen) await uhrVorstellen(instanz, UEBER_EINE_MINUTE_MS);
    await beideFragenGleichzeitig();
    assert.deepEqual(andersGefragt(lebende, 2), [], "nach einer Minute wird jede laufende Leitung genau ein weiteres Mal abgefragt");
    assert.deepEqual(andersGefragt(beendete, 1), [], "eine beendete Leitung wird nicht mehr abgefragt");

    for (const id of beendete) {
      const { status, ended_at: beendetUmZeit, minuten, buchungen } = (await sql(ENDE_SQL, [id])).rows[0];
      assert.deepEqual(
        { status, ende: new Date(beendetUmZeit).toISOString(), minuten, buchungen },
        { status: "completed", ende: LEITUNG_WEG_UM, minuten: 2, buchungen: 1 },
        `${id}: ein Ende, eine Buchung`,
      );
    }
  });
});
