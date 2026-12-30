import assert from "node:assert/strict";
import { after, before, test } from "node:test";

import { abhebenBisElGewaehlt, meldeEreignis, vorspannMandanten } from "../gemeinsam/vorspann-fahrzeug.js";
import { seedState } from "../helpers.js";
import { uhrAnhalten, uhrVorstellen } from "../helpers/test-uhr.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { calleeVon, elVon, legeAnruf, neueAnrufNummer } from "./el-bein-attrappe.js";

const GRENZE = { timeout: 120_000 };
const BIS_KLINGELN_MS = 2_500;
const NUMMER_ENDE_STELLEN = 7;

const mandanten = vorspannMandanten({ kennung: "zeitachse", anzahl: 2, angaben: { ownerName: "Jonas Beispiel" } });
let srv;

before(async () => {
  srv = await starteHermesAufTestdatenbank({ env: { ELEVENLABS_OUTBOUND_ENABLED: "true", ...mandanten.env }, seed: seedState(mandanten.saat) });
  await uhrAnhalten(srv);
}, GRENZE);

after(() => srv?.stop(), GRENZE);

const zeilenMit = (text) => srv.stdout.split("\n").filter((zeile) => zeile.includes(text));
const zeitachse = (callId) => zeilenMit("[el-vorspann]").filter((zeile) => zeile.includes(`call=${callId}`));
const klingelMessungen = (callId) => zeitachse(callId).filter((zeile) => zeile.includes("auftrag_bis_klingeln"));
const befehleAnTelnyx = (callId) => srv.vorspannAttrappe.pfade.filter((pfad) => pfad.includes(callId));

async function anrufIn(callId) {
  const { calls } = await srv.leseSpeicher();
  return calls.find(({ id }) => id === callId);
}

async function esKlingelt(t, callId, bein) {
  await meldeEreignis(srv, callId, { typ: "call.ringing", bein });
  await srv.warteBis(t, () => zeilenMit(`verarbeitet {"callId":"${callId}","ereignis":"klingelt"`).length > 0);
}

test("Klingelt es beim Angerufenen, misst Hermes die Zeit seit dem Auftrag, der Anruf bleibt unveraendert und das Log nennt keine Nummer", GRENZE, async (t) => {
  const nummer = neueAnrufNummer(0);
  const mandant = mandanten.naechster();
  const callId = await legeAnruf(srv, nummer, mandant);
  const vorher = await anrufIn(callId);
  const befehleVorher = befehleAnTelnyx(callId);
  await uhrVorstellen(srv, BIS_KLINGELN_MS);

  await esKlingelt(t, callId, calleeVon(callId));

  const messungen = klingelMessungen(callId);
  assert.equal(messungen.length, 1, messungen.join("\n"));
  assert.ok(messungen[0].split(" ").includes(`ms=${BIS_KLINGELN_MS}`), messungen[0]);
  assert.deepEqual(await anrufIn(callId), vorher);
  assert.equal(vorher.status, "active");
  assert.deepEqual(befehleAnTelnyx(callId), befehleVorher, "Klingeln loest keinen Befehl an Telnyx aus");

  const zeilen = zeitachse(callId);
  assert.ok(zeilen.some((zeile) => zeile.includes("auftrag_bis_wahl")), "die Zeitachse enthaelt auch den Start des Anrufs");
  for (const e164 of [nummer, mandant.e164]) {
    const mitNummer = zeilen.filter((zeile) => zeile.includes(e164.slice(-NUMMER_ENDE_STELLEN)));
    assert.deepEqual(mitNummer, [], "in der Zeitachse steht keine Telefonnummer");
  }
});

test("Klingelt es beim Sprachagenten von ElevenLabs, zaehlt das nicht als Klingeln beim Angerufenen", GRENZE, async (t) => {
  const callId = await legeAnruf(srv, neueAnrufNummer(1), mandanten.naechster());
  await abhebenBisElGewaehlt(srv, callId, t.signal);

  await esKlingelt(t, callId, elVon(callId));

  assert.deepEqual(klingelMessungen(callId), []);
});
