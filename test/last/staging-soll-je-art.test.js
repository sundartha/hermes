import assert from "node:assert/strict";
import { test } from "node:test";

import { ART_GRENZEN, INSTANZ_A, INSTANZ_B, laufend, PRODUKTION, SOLL_OHNE_GRENZEN, ZWEI_INSTANZEN } from "./staging-soll.js";
import { ARTEN, gruende, K6_GESTARTET, maengel, starteLauf } from "./staging-welt.js";
import { ZUGAENGE } from "./staging-zugaenge.js";

const NICHT_GENANNT = "nicht genannt";
const FALSCH = 6;
const ABRUFE_PRO_MINUTE_HOECHSTENS = 30;
const HTTP_NICHT_ANGEMELDET = 401;
const HTTP_VERBOTEN = 403;
const HTTP_SERVERFEHLER = 500;
const HTTP_NICHT_BEREIT = 503;
const ARTEN_OHNE_GRENZEN = ARTEN.filter((art) => art !== ART_GRENZEN);
const TELEFONIE = "anrufe_nicht_belegt_ohne_echte_telefonie";

async function endetVorK6(t, fall) {
  const lauf = await starteLauf(t, fall);
  assert.deepEqual(lauf.k6, [], "k6 startet nicht, es entsteht kein Kunde und kein Anruf");
  assert.ok(!lauf.datenbankSchritte.includes("gezählt"), "der Bestand wird nicht gezählt");
  assert.deepEqual(lauf.render, [], "bei Render wird nichts verändert");
  for (const geheim of [ZUGAENGE.RENDER_API_KEY, ZUGAENGE.STAGING_STATUS_TOKEN]) assert.ok(!lauf.meldung.includes(geheim), `ein Geheimnis steht in: ${lauf.meldung}`);
  maengel(lauf.meldung);
  return lauf;
}

const wert = (wort, zahl) => new RegExp(`\\b${wort}\\b\\D*(?<!\\d)${zahl}(?!,?\\d)`, "i");

function nenntSollUndIst(text, soll, ist) {
  assert.match(text, wert("soll", soll));
  assert.match(text, ist === undefined ? new RegExp(`\\bist\\W*${NICHT_GENANNT}`, "i") : wert("ist", ist));
}

function nenntEinstellung(meldung, name, { soll, ist }) {
  const [, danach] = new RegExp(`(?<!\\w)${name}(?!\\w)((?:(?!\\b[A-Z]+_[A-Z_]+\\b)[^|])*)`).exec(meldung) ?? assert.fail(`die Meldung nennt ${name}, war: ${meldung}`);
  nenntSollUndIst(danach, soll, ist);
}

const statusAbrufe = ({ angefragt }) => angefragt.filter((adresse) => adresse.endsWith("/intern/status")).length;

for (const [name, soll] of Object.entries(SOLL_OHNE_GRENZEN)) {
  for (const ist of [FALSCH, undefined]) {
    test(`Lastlauf kurz: ${ist === undefined ? `nennt Staging ${name} nicht` : `meldet Staging ${name} ${ist}`}, entsteht kein Kunde, und die Meldung nennt Einstellung, Soll ${soll} und Ist`, async (t) => {
      const { meldung } = await endetVorK6(t, { art: "kurz", staging: { werte: { [name]: ist } } });
      nenntEinstellung(meldung, name, { soll, ist });
      for (const andere of Object.keys(SOLL_OHNE_GRENZEN).filter((einstellung) => einstellung !== name)) {
        assert.doesNotMatch(meldung, new RegExp(`(?<!\\w)${andere}\\W+(?:soll|ist)\\b`, "i"), `${andere} stimmt und wird nicht bemängelt`);
      }
    });
  }
}

for (const art of ARTEN_OHNE_GRENZEN) {
  test(`Lastlauf ${art}: stehen Monatsminuten und Stundenlimit noch auf den Werten der Produktion, entsteht kein Kunde, und eine Meldung nennt beide mit Soll und Ist`, async (t) => {
    const { MINUTEN_STARTER, MAX_CALLS_PER_HOUR } = PRODUKTION;
    const { meldung } = await endetVorK6(t, { art, staging: { werte: { MINUTEN_STARTER, MAX_CALLS_PER_HOUR } } });
    nenntEinstellung(meldung, "MINUTEN_STARTER", { soll: SOLL_OHNE_GRENZEN.MINUTEN_STARTER, ist: MINUTEN_STARTER });
    nenntEinstellung(meldung, "MAX_CALLS_PER_HOUR", { soll: SOLL_OHNE_GRENZEN.MAX_CALLS_PER_HOUR, ist: MAX_CALLS_PER_HOUR });
  });
}

test("Lastlauf last: nennt die Statusroute gar keine Grenzwerte, entsteht kein Kunde, und die Meldung nennt jeden Wert des Solls als nicht genannt", async (t) => {
  const werte = Object.fromEntries(Object.keys(SOLL_OHNE_GRENZEN).map((name) => [name, undefined]));
  const { meldung } = await endetVorK6(t, { art: "last", staging: { werte } });
  for (const [name, soll] of Object.entries(SOLL_OHNE_GRENZEN)) nenntEinstellung(meldung, name, { soll, ist: undefined });
});

test("Lastlauf kurz: meldet Staging statt einer Zahl einen Text, steht der Text nicht in der Meldung", async (t) => {
  const { meldung } = await endetVorK6(t, { art: "kurz", staging: { werte: { MAX_CALLS_PER_HOUR: "sechzig\n| fremder_grund: Text" } } });
  assert.doesNotMatch(meldung, /sechzig|fremder_grund/);
  nenntEinstellung(meldung, "MAX_CALLS_PER_HOUR", { soll: SOLL_OHNE_GRENZEN.MAX_CALLS_PER_HOUR, ist: undefined });
});

for (const { gemeldet, fall } of [
  { gemeldet: [200, "sechzig\n| fremder_grund: Text"], fall: "eine Liste mit einem Text darin" },
  { gemeldet: "sechzig\n| fremder_grund: Text", fall: "einen Text" },
  { gemeldet: [], fall: "eine leere Liste" },
]) {
  test(`Lastlauf kurz: meldet Staging als MINUTEN_STARTER ${fall}, nennt die Meldung den Wert als nicht genannt`, async (t) => {
    const { meldung } = await endetVorK6(t, { art: "kurz", staging: { werte: { MINUTEN_STARTER: gemeldet } } });
    assert.doesNotMatch(meldung, /sechzig|fremder_grund/);
    nenntEinstellung(meldung, "MINUTEN_STARTER", { soll: 200, ist: undefined });
  });
}

test("Lastlauf kurz: meldet Staging MINUTEN_STARTER noch als einzelne Zahl 200 statt als Liste, gilt das als gleich, und k6 startet", async (t) => {
  const { meldung } = await starteLauf(t, { art: "kurz", staging: { werte: { MINUTEN_STARTER: 200 } } });
  assert.equal(meldung, K6_GESTARTET.message);
});

test("Lastlauf grenzen: meldet Staging nur die 20 Minuten des verkauften Preises, fehlen die 25 und 30 der früheren Preise: es entsteht kein Kunde, und die Meldung nennt Soll 20,25,30 und Ist 20", async (t) => {
  const { meldung } = await endetVorK6(t, { art: ART_GRENZEN, staging: { werte: { MINUTEN_STARTER: [20] } } });
  nenntEinstellung(meldung, "MINUTEN_STARTER", { soll: "20,25,30", ist: 20 });
});

test("Lastlauf grenzen: stimmt die erste Instanz und meldet die zweite MINUTEN_STARTER 200, entsteht kein Kunde, und die Meldung nennt Soll, Ist und diese Instanz", async (t) => {
  const falsch = SOLL_OHNE_GRENZEN.MINUTEN_STARTER;
  const { meldung } = await endetVorK6(t, { art: ART_GRENZEN, staging: { jeInstanz: { [INSTANZ_B]: { werte: { MINUTEN_STARTER: falsch } } } } });
  nenntEinstellung(meldung, "MINUTEN_STARTER", { soll: PRODUKTION.MINUTEN_STARTER, ist: falsch });
  assert.ok(meldung.includes(INSTANZ_B), `die Meldung nennt die Instanz mit dem falschen Wert, war: ${meldung}`);
  assert.ok(!meldung.includes(INSTANZ_A), "die Instanz mit den richtigen Werten wird nicht bemängelt");
});

test("Lastlauf grenzen: meldet Staging SERVER_INSTANCES 1, entsteht kein Kunde, und die Meldung nennt Soll 2 und Ist 1", async (t) => {
  const { meldung } = await endetVorK6(t, { art: ART_GRENZEN, staging: { werte: { SERVER_INSTANCES: 1 } } });
  nenntEinstellung(meldung, "SERVER_INSTANCES", { soll: 2, ist: 1 });
});

test("SG-30 Lastlauf grenzen: meldet nur die zweite Instanz echte Telefonie, startet k6 nicht", async (t) => {
  const { meldung } = await endetVorK6(t, { art: ART_GRENZEN, staging: { jeInstanz: { [INSTANZ_B]: { anrufe: "echt" } } } });
  assert.ok(gruende(meldung).includes(TELEFONIE), meldung);
});

for (const [art, staging] of [
  ["kurz", { datenbank: false, statusHttp: HTTP_NICHT_BEREIT }],
  [ART_GRENZEN, { jeInstanz: { [INSTANZ_B]: { datenbank: false, statusHttp: HTTP_NICHT_BEREIT } } }],
]) {
  test(`Lastlauf ${art}: meldet eine Instanz von Staging, dass sie ihre Datenbank nicht erreicht, startet k6 nicht, und die Meldung nennt das als einzigen Mangel`, async (t) => {
    const { meldung } = await endetVorK6(t, { art, staging });
    const [mangel, ...weitere] = maengel(meldung);
    assert.match(mangel.satz, /datenbank/i);
    assert.match(mangel.satz, /\bDATABASE_URL\b/);
    assert.doesNotMatch(mangel.satz, /staging-last/, "DATABASE_URL steht am Dienst und nicht in der Gruppe staging-last");
    assert.notEqual(mangel.grund, "datenbank_nicht_erreichbar", "dieser Grund gilt fuer den eigenen Zugang des Laufs zur Datenbank und schickt zu STAGING_DATENBANK_URL");
    assert.deepEqual(weitere, []);
  });
}

for (const [art, beiRender, antwortende] of [
  ...ARTEN_OHNE_GRENZEN.map((art) => [art, 2, ZWEI_INSTANZEN]),
  ["kurz", 0, [INSTANZ_A]],
  [ART_GRENZEN, 1, [INSTANZ_A]],
  [ART_GRENZEN, 3, ZWEI_INSTANZEN],
]) {
  const soll = art === ART_GRENZEN ? 2 : 1;
  test(`Lastlauf ${art}: laufen bei Render ${beiRender} statt ${soll} Instanzen, entsteht kein Kunde, und eine einzige Meldung nennt beide Zahlen`, async (t) => {
    const { meldung } = await endetVorK6(t, { art, staging: { instanzen: antwortende }, beiRender: { instanzen: laufend(beiRender) } });
    const [mangel, ...weitere] = maengel(meldung);
    assert.match(mangel.satz, /instanz/i);
    nenntSollUndIst(mangel.satz, soll, beiRender);
    assert.deepEqual(weitere, [], "dass nicht genug Instanzen geantwortet haben, kommt nicht zusätzlich");
  });
}

test("Lastlauf last: sind Zahl der Instanzen und Stundenlimit falsch und meldet Staging echte Telefonie, nennt eine Meldung alle drei", async (t) => {
  const { meldung } = await endetVorK6(t, {
    art: "last",
    staging: { instanzen: ZWEI_INSTANZEN, anrufe: "echt", werte: { MAX_CALLS_PER_HOUR: FALSCH } },
    beiRender: { instanzen: laufend(2) },
  });
  const zurZahl = maengel(meldung).find(({ satz }) => /instanzen/i.test(satz) && wert("ist", 2).test(satz));
  assert.ok(zurZahl, `die Meldung nennt die Zahl der Instanzen, war: ${meldung}`);
  assert.ok(gruende(meldung).includes(TELEFONIE), meldung);
  nenntEinstellung(meldung, "MAX_CALLS_PER_HOUR", { soll: SOLL_OHNE_GRENZEN.MAX_CALLS_PER_HOUR, ist: FALSCH });
});

const [EINE] = laufend(1);
const OHNE_STATUS = { id: "ohne-status", createdAt: EINE.createdAt };
const IM_START = { ...EINE, id: "im-start", status: "PENDING" };

for (const [name, instanzen] of [
  ["eine laufende und eine erst startende Instanz", [EINE, IM_START]],
  ["eine Instanz ohne Angabe eines Zustands", [OHNE_STATUS]],
]) {
  test(`Lastlauf kurz: nennt Render ${name}, zählt das als eine Instanz, und k6 startet`, async (t) => {
    const { meldung } = await starteLauf(t, { art: "kurz", beiRender: { instanzen } });
    assert.equal(meldung, K6_GESTARTET.message);
  });
}

test("Lastlauf kurz: nennt Render neben einer laufenden eine Instanz ohne Angabe eines Zustands, zählen beide, und k6 startet nicht", async (t) => {
  const { meldung } = await endetVorK6(t, { art: "kurz", beiRender: { instanzen: [EINE, OHNE_STATUS] } });
  nenntSollUndIst(meldung, 1, 2);
});

for (const status of [HTTP_NICHT_ANGEMELDET, HTTP_VERBOTEN, HTTP_SERVERFEHLER]) {
  const abgelehnt = () => new Response(JSON.stringify({ message: "abgelehnt" }), { status });
  for (const [name, beiRender] of [
    ["gibt Render die Liste der Instanzen nicht heraus", { instanzenAntwort: abgelehnt }],
    ["lehnt Render jede Anfrage ab", { antwort: abgelehnt }],
  ]) {
    test(`Lastlauf kurz: ${name} (${status}), startet k6 nicht, und die Meldung nennt den HTTP-Status und RENDER_API_KEY als zu prüfen`, async (t) => {
      const { meldung } = await endetVorK6(t, { art: "kurz", beiRender });
      assert.match(meldung, new RegExp(`(?<!\\d)${status}(?!\\d)`));
      assert.match(meldung, /\bRENDER_API_KEY\b/);
    });
  }
}

const ohneVerbindung = () => {
  throw new TypeError("fetch failed");
};

for (const [name, instanzenAntwort] of [
  ["ist Render bei der Liste der Instanzen nicht erreichbar", ohneVerbindung],
  ["antwortet Render statt mit einer Liste mit etwas anderem", () => Response.json({ message: "wartung" })],
]) {
  test(`Lastlauf kurz: ${name}, startet k6 nicht`, async (t) => {
    await endetVorK6(t, { art: "kurz", beiRender: { instanzenAntwort } });
  });
}

for (const [art, instanzen] of [
  ["kurz", [null]],
  [ART_GRENZEN, [INSTANZ_A]],
]) {
  test(`Lastlauf ${art}: antworten auf der Statusroute weniger Instanzen, als bei Render laufen, startet k6 nicht, und der Lauf bleibt unter der Drossel der Statusroute`, async (t) => {
    const lauf = await endetVorK6(t, { art, staging: { instanzen } });
    assert.match(lauf.meldung, /instanz/i);
    const abrufe = statusAbrufe(lauf);
    assert.ok(abrufe >= 1 && abrufe <= ABRUFE_PRO_MINUTE_HOECHSTENS, `Staging erlaubt ${ABRUFE_PRO_MINUTE_HOECHSTENS} Abrufe je Minute, waren ${abrufe}`);
  });
}

for (const art of ARTEN) {
  for (const [name, dienst, grund] of [
    ["ist bei Staging Auto-Deploy an", { autoDeployTrigger: "commit" }, "autodeploy_an"],
    ["gehört der Dienst bei Render zur Produktion", { serviceDetails: { url: "https://vodafone-agent.onrender.com" } }, "render_dienst_unerwartet"],
  ]) {
    test(`Lastlauf ${art}: ${name}, startet k6 nicht, und die Meldung sagt, was zu tun ist`, async (t) => {
      const { meldung } = await endetVorK6(t, { art, beiRender: { dienst } });
      assert.deepEqual(gruende(meldung), [grund]);
    });
  }

  test(`Lastlauf ${art}: sind Instanzen und Grenzwerte wie im Soll, startet k6, ohne dass die Vorabprüfung eine Pause einlegt`, async (t) => {
    const { meldung, pausenVorK6 } = await starteLauf(t, { art });
    assert.equal(meldung, K6_GESTARTET.message);
    assert.deepEqual(pausenVorK6, []);
  });
}
