import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";

import { vorspannMandanten } from "../gemeinsam/vorspann-fahrzeug.js";
import { seedState } from "../helpers.js";
import { starteHermesAufTestdatenbank } from "../pg-helpers.js";
import {
  calleeAdresse,
  calleeVon,
  elAdresse,
  elVon,
  legeAnruf,
  makeTelnyxSigner,
  meldeAnAdresse,
  neueAnrufNummer,
  starteAttrappe,
  verbindungen,
  vorspannUmgebung,
} from "./el-bein-attrappe.js";

const GRENZE = { timeout: 120_000 };
const MANDANTEN_ANZAHL = 12;
const HTTP_OK = 200;
const HTTP_ANBIETERFEHLER = 500;
const TYP = { klingelt: "call.ringing", abgehoben: "call.answered", wiedergabe_ende: "call.playback.ended", aufgelegt: "call.hangup" };
const FREMDE_LEITUNG = "cc_fremd";
const UEBERGABE_GESCHEITERT = /^el_uebergabe_gescheitert/;

const antworteMit = (status, rumpf) => (res) => {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(JSON.stringify(rumpf));
};
const WAHL_SCHEITERT = [
  { name: "scheitert mit 500", antworte: antworteMit(HTTP_ANBIETERFEHLER, { errors: [{ detail: "Anbieterfehler" }] }) },
  { name: "enthält keine Kennung", antworte: antworteMit(HTTP_OK, { data: {} }) },
];

const mandanten = vorspannMandanten({ kennung: "el_vor_wahlantwort", anzahl: MANDANTEN_ANZAHL, angaben: { ownerName: "Jonas Beispiel" } });
const offeneWahlen = new Map();
const signer = makeTelnyxSigner();
let attrappe;
let srv;
let nummer = 0;

before(async () => {
  attrappe = await starteAttrappe((res, callId) => new Promise((weiter) => offeneWahlen.set(callId, { res, weiter })));
  srv = await starteHermesAufTestdatenbank({
    env: { ...vorspannUmgebung({ attrappe, signer, publicUrl: "https://agent.test", kennung: "vor_wahlantwort" }), ...mandanten.env },
    seed: seedState(mandanten.saat),
  });
}, GRENZE);

after(async () => {
  await srv?.stop();
  await attrappe?.close();
}, GRENZE);

const warteAuf = (t, bedingung) => srv.warteBis(t, bedingung, [attrappe.ereignisse]);
const anrufIn = async (callId) => {
  const { calls } = await srv.leseSpeicher();
  return calls.find(({ id }) => id === callId);
};
const verarbeitet = (callId, ereignis) => srv.stdout.split(`[vorspann] verarbeitet {"callId":"${callId}","ereignis":"${ereignis}"}`).length - 1;
const aufgelegt = (callId) => attrappe.pfade.filter((pfad) => pfad.endsWith("/actions/hangup") && (pfad.includes(callId) || pfad.includes(FREMDE_LEITUNG)));
const klingelMessungen = (callId) => {
  const zeilen = srv.stdout.split("\n");
  return zeilen.filter((zeile) => zeile.includes("auftrag_bis_klingeln") && zeile.includes(`call=${callId}`)).length;
};

async function melde(t, adresse, { callId, name, ...meldung }) {
  const vorher = verarbeitet(callId, name);
  await meldeAnAdresse({ srv, signer }, adresse, { ...meldung, typ: TYP[name] });
  await warteAuf(t, () => verarbeitet(callId, name) > vorher);
}

const elMeldet = (t, callId, name) => melde(t, elAdresse(attrappe, callId), { callId, name, leitung: elVon(callId) });
const elNimmtAb = (t, callId) => elMeldet(t, callId, "abgehoben");
const ansageEndet = (t, callId) =>
  melde(t, calleeAdresse(attrappe, callId), { callId, name: "wiedergabe_ende", leitung: calleeVon(callId), status: "completed" });
const fremdeLeitungMeldet = async (t, callId, adresse) => {
  await melde(t, adresse, { callId, name: "abgehoben", leitung: FREMDE_LEITUNG });
  await melde(t, adresse, { callId, name: "aufgelegt", leitung: FREMDE_LEITUNG });
};

async function mitOffenerElWahl(t, pruefe, { vorDemAbheben = async () => {} } = {}) {
  const callId = await legeAnruf(srv, neueAnrufNummer((nummer += 1)), mandanten.naechster());
  assert.ok(callId, "Testaufbau: der Anruf ist angenommen");
  await vorDemAbheben(callId);
  await meldeAnAdresse({ srv, signer }, calleeAdresse(attrappe, callId), { typ: "call.answered", leitung: calleeVon(callId) });
  await warteAuf(t, () => offeneWahlen.has(callId) && attrappe.pfade.includes(`/v2/calls/${calleeVon(callId)}/actions/playback_start`));
  const { res, weiter } = offeneWahlen.get(callId);
  const wahlantwort = async (antworte = () => {}) => {
    const vorher = verarbeitet(callId, "abgehoben");
    antworte(res);
    weiter();
    await warteAuf(t, () => verarbeitet(callId, "abgehoben") > vorher);
  };
  try {
    await pruefe(callId, wahlantwort);
  } finally {
    weiter();
  }
}

const pruefeVerbunden = (callId) =>
  assert.deepEqual(verbindungen(attrappe, callId), [{ von: calleeVon(callId), zu: elVon(callId) }], "der Angerufene wird genau einmal mit ElevenLabs verbunden");

async function pruefeLaeuftWeiter(callId) {
  assert.deepEqual(aufgelegt(callId), [], "keine Leitung wird aufgelegt");
  const { status, failureReason } = await anrufIn(callId);
  assert.equal(status, "active");
  assert.equal(failureReason ?? null, null, "am Anruf steht kein Fehlergrund");
}

describe("Telnyx meldet die Leitung zu ElevenLabs vor seiner Antwort auf ihre Wahl, und beide Seiten nehmen ab", () => {
  const REIHENFOLGEN = [
    { name: "ElevenLabs nimmt ab, danach endet die Ansage", schritte: [elNimmtAb, ansageEndet] },
    { name: "die Ansage endet, danach nimmt ElevenLabs ab", schritte: [ansageEndet, elNimmtAb] },
  ];
  for (const { name, schritte } of REIHENFOLGEN)
    it(`${name}: beide Leitungen werden verbunden und bleiben es nach der Wahlantwort`, GRENZE, async (t) => {
      await mitOffenerElWahl(t, async (callId, wahlantwort) => {
        for (const schritt of schritte) await schritt(t, callId);
        pruefeVerbunden(callId);
        await wahlantwort();
        pruefeVerbunden(callId);
        await pruefeLaeuftWeiter(callId);
      });
    });

  for (const { name, antworte } of WAHL_SCHEITERT) {
    it(`die Wahlantwort ${name}, nachdem beide Leitungen verbunden sind: das Gespräch läuft weiter`, GRENZE, async (t) => {
      await mitOffenerElWahl(t, async (callId, wahlantwort) => {
        await elNimmtAb(t, callId);
        await ansageEndet(t, callId);
        pruefeVerbunden(callId);
        await wahlantwort(antworte);
        pruefeVerbunden(callId);
        await pruefeLaeuftWeiter(callId);
      });
    });

    it(`die Wahlantwort ${name} und ElevenLabs hat sich nie gemeldet: der Angerufene wird aufgelegt und der Anruf endet als gescheitert`, GRENZE, async (t) => {
      await mitOffenerElWahl(t, async (callId, wahlantwort) => {
        await wahlantwort(antworte);
        assert.deepEqual(aufgelegt(callId), [`/v2/calls/${calleeVon(callId)}/actions/hangup`]);
        await melde(t, calleeAdresse(attrappe, callId), { callId, name: "aufgelegt", leitung: calleeVon(callId) });
        const { status, failureReason } = await anrufIn(callId);
        assert.equal(status, "failed");
        assert.match(failureReason, UEBERGABE_GESCHEITERT);
        assert.deepEqual(verbindungen(attrappe, callId), []);
      });
    });
  }

  it("die Leitung zu ElevenLabs klingelt schon, wenn die Wahlantwort mit 500 scheitert: nimmt ElevenLabs danach ab, wird verbunden", GRENZE, async (t) => {
    await mitOffenerElWahl(t, async (callId, wahlantwort) => {
      await elMeldet(t, callId, "klingelt");
      await wahlantwort(WAHL_SCHEITERT[0].antworte);
      await pruefeLaeuftWeiter(callId);
      await ansageEndet(t, callId);
      await elNimmtAb(t, callId);
      pruefeVerbunden(callId);
      await pruefeLaeuftWeiter(callId);
    });
  });
});

describe("Eine andere Meldung kommt vor der Antwort auf die Wahl der Leitung zu ElevenLabs", () => {
  it("ElevenLabs legt auf: der Angerufene wird sofort aufgelegt und der Anruf endet als gescheitert", GRENZE, async (t) => {
    await mitOffenerElWahl(t, async (callId) => {
      await elMeldet(t, callId, "aufgelegt");
      const { status, failureReason } = await anrufIn(callId);
      assert.equal(status, "failed", "der Anruf endet mit dem Auflegen, nicht erst mit einer Frist");
      assert.match(failureReason, UEBERGABE_GESCHEITERT);
      await warteAuf(t, () => aufgelegt(callId).includes(`/v2/calls/${calleeVon(callId)}/actions/hangup`));
      assert.deepEqual(verbindungen(attrappe, callId), []);
    });
  });

  it("die Leitung zu ElevenLabs klingelt: das zählt nicht als Klingeln beim Angerufenen", GRENZE, async (t) => {
    const angerufenerKlingelt = (callId) =>
      melde(t, calleeAdresse(attrappe, callId), { callId, name: "klingelt", leitung: calleeVon(callId) });
    await mitOffenerElWahl(
      t,
      async (callId) => {
        assert.equal(klingelMessungen(callId), 1, "Testaufbau: das Klingeln beim Angerufenen ist gemessen");
        await elMeldet(t, callId, "klingelt");
        assert.equal(klingelMessungen(callId), 1);
      },
      { vorDemAbheben: angerufenerKlingelt },
    );
  });

  it("eine fremde Leitung meldet sich: sie wird weder verbunden noch beendet sie den Anruf", GRENZE, async (t) => {
    await mitOffenerElWahl(t, async (callId, wahlantwort) => {
      await ansageEndet(t, callId);
      const pruefeIgnoriert = async () => {
        assert.deepEqual(verbindungen(attrappe, callId), []);
        await pruefeLaeuftWeiter(callId);
      };
      await fremdeLeitungMeldet(t, callId, calleeAdresse(attrappe, callId));
      await pruefeIgnoriert();
      await wahlantwort();
      assert.equal((await anrufIn(callId)).elCallControlId, elVon(callId), "Testaufbau: die Kennung der Leitung zu ElevenLabs ist gespeichert");
      await fremdeLeitungMeldet(t, callId, calleeAdresse(attrappe, callId));
      await fremdeLeitungMeldet(t, callId, elAdresse(attrappe, callId));
      await pruefeIgnoriert();
      await elNimmtAb(t, callId);
      pruefeVerbunden(callId);
    });
  });
});
