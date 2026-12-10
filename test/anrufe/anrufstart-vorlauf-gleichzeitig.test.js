import { after, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

import { schalteNebenkanaeleAb } from "../helpers.js";
import { MANDANT, starteAnrufRoute } from "../gemeinsam/anrufstart-route.js";

const HTTP_OK = 200;
const HTTP_FORBIDDEN = 403;
const HTTP_ERROR = 500;
const FRIST_MS = 3000;
const EROEFFNUNG_FRIST_MS = 6000;
const MODELL_ANTWORT_NACH_MS = 4000;
const PASSENDE_SEHR = 19;
const EROEFFNUNG_DAUER_MS = 1000;
const BRIEFING_DAUER_MS = 2500;
const WARTE_GRENZE_MS = 15_000;
const DRAIN_MS = 60_000;
const RUHE_RUNDEN = 50;
const LANGES_BRIEFING_MS = 60_000;
const HOP_BEI_LANGEM_BRIEFING_MS = 78_000;
const HOP_STANDARD_MS = 60_000;
const AUFTRAG = "Termin vereinbaren";
const LANGER_AUFTRAG = `${"sehr ".repeat(60)}langer Auftrag`;
const BRIEFING_TIMEOUT_ZEILE = "[precall-briefing] uebersprungen: timeout";
const ERZEUGT = "Ich rufe an, um einen Termin zu vereinbaren.";
const BRUECKE = "Es geht um Folgendes: ";
const ZEILE_HOECHSTENS = 120;
const RUECKFALL = "[opening-line] rueckfall";

const MANDAT = Object.freeze({ decide_freely: "Jeder Vormittag" });
const INPUT = Object.freeze({
  hintergrund: { summary: "Termin verschieben", mandate: MANDAT },
  eroeffnungszeile: { reason: ERZEUGT },
});

let jetzt = 0;
let anfragen = [];

function antworte({ name, res }, status = HTTP_OK, input = INPUT[name]) {
  if (res.destroyed) return;
  res.writeHead(status, { "content-type": "application/json" });
  res.end(
    JSON.stringify({
      id: "msg_7028",
      type: "message",
      role: "assistant",
      model: "claude-sonnet-5",
      content: [{ type: "tool_use", id: "tu_7028", name, input }],
      stop_reason: "tool_use",
      stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    }),
  );
}

const llm = http.createServer((req, res) => {
  res.setHeader("connection", "close");
  let roh = "";
  req.on("data", (teil) => (roh += teil));
  req.on("end", () => {
    const koerper = JSON.parse(roh);
    anfragen.push({ name: koerper.tools[0].name, koerper, res, um: jetzt });
  });
});
await new Promise((resolve) => llm.listen(0, "127.0.0.1", resolve));
schalteNebenkanaeleAb();
delete process.env.PRECALL_BRIEFING_TIMEOUT_MS;
delete process.env.OPENING_LINE_TIMEOUT_MS;
process.env.ANTHROPIC_BASE_URL = `http://127.0.0.1:${llm.address().port}`;
process.env.ANTHROPIC_API_KEY = "test-7028-key";
process.env.PRECALL_BRIEFING_ENABLED = "true";
process.env.ASSISTANT_CONTEXT_ENABLED = "true";
process.env.LLM_BREAKER_THRESHOLD = "100";
const { oeffneFassadeAufPglite } = await import("../pg-helpers.js");
const { speicher, db } = await oeffneFassadeAufPglite();
await db.query(`INSERT INTO tenant (id, status, owner_name) VALUES ($1, 'active', $2)`, [MANDANT, "Jonas Beispiel"]);
const { makeCallRoutes } = await import("../../src/routes/api-calls.ts");
const { placeCallHopFristMs } = await import("../../src/telephony/anruf-fristen.ts");

after(() => {
  llm.closeAllConnections();
  return new Promise((resolve) => llm.close(resolve));
});

function beendeUhr(t) {
  t.mock.timers.tick(DRAIN_MS);
  t.mock.timers.reset();
}

const naechsteRunde = () => new Promise((resolve) => setImmediate(resolve));

async function bis(bedingung) {
  const grenze = AbortSignal.timeout(WARTE_GRENZE_MS);
  while (!bedingung() && !grenze.aborted) await naechsteRunde();
  return bedingung();
}

async function ruhe() {
  for (let runde = 0; runde < RUHE_RUNDEN; runde += 1) await naechsteRunde();
}

const gesperrt = {
  name: "gesperrt",
  run: () => ({ status: HTTP_FORBIDDEN, body: { error: "gesperrt" }, audit: { event: "gesperrt", grund: "test", detail: "t" } }),
};

async function mitRoute(run, { tor } = {}) {
  anfragen = [];
  jetzt = 0;
  const route = await starteAnrufRoute({ makeCallRoutes, speicher, jetztMs: () => jetzt, tor });
  const { zeilen, ziel } = route;
  const anlegen = (objective = AUFTRAG, zusatz = {}) => route.anlegen(objective, zusatz);
  try {
    return await run({ anlegen, zeilen, ziel, hat: (anfang) => zeilen.some((zeile) => zeile.startsWith(anfang)) });
  } finally {
    await route.schliesse();
  }
}

const offene = () => anfragen.map((anfrage) => anfrage.name).sort();
const BEIDE = ["eroeffnungszeile", "hintergrund"];
const anfrageFuer = (name) => anfragen.find((anfrage) => anfrage.name === name);

test("7028-A2: Briefing und Eroeffnungszeile starten im selben Moment, die Dauer ist das Maximum", async () => {
  await mitRoute(async ({ anlegen, zeilen, hat, ziel }) => {
    const antwort = anlegen(AUFTRAG, { briefing: "Stammkunde", constraints: "nur vormittags" });
    const beideOffen = await bis(() => anfragen.length === BEIDE.length);
    if (!beideOffen) {
      anfragen.forEach((anfrage) => antworte(anfrage));
      await bis(() => anfragen.length === BEIDE.length);
      anfragen.slice(1).forEach((anfrage) => antworte(anfrage));
      await antwort;
    }
    assert.equal(beideOffen, true, "beide Anfragen sind offen, ohne dass eine beantwortet ist");
    assert.deepEqual(offene(), BEIDE);
    assert.deepEqual(anfragen.map((anfrage) => anfrage.um), [0, 0]);
    const [briefingNachricht] = anfrageFuer("hintergrund").koerper.messages;
    assert.equal(
      briefingNachricht.content,
      `AUFTRAG DES NUTZERS: ${AUFTRAG}\nZUSATZANGABEN DES NUTZERS: Stammkunde\n` +
        `ANGERUFENER: ${ziel()}\nHARTE GRENZEN DES NUTZERS: nur vormittags`,
    );
    const eroeffnung = anfrageFuer("eroeffnungszeile").koerper;
    const [eroeffnungsNachricht] = eroeffnung.messages;
    assert.equal(eroeffnungsNachricht.content, `AUFTRAG: ${AUFTRAG}`);
    assert.match(JSON.stringify(eroeffnung.system), /in the language \\"de\\"/);
    jetzt = EROEFFNUNG_DAUER_MS;
    antworte(anfrageFuer("eroeffnungszeile"));
    assert.equal(await bis(() => hat("[opening-line] erzeugt")), true);
    await ruhe();
    jetzt = BRIEFING_DAUER_MS;
    antworte(anfrageFuer("hintergrund"));
    const { status, body } = await antwort;
    assert.equal(status, HTTP_OK);
    const [messzeile] = zeilen.filter((zeile) => zeile.includes("place_call_bis_wahl"));
    assert.equal(
      messzeile,
      `[el-vorspann] place_call_bis_wahl ms=${BRIEFING_DAUER_MS} ms_briefing=${BRIEFING_DAUER_MS}` +
        ` ms_eroeffnung=${EROEFFNUNG_DAUER_MS} ms_sperre=0 ms_platz=0 ms_speichern=0 ms_tts=0 call=${body.callId}`,
    );
    const call = await speicher.leseCall(body.callId);
    assert.equal(call.openingLine, ERZEUGT);
    const { summary } = call.context;
    assert.equal(summary, INPUT.hintergrund.summary);
    assert.deepEqual(call.mandate, MANDAT);
  });
});

const rueckfallZeilen = (zeilen) => zeilen.filter((zeile) => zeile.startsWith(RUECKFALL));

async function pruefeOhneAntwort({ anlegen, zeilen, hat, auftrag, quelle }) {
  const { status, body } = await anlegen(auftrag);
  assert.equal(status, HTTP_OK);
  assert.ok(zeilen.includes(BRIEFING_TIMEOUT_ZEILE), zeilen.join("\n"));
  assert.ok(hat(`[opening-line] quelle=${quelle} `), zeilen.join("\n"));
  const call = await speicher.leseCall(body.callId);
  assert.equal(Boolean(call.context), false);
  return call;
}

async function laufeBisFertig(t, zeilen, lauf) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let fertig = false;
  const ergebnis = lauf().finally(() => (fertig = true));
  await bis(() => anfragen.length === BEIDE.length);
  t.mock.timers.tick(FRIST_MS);
  await bis(() => zeilen.includes(BRIEFING_TIMEOUT_ZEILE));
  await ruhe();
  t.mock.timers.tick(EROEFFNUNG_FRIST_MS - FRIST_MS);
  await bis(() => fertig);
  beendeUhr(t);
  return ergebnis;
}

const zeilenMit = (zeilen, teil) => zeilen.filter((zeile) => zeile.includes(teil));

test("7028-A3/A4: nach 3000 ms bricht nur das Briefing ab, die Eroeffnung nimmt nach 6000 ms den Auftrag", async (t) => {
  await mitRoute(async ({ anlegen, zeilen, hat }) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let fertig = false;
    const lauf = pruefeOhneAntwort({
      anlegen,
      zeilen,
      hat,
      auftrag: AUFTRAG,
      quelle: "auftrag",
    }).finally(() => (fertig = true));
    const beideOffen = await bis(() => anfragen.length === BEIDE.length);
    t.mock.timers.tick(FRIST_MS - 1);
    await ruhe();
    const vorBriefingFrist = zeilen.filter((zeile) => zeile.includes("uebersprungen") || zeile.includes("quelle="));
    t.mock.timers.tick(1);
    const briefingAbgebrochen = await bis(() => zeilen.includes(BRIEFING_TIMEOUT_ZEILE));
    await ruhe();
    const nachBriefingFrist = zeilenMit(zeilen, "[opening-line] quelle=");
    t.mock.timers.tick(EROEFFNUNG_FRIST_MS - FRIST_MS - 1);
    await ruhe();
    const vorEroeffnungsFrist = zeilenMit(zeilen, "[opening-line] quelle=");
    t.mock.timers.tick(1);
    const inFrist = await bis(() => hat("[opening-line] quelle="));
    if (!fertig) {
      await bis(() => {
        t.mock.timers.tick(DRAIN_MS);
        return fertig;
      });
    }
    beendeUhr(t);
    assert.equal(beideOffen, true, "beide Anfragen laufen gleichzeitig");
    assert.deepEqual(vorBriefingFrist, [], "einen Takt vor der Briefingfrist wartet der Anruf noch");
    assert.equal(briefingAbgebrochen, true, "nach 3000 ms bricht das Briefing ab");
    assert.deepEqual(nachBriefingFrist, [], "nach 3000 ms wartet die Eroeffnung noch auf das Modell");
    assert.deepEqual(vorEroeffnungsFrist, [], "einen Takt vor 6000 ms wartet die Eroeffnung noch");
    assert.equal(inFrist, true, "nach 6000 ms geht es weiter");
    await lauf;
    assert.deepEqual(rueckfallZeilen(zeilen), [`${RUECKFALL} quelle=auftrag modell=zeitueberschreitung`]);
  });
});

test("7653: antwortet das Modell nach 4 s mit gueltiger Zeile, nimmt die Eroeffnung die Modellzeile", async (t) => {
  await mitRoute(async ({ anlegen, zeilen, hat }) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    let fertig = false;
    const antwort = anlegen(AUFTRAG).finally(() => (fertig = true));
    await bis(() => anfragen.length === BEIDE.length);
    t.mock.timers.tick(FRIST_MS - 1);
    await ruhe();
    t.mock.timers.tick(1);
    const briefingAbgebrochen = await bis(() => zeilen.includes(BRIEFING_TIMEOUT_ZEILE));
    t.mock.timers.tick(MODELL_ANTWORT_NACH_MS - FRIST_MS);
    await ruhe();
    jetzt = MODELL_ANTWORT_NACH_MS;
    antworte(anfrageFuer("eroeffnungszeile"));
    await bis(() => fertig);
    beendeUhr(t);
    const { status, body } = await antwort;
    assert.equal(status, HTTP_OK);
    assert.equal(briefingAbgebrochen, true, "das Briefing bricht weiter nach 3000 ms ab");
    const call = await speicher.leseCall(body.callId);
    assert.equal(call.openingLine, ERZEUGT, "die Modellzeile nach 4 s wird gesprochen");
    assert.ok(hat("[opening-line] quelle=erzeugt "), zeilen.join("\n"));
    assert.deepEqual(rueckfallZeilen(zeilen), [], "ohne Rueckfall keine Rueckfallzeile");
  });
});

test("7028-A4: ein zu langer Auftrag wird nach der Frist an einer Wortgrenze gekuerzt statt verworfen", async (t) => {
  await mitRoute(async ({ anlegen, zeilen, hat }) => {
    const call = await laufeBisFertig(t, zeilen, () =>
      pruefeOhneAntwort({ anlegen, zeilen, hat, auftrag: LANGER_AUFTRAG, quelle: "auftrag" }),
    );
    assert.equal(call.openingLine, `${BRUECKE}${"sehr ".repeat(PASSENDE_SEHR).trim()}.`);
    assert.deepEqual(rueckfallZeilen(zeilen), [`${RUECKFALL} quelle=auftrag modell=zeitueberschreitung`]);
  });
});

async function eroeffnungMitModell({ anlegen, zeilen, auftrag, modell }) {
  const antwort = anlegen(auftrag);
  assert.equal(await bis(() => anfragen.length === BEIDE.length), true, "beide Anfragen gehen an das Modell");
  antworte(anfrageFuer("hintergrund"));
  modell(anfrageFuer("eroeffnungszeile"));
  const { status, body } = await antwort;
  assert.equal(status, HTTP_OK);
  const call = await speicher.leseCall(body.callId);
  return { zeile: call.openingLine, quellen: zeilenMit(zeilen, "[opening-line] quelle="), rueckfaelle: rueckfallZeilen(zeilen) };
}

const UNGUELTIGE_MODELLZEILEN = [
  {
    auftrag: AUFTRAG,
    reason: "Wir rufen an, um einen Termin zu vereinbaren.",
    zeile: "Es geht um Folgendes: Termin vereinbaren.",
  },
  {
    auftrag: "Abendnachrichten vom 10. Dezember vorlesen",
    reason: "Ich rufe an, um die Abendnachrichten vom 10. Dezember vorzulesen.",
    zeile: "Es geht um Folgendes: Abendnachrichten vom 10. Dezember vorlesen.",
  },
];

for (const { auftrag, reason, zeile } of UNGUELTIGE_MODELLZEILEN) {
  test(`7653: faellt die Modellzeile durch, nennt die Eroeffnung den Auftrag (${auftrag})`, async () => {
    await mitRoute(async ({ anlegen, zeilen }) => {
      const ergebnis = await eroeffnungMitModell({
        anlegen,
        zeilen,
        auftrag,
        modell: (anfrage) => antworte(anfrage, HTTP_OK, { reason }),
      });
      assert.equal(ergebnis.zeile, zeile, "statt des festen Satzes kommt der Auftrag");
      assert.equal(ergebnis.quellen.length, 1, zeilen.join("\n"));
      assert.match(ergebnis.quellen[0], /^\[opening-line\] quelle=auftrag zeichen=\d+$/);
      assert.deepEqual(ergebnis.rueckfaelle, [`${RUECKFALL} quelle=auftrag modell=ungueltig`]);
    });
  });
}

const GEKUERZTE_AUFTRAEGE = [
  {
    fall: "Auftrag aus Woertern mit 200 Zeichen",
    auftrag:
      "Bitte einen Termin für die große Inspektion des blauen Kombis am kommenden Dienstag vormittags vereinbaren " +
      "und dabei auch nach dem Ölwechsel, den Winterreifen und der Klimaanlage erkundigen, danke dir",
    zeile: "Es geht um Folgendes: Bitte einen Termin für die große Inspektion des blauen Kombis am kommenden Dienstag vormittags.",
  },
  {
    fall: "Schnitt nach einem Punkt",
    auftrag:
      "Termin zur Bremsenprüfung und zum Ölwechsel für den blauen Kombi am Dienstagvormittag vereinbaren. " +
      "Danach bitte noch nach den Winterreifen erkundigen",
    zeile: "Es geht um Folgendes: Termin zur Bremsenprüfung und zum Ölwechsel für den blauen Kombi am Dienstagvormittag vereinbaren.",
  },
  {
    fall: "Schnitt nach einem Datum mit Punkt",
    auftrag:
      "Die Abendnachrichten mit allen Meldungen aus Politik, Wirtschaft, Kultur und Sport vom 10. Dezember vorlesen " +
      "und anschließend das Wetter",
    zeile: "Es geht um Folgendes: Die Abendnachrichten mit allen Meldungen aus Politik, Wirtschaft, Kultur und Sport vom 10.",
  },
  {
    fall: "Schnitt nach einem Ausrufezeichen",
    auftrag:
      "Unbedingt heute noch den Termin für die Inspektion des blauen Kombis in der Werkstatt absagen! " +
      "Danach bitte die Rechnung anfordern",
    zeile: "Es geht um Folgendes: Unbedingt heute noch den Termin für die Inspektion des blauen Kombis in der Werkstatt absagen.",
  },
  {
    fall: "Schnitt nach einem Komma",
    auftrag:
      "Den Termin für die Inspektion des blauen Kombis in der Werkstatt am Marktplatz verschieben, " +
      "danach bitte die Rechnung anfordern",
    zeile: "Es geht um Folgendes: Den Termin für die Inspektion des blauen Kombis in der Werkstatt am Marktplatz verschieben.",
  },
  {
    fall: "Schnitt nach Auslassungspunkten",
    auftrag:
      "Den Termin für die Inspektion des blauen Kombis in der Werkstatt am Marktplatz verschieben… " +
      "danach bitte die Rechnung anfordern",
    zeile: "Es geht um Folgendes: Den Termin für die Inspektion des blauen Kombis in der Werkstatt am Marktplatz verschieben.",
  },
];

for (const { fall, auftrag, zeile } of GEKUERZTE_AUFTRAEGE) {
  test(`7653: ein zu langer Auftrag wird an der Wortgrenze gekuerzt und endet mit genau einem Punkt (${fall})`, async () => {
    await mitRoute(async ({ anlegen, zeilen }) => {
      const ergebnis = await eroeffnungMitModell({
        anlegen,
        zeilen,
        auftrag,
        modell: (anfrage) => antworte(anfrage, HTTP_ERROR),
      });
      assert.equal(ergebnis.zeile, zeile, "die Zeile ist der Brueckensatz mit dem laengsten passenden Wortanfang");
      assert.ok(ergebnis.zeile.length <= ZEILE_HOECHSTENS, "hoechstens 120 Zeichen");
      assert.match(ergebnis.zeile, /[^.!…,;:–-]\.$/, "genau ein Punkt am Ende");
      assert.match(ergebnis.quellen[0] ?? "", /^\[opening-line\] quelle=auftrag zeichen=\d+$/, zeilen.join("\n"));
      assert.deepEqual(ergebnis.rueckfaelle, [`${RUECKFALL} quelle=auftrag modell=fehler`]);
    });
  });
}

const UNBRAUCHBARE_AUFTRAEGE = [
  {
    fall: "Frage am Schnitt",
    auftrag:
      "Bitte die Werkstatt wegen des blauen Kombis und der Bremsen fragen, ob er fertig ist? Anschließend bitte die Rechnung anfordern",
  },
  { fall: "Frage am Ende", auftrag: "Hat die Werkstatt am Dienstag noch einen Termin frei?" },
];

for (const { fall, auftrag } of UNBRAUCHBARE_AUFTRAEGE) {
  test(`7653: Modellfehler und unbrauchbarer Auftrag ergeben den festen Satz mit beiden Gruenden (${fall})`, async () => {
    await mitRoute(async ({ anlegen, zeilen }) => {
      const ergebnis = await eroeffnungMitModell({
        anlegen,
        zeilen,
        auftrag,
        modell: (anfrage) => antworte(anfrage, HTTP_ERROR),
      });
      assert.equal(ergebnis.zeile, "Ich rufe an, um ein kurzes Anliegen zu klären.");
      assert.match(ergebnis.quellen[0] ?? "", /^\[opening-line\] quelle=fest zeichen=\d+$/, zeilen.join("\n"));
      assert.deepEqual(ergebnis.rueckfaelle, [`${RUECKFALL} quelle=fest modell=fehler auftrag=unbrauchbar`]);
    });
  });
}

test("7028-A3: ein anderer Fehler des Briefings nennt weiter seine eigene Ursache", async () => {
  await mitRoute(async ({ anlegen, zeilen }) => {
    const antwort = anlegen();
    await bis(() => anfragen.length > 0);
    antworte(anfragen[0], HTTP_ERROR);
    await bis(() => anfragen.length === BEIDE.length);
    antworte(anfragen[1], HTTP_ERROR);
    assert.equal((await antwort).status, HTTP_OK);
    assert.ok(
      zeilen.includes("[precall-briefing] uebersprungen: LLM nicht verfuegbar: retries-exhausted"),
      zeilen.join("\n"),
    );
  });
});

test("7028: ein abgelehnter Anruf loest weder Briefing noch Eroeffnungszeile aus", async () => {
  await mitRoute(
    async ({ anlegen }) => {
      assert.equal((await anlegen()).status, HTTP_FORBIDDEN);
      await ruhe();
      assert.deepEqual(offene(), []);
    },
    { tor: gesperrt },
  );
});

test("7028: die Frist des MCP-Aufrufs rechnet mit einer Briefingfrist statt zwei", () => {
  assert.equal(placeCallHopFristMs(LANGES_BRIEFING_MS), HOP_BEI_LANGEM_BRIEFING_MS);
  assert.equal(placeCallHopFristMs(FRIST_MS), HOP_STANDARD_MS);
});
