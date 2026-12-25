import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import {
  DESKTOP, IN_PAGE, LEAVE_TAB, LOGIN_TARGET, NUMBER_SHOWN, PHONE, RETURN_TO_TAB, SKIP, SMALLEST_TOUCH_HEIGHT, SMALL_PHONE, TAB_AND_CLOCK, account,
  answerStateWith, assertTranslated, clickLanguage, comeBackAfterAMinute, linkIsShown, lookWhen, openPage, serverError, signedOut, startAccountSite,
  stopAccountSite, textIsShown, withTab,
} from "./neuer-kundenbereich-im-browser.js";

const NO_CALLS = "Noch kein Anruf. Sag deinem Assistenten, wen Hermes anrufen soll.";
const NO_CALLS_START = "Noch kein Anruf";
const MORE = "Mehr anzeigen";
const LESS = "Weniger anzeigen";
const READ_ALONG = "Gespräch nachlesen";
const ANSWERED_FOR_YOU = "Hermes hat für dich abgenommen";
const HAS_CALLED = "Hermes hat angerufen";
const HAS_ANSWERED = "Hermes hat abgenommen";
const INCOMING = "Eingehender Anruf";
const UNKNOWN_NUMBER = "Unbekannte Nummer";
const NOT_REACHED = "Nicht zustande gekommen";
const CANCELLED = "Abgebrochen";
const RUNNING = "Läuft gerade";
const PROMISED = "Zugesagt";
const NEXT_STEP = "Nächster Schritt";
const NUMBER_HEADING = "Nummer";
const CLOSE = "Schließen";
const TRY_AGAIN = "Noch einmal versuchen";

const TIME_ZONE = "Europe/Berlin";
const NOW = "2027-01-10T15:00:00+01:00";
const TEN_HOURS_MS = 36_000_000;
const NOTHING_LIKE_A_DURATION = /\d\s*(min|sek)|kein Gespräch|NaN/i;
const MOST_TAB_STOPS = 40;
const NEAR_TOP = 5;
const HANDLE_BELOW_EDGE = 16;
const FAR_PULL = 240;
const SHORT_PULL = 24;
const PULL_STEPS = 6;
const WHEEL_DOWN = 300;
const ROUNDING = 1;
const HALFWAY = 0.5;
const TWICE = 2;
const MANY_TIMES = 20;

const FIXED_CLOCK = `(() => {
  const ahead = Date.parse(${JSON.stringify(NOW)}) - Date.now();
  const RealDate = Date;
  window.Date = class extends RealDate {
    constructor(...parts) {
      if (parts.length) super(...parts);
      else super(window.Date.now());
    }
    static now() { return RealDate.now() + ahead; }
  };
})();`;

const OUTBOUND = Object.freeze({
  id: "call_lucullus",
  direction: "outbound",
  status: "completed",
  from: "+14155550123",
  to: "+493023125117",
  recipientName: "Trattoria Lucullus",
  callerName: null,
  goal: "Tisch für vier am Freitag",
  summary: "Am Freitag ist um acht ein Tisch am Fenster frei.",
  startedAt: "2027-01-10T14:32:05+01:00",
  answeredAt: "2027-01-10T14:32:10+01:00",
  endedAt: "2027-01-10T14:36:10+01:00",
  transcript: [],
  result: {
    outcome: "Der Tisch ist reserviert.",
    counterpartyCommitments: ["Hält den Tisch bis halb neun", "Schickt eine Bestätigung"],
    nextStep: "Am Donnerstag kurz bestätigen",
  },
});

const INBOUND = Object.freeze({
  ...OUTBOUND,
  id: "call_brutus",
  direction: "inbound",
  from: "+493023125315",
  to: "+14155550123",
  recipientName: null,
  callerName: "Brutus",
  goal: null,
  summary: "Brutus möchte das Treffen verschieben.",
  startedAt: "2027-01-09T09:15:00+01:00",
  answeredAt: "2027-01-09T09:15:02+01:00",
  endedAt: "2027-01-09T09:17:02+01:00",
  result: { outcome: "Brutus bittet um Rückruf.", counterpartyCommitments: [], nextStep: null },
});

const LIVE = Object.freeze({
  ...OUTBOUND,
  id: "call_live",
  recipientName: "Praxis Galen",
  goal: "Termin zur Vorsorge",
  status: "active",
  summary: null,
  result: null,
  startedAt: "2027-01-10T14:55:00+01:00",
  answeredAt: "2027-01-10T14:55:05+01:00",
  endedAt: null,
  transcript: [
    { role: "agent", text: "Haben Sie im Februar etwas frei?", at: "2027-01-10T14:55:10+01:00" },
    { role: "caller", text: "Einen Moment, ich schaue nach.", at: "2027-01-10T14:55:20+01:00" },
  ],
});

const earlier = (name, date) => ({
  ...OUTBOUND,
  id: `call_${name}`,
  recipientName: name,
  goal: `Anliegen an ${name}`,
  summary: `Bericht über ${name}.`,
  startedAt: `${date}T10:00:00+01:00`,
  answeredAt: `${date}T10:00:05+01:00`,
  endedAt: `${date}T10:03:05+01:00`,
});
const FIVE = Object.freeze([OUTBOUND, INBOUND, earlier("Cicero", "2027-01-08"), earlier("Seneca", "2027-01-07"), earlier("Livia", "2027-01-06")]);
const NEWEST = Object.freeze(["Trattoria Lucullus", "Brutus", "Cicero"]);
const OLDER = Object.freeze(["Seneca", "Livia"]);
const JUST_ARRIVED = Object.freeze({ ...earlier("Augustus", "2027-01-09"), startedAt: "2027-01-10T14:58:00+01:00", answeredAt: null, endedAt: "2027-01-10T14:59:00+01:00" });

const having = (options) => ({ language } = {}) => account({ language, ...options });
const withoutSpaces = (text) => text.replace(/[\s()/-]/g, "");

const inPage = (expression) => `(() => { ${IN_PAGE}; return ${expression}; })()`;
const SHEET = inPage("openSheet()");
const row = (name) => `callRow(${JSON.stringify(name)})`;
const rowText = (name) => inPage(`oneLine(${row(name)}.textContent)`);
const rowIsShown = (name) => inPage(`Boolean(${row(name)})`);
const rowHasFocus = (name) => inPage(`${row(name)} === document.activeElement`);
const clickRow = (name) => inPage(`${row(name)}.click()`);
const clickButton = (label) => inPage(`shownButton(${JSON.stringify(label)}).click()`);
const CLOSE_BUTTON = `boxOf(shownButton(${JSON.stringify(CLOSE)}, { scope: document.querySelector("dialog[open]") }))`;
const sheetSays = (text) => inPage(`Boolean(openSheet()?.texts.join(" ").includes(${JSON.stringify(text)}))`);
const NO_SHEET = `!document.querySelector("dialog[open]")`;
const WHOLE_DOCUMENT = `document.body.textContent`;
const detailsSay = (size, text) => (size === DESKTOP ? textIsShown(text) : sheetSays(text));
const OPEN_ENTRY = `document.querySelector('main li:has(button[aria-expanded="true"])')`;
const openCallTexts = (size) => (size === DESKTOP ? `(${OPEN_ENTRY} ? shownTexts(${OPEN_ENTRY}) : [])` : "(openSheet()?.texts ?? [])");
const detailsHaveHeading = (size, heading) => inPage(`${openCallTexts(size)}.includes(${JSON.stringify(heading)})`);

async function withCalls({ size = DESKTOP, calls, ...options }, check) {
  await withTab({ size, reply: having({ ...options, calls }), beforeScripts: [FIXED_CLOCK, TAB_AND_CLOCK] }, async (tab) => {
    await tab.cdp("Emulation.setTimezoneOverride", { timezoneId: TIME_ZONE });
    await openPage(tab);
    await check(tab);
  });
}

async function seeRow(tab, name) {
  return lookWhen(tab, `Der Anruf „${name}“ steht in der Liste`, rowIsShown(name));
}

async function openCall(tab, size, { name, says }) {
  await seeRow(tab, name);
  await tab.evaluate(clickRow(name));
  return lookWhen(tab, `Der Anruf „${name}“ ist offen und zeigt „${says}“`, detailsSay(size, says));
}

async function shownDetails(tab, size) {
  const texts = await tab.evaluate(inPage(openCallTexts(size)));
  assert.ok(texts.length, "Kein Anruf ist geöffnet");
  return texts;
}

function assertSays(texts, ...sentences) {
  const everything = texts.join(" ");
  for (const sentence of sentences) assert.ok(everything.includes(sentence), `„${sentence}“ fehlt (gesehen: ${texts.join(" | ")})`);
}

function assertSilentAbout(texts, ...sentences) {
  const everything = texts.join(" ");
  for (const sentence of sentences) assert.ok(!everything.includes(sentence), `„${sentence}“ steht da (gesehen: ${texts.join(" | ")})`);
}

async function assertRowsShown(tab, names, expected) {
  for (const name of names) assert.equal(await tab.evaluate(rowIsShown(name)), expected, `Der Anruf „${name}“ ist ${expected ? "nicht " : ""}zu sehen`);
}

function listTests() {
  test("Von fünf Anrufen stehen die drei neuesten da. „Mehr anzeigen“ zeigt alle, „Weniger anzeigen“ klappt wieder zu", async () => {
    await withCalls({ calls: FIVE }, async (tab) => {
      await seeRow(tab, MORE);
      assert.match(await tab.evaluate(rowText(MORE)), /2 ältere/);
      await assertRowsShown(tab, NEWEST, true);
      await assertRowsShown(tab, OLDER, false);
      await tab.evaluate(clickRow(MORE));
      await seeRow(tab, LESS);
      await assertRowsShown(tab, [...NEWEST, ...OLDER], true);
      const tops = await tab.evaluate(inPage(`${JSON.stringify([...NEWEST, ...OLDER])}.map((name) => callRow(name).getBoundingClientRect().top)`));
      assert.deepEqual(tops, tops.toSorted((one, other) => one - other), "Die Anrufe stehen nicht vom neuesten zum ältesten");
      await tab.evaluate(clickRow(LESS));
      await seeRow(tab, MORE);
      await assertRowsShown(tab, OLDER, false);
    });
  });

  test("Bei drei Anrufen gibt es kein „Mehr anzeigen“", async () => {
    await withCalls({ calls: FIVE.slice(0, NEWEST.length) }, async (tab) => {
      const seen = await seeRow(tab, NEWEST.at(-1));
      await assertRowsShown(tab, NEWEST, true);
      assertSilentAbout(seen.texts, MORE, "ältere");
    });
  });

  test("Ohne Anrufe sagt die Seite, wie es losgeht", async () => {
    await withCalls({ calls: [] }, async (tab) => {
      const seen = await lookWhen(tab, `„${NO_CALLS}“ steht da`, textIsShown(NO_CALLS));
      assertSilentAbout(seen.texts, MORE);
    });
  });

  test("Lädt der Bereich beim Öffnen nicht, behauptet die Seite nicht, es gebe keine Anrufe. Nach dem zweiten Versuch stehen sie da", async () => {
    await withTab({ reply: serverError }, async (tab) => {
      await openPage(tab);
      const seen = await lookWhen(tab, `„${TRY_AGAIN}“ steht da`, textIsShown(TRY_AGAIN));
      assertSilentAbout(seen.texts, NO_CALLS_START);
      answerStateWith(having({ calls: FIVE }));
      await tab.evaluate(clickButton(TRY_AGAIN));
      await seeRow(tab, OUTBOUND.recipientName);
    });
  });
}

function assertNoNumber(texts, rawWord) {
  assertSilentAbout(texts, rawWord);
  assert.ok(!texts.includes(NUMBER_HEADING), `Die Überschrift „${NUMBER_HEADING}“ steht da, obwohl es keine Nummer gibt (gesehen: ${texts.join(" | ")})`);
}

function rowTests() {
  for (const size of [PHONE, DESKTOP]) {
    test(`${size.width} px: Eine Zeile zeigt Name, Anliegen, Zeitpunkt und Dauer`, async () => {
      await withCalls({ size, calls: FIVE }, async (tab) => {
        await seeRow(tab, OUTBOUND.recipientName);
        const today = await tab.evaluate(rowText(OUTBOUND.recipientName));
        for (const part of [OUTBOUND.goal, "Heute", "14:32"]) assert.ok(today.includes(part), `„${part}“ fehlt in der Zeile: ${today}`);
        assert.match(today, /(?<!\d)4 Min/);
        const yesterday = await tab.evaluate(rowText(INBOUND.callerName));
        for (const part of [INBOUND.result.outcome, "Gestern"]) assert.ok(yesterday.includes(part), `„${part}“ fehlt in der Zeile: ${yesterday}`);
        assert.match(yesterday, /0?9:15/);
        assert.match(yesterday, /(?<!\d)2 Min/);
        const twoDaysAgo = await tab.evaluate(rowText("Cicero"));
        assert.match(twoDaysAgo, /8\. Jan/);
        assert.doesNotMatch(twoDaysAgo, /Heute|Gestern/);
      });
    });
  }

  test("Die Zeile sagt auch Vorleseprogrammen, ob Hermes angerufen oder abgenommen hat", async () => {
    await withCalls({ calls: FIVE }, async (tab) => {
      await seeRow(tab, OUTBOUND.recipientName);
      for (const [name, direction] of [[OUTBOUND.recipientName, HAS_CALLED], [INBOUND.callerName, HAS_ANSWERED]]) {
        const spoken = (await tab.readAloud(inPage(row(name)))).find(({ role }) => role === "button");
        assert.ok(spoken?.name.includes(direction), `Bei „${name}“ wird „${direction}“ nicht vorgelesen: ${spoken?.name}`);
      }
    });
  });

  const nameless = { recipientName: null, callerName: null };
  for (const [title, call, expected] of [
    ["Ohne Namen steht die angerufene Nummer da", { ...OUTBOUND, ...nameless }, OUTBOUND.to],
    ["Ohne Namen steht die Nummer des Anrufers da", { ...INBOUND, ...nameless }, INBOUND.from],
    ["Ohne Namen und Nummer steht „Unbekannte Nummer“ da", { ...INBOUND, ...nameless, from: null }, UNKNOWN_NUMBER],
  ]) {
    test(title, async () => {
      await withCalls({ calls: [call] }, async (tab) => {
        const said = call.goal ?? call.result.outcome;
        await seeRow(tab, said);
        const text = await tab.evaluate(rowText(said));
        assert.ok(withoutSpaces(text).includes(withoutSpaces(expected)), `„${expected}“ fehlt in der Zeile: ${text}`);
        assert.doesNotMatch(text, /null|undefined/);
      });
    });
  }

  for (const size of [PHONE, DESKTOP]) {
    for (const from of ["anonymous", "unbekannt", "Restricted"]) {
      test(`${size.width} px: Meldet der Anbieter statt einer Nummer „${from}“, steht „${UNKNOWN_NUMBER}“ da und geöffnet keine Nummer`, async () => {
        await withCalls({ size, calls: [{ ...INBOUND, ...nameless, from }] }, async (tab) => {
          await seeRow(tab, INBOUND.result.outcome);
          const text = await tab.evaluate(rowText(INBOUND.result.outcome));
          assert.ok(text.includes(UNKNOWN_NUMBER), `„${UNKNOWN_NUMBER}“ fehlt in der Zeile: ${text}`);
          await openCall(tab, size, { name: UNKNOWN_NUMBER, says: INBOUND.summary });
          assertNoNumber(await shownDetails(tab, size), from);
        });
      });
    }
  }

  test("Hat der Anrufer einen Namen, aber keine Nummer, steht nur der Name da", async () => {
    await withCalls({ calls: [{ ...INBOUND, from: "anonymous" }] }, async (tab) => {
      await openCall(tab, DESKTOP, { name: INBOUND.callerName, says: INBOUND.summary });
      assertNoNumber(await shownDetails(tab, DESKTOP), "anonymous");
    });
  });

  test("Auf Englisch heißt ein Anrufer ohne Nummer „Unknown number“", async () => {
    await withTab({ lang: "en", reply: having({ calls: [{ ...INBOUND, ...nameless, from: "unbekannt" }] }) }, async (tab) => {
      await openPage(tab);
      const seen = await seeRow(tab, INBOUND.result.outcome);
      assertSays(seen.texts, "Unknown number");
      assertSilentAbout(seen.texts, "unbekannt");
    });
  });

  test("Eine Nummer mit Leerzeichen und Bindestrich gilt weiter als Nummer", async () => {
    const from = "+49 171 392-0012";
    await withCalls({ calls: [{ ...INBOUND, ...nameless, from }] }, async (tab) => {
      await openCall(tab, DESKTOP, { name: INBOUND.result.outcome, says: INBOUND.summary });
      const details = await shownDetails(tab, DESKTOP);
      assertSilentAbout(details, UNKNOWN_NUMBER);
      assert.ok(details.includes(NUMBER_HEADING), "Die Überschrift „Nummer“ fehlt");
      assert.ok(withoutSpaces(details.join(" ")).includes(withoutSpaces(from)), `Die Nummer ${from} fehlt (gesehen: ${details.join(" | ")})`);
    });
  });

  for (const [title, result] of [["ohne Auswertung", null], ["ohne Ergebnis in der Auswertung", { outcome: null, counterpartyCommitments: [], nextStep: null }]]) {
    test(`Ein eingehender Anruf ${title} sagt „${ANSWERED_FOR_YOU}“`, async () => {
      await withCalls({ calls: [{ ...INBOUND, result }] }, async (tab) => {
        await seeRow(tab, INBOUND.callerName);
        assert.ok((await tab.evaluate(rowText(INBOUND.callerName))).includes(ANSWERED_FOR_YOU));
      });
    });
  }

  test("Ein ausgehender Anruf ohne Anliegen behauptet nicht, Hermes habe abgenommen", async () => {
    await withCalls({ calls: [{ ...OUTBOUND, goal: null }] }, async (tab) => {
      await seeRow(tab, OUTBOUND.recipientName);
      assert.doesNotMatch(await tab.evaluate(rowText(OUTBOUND.recipientName)), /abgenommen|null|undefined/);
    });
  });
}

const NOT_ANSWERED = Object.freeze({ answeredAt: null, summary: null, result: null });

function statusTests() {
  for (const size of [PHONE, DESKTOP]) {
    for (const [status, call, label] of [
      ["Ein gescheiterter Anruf", { ...OUTBOUND, ...NOT_ANSWERED, status: "failed" }, NOT_REACHED],
      ["Ein abgebrochener Anruf", { ...OUTBOUND, ...NOT_ANSWERED, status: "cancelled" }, CANCELLED],
      ["Ein laufender Anruf", LIVE, RUNNING],
    ]) {
      test(`${size.width} px: ${status} zeigt in der Zeile und geöffnet „${label}“ und keine Dauer`, async () => {
        await withCalls({ size, calls: [call] }, async (tab) => {
          await seeRow(tab, call.recipientName);
          const text = await tab.evaluate(rowText(call.recipientName));
          assert.ok(text.includes(label), `„${label}“ fehlt in der Zeile: ${text}`);
          assert.doesNotMatch(text, NOTHING_LIKE_A_DURATION);
          await tab.evaluate(clickRow(call.recipientName));
          await lookWhen(tab, "Der Anruf ist offen und nennt die Nummer", detailsHaveHeading(size, NUMBER_HEADING));
          const details = await shownDetails(tab, size);
          assertSays(details, label);
          assert.doesNotMatch(details.join(" "), NOTHING_LIKE_A_DURATION);
        });
      });
    }
  }

  for (const size of [PHONE, DESKTOP]) {
    for (const [title, call, label] of [
      ["Ein gescheiterter eingehender Anruf", { ...INBOUND, ...NOT_ANSWERED, status: "failed" }, NOT_REACHED],
      ["Ein eingehender Anruf, bei dem Hermes nach dem Verbinden ausfiel,", { ...INBOUND, summary: null, result: null, status: "failed" }, NOT_REACHED],
      ["Ein abgebrochener eingehender Anruf", { ...INBOUND, ...NOT_ANSWERED, status: "cancelled" }, CANCELLED],
    ]) {
      test(`${size.width} px: ${title} zeigt „${label}“ und behauptet nirgends, Hermes habe abgenommen`, async () => {
        await withCalls({ size, calls: [call] }, async (tab) => {
          await seeRow(tab, call.callerName);
          const text = await tab.evaluate(rowText(call.callerName));
          assert.ok(text.includes(label), `„${label}“ fehlt in der Zeile: ${text}`);
          const spoken = (await tab.readAloud(inPage(row(call.callerName)))).find(({ role }) => role === "button");
          assert.ok(spoken?.name.includes(INCOMING), `„${INCOMING}“ wird nicht vorgelesen: ${spoken?.name}`);
          assert.doesNotMatch(`${text} ${spoken.name}`, /abgenommen/);
          await tab.evaluate(clickRow(call.callerName));
          await lookWhen(tab, "Der Anruf ist offen und nennt die Nummer", detailsHaveHeading(size, NUMBER_HEADING));
          const details = await shownDetails(tab, size);
          assertSays(details, label);
          assertSilentAbout(details, "abgenommen");
        });
      });
    }
  }

  test("Hat ein gescheiterter eingehender Anruf ein Ergebnis, steht es neben dem Zustand", async () => {
    await withCalls({ calls: [{ ...INBOUND, status: "failed" }] }, async (tab) => {
      await seeRow(tab, INBOUND.callerName);
      assertSays([await tab.evaluate(rowText(INBOUND.callerName))], INBOUND.result.outcome, NOT_REACHED);
    });
  });

  test("Fehlt der Zeitpunkt des Abnehmens, erfindet die Seite keine Dauer", async () => {
    await withCalls({ calls: [{ ...OUTBOUND, answeredAt: null }] }, async (tab) => {
      await seeRow(tab, OUTBOUND.recipientName);
      const text = await tab.evaluate(rowText(OUTBOUND.recipientName));
      assert.ok(text.includes("14:32"), `Der Zeitpunkt fehlt: ${text}`);
      assert.doesNotMatch(text, /\d\s*Min|NaN/);
    });
  });

  test("Ein Gespräch von 20 Sekunden steht nicht als „0 Min.“ oder „kein Gespräch“ da", async () => {
    await withCalls({ calls: [{ ...OUTBOUND, endedAt: "2027-01-10T14:32:30+01:00" }] }, async (tab) => {
      await openCall(tab, DESKTOP, { name: OUTBOUND.recipientName, says: OUTBOUND.summary });
      assert.doesNotMatch((await shownDetails(tab, DESKTOP)).join(" "), /(?<!\d)0 Min|kein Gespräch/);
    });
  });
}

const EVERYTHING = [
  OUTBOUND.result.outcome, OUTBOUND.summary, PROMISED, ...OUTBOUND.result.counterpartyCommitments, NEXT_STEP, OUTBOUND.result.nextStep,
  NUMBER_HEADING, "14:32", "4 Minuten",
];

function assertDetailsComplete(details) {
  assertSays(details, ...EVERYTHING);
  assert.ok(withoutSpaces(details.join("")).includes(OUTBOUND.to), `Die Nummer ${OUTBOUND.to} fehlt (gesehen: ${details.join(" | ")})`);
}

function detailTests() {
  test("1280 px: Ein Klick öffnet den Anruf in der Liste mit allem, was Hermes berichtet, ein zweiter schließt ihn", async () => {
    await withCalls({ calls: FIVE }, async (tab) => {
      const closed = await seeRow(tab, OUTBOUND.recipientName);
      assertSilentAbout(closed.texts, OUTBOUND.summary, PROMISED);
      const spoken = (await tab.readAloud("document.body")).map(({ name }) => name).join(" ");
      assert.ok(!spoken.includes(OUTBOUND.summary), "Vorleseprogramme lesen den zugeklappten Anruf vor");
      await openCall(tab, DESKTOP, { name: OUTBOUND.recipientName, says: OUTBOUND.summary });
      assert.ok(await tab.evaluate(NO_SHEET), "Am Desktop liegt ein Blatt über der Seite");
      assertDetailsComplete(await shownDetails(tab, DESKTOP));
      const [open, next, summary] = await tab.evaluate(inPage(`[callRow(${JSON.stringify(NEWEST[0])}), callRow(${JSON.stringify(NEWEST[1])})].map(boxOf).concat(boxOfText(${JSON.stringify(OUTBOUND.summary)}))`));
      assert.ok(summary.top > open.top && summary.bottom <= next.top + ROUNDING, "Der Bericht steht nicht zwischen diesem Anruf und dem nächsten");
      await tab.evaluate(clickRow(OUTBOUND.recipientName));
      const again = await lookWhen(tab, "Der Bericht ist wieder zu", `!${textIsShown(OUTBOUND.summary)}`);
      assertSilentAbout(again.texts, PROMISED);
    });
  });

  test("390 px: Ein Tipp öffnet den Anruf als Blatt vom unteren Rand mit allem, was Hermes berichtet", async () => {
    await withCalls({ size: PHONE, calls: FIVE }, async (tab) => {
      await openCall(tab, PHONE, { name: OUTBOUND.recipientName, says: OUTBOUND.summary });
      const sheet = await tab.evaluate(SHEET);
      assertDetailsComplete(sheet.texts);
      assertSays(sheet.texts, OUTBOUND.recipientName, HAS_CALLED);
      assert.ok(Math.abs(sheet.bottom - PHONE.height) <= ROUNDING, `Das Blatt endet bei ${sheet.bottom} px statt am unteren Rand`);
      assert.ok(sheet.top > 0, "Das Blatt lässt keinen Platz zum Tippen daneben");
    });
  });

  for (const size of [PHONE, DESKTOP]) {
    test(`${size.width} px: Was der Server nicht kennt, fehlt im geöffneten Anruf samt Überschrift`, async () => {
      const bare = { ...INBOUND, callerName: null, from: null, answeredAt: null, result: null };
      await withCalls({ size, calls: [bare] }, async (tab) => {
        await openCall(tab, size, { name: UNKNOWN_NUMBER, says: INBOUND.summary });
        const details = await shownDetails(tab, size);
        assertSilentAbout(details, PROMISED, NEXT_STEP, READ_ALONG, "null", "undefined", "NaN");
        for (const heading of [NUMBER_HEADING, "Dauer", "Ergebnis"]) assert.ok(!details.includes(heading), `Die Überschrift „${heading}“ steht ohne Inhalt da`);
      });
    });
  }

  test("Fehlt nur die Zusammenfassung, steht das Ergebnis trotzdem da", async () => {
    await withCalls({ calls: [{ ...OUTBOUND, summary: null }] }, async (tab) => {
      await openCall(tab, DESKTOP, { name: OUTBOUND.recipientName, says: OUTBOUND.result.outcome });
      assertSilentAbout(await shownDetails(tab, DESKTOP), "Zusammenfassung", "null");
    });
  });
}

function conversationTests() {
  const [first, second] = LIVE.transcript;

  for (const size of [PHONE, DESKTOP]) {
    test(`${size.width} px: Ein laufendes Gespräch lässt sich nachlesen`, async () => {
      await withCalls({ size, calls: [LIVE] }, async (tab) => {
        await openCall(tab, size, { name: LIVE.recipientName, says: READ_ALONG });
        await tab.evaluate(clickButton(READ_ALONG));
        await lookWhen(tab, "Das Gespräch steht da", detailsSay(size, first.text));
        assert.ok(await tab.evaluate(detailsSay(size, second.text)), `„${second.text}“ fehlt`);
      });
    });
  }

  for (const [title, call] of [["Ein laufendes Gespräch ohne Wortlaut", { ...LIVE, transcript: [] }], ["Ein beendetes Gespräch", OUTBOUND]]) {
    test(`${title} bietet kein „${READ_ALONG}“ an`, async () => {
      await withCalls({ calls: [call] }, async (tab) => {
        await seeRow(tab, call.recipientName);
        await tab.evaluate(clickRow(call.recipientName));
        await lookWhen(tab, "Der Anruf ist offen und nennt die Nummer", detailsHaveHeading(DESKTOP, NUMBER_HEADING));
        assertSilentAbout(await shownDetails(tab, DESKTOP), READ_ALONG);
      });
    });
  }

  test("Wer ein laufendes Gespräch mitliest, sieht neue Sätze, ohne es noch einmal aufklappen zu müssen", async () => {
    await withCalls({ calls: [LIVE] }, async (tab) => {
      await openCall(tab, DESKTOP, { name: LIVE.recipientName, says: READ_ALONG });
      await tab.evaluate(clickButton(READ_ALONG));
      await lookWhen(tab, "Das Gespräch steht da", textIsShown(first.text));
      const third = { role: "caller", text: "Am zweiten Februar ist frei.", at: "2027-01-10T14:55:40+01:00" };
      answerStateWith(having({ calls: [{ ...LIVE, transcript: [...LIVE.transcript, third] }] }));
      await comeBackAfterAMinute(tab);
      await lookWhen(tab, "Der neue Satz steht da", textIsShown(third.text));
      assert.ok(await tab.evaluate(textIsShown(first.text)), "Der Anfang des Gesprächs ist weg");
    });
  });
}

function foreignTextTests() {
  const attack = (where) => `<img src="x" onerror="window.__ausgefuehrt = '${where}'">${where}`;
  const hostile = {
    ...LIVE,
    recipientName: attack("Name"),
    goal: attack("Ziel"),
    summary: attack("Bericht"),
    transcript: [{ role: "caller", text: attack("Wortlaut"), at: null }],
    result: { outcome: attack("Ergebnis"), counterpartyCommitments: [attack("Zusage")], nextStep: attack("Schritt") },
  };

  for (const size of [PHONE, DESKTOP]) {
    test(`${size.width} px: HTML von Fremden erscheint als Text und wird nicht ausgeführt`, async () => {
      await withCalls({ size, calls: [hostile] }, async (tab) => {
        await openCall(tab, size, { name: hostile.recipientName, says: hostile.summary });
        await tab.evaluate(clickButton(READ_ALONG));
        const seen = await lookWhen(tab, "Der Wortlaut steht als Text da", detailsSay(size, hostile.transcript[0].text));
        const { outcome, counterpartyCommitments, nextStep } = hostile.result;
        assertSays(await shownDetails(tab, size), outcome, ...counterpartyCommitments, nextStep);
        assertSays(seen.texts, hostile.goal);
        assert.equal(await tab.evaluate(`document.querySelectorAll('img[src="x"]').length`), 0, "Fremdes HTML ist Teil der Seite geworden");
        assert.equal(await tab.evaluate("window.__ausgefuehrt ?? null"), null, "Fremdes HTML wurde ausgeführt");
      });
    });
  }
}

async function tabTo(tab, name) {
  for (let stop = 0; stop < MOST_TAB_STOPS; stop += 1) {
    if (await tab.evaluate(rowHasFocus(name))) return;
    await tab.press("Tab");
  }
  assert.fail(`„${name}“ ist mit der Tabulatortaste nicht erreichbar`);
}

const pointAt = (left, top) => ({ "x": left, "y": top });

async function tapInto(tab, { left, right, top, bottom }) {
  await tab.clickAt(HALFWAY * (left + right), HALFWAY * (top + bottom));
}

async function pullDown(tab, distance) {
  const { top, left, right } = await tab.evaluate(SHEET);
  const middle = Math.round(HALFWAY * (left + right));
  const start = Math.round(top) + HANDLE_BELOW_EDGE;
  const touch = (type, touchPoints) => tab.cdp("Input.dispatchTouchEvent", { type, touchPoints });
  await touch("touchStart", [pointAt(middle, start)]);
  for (let step = 1; step <= PULL_STEPS; step += 1) await touch("touchMove", [pointAt(middle, start + (distance * step) / PULL_STEPS)]);
  await touch("touchEnd", []);
}

const WAYS_TO_CLOSE = [
  ["Escape", (tab) => tab.press("Escape")],
  ["das Kreuz", async (tab) => {
    await tapInto(tab, await tab.evaluate(inPage(CLOSE_BUTTON)));
  }],
  ["einen Tipp daneben", (tab) => tab.clickAt(HALFWAY * PHONE.width, NEAR_TOP)],
  ["Wegziehen nach unten", (tab) => pullDown(tab, FAR_PULL)],
];

async function openByKeyboard(tab, name) {
  await seeRow(tab, name);
  await tabTo(tab, name);
  await tab.press("Enter");
}

function sheetTests() {
  for (const [way, close] of WAYS_TO_CLOSE) {
    test(`Das Blatt schließt durch ${way}. Danach steht der Fokus auf der Zeile, und die Seite lässt sich scrollen`, async () => {
      await withCalls({ size: PHONE, calls: FIVE }, async (tab) => {
        await openByKeyboard(tab, INBOUND.callerName);
        await lookWhen(tab, "Das Blatt ist offen", sheetSays(INBOUND.summary));
        await close(tab);
        await tab.until("Das Blatt ist zu", NO_SHEET);
        assert.ok(await tab.evaluate(rowHasFocus(INBOUND.callerName)), "Der Fokus steht nicht auf der Zeile des Anrufs");
        await tab.evaluate("scrollTo(0, 0)");
        await tab.cdp("Input.dispatchMouseEvent", { type: "mouseWheel", ...pointAt(HALFWAY * PHONE.width, HALFWAY * PHONE.height), deltaX: 0, deltaY: WHEEL_DOWN });
        await tab.until("Die Seite lässt sich wieder scrollen", "scrollY > 0");
      });
    });
  }

  test("Ein Tipp in das Blatt und ein kurzes Ziehen schließen es nicht", async () => {
    await withCalls({ size: PHONE, calls: FIVE }, async (tab) => {
      await openCall(tab, PHONE, { name: OUTBOUND.recipientName, says: OUTBOUND.summary });
      await tapInto(tab, await tab.evaluate(inPage(`boxOfText(${JSON.stringify(OUTBOUND.summary)})`)));
      await pullDown(tab, SHORT_PULL);
      await tab.settle();
      assert.ok(await tab.evaluate(sheetSays(OUTBOUND.summary)), "Das Blatt ist zu");
      const { bottom } = await tab.evaluate(SHEET);
      assert.ok(Math.abs(bottom - PHONE.height) <= ROUNDING, "Das Blatt ist nach dem kurzen Ziehen nicht zurückgekehrt");
    });
  });

  test("Bei abgeschalteten Bewegungen öffnet und schließt das Blatt ohne Animation", async () => {
    await withCalls({ size: PHONE, calls: FIVE }, async (tab) => {
      await tab.cdp("Emulation.setEmulatedMedia", { features: [{ name: "prefers-reduced-motion", value: "reduce" }] });
      await openCall(tab, PHONE, { name: OUTBOUND.recipientName, says: OUTBOUND.summary });
      await tab.press("Escape");
      await tab.until("Das Blatt ist zu", NO_SHEET);
      assert.deepEqual(await tab.motions(), [], "Hier bewegt sich etwas");
    });
  });

  test("1280 px: Mit der Tastatur lassen sich ältere Anrufe zeigen und ein Anruf öffnen und schließen", async () => {
    await withCalls({ calls: FIVE }, async (tab) => {
      await openByKeyboard(tab, MORE);
      const [, oldest] = OLDER;
      await openByKeyboard(tab, oldest);
      await lookWhen(tab, "Der Anruf ist offen", textIsShown(FIVE.at(-1).summary));
      await tab.press("Enter");
      await tab.until("Der Anruf ist zu", `!${textIsShown(FIVE.at(-1).summary)}`);
    });
  });
}

function refreshTests() {
  for (const size of [PHONE, DESKTOP]) {
    test(`${size.width} px: Trifft die Nummer im Hintergrund ein, bleibt der offene Anruf offen`, async () => {
      await withCalls({ size, calls: FIVE, numberStatus: "provisioning" }, async (tab) => {
        await openCall(tab, size, { name: OUTBOUND.recipientName, says: OUTBOUND.summary });
        answerStateWith(having({ calls: FIVE }));
        await lookWhen(tab, "Die Nummer ist da", textIsShown(NUMBER_SHOWN));
        assert.ok(await tab.evaluate(detailsSay(size, OUTBOUND.summary)), "Der Anruf ist zugegangen");
      });
    });

    test(`${size.width} px: Kommt ein neuer Anruf dazu, bleibt der offene offen, auch wenn er nicht mehr zu den drei neuesten gehört`, async () => {
      await withCalls({ size, calls: FIVE }, async (tab) => {
        const third = FIVE[NEWEST.length - 1];
        await openByKeyboard(tab, third.recipientName);
        await lookWhen(tab, "Der Anruf ist offen", detailsSay(size, third.summary));
        answerStateWith(having({ calls: [JUST_ARRIVED, ...FIVE] }));
        await comeBackAfterAMinute(tab);
        await seeRow(tab, JUST_ARRIVED.recipientName);
        assert.ok(await tab.evaluate(detailsSay(size, third.summary)), "Der offene Anruf ist zugegangen");
        assert.ok(!(await tab.evaluate(detailsSay(size, JUST_ARRIVED.summary))), "Statt des offenen Anrufs ist der neue offen");
        if (size === PHONE) {
          await tab.press("Escape");
          await tab.until("Das Blatt ist zu", NO_SHEET);
        }
        assert.ok(await tab.evaluate(rowHasFocus(third.recipientName)), "Der Fokus steht nicht mehr auf der Zeile des Anrufs");
      });
    });
  }

  for (const size of [PHONE, DESKTOP]) {
    test(`${size.width} px: Wer nach Mitternacht zurückkehrt, liest „Gestern“ statt „Heute“, und der offene Anruf bleibt offen`, async () => {
      await withCalls({ size, calls: FIVE }, async (tab) => {
        await openCall(tab, size, { name: OUTBOUND.recipientName, says: OUTBOUND.summary });
        assertSays(await shownDetails(tab, size), "Heute, 10. Januar");
        await tab.evaluate(LEAVE_TAB);
        await tab.evaluate(`__spaeter(${TEN_HOURS_MS})`);
        await tab.evaluate(RETURN_TO_TAB);
        const today = rowText(OUTBOUND.recipientName);
        await lookWhen(tab, "Beim Anruf vom Vortag steht „Gestern“ statt „Heute“", `${today}.includes("Gestern") && !${today}.includes("Heute")`);
        const dayBefore = await tab.evaluate(rowText(INBOUND.callerName));
        assert.match(dayBefore, /9\. Jan/);
        assert.doesNotMatch(dayBefore, /Heute|Gestern/);
        assertSays(await shownDetails(tab, size), OUTBOUND.summary, "Gestern, 10. Januar");
      });
    });
  }

  test("Aufgeklappte ältere Anrufe bleiben stehen, wenn ein neuer Anruf dazukommt", async () => {
    await withCalls({ calls: FIVE }, async (tab) => {
      await seeRow(tab, MORE);
      await tab.evaluate(clickRow(MORE));
      await openCall(tab, DESKTOP, { name: OLDER.at(-1), says: FIVE.at(-1).summary });
      answerStateWith(having({ calls: [JUST_ARRIVED, ...FIVE] }));
      await comeBackAfterAMinute(tab);
      await seeRow(tab, JUST_ARRIVED.recipientName);
      await assertRowsShown(tab, [...NEWEST, ...OLDER], true);
      assert.ok(await tab.evaluate(textIsShown(FIVE.at(-1).summary)), "Der offene Anruf ist zugegangen");
    });
  });

  for (const size of [PHONE, DESKTOP]) {
    test(`${size.width} px: Läuft die Anmeldung ab, ist der offene Anruf zu und kein Anruf mehr auf der Seite`, async () => {
      await withCalls({ size, calls: FIVE }, async (tab) => {
        await openCall(tab, size, { name: OUTBOUND.recipientName, says: OUTBOUND.summary });
        answerStateWith(signedOut);
        await comeBackAfterAMinute(tab);
        const seen = await lookWhen(tab, "Der Weg zur Anmeldung steht da", linkIsShown(LOGIN_TARGET));
        await tab.until("Es liegt kein Blatt über der Anmeldung", NO_SHEET);
        const left = await tab.evaluate(WHOLE_DOCUMENT);
        const leaked = FIVE.flatMap(({ recipientName, callerName, summary }) => [recipientName ?? callerName, summary]).filter((text) => left.includes(text));
        assert.deepEqual(leaked, [], "Diese Angaben des Kunden stehen noch im Dokument");
        assertSilentAbout(seen.texts, NO_CALLS_START, MORE);
      });
    });
  }
}

const customerTexts = (calls) => calls.flatMap(({ recipientName, callerName, goal, summary, result, transcript }) => [
  recipientName, callerName, goal, summary, result?.outcome, result?.nextStep, ...(result?.counterpartyCommitments ?? []), ...transcript.map(({ text }) => text),
]).filter(Boolean);

const LONG_WORD = "Donaudampfschifffahrtsgesellschaftskapitänswitwenrente".repeat(TWICE);
const LONG_TEXT = "Hermes hat alles besprochen und sich jeden Punkt noch einmal bestätigen lassen. ".repeat(MANY_TIMES).trim();
const LONG_CALL = Object.freeze({
  ...LIVE,
  recipientName: LONG_WORD,
  goal: LONG_WORD,
  summary: LONG_TEXT,
  result: { outcome: LONG_WORD, counterpartyCommitments: [LONG_WORD], nextStep: LONG_WORD },
  transcript: [{ role: "agent", text: LONG_WORD, at: null }],
});

function assertTouchable(buttons, size) {
  const tooSmall = buttons.filter(({ height }) => Math.round(height) < SMALLEST_TOUCH_HEIGHT).map(({ text, height }) => `„${text}“ ${height} px`);
  assert.deepEqual(tooSmall, [], `${size.width} px: Diese Knöpfe sind niedriger als ${SMALLEST_TOUCH_HEIGHT} px`);
}

function viewTests() {
  for (const { name, calls, open } of [
    { name: "Liste mit offenem Anruf", calls: FIVE, open: OUTBOUND },
    { name: "Laufendes Gespräch", calls: [LIVE], open: LIVE },
    { name: "Gescheiterter Anruf", calls: [{ ...OUTBOUND, ...NOT_ANSWERED, status: "failed" }], open: OUTBOUND },
    { name: "Abgebrochener Anruf", calls: [{ ...OUTBOUND, ...NOT_ANSWERED, status: "cancelled" }], open: OUTBOUND },
    { name: "Unbekannter Anrufer ohne Auswertung", calls: [{ ...INBOUND, callerName: null, from: null, result: null }], open: { recipientName: "Hermes answered for you" } },
    { name: "Anrufer mit unterdrückter Nummer", calls: [{ ...INBOUND, callerName: null, from: "unbekannt" }], open: { recipientName: INBOUND.result.outcome } },
    { name: "Gescheiterter eingehender Anruf", calls: [{ ...INBOUND, ...NOT_ANSWERED, status: "failed" }], open: { recipientName: INBOUND.callerName } },
    { name: "Noch kein Anruf", calls: [], open: null },
  ]) {
    test(`${name}: DE schaltet jeden Text um, auch Zeitpunkt und Dauer`, async () => {
      await withTab({ lang: "en", reply: having({ calls }), beforeScripts: [FIXED_CLOCK] }, async (tab) => {
        await openPage(tab);
        const english = open ? open.recipientName : "No calls yet";
        await lookWhen(tab, `„${english}“ steht da`, textIsShown(english));
        if (open) await tab.evaluate(clickRow(english));
        const before = await lookWhen(tab, "Die englische Fassung steht", open ? inPage(`shownTexts().includes("When") || shownTexts().includes("Number")`) : textIsShown(english));
        assert.ok(await tab.evaluate(clickLanguage("DE")), "Im Fuß ist kein Knopf „DE“ zu sehen");
        const seen = await lookWhen(tab, "Die deutsche Fassung steht", open ? inPage(`shownTexts().includes("Wann") || shownTexts().includes("Nummer")`) : textIsShown(NO_CALLS));
        assertTranslated(seen, before, customerTexts(calls));
      });
    });
  }

  test("Bei 320, 390 und 1280 px ragt auch bei langen Wörtern nichts heraus, und am Handy sind alle Knöpfe groß genug", async () => {
    for (const size of [SMALL_PHONE, PHONE, DESKTOP]) {
      await withCalls({ size, calls: [LONG_CALL, ...FIVE] }, async (tab) => {
        const list = await seeRow(tab, LONG_WORD);
        assert.ok(list.scrollWidth <= size.width, `Liste: waagrechter Überlauf: ${list.scrollWidth} px bei ${size.width} px Breite`);
        if (size !== DESKTOP) assertTouchable(list.buttons.filter(({ text }) => [LONG_WORD, "Brutus", MORE].some((part) => text.includes(part))), size);
        await tab.evaluate(clickRow(LONG_WORD));
        await lookWhen(tab, "Der Anruf ist offen", detailsSay(size, READ_ALONG));
        await tab.evaluate(clickButton(READ_ALONG));
        const seen = await lookWhen(tab, "Der Anruf ist offen", detailsSay(size, LONG_TEXT));
        assert.ok(seen.scrollWidth <= size.width, `Offener Anruf: waagrechter Überlauf: ${seen.scrollWidth} px bei ${size.width} px Breite`);
        const wide = await tab.evaluate(inPage(`[...(document.querySelector("dialog[open]") ?? document.body).querySelectorAll("p, dd, h2, li")].filter((one) => isShown(one) && boxOf(one).right > innerWidth + 1).map((one) => one.className)`));
        assert.deepEqual(wide, [], `${size.width} px: Dieser Text ragt rechts heraus`);
        if (size !== DESKTOP) await assertSheetUsable(tab, size);
        assert.deepEqual(await tab.violations(), [], "Die Seite verstößt gegen die Content-Security-Policy des Gateways");
        assert.deepEqual(tab.foreign, [], "Die Seite fragt einen fremden Ursprung an");
      });
    }
  });
}

async function assertSheetUsable(tab, size) {
  const sheet = await tab.evaluate(SHEET);
  assertTouchable(sheet.buttons, size);
  assert.ok(sheet.top > 0 && sheet.bottom <= size.height + ROUNDING, `Das Blatt ragt aus dem Bildschirm (${sheet.top} bis ${sheet.bottom} px)`);
  const close = await tab.evaluate(inPage(CLOSE_BUTTON));
  assert.ok(close.top >= 0 && close.bottom <= size.height, "Das Kreuz zum Schließen ist bei einem langen Bericht nicht zu sehen");
}

describe("Neuer Kundenbereich /neu/app: Anrufe mit Zusammenfassung", { skip: SKIP }, () => {
  before(() => startAccountSite("neuer-kundenbereich-anrufe-"));
  after(stopAccountSite);

  listTests();
  rowTests();
  statusTests();
  detailTests();
  conversationTests();
  foreignTextTests();
  sheetTests();
  refreshTests();
  viewTests();
});
