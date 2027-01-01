import assert from "node:assert/strict";
import { test } from "node:test";

import {
  FRAGEN,
  GRENZE,
  TAKT_MS,
  alsKunde,
  andereInstanzSetzt,
  anhaltbar,
  datenbank,
  datenbankRuhig,
  gemeinsameAbfrage,
  laufenderAnruf,
  speicher,
  zeitAnhalten,
} from "./warten-auf-testdatenbank.js";

const { makeConsultDelivery, makeConsultRaised, makeOpeningWait } = await import("../../src/consult/eingang.ts");

const [FRAGE] = FRAGEN;
const ANTWORT = "Ja, Donnerstag passt.";
const ZUSTELLFRIST_MS = 2_000;
const TAKTE_BIS_ZUR_ZUSTELLFRIST = 8;
const TAKTE_BIS_ZUR_ANTWORTFRIST = 24;
const FRISTEN = { deliveryDeadlineMs: ZUSTELLFRIST_MS, ackDeadlineMs: 4_000, answerDeadlineMs: 6_000 };
const ANLAUF_TAKTE = 3;
const WARTET = "wartet noch";

function mitLesestoerung() {
  const lage = { gestoert: false, gescheitert: 0 };
  const leseCall = async (callId) => {
    if (!lage.gestoert) return speicher.leseCall(callId);
    lage.gescheitert += 1;
    throw new Error("Datenbank antwortet nicht");
  };
  return { lage, leseCall };
}

function beobachtet(warten) {
  const wartender = { antwort: WARTET };
  warten.then(
    ({ kind, facts, reason }) => (wartender.antwort = reason ? `${kind}: ${reason}` : { kind, facts }),
    (fehler) => (wartender.antwort = `Fehler: ${fehler.message}`),
  );
  return wartender;
}

function welt(t, { liesStaende = speicher.anrufStaende, ...ersetzt } = {}) {
  const zeit = zeitAnhalten(t);
  const aenderungen = gemeinsameAbfrage(liesStaende);
  const instanz = { schaltetAb: false };
  const isDraining = () => instanz.schaltetAb;
  const bausteine = { store: { ...speicher, ...ersetzt }, aenderungen, isDraining, stages: FRISTEN, tickMs: TAKT_MS };
  const agentFragt = makeConsultRaised(bausteine);
  const aufKlingelAntwortWarten = makeOpeningWait(bausteine);
  return {
    ...zeit,
    instanz,
    async fragt({ callId }) {
      const wartender = beobachtet(agentFragt({ callId, question: FRAGE }));
      await datenbankRuhig();
      return wartender;
    },
    async wartetAufKlingelAntwort({ callId }) {
      const wartender = beobachtet(aufKlingelAntwortWarten({ callId, consultId: "c0" }));
      await datenbankRuhig();
      return wartender;
    },
    async assistentWartet({ callId, tenantId }) {
      const zustellung = makeConsultDelivery({ store: speicher, aenderungen, tickMs: TAKT_MS });
      zustellung.waitForEvent({ callId, tenantId, afterEventId: "c0" });
      await datenbankRuhig();
      return zustellung;
    },
  };
}

const andereInstanzHoltAb = ({ callId, tenantId }) => speicher.zustellungSchreiben(callId, tenantId, "c0");
const andereInstanzQuittiert = ({ callId }) => speicher.ackConsult(callId, { eventId: "c0" });
const andereInstanzAntwortet = ({ callId }) =>
  speicher.answerConsult(callId, { eventId: "c0", facts: [ANTWORT], nowMs: 0, openMs: 1 });
const andereInstanzLaesstVerfallen = ({ callId }) => speicher.expireOpenConsults(callId);

async function anrufMitOffenerKlingelRueckfrage() {
  const anruf = await laufenderAnruf();
  const consults = [{ id: "c0", seq: 0, questions: FRAGEN, status: "open", askedAt: "2026-01-01T09:58:00.000Z", answeredAt: null, answeredFacts: 0 }];
  await alsKunde(anruf.tenantId, "UPDATE call SET consults = $2::jsonb, el_bound_at = '2026-01-01T10:00:00.000Z' WHERE id = $1", [
    anruf.callId,
    JSON.stringify(consults),
  ]);
  return anruf;
}

const BEANTWORTET = { kind: "answered", facts: [ANTWORT] };

const WARTEWEGE = [
  { weg: "eine Rückfrage im Gespräch", warte: "fragt", anrufAnlegen: laufenderAnruf },
  { weg: "eine Rückfrage aus der Klingelzeit", warte: "wartetAufKlingelAntwort", anrufAnlegen: anrufMitOffenerKlingelRueckfrage },
];

for (const { weg, warte, anrufAnlegen } of WARTEWEGE) {
  test(`Antwortet der Auftraggeber über eine andere Instanz auf ${weg}, bekommt der Telefon-Agent die Antwort spätestens nach zwei Takten`, GRENZE, async (t) => {
    const { takte, ...agent } = welt(t);
    const anruf = await anrufAnlegen();
    const wartender = await agent[warte](anruf);
    await takte(ANLAUF_TAKTE);
    assert.equal(wartender.antwort, WARTET);
    await andereInstanzAntwortet(anruf);
    await takte(2);
    assert.deepEqual(wartender.antwort, BEANTWORTET);
  });

  test(`Endet der Anruf auf einer anderen Instanz, endet das Warten auf ${weg} spätestens nach zwei Takten`, GRENZE, async (t) => {
    const { takte, ...agent } = welt(t);
    const anruf = await anrufAnlegen();
    const wartender = await agent[warte](anruf);
    await takte(ANLAUF_TAKTE);
    assert.equal(wartender.antwort, WARTET);
    await andereInstanzSetzt(anruf, { status: "completed", auswertung: "offen" });
    await takte(2);
    assert.equal(wartender.antwort, "timeout: anruf_beendet");
  });

  test(`Verfällt ${weg} auf einer anderen Instanz, während der Anruf weiterläuft, endet das Warten spätestens nach zwei Takten ohne Antwort`, GRENZE, async (t) => {
    const { takte, ...agent } = welt(t);
    const anruf = await anrufAnlegen();
    const wartender = await agent[warte](anruf);
    await takte(ANLAUF_TAKTE);
    assert.equal(wartender.antwort, WARTET);
    await andereInstanzLaesstVerfallen(anruf);
    await takte(2);
    assert.equal(wartender.antwort, "timeout: expired");
  });

  test(`Scheitert die gemeinsame Abfrage, während der Telefon-Agent auf ${weg} wartet, bekommt er danach trotzdem die Antwort`, GRENZE, async (t) => {
    const lage = { gestoert: false };
    const liesStaende = async (callIds) => {
      if (lage.gestoert) throw new Error("Datenbank antwortet nicht");
      return speicher.anrufStaende(callIds);
    };
    const { takte, ...agent } = welt(t, { liesStaende });
    const anruf = await anrufAnlegen();
    const wartender = await agent[warte](anruf);
    await takte(ANLAUF_TAKTE);
    lage.gestoert = true;
    await takte(2);
    assert.equal(wartender.antwort, WARTET);
    await andereInstanzAntwortet(anruf);
    lage.gestoert = false;
    await takte(2);
    assert.deepEqual(wartender.antwort, BEANTWORTET);
  });

  test(`Scheitert das Lesen der Antwort auf ${weg}, bekommt der Telefon-Agent sie, sobald das Lesen wieder gelingt`, GRENZE, async (t) => {
    const { lage, leseCall } = mitLesestoerung();
    const { takte, ...agent } = welt(t, { leseCall });
    const anruf = await anrufAnlegen();
    const wartender = await agent[warte](anruf);
    await takte(ANLAUF_TAKTE);
    await andereInstanzAntwortet(anruf);
    lage.gestoert = true;
    await takte(2);
    assert.ok(lage.gescheitert > 0, "der Telefon-Agent hat zu lesen versucht");
    assert.equal(wartender.antwort, WARTET);
    lage.gestoert = false;
    await takte(1);
    assert.deepEqual(wartender.antwort, BEANTWORTET);
  });

  test(`Trifft die Antwort auf ${weg} eine Millisekunde vor der Antwortfrist ein, bekommt der Telefon-Agent sie noch`, GRENZE, async (t) => {
    const { takte, vergehen, ...agent } = welt(t);
    const anruf = await anrufAnlegen();
    const wartender = await agent[warte](anruf);
    await andereInstanzHoltAb(anruf);
    await andereInstanzQuittiert(anruf);
    await takte(TAKTE_BIS_ZUR_ANTWORTFRIST - 1);
    await vergehen(TAKT_MS - 1);
    assert.equal(wartender.antwort, WARTET);
    await andereInstanzAntwortet(anruf);
    await vergehen(1);
    assert.deepEqual(wartender.antwort, BEANTWORTET);
  });

  test(`Schaltet die Instanz ab, kurz nachdem eine andere Instanz die Antwort auf ${weg} angenommen hat, bekommt der Telefon-Agent sie noch`, GRENZE, async (t) => {
    const { takte, instanz, ...agent } = welt(t);
    const anruf = await anrufAnlegen();
    const wartender = await agent[warte](anruf);
    await takte(ANLAUF_TAKTE);
    assert.equal(wartender.antwort, WARTET);
    await andereInstanzAntwortet(anruf);
    instanz.schaltetAb = true;
    await takte(2);
    assert.deepEqual(wartender.antwort, BEANTWORTET);
  });

  test(`Schaltet die Instanz ab, bevor es eine Antwort auf ${weg} gibt, endet das Warten nach einem Takt mit drain`, GRENZE, async (t) => {
    const { takte, instanz, ...agent } = welt(t);
    const anruf = await anrufAnlegen();
    const wartender = await agent[warte](anruf);
    await takte(ANLAUF_TAKTE);
    assert.equal(wartender.antwort, WARTET);
    instanz.schaltetAb = true;
    await takte(1);
    assert.equal(wartender.antwort, "timeout: drain");
  });
}

test("Wartet der Telefon-Agent auf eine Rückfrage im Gespräch und ein Assistent auf denselben Anruf, fragt die Instanz die Datenbank je Takt genau einmal", GRENZE, async (t) => {
  const { takte, assistentWartet, fragt } = welt(t);
  const anruf = await laufenderAnruf();
  const wartender = await fragt(anruf);
  const zustellung = await assistentWartet(anruf);
  await takte(ANLAUF_TAKTE);
  const jeTakt = [];
  for (let takt = 0; takt < 3; takt += 1) {
    const vorher = datenbank.ausgeliehen;
    await takte(1);
    jeTakt.push(datenbank.ausgeliehen - vorher);
  }
  assert.deepEqual(jeTakt, [1, 1, 1], "Transaktionen in drei aufeinanderfolgenden Takten");
  assert.equal(wartender.antwort, WARTET);
  zustellung.releaseOpenPolls();
  await takte(1);
});

test("Hat der Telefon-Agent die Antwort auf eine Rückfrage im Gespräch, fragt die Instanz die Datenbank nicht weiter", GRENZE, async (t) => {
  const { takte, fragt } = welt(t);
  const anruf = await laufenderAnruf();
  const wartender = await fragt(anruf);
  await andereInstanzAntwortet(anruf);
  await takte(ANLAUF_TAKTE);
  assert.deepEqual(wartender.antwort, BEANTWORTET);
  const vorher = datenbank.ausgeliehen;
  await takte(4);
  assert.equal(datenbank.ausgeliehen - vorher, 0, "Transaktionen in vier Takten ohne Wartende");
});

test("Eine Antwort auf eine Rückfrage aus der Klingelzeit bekommt der Telefon-Agent nur einmal", GRENZE, async (t) => {
  const { takte, wartetAufKlingelAntwort } = welt(t);
  const anruf = await anrufMitOffenerKlingelRueckfrage();
  const erstes = await wartetAufKlingelAntwort(anruf);
  await andereInstanzAntwortet(anruf);
  await takte(ANLAUF_TAKTE);
  assert.deepEqual(erstes.antwort, BEANTWORTET);
  const zweites = await wartetAufKlingelAntwort(anruf);
  assert.equal(zweites.antwort, "timeout: bereits_zugestellt");
});

test("Hängt die gemeinsame Abfrage, endet das Warten auf eine nie abgeholte Rückfrage trotzdem genau an der Zustellfrist", GRENZE, async (t) => {
  const abfrage = anhaltbar(speicher.anrufStaende);
  abfrage.anhalten();
  const { takte, vergehen, fragt } = welt(t, { liesStaende: abfrage.liesStaende });
  const wartender = await fragt(await laufenderAnruf());
  await takte(TAKTE_BIS_ZUR_ZUSTELLFRIST - 1);
  await vergehen(TAKT_MS - 1);
  assert.equal(wartender.antwort, WARTET, "eine Millisekunde vor der Zustellfrist");
  await vergehen(1);
  assert.equal(wartender.antwort, "timeout: not_delivered");
  abfrage.lage.oeffnen();
  await datenbankRuhig();
});

test("Hängt die gemeinsame Abfrage, während die Rückfrage abgeholt wird, wartet der Telefon-Agent bis zur Quittungsfrist statt nur bis zur Zustellfrist", GRENZE, async (t) => {
  const abfrage = anhaltbar(speicher.anrufStaende);
  abfrage.anhalten();
  const { takte, fragt } = welt(t, { liesStaende: abfrage.liesStaende });
  const anruf = await laufenderAnruf();
  const wartender = await fragt(anruf);
  await andereInstanzHoltAb(anruf);
  await takte(TAKTE_BIS_ZUR_ZUSTELLFRIST);
  assert.equal(wartender.antwort, WARTET, "die Zustellfrist ist erreicht, die Rückfrage aber abgeholt");
  await takte(TAKTE_BIS_ZUR_ZUSTELLFRIST);
  assert.equal(wartender.antwort, "timeout: not_acked");
  abfrage.lage.oeffnen();
  await datenbankRuhig();
});

test("Sind zwei Rückfragen offen und der Auftraggeber holt nur die erste ab, endet das Warten auf die zweite an der Zustellfrist mit not_delivered", GRENZE, async (t) => {
  const { takte, fragt } = welt(t);
  const anruf = await laufenderAnruf();
  const ersteRueckfrage = await fragt(anruf);
  const zweiteRueckfrage = await fragt(anruf);
  await andereInstanzHoltAb(anruf);
  await takte(TAKTE_BIS_ZUR_ZUSTELLFRIST);
  assert.deepEqual(
    { erste: ersteRueckfrage.antwort, zweite: zweiteRueckfrage.antwort },
    { erste: WARTET, zweite: "timeout: not_delivered" },
  );
  await takte(TAKTE_BIS_ZUR_ZUSTELLFRIST);
  assert.equal(ersteRueckfrage.antwort, "timeout: not_acked");
});

test("Lässt sich der Anruf ab der gestellten Rückfrage nicht mehr lesen, endet das Warten an der Zustellfrist mit not_delivered statt mit einem Fehler", GRENZE, async (t) => {
  const { lage, leseCall } = mitLesestoerung();
  const emitConsult = async (...anfrage) => {
    const gestellt = await speicher.emitConsult(...anfrage);
    lage.gestoert = true;
    return gestellt;
  };
  const { takte, fragt } = welt(t, { leseCall, emitConsult });
  const wartender = await fragt(await laufenderAnruf());
  await takte(TAKTE_BIS_ZUR_ZUSTELLFRIST - 1);
  assert.equal(wartender.antwort, WARTET);
  await takte(1);
  assert.equal(wartender.antwort, "timeout: not_delivered");
});

test("Lässt sich der Anruf nie lesen, endet das Warten auf eine Rückfrage aus der Klingelzeit an der Antwortfrist statt mit einem Fehler", GRENZE, async (t) => {
  const { lage, leseCall } = mitLesestoerung();
  lage.gestoert = true;
  const { takte, wartetAufKlingelAntwort } = welt(t, { leseCall });
  const wartender = await wartetAufKlingelAntwort(await anrufMitOffenerKlingelRueckfrage());
  await takte(TAKTE_BIS_ZUR_ANTWORTFRIST - 1);
  assert.equal(wartender.antwort, WARTET);
  await takte(1);
  assert.equal(wartender.antwort, "timeout: timeout");
});
