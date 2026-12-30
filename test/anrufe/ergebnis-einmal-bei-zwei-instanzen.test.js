import assert from "node:assert/strict";
import { test } from "node:test";

import { BOOTSTRAP_TENANT_ID } from "../../src/begriffe/mandant.ts";
import { nowSeconds } from "../helpers.js";
import {
  AUFGABE, FERTIG, ZUSAMMENFASSUNG,
  folgenVon, legeVerbundenenAnrufAn, letzteZeile, meldeLeitungAufgelegt, werkzeug,
} from "./gespraech-nach-auflegen.js";
import { ENDE_SQL, calleeVon } from "./leitung-nachfrage-attrappe.js";
import { ERSTER_ABRUF_NACH_MS, LETZTER_ABRUF_NACH_MS } from "./welt-nach-auflegen.js";
import { auflegenAnBeidenInstanzen, bisGemeldet, eingehendAufgelegtAnBeidenInstanzen, mitZweiInstanzen } from "./zwei-instanzen-nach-auflegen.js";

const ZEITGRENZE_MS = 180_000;
const HTTP_OK = 200;
const MS_JE_S = 1_000;
const ANRUFE = Array.from({ length: 10 }, (_leer, nr) => `call_zwei_instanzen_${nr}_ende`);
const EINGEHENDE = Array.from({ length: 10 }, (_leer, nr) => `call_zwei_instanzen_eingehend_${nr}_ende`);
const KURZ_VOR_DEM_ERSTEN_ABRUF_MS = 59 * MS_JE_S;
const NICHT_VERBUNDENE_JE_FALL = 10;
const NICHT_VERBUNDEN_SQL = "UPDATE call SET bridged_at = NULL, elevenlabs_conversation_id = NULL WHERE id = $1";

test("arbeiten zwei Instanzen an denselben beendeten Anrufen, wird jedes Gespräch erst bewertet, wenn ElevenLabs es fertig hat, und dann genau einmal", { timeout: ZEITGRENZE_MS }, (t) =>
  mitZweiInstanzen(t, async (welt) => {
    const { instanzen, sql, anbieter, modell, warte } = welt;
    await auflegenAnBeidenInstanzen(welt, ANRUFE);
    const bewertet = () => ANRUFE.filter((callId) => modell.aufrufe(callId).length > 0);
    await welt.vergehen(KURZ_VOR_DEM_ERSTEN_ABRUF_MS);
    assert.deepEqual(ANRUFE.map((callId) => anbieter.gefragt(callId)), ANRUFE.map(() => 0), "59 Sekunden nach dem Auflegen hat keine Instanz ein Gespräch gelesen");
    await welt.vergehen(ERSTER_ABRUF_NACH_MS - KURZ_VOR_DEM_ERSTEN_ABRUF_MS);
    await warte(() => ANRUFE.every((callId) => anbieter.gefragt(callId) > 0));
    for (const { hintergrund } of instanzen) await hintergrund.abwarten();
    assert.deepEqual(ANRUFE.map((callId) => anbieter.gefragt(callId)), ANRUFE.map(() => 1), "60 Sekunden nach dem Auflegen lesen beide Instanzen zusammen jedes Gespräch einmal");
    assert.deepEqual(bewertet(), [], "solange ElevenLabs die Gespräche nicht fertig hat, darf keine der beiden Instanzen sie bewerten");

    for (const callId of ANRUFE) anbieter.gespraechIst(callId, FERTIG);
    await welt.vergehen(LETZTER_ABRUF_NACH_MS - ERSTER_ABRUF_NACH_MS);
    await bisGemeldet(welt, ANRUFE);
    const spaeter = "call_zwei_instanzen_spaeter_ende";
    anbieter.gespraechIst(spaeter, FERTIG);
    await auflegenAnBeidenInstanzen(welt, [spaeter]);
    await welt.vergehen(ERSTER_ABRUF_NACH_MS);
    await bisGemeldet(welt, [spaeter]);

    for (const [nr, callId] of ANRUFE.entries()) {
      const aufrufe = modell.aufrufe(callId);
      assert.equal(aufrufe.length, 1, `${callId}: genau eine bezahlte Bewertung`);
      assert.ok(aufrufe[0].includes(letzteZeile(callId)), `${callId}: bewertet wird das ganze Gespräch`);
      const { meldungen, aufgaben, zeilen } = await folgenVon(sql, callId);
      assert.deepEqual({ meldungen: meldungen.length, aufgaben, zeilen }, { meldungen: 1, aufgaben: [AUFGABE], zeilen: 0 }, callId);
      const ergebnis = await werkzeug(instanzen[nr % instanzen.length], "get_call_result", { call_id: callId });
      assert.deepEqual([ergebnis.result_pending, ergebnis.result_summary], [false, ZUSAMMENFASSUNG], callId);
    }
  }),
);

test("meldet Telnyx das Ende eingehender Anrufe an zwei Instanzen zugleich, endet jeder Anruf sofort und wird einmal gebucht; bewertet und in den Posteingang gestellt wird er genau einmal, sobald ElevenLabs fertig ist", { timeout: ZEITGRENZE_MS }, (t) =>
  mitZweiInstanzen(t, async (welt) => {
    const { instanzen, sql, anbieter, modell, warte } = welt;
    const endenVon = () => Promise.all(EINGEHENDE.map(async (callId) => (await sql(ENDE_SQL, [callId])).rows[0]));
    await eingehendAufgelegtAnBeidenInstanzen(welt, EINGEHENDE);
    const enden = await endenVon();
    assert.deepEqual(enden.map(({ status, buchungen }) => [status, buchungen]), EINGEHENDE.map(() => ["completed", 1]));

    const bewertet = () => EINGEHENDE.filter((callId) => modell.aufrufe(callId).length > 0);
    await welt.vergehen(KURZ_VOR_DEM_ERSTEN_ABRUF_MS);
    assert.deepEqual(EINGEHENDE.map((callId) => anbieter.gefragt(callId)), EINGEHENDE.map(() => 0), "59 Sekunden nach dem Auflegen hat keine Instanz ein Gespräch gelesen");
    await welt.vergehen(ERSTER_ABRUF_NACH_MS - KURZ_VOR_DEM_ERSTEN_ABRUF_MS);
    await warte(() => EINGEHENDE.every((callId) => anbieter.gefragt(callId) > 0));
    for (const { hintergrund } of instanzen) await hintergrund.abwarten();
    assert.deepEqual(EINGEHENDE.map((callId) => anbieter.gefragt(callId)), EINGEHENDE.map(() => 1), "60 Sekunden nach dem Auflegen lesen beide Instanzen zusammen jedes Gespräch einmal");
    assert.deepEqual(bewertet(), [], "solange ElevenLabs die Gespräche nicht fertig hat, darf keine der beiden Instanzen sie bewerten");

    for (const callId of EINGEHENDE) anbieter.gespraechIst(callId, FERTIG);
    await welt.vergehen(LETZTER_ABRUF_NACH_MS - ERSTER_ABRUF_NACH_MS);
    await bisGemeldet(welt, EINGEHENDE);
    const spaeter = "call_zwei_instanzen_eingehend_spaeter";
    anbieter.gespraechIst(spaeter, FERTIG);
    await eingehendAufgelegtAnBeidenInstanzen(welt, [spaeter]);
    await welt.vergehen(ERSTER_ABRUF_NACH_MS);
    await bisGemeldet(welt, [spaeter]);

    const { entries } = await werkzeug(instanzen[1], "check_inbox", { include_seen: true, language: "de" });
    for (const callId of EINGEHENDE) {
      const { meldungen, aufgaben, zeilen } = await folgenVon(sql, callId);
      const imPosteingang = entries.filter((eintrag) => eintrag.call_id === callId).map(({ result_summary }) => result_summary);
      assert.deepEqual(
        { bewertungen: modell.aufrufe(callId).length, meldungen: meldungen.length, aufgaben, zeilen, imPosteingang },
        { bewertungen: 1, meldungen: 1, aufgaben: [AUFGABE], zeilen: 0, imPosteingang: [ZUSAMMENFASSUNG] },
        callId,
      );
    }
    assert.deepEqual(await endenVon(), enden, "das Ergebnis ändert weder Ende noch Minuten");
  }),
);

const calleeAufgelegtAn = async (instanz, angaben) =>
  assert.equal(await meldeLeitungAufgelegt(instanz, { ...angaben, leitung: calleeVon(angaben.callId) }), HTTP_OK);
const abgebrochenAn = (instanz, { callId }) => werkzeug(instanz, "cancel_call", { call_id: callId });

for (const { fall, kennung, anErster } of [
  { fall: "meldet Telnyx dasselbe Auflegen eines nicht verbundenen Anrufs an zwei Instanzen zugleich", kennung: "doppelt", anErster: calleeAufgelegtAn },
  { fall: "bricht der Kunde einen nicht verbundenen Anruf an einer Instanz ab, während Telnyx der anderen das Auflegen meldet", kennung: "abbruch", anErster: abgebrochenAn },
])
  test(`${fall}, bekommt der Kunde genau eine Meldung und eine Buchung`, { timeout: ZEITGRENZE_MS }, (t) =>
    mitZweiInstanzen(t, async (welt) => {
      const { instanzen: [erste, zweite], sql, signer } = welt;
      const beende = async (callId) => {
        const jetztMs = nowSeconds() * MS_JE_S;
        await legeVerbundenenAnrufAn(sql, { callId, tenantId: BOOTSTRAP_TENANT_ID, jetztMs });
        await sql(NICHT_VERBUNDEN_SQL, [callId]);
        const angaben = { callId, signer, jetztMs };
        await Promise.all([anErster(erste, angaben), calleeAufgelegtAn(zweite, angaben)]);
      };
      const anrufe = Array.from({ length: NICHT_VERBUNDENE_JE_FALL }, (_leer, nr) => `call_nicht_verbunden_${kennung}_${nr}_ende`);
      await Promise.all(anrufe.map(beende));
      await bisGemeldet(welt, anrufe);
      const spaeter = `call_nicht_verbunden_${kennung}_spaeter`;
      await beende(spaeter);
      await bisGemeldet(welt, [spaeter]);

      for (const callId of [...anrufe, spaeter]) {
        const { meldungen } = await folgenVon(sql, callId);
        const { rows: [{ buchungen }] } = await sql(ENDE_SQL, [callId]);
        assert.deepEqual({ meldungen: meldungen.length, buchungen }, { meldungen: 1, buchungen: 1 }, `${callId}: ${JSON.stringify(meldungen)}`);
      }
    }),
  );
