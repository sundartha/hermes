import assert from "node:assert/strict";
import { before, test } from "node:test";

import { gemeinsamerStart } from "../gemeinsam/gemeinsamer-start.js";
import { anrufLesenDauertZuLange, anrufLesenWiederSchnell } from "../gemeinsam/lesefrist-ablaufen-lassen.js";
import { FRAGE, FREMDER, mitRueckfragePaar } from "../gemeinsam/rueckfrage-paar.js";
import { uhrVorstellen } from "../helpers/test-uhr.js";
import { warteBis } from "../pg-helpers.js";

const GRENZE = Object.freeze({ timeout: 120_000 });
const HALTEFRIST_MS = 22_000;
const NICHTS_NEUES = Object.freeze({ event: "none", eventId: null, questions: [] });
const ANRUF_ZU_ENDE = Object.freeze({ event: "done", eventId: null, questions: [] });

let paar;
before(async (t) => {
  paar = await gemeinsamerStart(t, (kontext, lauf) => mitRueckfragePaar(kontext, {}, lauf));
}, GRENZE);

test("Stellt der Agent seine Rückfrage auf Instanz A, bekommt der Auftraggeber sie über Instanz B, nach seiner Antwort aber kein zweites Mal", GRENZE, async (t) => {
  const { a, b } = paar;
  await paar.mitAnruf(t, "call_kl_1", async (anruf) => {
    const agent = anruf.agentFragt(a);
    await anruf.gestellteRueckfrage();
    assert.deepEqual(await anruf.abgerufen(b), { event: "consult", eventId: "c0", questions: [FRAGE] });
    assert.equal((await anruf.antworte(a, "c0")).status, 200);
    await agent;
    const { abruf } = await anruf.bisGewartetWird(b, () => anruf.abgerufen(b));
    await uhrVorstellen(b, HALTEFRIST_MS);
    assert.deepEqual(await abruf, NICHTS_NEUES);
  });
});

test("Wartet der Auftraggeber schon auf Instanz B, bekommt er die Rückfrage, die der Agent danach auf Instanz A stellt", GRENZE, async (t) => {
  const { a, b } = paar;
  await paar.mitAnruf(t, "call_kl_7", async (anruf) => {
    const { abruf } = await anruf.bisGewartetWird(b, () => anruf.abgerufen(b));
    const agent = anruf.agentFragt(a);
    assert.deepEqual(await abruf, { event: "consult", eventId: "c0", questions: [FRAGE] });
    await anruf.antworte(a, "c0");
    await agent;
  });
});

test("Antwortet die Datenbank beim Lesen nicht, bekommt der Auftraggeber „nichts Neues“ statt eines Fehlers oder des Endes, und keine Transaktion bleibt offen", GRENZE, async (t) => {
  const { b, sql, sperren } = paar;
  await paar.mitAnruf(t, "call_kl_3", async (anruf) => {
    await anruf.beende();
    assert.deepEqual(await anruf.abgerufen(b), ANRUF_ZU_ENDE);
    await anrufLesenDauertZuLange(sql);
    try {
      const antwort = await anruf.abrufen(b);
      assert.equal(antwort.status, 200);
      assert.deepEqual(await antwort.json(), NICHTS_NEUES);
      await warteBis(t, { quellen: [sperren] }, async () => (await sperren.lesen()).sitzungen.every(({ offen }) => !offen));
    } finally {
      await anrufLesenWiederSchnell(sql);
    }
  });
});

test("Den Anruf eines anderen Kunden sieht der Auftraggeber nicht, er bekommt 404", GRENZE, async (t) => {
  const { b } = paar;
  await paar.mitAnruf(t, "call_kl_4", async (anruf) => {
    await anruf.beende();
    assert.equal((await anruf.abrufen(b, { "X-Internal-Identity": FREMDER.sub })).status, 404, "anderer Kunde");
    assert.equal((await anruf.abrufen(b, {})).status, 404, "Aufruf ohne Kundenkennung");
    assert.equal((await anruf.abrufen(b)).status, 200, "der eigene Kunde sieht den Anruf");
  });
});
