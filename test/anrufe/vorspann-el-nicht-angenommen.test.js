import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { abhebenBisElGewaehlt, beinLegtAuf, meldeEreignis, vorspannMandanten } from "../gemeinsam/vorspann-fahrzeug.js";
import { seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import { calleeVon, elVon, legeAnruf, neueAnrufNummer } from "./el-bein-attrappe.js";
import { initInhaltAufTestdatenbank } from "./init-inhalt-testdatenbank.js";

const GRENZE = { timeout: 120_000 };
const INSTANZ = "inst-6125";
const ROHE_NUMMER = "+4915112399871";
const LOG_ANFANG_ZEICHEN = 40;

const URSACHEN = [
  { name: "alle Angaben", gemeldet: { hangup_cause: "timeout", sip_hangup_cause: "480", hangup_source: "callee" }, gespeichert: ["timeout", "480", "callee"] },
  { name: "Ursache und SIP-Code", gemeldet: { hangup_cause: "timeout", sip_hangup_cause: "480" }, gespeichert: ["timeout", "480", "-"] },
  { name: "nur der SIP-Code", gemeldet: { sip_hangup_cause: "603" }, gespeichert: ["-", "603", "-"] },
  { name: "nur die Ursache", gemeldet: { hangup_cause: "timeout" }, gespeichert: ["timeout", "-", "-"] },
  { name: "weder Ursache noch SIP-Code", gemeldet: { hangup_source: "callee" }, gespeichert: ["-", "-", "callee"] },
  { name: "gar keine Angabe", gemeldet: {}, gespeichert: ["-", "-", "-"] },
  { name: "unsichere Zeichen", gemeldet: { hangup_cause: "x y;z", sip_hangup_cause: 480, hangup_source: ROHE_NUMMER }, gespeichert: ["-", "-", "-"] },
];
const ANZAHL_FAELLE = URSACHEN.length + 2;

describe("ElevenLabs nimmt den Anruf nicht an, während der Angerufene die Ansage hört", () => {
  const mandanten = vorspannMandanten({ kennung: "el_nicht_angenommen", anzahl: ANZAHL_FAELLE, angaben: { ownerName: "Jonas Beispiel" } });
  let srv;
  let nummer = 0;

  before(async () => {
    srv = await starteHermesAufTestdatenbank({
      env: { ELEVENLABS_OUTBOUND_ENABLED: "true", RENDER_INSTANCE_ID: INSTANZ, ...mandanten.env },
      seed: seedState(mandanten.saat),
    });
  }, GRENZE);

  after(() => srv?.stop(), GRENZE);

  const warteAuf = (t, bedingung) => srv.warteBis(t, bedingung, [srv.vorspannAttrappe.ereignisse]);
  const aktionen = (bein, aktion) => {
    const { pfade } = srv.vorspannAttrappe;
    return pfade.filter((pfad) => pfad === `/v2/calls/${bein}/actions/${aktion}`).length;
  };
  const gespeicherterAnruf = async (callId) => (await srv.leseSpeicher()).calls.find(({ id }) => id === callId);
  const neuerAnruf = (auftrag) => legeAnruf(srv, neueAnrufNummer((nummer += 1)), { ...mandanten.naechster(), ...auftrag });
  const logzeilen = (callId, art) => srv.stdout.split("\n").filter((zeile) => zeile.includes(`[el-vorspann] ${art} `) && zeile.includes(`call=${callId}`));

  async function anrufInDerAnsage(t) {
    const callId = await neuerAnruf();
    await abhebenBisElGewaehlt(srv, callId, t.signal);
    await warteAuf(t, () => aktionen(calleeVon(callId), "playback_start") === 1);
    return callId;
  }

  async function beendeterAnruf(t, callId) {
    await warteAuf(t, async () => (await gespeicherterAnruf(callId)).status !== "active");
    return gespeicherterAnruf(callId);
  }

  for (const { name, gemeldet, gespeichert } of URSACHEN)
    it(`ElevenLabs legt vor der Verbindung auf, ${name}: der Anruf endet als gescheitert ohne zweite Ansage`, GRENZE, async (t) => {
      const callId = await anrufInDerAnsage(t);
      await beinLegtAuf(srv, callId, { vomElBein: true, angaben: gemeldet });
      await warteAuf(t, () => aktionen(calleeVon(callId), "hangup") >= 1);

      const { status, failureReason, elFallbackAt } = await beendeterAnruf(t, callId);
      const [ursache, sip, quelle] = gespeichert;
      assert.equal(status, "failed");
      assert.equal(failureReason, `el_uebergabe_gescheitert:hangup_cause=${ursache} sip_hangup_cause=${sip} hangup_source=${quelle} instanz=${INSTANZ}`);
      assert.ok(elFallbackAt, "der Zeitpunkt der gescheiterten Übergabe ist gespeichert");

      const auflegungen = aktionen(calleeVon(callId), "hangup");
      await meldeEreignis(srv, callId, { typ: "call.playback.ended", bein: calleeVon(callId), status: "completed" });
      await warteAuf(t, () => aktionen(calleeVon(callId), "hangup") > auflegungen);
      assert.equal(aktionen(calleeVon(callId), "playback_start"), 1, "der Angerufene hört keine zweite Ansage");
      assert.equal(aktionen(calleeVon(callId), "speak"), 0, "der Angerufene hört keinen Ersatztext");
      assert.equal(aktionen(calleeVon(callId), "bridge"), 0, "der Angerufene wird nicht verbunden");
      assert.equal(aktionen(elVon(callId), "hangup"), 0, "die schon beendete Leitung wird nicht noch einmal aufgelegt");

      await warteAuf(t, () => logzeilen(callId, "el_bein_aufgelegt").length === 1);
      assert.ok(!srv.stdout.includes(ROHE_NUMMER), "eine Rufnummer in den Angaben des Anbieters steht nicht im Log");
      assert.ok(!srv.stdout.includes("x y;z"), "unsichere Zeichen des Anbieters stehen nicht im Log");
    });

  it("legt der Angerufene selbst auf, ist das kein Fehler von ElevenLabs", GRENZE, async (t) => {
    const callId = await anrufInDerAnsage(t);
    await beinLegtAuf(srv, callId, { angaben: { hangup_cause: "normal_clearing" } });
    await warteAuf(t, () => aktionen(elVon(callId), "hangup") >= 1);

    const { status, failureReason, elFallbackAt } = await beendeterAnruf(t, callId);
    assert.equal(status, "completed");
    assert.equal(failureReason ?? null, null);
    assert.equal(elFallbackAt ?? null, null);
  });

  it("Ziffern aus der gesprochenen Eröffnung stehen nicht im Log", GRENZE, async (t) => {
    const callId = await neuerAnruf({ objective: "Tisch 4711 reservieren", opening_sentence: "Tisch 4711 möchte ich reservieren." });
    const { dynamic_variables: variablen } = await initInhaltAufTestdatenbank(srv, { callId, signal: t.signal });
    assert.ok(variablen.eroeffnung_gesagt.slice(0, LOG_ANFANG_ZEICHEN).includes("Tisch 4711"), "Vorbedingung: die Ziffern stehen in dem Teil, den Hermes loggt");
    await warteAuf(t, () => logzeilen(callId, "eroeffnung").length === 1);
    assert.ok(!srv.stdout.includes("Tisch 4711"));
  });
});
