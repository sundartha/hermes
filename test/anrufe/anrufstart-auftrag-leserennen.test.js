import assert from "node:assert/strict";
import { test } from "node:test";

import { makeAnrufstartAuftrag } from "../../src/elevenlabs/anrufstart-auftrag.ts";

const FEST_MS = Date.parse("2026-11-26T10:00:00.000Z");
const WARTEFRIST_MS = 120 * 1000;
const WARTE_TAKT_MS = 1000;
const CALL = {
  id: "call-rennen",
  tenantId: "t_rennen",
  to: "+4915112340011",
  startedAt: new Date(FEST_MS).toISOString(),
};

function aufbau({ unsichtbarFuer, beendenScheitert = false, lesefehler = null, abschaltend = () => false }) {
  const protokoll = { lesen: 0, starts: [], beendet: [], gewartet: [] };
  const abhaengigkeiten = {
    store: {
      leseCall: async () => {
        protokoll.lesen += 1;
        if (lesefehler) throw lesefehler;
        return protokoll.lesen > unsichtbarFuer ? CALL : null;
      },
      anderesAnrufMitKonversation: async () => false,
      anrufstartMarker: { setze: async () => true, lies: async () => null },
    },
    starte: async (call) => {
      protokoll.starts.push(call.id);
    },
    anbieterGespraeche: { liste: async () => null, hole: async () => null },
    haltAnrufStartFest: () => {},
    beendeStartUnklar: async () => {},
    sperren: { eingefroren: () => false, pausiert: () => false, abgebrochen: () => false, abschaltend: () => abschaltend(protokoll) },
    platz: {
      belege: async () => true,
      beendeNachWartefrist: async () => {},
      warte: async (ms) => {
        protokoll.gewartet.push(ms);
      },
    },
    wartefristMs: WARTEFRIST_MS,
    beendeOhneWahl: async (callId, grund) => {
      if (beendenScheitert) throw new Error("Speicher weg");
      protokoll.beendet.push([callId, grund]);
    },
    armeTimer: () => {},
    mandantenToken: () => "token",
    jetztMs: () => FEST_MS,
  };
  return { protokoll, auftrag: makeAnrufstartAuftrag(abhaengigkeiten) };
}

test("Anrufstart-Auftrag: sieht der erste Lesevorgang den Anruf noch nicht, startet er nach kurzer Wiederholung genau einmal", async () => {
  const { protokoll, auftrag } = aufbau({ unsichtbarFuer: 2 });
  assert.equal(await auftrag({ payload: { callId: CALL.id } }), "gestartet");
  assert.deepEqual(protokoll.starts, [CALL.id]);
  assert.deepEqual(protokoll.gewartet, [WARTE_TAKT_MS, WARTE_TAKT_MS]);
  assert.deepEqual(protokoll.beendet, []);
});

test("Anrufstart-Auftrag: bleibt der Anruf nach der Wiederholung unlesbar, endet er als nicht gewaehlt und startet nie", async () => {
  const { protokoll, auftrag } = aufbau({ unsichtbarFuer: 100 });
  await assert.rejects(auftrag({ payload: { callId: CALL.id } }), /Auftrag ohne bekannten Anruf/);
  assert.deepEqual(protokoll.starts, []);
  assert.deepEqual(protokoll.beendet, [[CALL.id, "anruf-nicht-lesbar"]]);
  assert.equal(protokoll.lesen, 9);
  assert.deepEqual(protokoll.gewartet, Array(8).fill(WARTE_TAKT_MS));
});

test("Anrufstart-Auftrag: ein Auftrag ohne gueltige callId beendet keinen Anruf", async () => {
  const { protokoll, auftrag } = aufbau({ unsichtbarFuer: 100 });
  await assert.rejects(auftrag({ payload: { callId: 7 } }), /Auftrag ohne bekannten Anruf/);
  assert.deepEqual(protokoll.beendet, []);
  assert.equal(protokoll.lesen, 0);
});

test("Anrufstart-Auftrag: scheitert das Beenden des unlesbaren Anrufs, bleibt die Meldung 'Auftrag ohne bekannten Anruf'", async () => {
  const { auftrag } = aufbau({ unsichtbarFuer: 100, beendenScheitert: true });
  await assert.rejects(auftrag({ payload: { callId: CALL.id } }), /Auftrag ohne bekannten Anruf/);
});

test("Anrufstart-Auftrag: wird die Zeile erst nach sieben Wiederholungen sichtbar, startet er den echten Anruf und beendet ihn nicht", async () => {
  const zustand = { calls: [] };
  let lesen = 0;
  const { protokoll } = aufbau({ unsichtbarFuer: 0 });
  const beendeEcht = async (callId, grund) => {
    const zeile = zustand.calls.find((eintrag) => eintrag.id === callId);
    if (!zeile) return;
    zeile.failureReason = `not-placed:${grund}`;
    zeile.status = "failed";
  };
  const echt = makeAnrufstartAuftrag({
    store: {
      leseCall: async (id) => {
        lesen += 1;
        if (lesen === 8) zustand.calls.push({ ...CALL, status: "active", elevenlabsConversationId: null });
        return zustand.calls.find((eintrag) => eintrag.id === id) ?? null;
      },
      anderesAnrufMitKonversation: async () => false,
      anrufstartMarker: { setze: async () => true, lies: async () => null },
    },
    starte: async (call) => {
      protokoll.starts.push(call.id);
    },
    anbieterGespraeche: { liste: async () => null, hole: async () => null },
    haltAnrufStartFest: () => {},
    beendeStartUnklar: async () => {},
    sperren: { eingefroren: () => false, pausiert: () => false, abgebrochen: () => false },
    platz: { belege: async () => true, beendeNachWartefrist: async () => {}, warte: async () => {} },
    wartefristMs: WARTEFRIST_MS,
    beendeOhneWahl: beendeEcht,
    armeTimer: () => {},
    mandantenToken: () => "token",
    jetztMs: () => FEST_MS,
  });
  assert.equal(await echt({ payload: { callId: CALL.id } }), "gestartet");
  assert.deepEqual(protokoll.starts, [CALL.id]);
  assert.equal(zustand.calls[0].status, "active");
  assert.equal(zustand.calls[0].failureReason, undefined);
});

test("Anrufstart-Auftrag: ein Fehler beim Beenden des unlesbaren Anrufs steht mit callId im Log", async () => {
  const zeilen = [];
  const original = console.error;
  console.error = (...teile) => zeilen.push(teile.join(" "));
  try {
    const { auftrag } = aufbau({ unsichtbarFuer: 100, beendenScheitert: true });
    await assert.rejects(auftrag({ payload: { callId: CALL.id } }), /Auftrag ohne bekannten Anruf/);
  } finally {
    console.error = original;
  }
  assert.deepEqual(zeilen, ["[anrufstart] Beenden des unlesbaren Anrufs gescheitert call=call-rennen: Speicher weg"]);
});

const UNLESBAR_BEIM_ABSCHALTEN = [
  { name: "ist der Anruf noch nicht zu sehen", gewartet: [], abschaltend: () => true },
  { name: "antwortet die Datenbank mit einem Fehler", gewartet: [], lesefehler: new Error("Datenbank nicht erreichbar"), abschaltend: () => true },
  { name: "beginnt das Abschalten zwischen zwei Leseversuchen", gewartet: [WARTE_TAKT_MS], abschaltend: ({ gewartet }) => gewartet.length > 0 },
];

for (const { name, gewartet, ...fall } of UNLESBAR_BEIM_ABSCHALTEN)
  test(`Anrufstart-Auftrag beim Abschalten: ${name}, geht er ohne weiteres Warten zurueck in die Warteschlange und der Anruf endet nicht`, async () => {
    const { protokoll, auftrag } = aufbau({ unsichtbarFuer: 100, ...fall });
    const ausgang = await auftrag({ payload: { callId: CALL.id } }).catch((fehler) => fehler.message);
    assert.equal(ausgang, "auftrag-zurueck");
    assert.deepEqual(protokoll.gewartet, gewartet);
    assert.deepEqual(protokoll.beendet, []);
    assert.deepEqual(protokoll.starts, []);
  });
