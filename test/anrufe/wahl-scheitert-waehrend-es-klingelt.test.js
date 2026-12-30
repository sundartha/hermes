import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { abrufMitFrist } from "../gemeinsam/antwortfrist.mjs";
import { vorspannMandanten } from "../gemeinsam/vorspann-fahrzeug.js";
import { seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import {
  calleeAdresse,
  calleeVon,
  makeTelnyxSigner,
  meldeAnAdresse,
  neueAnrufNummer,
  starteAnruf,
  starteAttrappe,
  vorspannUmgebung,
} from "./el-bein-attrappe.js";

const GRENZE = { timeout: 120_000 };
const HTTP_OK = 200;
const HTTP_ANBIETERFEHLER = 500;
const HTTP_BAD_GATEWAY = 502;

const mandanten = vorspannMandanten({ kennung: "wahl_scheitert", anzahl: 2, angaben: { ownerName: "Jonas Beispiel" } });
const signer = makeTelnyxSigner();
const offeneWahlen = [];
let attrappe;
let srv;

function halteWahlantwortZurueck(callId, res) {
  const { promise, resolve } = Promise.withResolvers();
  offeneWahlen.push({ callId, res, weiter: resolve });
  attrappe.ereignisse.emit("aenderung");
  return promise;
}

before(async () => {
  attrappe = await starteAttrappe(undefined, null, halteWahlantwortZurueck);
  srv = await starteHermesAufTestdatenbank({
    env: { ...vorspannUmgebung({ attrappe, signer, publicUrl: "https://agent.test", kennung: "wahl_scheitert" }), ...mandanten.env },
    seed: seedState(mandanten.saat),
  });
}, GRENZE);

after(async () => {
  for (const { weiter } of offeneWahlen) weiter();
  await srv?.stop();
  await attrappe?.close();
}, GRENZE);

const auflegebefehle = (callId) => attrappe.pfade.filter((pfad) => pfad === `/v2/calls/${calleeVon(callId)}/actions/hangup`).length;

async function statusVon(callId) {
  const { calls } = await srv.leseSpeicher();
  return calls.find(({ id }) => id === callId).status;
}

async function klingelnVorDerWahlantwort(t, { nummer, kopf }) {
  const bisher = offeneWahlen.length;
  const antwort = starteAnruf(srv, neueAnrufNummer(nummer), { kopf });
  const { callId, res, weiter } = await srv.warteBis(t, () => offeneWahlen[bisher], [attrappe.ereignisse]);
  await meldeAnAdresse({ srv, signer }, calleeAdresse(attrappe, callId), { typ: "call.initiated", leitung: calleeVon(callId) });
  await srv.hintergrund.abwarten();
  assert.equal(auflegebefehle(callId), 0, "Testaufbau: das Telefon klingelt, noch hat niemand aufgelegt");
  const wahlScheitert = async () => {
    res.writeHead(HTTP_ANBIETERFEHLER, { "content-type": "application/json" });
    res.end(JSON.stringify({ errors: [{ detail: "Anbieterfehler" }] }));
    weiter();
    const { status } = await antwort;
    await srv.hintergrund.abwarten();
    return status;
  };
  return { callId, wahlScheitert };
}

async function lehneSpeichernDerLeitungAb(callId) {
  await srv.sql(`CREATE FUNCTION leitung_speichern_scheitert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'Leitung nicht speicherbar'; END $$`);
  await srv.sql(`CREATE TRIGGER leitung_speichern_scheitert BEFORE UPDATE OF call_control_id ON call FOR EACH ROW
    WHEN (NEW.id = '${callId}' AND NEW.call_control_id IS DISTINCT FROM OLD.call_control_id) EXECUTE FUNCTION leitung_speichern_scheitert()`);
}

describe("Das Telefon des Angerufenen klingelt schon, da beantwortet Telnyx den Wählbefehl mit einem Fehler", () => {
  it("der Kunde hat vorher abgebrochen: Hermes legt genau einmal auf, und der Anruf bleibt abgebrochen", GRENZE, async (t) => {
    const { kopf } = mandanten.naechster();
    const { callId, wahlScheitert } = await klingelnVorDerWahlantwort(t, { nummer: 0, kopf });
    const abbruch = await abrufMitFrist(`${srv.localUrl}/api/calls/${callId}/cancel`, { method: "POST", headers: kopf });
    assert.equal(abbruch.status, HTTP_OK, "Testaufbau: der Abbruch ist angenommen");

    await wahlScheitert();

    assert.equal(auflegebefehle(callId), 1, "Auflegebefehle für die Leitung des Angerufenen");
    assert.equal(await statusVon(callId), "cancelled");
  });

  it("die Datenbank kann die Leitung nicht speichern: Hermes legt trotzdem genau einmal auf, und der Kunde erfährt den Fehler", GRENZE, async (t) => {
    const { kopf } = mandanten.naechster();
    const { callId, wahlScheitert } = await klingelnVorDerWahlantwort(t, { nummer: 1, kopf });
    await lehneSpeichernDerLeitungAb(callId);

    const status = await wahlScheitert();

    assert.equal(auflegebefehle(callId), 1, "Auflegebefehle für die Leitung des Angerufenen");
    assert.equal(status, HTTP_BAD_GATEWAY, "Antwort an den Kunden");
    assert.equal(await statusVon(callId), "failed");
  });
});
