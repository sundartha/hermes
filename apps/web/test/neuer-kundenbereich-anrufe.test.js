import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { CLIPBOARD_ALLOWED } from "./neue-seite-im-browser.js";
import {
  NO_SHEET, SHEET, WAYS_TO_CLOSE_SHEET, WAYS_TO_CLOSE_WINDOW, assertAtBottom, assertCallListScrolls, assertPageScrolls, pullDown, tabUntil, takeHandle, tapClose, tapInto,
} from "./neuer-kundenbereich-blatt.js";
import {
  CONNECT_TITLE, CONNECT_TITLE_EN, DESKTOP, IN_PAGE, LEAVE_TAB, LOGIN_TARGET, NUMBER_SHOWN, PHONE, RETURN_TO_TAB, SKIP, TAB_AND_CLOCK, account,
  answerStateWith, assertTranslated, clickLanguage, comeBackAfterAMinute, linkIsShown, lookWhen, openPage, serverError, signedOut, startAccountSite,
  stopAccountSite, textIsShown, withTab,
} from "./neuer-kundenbereich-im-browser.js";
import { inPage as measuredInPage } from "./startseite-im-browser.js";

const MORE = "Ältere Anrufe";
const HALF_SCREEN = Object.freeze({ width: 900, height: 1043 });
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
const DECLINED = "Abgelehnt";
const NEXT_IDEA = "Was soll Hermes als Nächstes tun?";
const ITALIAN_IDEA = "Lass Hermes beim Italiener für Samstag reservieren.";
const COPIED_HINT = "Der Satz liegt in deiner Zwischenablage. Füg ihn jetzt bei deinem Assistenten ein.";
const NEXT_STEPS = "Nächste Schritte";
const NUMBER_HEADING = "Nummer";
const REQUEST_HEADING = "Anliegen";
const TRY_AGAIN = "Noch einmal versuchen";

const TIME_ZONE = "Europe/Berlin";
const WEST_OF_UTC = "America/Los_Angeles";
const NOW = "2027-01-10T15:00:00+01:00";
const TEN_HOURS_MS = 36_000_000;
const NOTHING_LIKE_A_DURATION = /\d\s*(min|sek)|kein Gespräch|NaN/i;
const SHORT_PULL = 24;
const SECOND_PULL = 120;
const SLOW_MOTION = 0.2;
const TWICE = 2;
const ONE_TOO_MANY = 3;
const MANY_TIMES = 20;
const BESIDE_WINDOW = 15;
const INTO_TEXT = 60;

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
  talkedMinutes: 4,
  usedMinutes: 4,
  transcript: [],
  result: {
    reached: "person",
    counterpartyAnswer: { kind: "agreed", text: "Hält den Tisch bis halb neun" },
    nextSteps: [
      { who: "customer", what: "Am Donnerstag kurz bestätigen", until: "2027-01-14" },
      { who: "counterparty", what: "Die Speisekarte schicken", until: null },
    ],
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
  talkedMinutes: 2,
  usedMinutes: 2,
  result: { reached: "person", counterpartyAnswer: null, nextSteps: [] },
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
  talkedMinutes: 0,
  usedMinutes: 0,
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
  talkedMinutes: 3,
  usedMinutes: 3,
});
const SIX = Object.freeze([
  OUTBOUND, INBOUND, earlier("Cicero", "2027-01-08"), earlier("Seneca", "2027-01-07"), earlier("Livia", "2027-01-06"), earlier("Nerva", "2027-01-05"),
]);
const NEWEST = Object.freeze(["Trattoria Lucullus", "Brutus", "Cicero", "Seneca"]);
const OLDER = Object.freeze(["Livia", "Nerva"]);
const NEWEST_ON_PHONE = Object.freeze(["Trattoria Lucullus", "Brutus", "Cicero"]);
const OLDER_ON_PHONE = Object.freeze(["Seneca", "Livia", "Nerva"]);
const JUST_ARRIVED = Object.freeze({ ...earlier("Augustus", "2027-01-09"), startedAt: "2027-01-10T14:58:00+01:00", answeredAt: null, endedAt: "2027-01-10T14:59:00+01:00", talkedMinutes: 0, usedMinutes: 0 });

const having = (options) => ({ language } = {}) => account({ language, ...options });
const withoutSpaces = (text) => text.replace(/[\s()/-]/g, "");

const inPage = (expression) => `(() => { ${IN_PAGE}; return ${expression}; })()`;
const row = (name) => `callRow(${JSON.stringify(name)})`;
const rowText = (name) => inPage(`oneLine(${row(name)}.textContent)`);
const headIn = (name) => inPage(`${row(name)}.querySelector("img").src`);
const rowIsShown = (name) => inPage(`Boolean(${row(name)})`);
const rowHasFocus = (name) => inPage(`${row(name)} === document.activeElement`);
const clickRow = (name) => inPage(`${row(name)}.click()`);
const clickButton = (label) => inPage(`shownButton(${JSON.stringify(label)}).click()`);
const sheetSays = (text) => inPage(`Boolean(openSheet()?.texts.join(" ").includes(${JSON.stringify(text)}))`);
const WHOLE_DOCUMENT = `document.body.textContent`;
const detailsHaveHeading = (heading) => inPage(`Boolean(openSheet()?.texts.includes(${JSON.stringify(heading)}))`);

async function withCalls({ size = DESKTOP, lang = "de", timeZone = TIME_ZONE, scripts = [], calls, ...options }, check) {
  await withTab({ size, lang, reply: having({ ...options, calls }), beforeScripts: [FIXED_CLOCK, TAB_AND_CLOCK, ...scripts] }, async (tab) => {
    await tab.cdp("Emulation.setTimezoneOverride", { timezoneId: timeZone });
    await openPage(tab);
    await check(tab);
  });
}

const copyIdea = (sentence) =>
  `[...document.querySelectorAll("li")].find((idea) => idea.checkVisibility() && idea.innerText.includes(${JSON.stringify(sentence)})).querySelector("button").click()`;

async function seeRow(tab, name) {
  return lookWhen(tab, `Der Anruf „${name}“ steht in der Liste`, rowIsShown(name));
}

async function openCall(tab, { name, says }) {
  await seeRow(tab, name);
  await tab.evaluate(clickRow(name));
  return lookWhen(tab, `Der Anruf „${name}“ ist in einem Fenster offen und zeigt „${says}“`, sheetSays(says));
}

const MEASURED_DETAILS = measuredInPage("visibleTexts()", { scope: "dialog[open]" });

async function assertReadableInFull(tab, wanted) {
  const found = (await tab.evaluate(MEASURED_DETAILS)).filter(({ text }) => text === wanted);
  assert.deepEqual(
    found.map(({ clipped, outside }) => ({ clipped, outside })),
    [{ clipped: false, outside: false }],
    `„${wanted}“ steht nicht genau einmal ganz lesbar im Fenster: Ein Teil ist abgeschnitten (clipped) oder ragt aus dem Bild (outside)`,
  );
}

async function shownDetails(tab) {
  const sheet = await tab.evaluate(SHEET);
  assert.ok(sheet, "Kein Anruf ist in einem Fenster geöffnet");
  return sheet.texts;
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
  test("1280 px: Alle sechs Anrufe stehen in der Liste, ohne „Ältere Anrufe“", async () => {
    await withCalls({ size: DESKTOP, calls: SIX }, async (tab) => {
      const all = await seeRow(tab, OLDER.at(-1));
      await assertRowsShown(tab, [...NEWEST, ...OLDER], true);
      assertSilentAbout(all.texts, MORE);
    });
  });

  test("Wird das Fenster vom Vollbild auf die halbe Breite gezogen, stehen wieder nur die vier neuesten Anrufe da, mit „Ältere Anrufe“", async () => {
    await withCalls({ size: DESKTOP, calls: SIX }, async (tab) => {
      await seeRow(tab, OLDER.at(-1));
      await tab.resize(HALF_SCREEN);
      await seeRow(tab, MORE);
      await assertRowsShown(tab, NEWEST, true);
      await assertRowsShown(tab, OLDER, false);
    });
  });

  test("390 px: Von sechs Anrufen stehen die drei neuesten da. „Ältere Anrufe“ zeigt alle und verschwindet", async () => {
    await withCalls({ size: PHONE, calls: SIX }, async (tab) => {
      await seeRow(tab, MORE);
      await assertRowsShown(tab, NEWEST_ON_PHONE, true);
      await assertRowsShown(tab, OLDER_ON_PHONE, false);
      await tab.evaluate(clickRow(MORE));
      const all = await seeRow(tab, OLDER.at(-1));
      await assertRowsShown(tab, [...NEWEST, ...OLDER], true);
      assertSilentAbout(all.texts, MORE);
      const tops = await tab.evaluate(inPage(`${JSON.stringify([...NEWEST, ...OLDER])}.map((name) => callRow(name).getBoundingClientRect().top)`));
      assert.deepEqual(tops, tops.toSorted((one, other) => one - other), "Die Anrufe stehen nicht vom neuesten zum ältesten");
    });
  });

  test("390 px: Bei drei Anrufen stehen alle da, ohne „Ältere Anrufe“", async () => {
    await withCalls({ size: PHONE, calls: SIX.slice(0, NEWEST_ON_PHONE.length) }, async (tab) => {
      await seeRow(tab, NEWEST_ON_PHONE[0]);
      await assertRowsShown(tab, NEWEST_ON_PHONE, true);
      await assertRowsShown(tab, [MORE], false);
    });
  });

  test("Bei vier Anrufen stehen alle da, ohne „Ältere Anrufe“", async () => {
    await withCalls({ calls: SIX.slice(0, NEWEST.length) }, async (tab) => {
      await seeRow(tab, NEWEST[0]);
      await assertRowsShown(tab, NEWEST, true);
      await assertRowsShown(tab, [MORE], false);
    });
  });

  test("Ohne Anrufe sagt die Seite, wie es losgeht", async () => {
    await withCalls({ calls: [] }, async (tab) => {
      const seen = await lookWhen(tab, `„${CONNECT_TITLE}“ steht da`, textIsShown(CONNECT_TITLE));
      assertSilentAbout(seen.texts, MORE);
    });
  });

  test("Lädt der Bereich beim Öffnen nicht, behauptet die Seite nicht, es gebe keine Anrufe. Nach dem zweiten Versuch stehen sie da", async () => {
    await withTab({ reply: serverError }, async (tab) => {
      await openPage(tab);
      const seen = await lookWhen(tab, `„${TRY_AGAIN}“ steht da`, textIsShown(TRY_AGAIN));
      assertSilentAbout(seen.texts, CONNECT_TITLE);
      answerStateWith(having({ calls: SIX }));
      await tab.evaluate(clickButton(TRY_AGAIN));
      await seeRow(tab, OUTBOUND.recipientName);
    });
  });
}

function assertNoNumber(texts, rawWord) {
  assertSilentAbout(texts, rawWord);
  assert.ok(!texts.includes(NUMBER_HEADING), `Die Überschrift „${NUMBER_HEADING}“ steht da, obwohl es keine Nummer gibt (gesehen: ${texts.join(" | ")})`);
}

function nextIdeaTests() {
  for (const [count, shown] of [[1, true], [TWICE, true], [ONE_TOO_MANY, false]]) {
    test(`Bei ${count} Anrufen ${shown ? "stehen am Rechner darunter Ideen für den nächsten Auftrag" : "ist unter der Liste kein Platz mehr für eine Idee"}`, async () => {
      await withCalls({ calls: SIX.slice(0, count) }, async (tab) => {
        const { texts } = await seeRow(tab, OUTBOUND.recipientName);
        assert.equal(texts.includes(NEXT_IDEA), shown, `Gesehen: ${texts.join(" | ")}`);
      });
    });
  }

  test("„Satz kopieren“ legt genau die Idee darüber in die Zwischenablage und sagt, was damit zu tun ist", async () => {
    await withCalls({ calls: [OUTBOUND], scripts: [CLIPBOARD_ALLOWED] }, async (tab) => {
      await seeRow(tab, OUTBOUND.recipientName);
      await tab.evaluate(copyIdea(ITALIAN_IDEA));
      await tab.until("Die Seite sagt, dass der Satz in der Zwischenablage liegt", textIsShown(COPIED_HINT));
      assert.deepEqual(await tab.evaluate("window.__kopiert"), [ITALIAN_IDEA]);
    });
  });
}

function headTests() {
  test("Dieselbe Nummer trägt in der Liste immer denselben Kopf, auch wenn einmal Hermes anruft und einmal die Gegenseite", async () => {
    const calledBack = { ...INBOUND, id: "call_rueckruf", callerName: "Küche Lucullus", from: OUTBOUND.to };
    const somebodyElse = { ...INBOUND, from: "+493023125316" };
    await withCalls({ calls: [OUTBOUND, somebodyElse, calledBack] }, async (tab) => {
      await seeRow(tab, calledBack.callerName);
      const [first, other, again] = await Promise.all([OUTBOUND.recipientName, somebodyElse.callerName, calledBack.callerName].map((name) => tab.evaluate(headIn(name))));
      assert.equal(again, first, "Der Rückruf derselben Nummer zeigt einen anderen Kopf");
      assert.notEqual(other, first, "Eine andere Nummer zeigt denselben Kopf");
    });
  });

  test("Auf einem kleinen Notebook steht auch die Nummer eines nicht zustande gekommenen Anrufs ganz und in einer Zeile da", async () => {
    await withCalls({ size: DESKTOP, calls: [{ ...INBOUND, callerName: null, status: "failed", answeredAt: null }] }, async (tab) => {
      await seeRow(tab, INBOUND.from);
      const shown = await tab.evaluate(inPage(`((name) => {
        const text = document.createRange();
        text.selectNodeContents(name);
        return { lines: text.getClientRects().length, isCut: name.scrollWidth > name.clientWidth };
      })(${row(INBOUND.from)}.querySelector("b"))`));
      assert.deepEqual(shown, { lines: 1, isCut: false }, "Die Nummer ist abgeschnitten oder umgebrochen");
    });
  });
}

function rowTests() {
  for (const size of [PHONE, DESKTOP]) {
    test(`${size.width} px: Eine Zeile zeigt Name, Anliegen, Zeitpunkt und Dauer`, async () => {
      await withCalls({ size, calls: SIX }, async (tab) => {
        await seeRow(tab, OUTBOUND.recipientName);
        const today = await tab.evaluate(rowText(OUTBOUND.recipientName));
        for (const part of [OUTBOUND.goal, "Heute", "14:32"]) assert.ok(today.includes(part), `„${part}“ fehlt in der Zeile: ${today}`);
        assert.match(today, /(?<!\d)4 Min/);
        const yesterday = await tab.evaluate(rowText(INBOUND.callerName));
        for (const part of [INBOUND.summary, "Gestern"]) assert.ok(yesterday.includes(part), `„${part}“ fehlt in der Zeile: ${yesterday}`);
        assert.match(yesterday, /0?9:15/);
        assert.match(yesterday, /(?<!\d)2 Min/);
        const twoDaysAgo = await tab.evaluate(rowText("Cicero"));
        assert.match(twoDaysAgo, /8\. Jan/);
        assert.doesNotMatch(twoDaysAgo, /Heute|Gestern/);
      });
    });
  }

  test("Die Zeile sagt auch Vorleseprogrammen, ob Hermes angerufen oder abgenommen hat", async () => {
    await withCalls({ calls: SIX }, async (tab) => {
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
        const said = call.goal ?? call.summary;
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
          await seeRow(tab, INBOUND.summary);
          const text = await tab.evaluate(rowText(INBOUND.summary));
          assert.ok(text.includes(UNKNOWN_NUMBER), `„${UNKNOWN_NUMBER}“ fehlt in der Zeile: ${text}`);
          await openCall(tab, { name: UNKNOWN_NUMBER, says: INBOUND.summary });
          assertNoNumber(await shownDetails(tab), from);
        });
      });
    }
  }

  test("Hat der Anrufer einen Namen, aber keine Nummer, steht nur der Name da", async () => {
    await withCalls({ calls: [{ ...INBOUND, from: "anonymous" }] }, async (tab) => {
      await openCall(tab, { name: INBOUND.callerName, says: INBOUND.summary });
      assertNoNumber(await shownDetails(tab), "anonymous");
    });
  });

  test("Auf Englisch heißt ein Anrufer ohne Nummer „Unknown number“", async () => {
    await withTab({ lang: "en", reply: having({ calls: [{ ...INBOUND, ...nameless, from: "unbekannt" }] }) }, async (tab) => {
      await openPage(tab);
      const seen = await seeRow(tab, INBOUND.summary);
      assertSays(seen.texts, "Unknown number");
      assertSilentAbout(seen.texts, "unbekannt");
    });
  });

  test("Eine Nummer mit Leerzeichen und Bindestrich gilt weiter als Nummer", async () => {
    const from = "+49 171 392-0012";
    await withCalls({ calls: [{ ...INBOUND, ...nameless, from }] }, async (tab) => {
      await openCall(tab, { name: INBOUND.summary, says: INBOUND.summary });
      const details = await shownDetails(tab);
      assertSilentAbout(details, UNKNOWN_NUMBER);
      assert.ok(details.includes(NUMBER_HEADING), "Die Überschrift „Nummer“ fehlt");
      assert.ok(withoutSpaces(details.join(" ")).includes(withoutSpaces(from)), `Die Nummer ${from} fehlt (gesehen: ${details.join(" | ")})`);
    });
  });

  for (const [title, result] of [["ohne Auswertung", null], ["ohne Zusammenfassung in der Auswertung", INBOUND.result]]) {
    test(`Ein eingehender Anruf ${title} sagt „${ANSWERED_FOR_YOU}“`, async () => {
      await withCalls({ calls: [{ ...INBOUND, summary: null, result }] }, async (tab) => {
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

const NOT_ANSWERED = Object.freeze({ answeredAt: null, talkedMinutes: 0, usedMinutes: 0, summary: null, result: null });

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
          await lookWhen(tab, "Der Anruf ist offen und nennt die Nummer", detailsHaveHeading(NUMBER_HEADING));
          const details = await shownDetails(tab);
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
          await lookWhen(tab, "Der Anruf ist offen und nennt die Nummer", detailsHaveHeading(NUMBER_HEADING));
          const details = await shownDetails(tab);
          assertSays(details, label);
          assertSilentAbout(details, "abgenommen");
        });
      });
    }
  }

  test("Hat ein gescheiterter eingehender Anruf eine Zusammenfassung, steht sie neben dem Zustand", async () => {
    await withCalls({ calls: [{ ...INBOUND, status: "failed" }] }, async (tab) => {
      await seeRow(tab, INBOUND.callerName);
      assertSays([await tab.evaluate(rowText(INBOUND.callerName))], INBOUND.summary, NOT_REACHED);
    });
  });

  test("Fehlt der Zeitpunkt des Abnehmens, erfindet die Seite keine Dauer", async () => {
    await withCalls({ calls: [{ ...OUTBOUND, answeredAt: null, talkedMinutes: 0, usedMinutes: 0 }] }, async (tab) => {
      await seeRow(tab, OUTBOUND.recipientName);
      const text = await tab.evaluate(rowText(OUTBOUND.recipientName));
      assert.ok(text.includes("14:32"), `Der Zeitpunkt fehlt: ${text}`);
      assert.doesNotMatch(text, /\d\s*Min|NaN/);
    });
  });

  test("Ein Gespräch von 20 Sekunden steht geöffnet als „1 Minute“ da", async () => {
    await withCalls({ calls: [{ ...OUTBOUND, endedAt: "2027-01-10T14:32:30+01:00", talkedMinutes: 1, usedMinutes: 1 }] }, async (tab) => {
      await openCall(tab, { name: OUTBOUND.recipientName, says: OUTBOUND.summary });
      assert.match((await shownDetails(tab)).join(" "), /(?<!\d)1 Minute(?!n)/);
    });
  });
}

const TALKED_3_20 = Object.freeze({ ...OUTBOUND, endedAt: "2027-01-10T14:35:30+01:00", talkedMinutes: 4, usedMinutes: 4 });
const USED_12 = Object.freeze({ ...TALKED_3_20, usedMinutes: 12 });
const TALKED_4_USED_12 = "4 Minuten gesprochen, 12 Minuten verbraucht";
const NARROWEST_DESKTOP = Object.freeze({ width: 1100, height: 800 });

async function rowAndDetails(tab, call) {
  await seeRow(tab, call.recipientName);
  const rowSays = await tab.evaluate(rowText(call.recipientName));
  await openCall(tab, { name: call.recipientName, says: call.summary });
  return { rowSays, detailsSay: (await shownDetails(tab)).join(" ") };
}

function assertOnceInBoth({ rowSays, detailsSay }, sentence) {
  for (const [place, text] of [["In der Zeile", rowSays], ["Im Fenster", detailsSay]]) {
    assert.equal(text.split(sentence).length - 1, 1, `${place} steht „${sentence}“ nicht genau einmal (gesehen: ${text})`);
  }
}

const cutOffInRow = (name, text) => inPage(`(() => {
  const holder = [...${row(name)}.querySelectorAll("*")].findLast((one) => isShown(one) && oneLine(one.textContent).includes(${JSON.stringify(text)}));
  return holder ? holder.scrollWidth > holder.clientWidth : "nicht zu sehen";
})()`);

function usedMinutesTests() {
  for (const [title, options, sentence] of [
    ["390 px: Hat ein Anruf mehr Minuten verbraucht als gesprochen, stehen in Zeile und Fenster beide Zahlen", { size: PHONE }, TALKED_4_USED_12],
    ["1280 px: Hat ein Anruf mehr Minuten verbraucht als gesprochen, stehen in Zeile und Fenster beide Zahlen", { size: DESKTOP }, TALKED_4_USED_12],
    ["Auch auf Englisch stehen gesprochene und verbrauchte Minuten in Zeile und Fenster", { lang: "en" }, "4 minutes talked, 12 minutes used"],
  ]) {
    test(title, async () => {
      await withCalls({ ...options, calls: [USED_12] }, async (tab) => {
        assertOnceInBoth(await rowAndDetails(tab, USED_12), sentence);
      });
    });
  }

  test("Ein Gespräch von 3:20 Minuten ohne Mehrverbrauch zeigt aufgerundet „4 Min.“ in der Zeile und „4 Minuten“ im Fenster, ohne Zusatz", async () => {
    await withCalls({ calls: [TALKED_3_20] }, async (tab) => {
      const { rowSays, detailsSay } = await rowAndDetails(tab, TALKED_3_20);
      assert.match(rowSays, /(?<!\d)4 Min\./);
      assert.match(detailsSay, /(?<!\d)4 Minuten/);
      assert.doesNotMatch(`${rowSays} ${detailsSay}`, /gesprochen|verbraucht/);
    });
  });

  test("Ein nach dem Abheben abgebrochener Anruf mit Mehrverbrauch zeigt „Abgebrochen“ und beide Zahlen", async () => {
    const call = { ...USED_12, status: "cancelled" };
    await withCalls({ calls: [call] }, async (tab) => {
      const shown = await rowAndDetails(tab, call);
      assertOnceInBoth(shown, `${CANCELLED} · ${TALKED_4_USED_12}`);
      assertOnceInBoth(shown, CANCELLED);
    });
  });

  test("Ein nach dem Abheben abgebrochener Anruf ohne Mehrverbrauch zeigt nur „Abgebrochen“ und keine Minuten", async () => {
    const call = { ...TALKED_3_20, status: "cancelled" };
    await withCalls({ calls: [call] }, async (tab) => {
      const shown = await rowAndDetails(tab, call);
      assertOnceInBoth(shown, CANCELLED);
      assert.doesNotMatch(`${shown.rowSays} ${shown.detailsSay}`, NOTHING_LIKE_A_DURATION);
    });
  });

  test("Schickt der Server keine Minuten mit, bleibt die Dauer leer, statt dass die Seite selbst eine ausrechnet", async () => {
    const call = { ...TALKED_3_20, talkedMinutes: undefined, usedMinutes: undefined };
    await withCalls({ calls: [call] }, async (tab) => {
      const { rowSays, detailsSay } = await rowAndDetails(tab, call);
      assert.doesNotMatch(`${rowSays} ${detailsSay}`, /\d\s*Min|NaN|undefined/);
    });
  });

  const longest = { ...USED_12, status: "failed" };
  const longestText = `${NOT_REACHED} · ${TALKED_4_USED_12}`;
  for (const size of [NARROWEST_DESKTOP, DESKTOP]) {
    test(`${size.width} px: Neben dem längsten Text zu den Minuten bleiben Name und Anliegen ganz lesbar`, async () => {
      await withCalls({ size, calls: [longest] }, async (tab) => {
        await seeRow(tab, longest.goal);
        for (const text of [longestText, longest.recipientName, longest.goal]) {
          assert.equal(await tab.evaluate(cutOffInRow(longest.goal, text)), false, `„${text}“ ist in der Zeile nicht ganz zu lesen`);
        }
      });
    });
  }

  test("390 px: Mit dem längsten Text zu den Minuten wird die Seite nicht breiter als der Bildschirm", async () => {
    await withCalls({ size: PHONE, calls: [longest] }, async (tab) => {
      const seen = await seeRow(tab, longest.recipientName);
      assertSays([await tab.evaluate(rowText(longest.recipientName))], longestText);
      assert.equal(seen.scrollWidth, PHONE.width);
    });
  });
}

const stepTexts = (result) => (result?.nextSteps ?? []).map(({ what }) => what);

const EVERYTHING = [
  OUTBOUND.summary, PROMISED, OUTBOUND.result.counterpartyAnswer.text, NEXT_STEPS, ...stepTexts(OUTBOUND.result),
  NUMBER_HEADING, "14:32", "4 Minuten",
];

function assertDetailsComplete(details) {
  assertSays(details, ...EVERYTHING);
  assert.ok(withoutSpaces(details.join("")).includes(OUTBOUND.to), `Die Nummer ${OUTBOUND.to} fehlt (gesehen: ${details.join(" | ")})`);
}

function detailTests() {
  for (const size of [PHONE, DESKTOP]) {
    test(`${size.width} px: Ein Klick öffnet den Anruf in einem Fenster mit allem, was Hermes berichtet`, async () => {
      await withCalls({ size, calls: SIX }, async (tab) => {
        const closed = await seeRow(tab, OUTBOUND.recipientName);
        assertSilentAbout(closed.texts, OUTBOUND.summary, PROMISED);
        const spoken = (await tab.readAloud("document.body")).map(({ name }) => name).join(" ");
        assert.ok(!spoken.includes(OUTBOUND.summary), "Vorleseprogramme lesen den geschlossenen Anruf vor");
        await openCall(tab, { name: OUTBOUND.recipientName, says: OUTBOUND.summary });
        const details = await shownDetails(tab);
        assertDetailsComplete(details);
        assertSays(details, OUTBOUND.recipientName, HAS_CALLED);
      });
    });
  }

  for (const size of [PHONE, DESKTOP]) {
    test(`${size.width} px: Was der Server nicht kennt, fehlt im geöffneten Anruf samt Überschrift`, async () => {
      const bare = { ...INBOUND, callerName: null, from: null, answeredAt: null, talkedMinutes: 0, usedMinutes: 0, result: null };
      await withCalls({ size, calls: [bare] }, async (tab) => {
        await openCall(tab, { name: UNKNOWN_NUMBER, says: INBOUND.summary });
        const details = await shownDetails(tab);
        assertSilentAbout(details, PROMISED, DECLINED, NEXT_STEPS, READ_ALONG, "null", "undefined", "NaN");
        for (const heading of [NUMBER_HEADING, "Dauer", "Ergebnis"]) assert.ok(!details.includes(heading), `Die Überschrift „${heading}“ steht ohne Inhalt da`);
      });
    });
  }

  const goal = "Reserviere am Freitag um acht einen Tisch für vier Personen, am liebsten am Fenster. Falls nichts frei ist, frag nach Samstag zur selben Zeit.";
  for (const size of [PHONE, DESKTOP]) {
    for (const [title, call] of [
      ["eines Anrufs mit Bericht", { ...OUTBOUND, goal }],
      ["eines gescheiterten Anrufs ohne Bericht", { ...OUTBOUND, ...NOT_ANSWERED, status: "failed", goal }],
    ]) {
      test(`${size.width} px: Das Fenster ${title} zeigt ganz, was Hermes erledigen sollte`, async () => {
        await withCalls({ size, calls: [call] }, async (tab) => {
          await seeRow(tab, call.recipientName);
          await tab.evaluate(clickRow(call.recipientName));
          await lookWhen(tab, "Der Anruf ist offen und nennt die Nummer", detailsHaveHeading(NUMBER_HEADING));
          const details = await shownDetails(tab);
          assertSays(details, goal);
          assert.ok(details.includes(REQUEST_HEADING), `Die Überschrift „${REQUEST_HEADING}“ fehlt (gesehen: ${details.join(" | ")})`);
          await assertReadableInFull(tab, goal);
        });
      });
    }
  }

  test("Ohne Anliegen steht im Fenster eines ausgehenden Anrufs keine leere Überschrift", async () => {
    await withCalls({ calls: [{ ...OUTBOUND, goal: null }] }, async (tab) => {
      await openCall(tab, { name: OUTBOUND.recipientName, says: OUTBOUND.summary });
      const details = await shownDetails(tab);
      assertSilentAbout(details, "null", "undefined");
      assert.ok(!details.includes(REQUEST_HEADING), `Die Überschrift „${REQUEST_HEADING}“ steht ohne Inhalt da`);
    });
  });

  test("Hat ein ausgewerteter Anruf keine nächsten Schritte, fehlt die Überschrift", async () => {
    await withCalls({ calls: [INBOUND] }, async (tab) => {
      await openCall(tab, { name: INBOUND.callerName, says: INBOUND.summary });
      assertSilentAbout(await shownDetails(tab), NEXT_STEPS, "Nächster Schritt");
    });
  });

  test("Fehlt nur die Zusammenfassung, steht die Zusage trotzdem da", async () => {
    await withCalls({ calls: [{ ...OUTBOUND, summary: null }] }, async (tab) => {
      await openCall(tab, { name: OUTBOUND.recipientName, says: OUTBOUND.result.counterpartyAnswer.text });
      assertSilentAbout(await shownDetails(tab), "Zusammenfassung", "null");
    });
  });
}

function answerTests() {
  for (const size of [PHONE, DESKTOP]) {
    for (const [title, answer, heading, otherHeading] of [
      ["Was die Gegenseite zugesagt hat", { kind: "agreed", text: "Der Tisch am Fenster ist bis halb neun frei gehalten." }, PROMISED, DECLINED],
      ["Was die Gegenseite abgelehnt hat", { kind: "declined", text: "Am Freitag nehmen sie keine Gäste mehr an." }, DECLINED, PROMISED],
    ]) {
      test(`${size.width} px: ${title}, steht im geöffneten Anruf unter „${heading}“`, async () => {
        await withCalls({ size, calls: [{ ...OUTBOUND, result: { ...OUTBOUND.result, counterpartyAnswer: answer } }] }, async (tab) => {
          await openCall(tab, { name: OUTBOUND.recipientName, says: OUTBOUND.summary });
          const details = await shownDetails(tab);
          assertSays(details, heading, answer.text);
          assert.equal(details[details.indexOf(heading) + 1], answer.text, `Unter „${heading}“ steht nicht die Antwort der Gegenseite (gesehen: ${details.join(" | ")})`);
          assertSilentAbout(details, otherHeading);
        });
      });
    }
  }

  test("Hat die Gegenseite weder zugesagt noch abgelehnt, fehlen beide Überschriften, und der Rest des Berichts steht da", async () => {
    await withCalls({ calls: [{ ...OUTBOUND, result: { ...OUTBOUND.result, counterpartyAnswer: null } }] }, async (tab) => {
      await openCall(tab, { name: OUTBOUND.recipientName, says: OUTBOUND.summary });
      const details = await shownDetails(tab);
      assertSilentAbout(details, PROMISED, DECLINED, "null", "undefined");
      assertSays(details, ...stepTexts(OUTBOUND.result), NUMBER_HEADING);
    });
  });

  test("Schickt der Server noch einen eigenen Ergebnissatz mit, zeigen ihn weder Liste noch Fenster. Die Zusammenfassung steht im Fenster genau einmal", async () => {
    const outcome = "Ein eigener Ergebnissatz neben der Zusammenfassung.";
    const calls = [OUTBOUND, INBOUND].map((call) => ({ ...call, result: { ...call.result, outcome } }));
    await withCalls({ calls }, async (tab) => {
      for (const { recipientName, callerName, summary } of calls) {
        const name = recipientName ?? callerName;
        await openCall(tab, { name, says: summary });
        const details = await shownDetails(tab);
        assert.equal(details.filter((text) => text === summary).length, 1, `Die Zusammenfassung steht nicht genau einmal da (gesehen: ${details.join(" | ")})`);
        assertSilentAbout(details, outcome);
        assertSilentAbout([await tab.evaluate(rowText(name))], outcome);
        await tab.press("Escape");
        await tab.until("Das Fenster ist zu", NO_SHEET);
      }
    });
  });
}

const STEPS = Object.freeze({
  customer: { who: "customer", what: "Den Tisch kurz bestätigen", until: "2027-01-14" },
  counterparty: { who: "counterparty", what: "Die Speisekarte schicken", until: null },
  assistant: { who: "assistant", what: "Noch einmal anrufen", until: "2027-01-11T10:30" },
  nobody: { who: null, what: "Einen Parkplatz suchen", until: null },
  onlyDate: { who: null, what: "Die Anzahlung leisten", until: "2027-01-12" },
  nextYear: { who: "customer", what: "Den Vertrag verlängern", until: "2028-01-14" },
  nextYearWithTime: { who: "assistant", what: "Zur Verlängerung anrufen", until: "2028-01-14T10:30" },
  lastYear: { who: null, what: "Die Kaution überweisen", until: "2026-12-20" },
});

async function assertSteps(tab, { call, headings: [from, to], expected }) {
  await openCall(tab, { name: call.recipientName ?? call.callerName, says: call.summary });
  const details = await shownDetails(tab);
  assertSays(details, from, to);
  const shown = details.slice(details.indexOf(from) + 1, details.indexOf(to)).join(" ");
  assert.equal(shown, expected.join(" "), "Bei den nächsten Schritten steht falsch da, wer dran ist und bis wann");
}

function stepTests() {
  const { customer, counterparty, assistant, nobody, onlyDate, nextYear, nextYearWithTime, lastYear } = STEPS;
  const german = [NEXT_STEPS, NUMBER_HEADING];
  const all = [customer, counterparty, assistant, nobody, onlyDate];
  const outbound = { call: OUTBOUND, nextSteps: all, headings: german, expected: [
    `${customer.what} Du · 14. Januar`,
    `${counterparty.what} ${OUTBOUND.recipientName}`,
    `${assistant.what} Dein Assistent · 11. Januar, 10:30 Uhr`,
    nobody.what,
    `${onlyDate.what} 12. Januar`,
  ] };
  const inbound = { call: INBOUND, nextSteps: [counterparty], headings: german, expected: [`${counterparty.what} ${INBOUND.callerName}`] };
  const english = { call: OUTBOUND, nextSteps: [customer, assistant], headings: ["Next steps", "Number"], expected: [`${customer.what} You · January 14`, `${assistant.what} Your assistant · January 11, 10:30 AM`] };
  const otherYears = { call: OUTBOUND, nextSteps: [nextYear, nextYearWithTime, lastYear, customer], headings: german, expected: [
    `${nextYear.what} Du · 14. Januar 2028`,
    `${nextYearWithTime.what} Dein Assistent · 14. Januar 2028, 10:30 Uhr`,
    `${lastYear.what} 20. Dezember 2026`,
    `${customer.what} Du · 14. Januar`,
  ] };
  const otherYearsInEnglish = { call: OUTBOUND, nextSteps: [nextYear, nextYearWithTime], headings: english.headings, expected: [
    `${nextYear.what} You · January 14, 2028`,
    `${nextYearWithTime.what} Your assistant · January 14, 2028, 10:30 AM`,
  ] };

  for (const [title, options, steps] of [
    ["390 px: Jeder nächste Schritt sagt, wer dran ist und bis wann, soweit es bekannt ist", { size: PHONE }, outbound],
    ["1280 px: Jeder nächste Schritt sagt, wer dran ist und bis wann, soweit es bekannt ist", { size: DESKTOP }, outbound],
    ["Westlich von UTC steht bei einem nächsten Schritt derselbe Tag und dieselbe Uhrzeit", { timeZone: WEST_OF_UTC }, outbound],
    ["Muss nach einem eingehenden Anruf der Anrufer etwas tun, steht sein Name beim Schritt", {}, inbound],
    ["Auf Englisch heißt es bei den nächsten Schritten „You“ und „Your assistant“", { lang: "en" }, english],
    ["Liegt die Frist eines nächsten Schritts in einem anderen Jahr, steht das Jahr dabei. Im laufenden Jahr fehlt es", {}, otherYears],
    ["Auch auf Englisch steht bei einer Frist in einem anderen Jahr das Jahr dabei", { lang: "en" }, otherYearsInEnglish],
  ]) {
    test(title, async () => {
      const { call, nextSteps } = steps;
      await withCalls({ ...options, calls: [{ ...call, result: { ...call.result, nextSteps } }] }, (tab) => assertSteps(tab, steps));
    });
  }

  test("Ein Anruf aus dem Vorjahr nennt geöffnet auch das Jahr", async () => {
    const call = earlier("Cato", "2026-12-20");
    await withCalls({ calls: [call] }, async (tab) => {
      await openCall(tab, { name: call.recipientName, says: call.summary });
      assertSays(await shownDetails(tab), "20. Dezember 2026, 10:00 Uhr");
    });
  });
}

function conversationTests() {
  const [first, second] = LIVE.transcript;

  for (const size of [PHONE, DESKTOP]) {
    test(`${size.width} px: Ein laufendes Gespräch lässt sich nachlesen`, async () => {
      await withCalls({ size, calls: [LIVE] }, async (tab) => {
        await openCall(tab, { name: LIVE.recipientName, says: READ_ALONG });
        await tab.evaluate(clickButton(READ_ALONG));
        await lookWhen(tab, "Das Gespräch steht da", sheetSays(first.text));
        assert.ok(await tab.evaluate(sheetSays(second.text)), `„${second.text}“ fehlt`);
      });
    });
  }

  for (const [title, call] of [["Ein laufendes Gespräch ohne Wortlaut", { ...LIVE, transcript: [] }], ["Ein beendetes Gespräch, dessen Wortlaut der Server noch mitschickt,", { ...OUTBOUND, transcript: LIVE.transcript }]]) {
    test(`${title} bietet kein „${READ_ALONG}“ an`, async () => {
      await withCalls({ calls: [call] }, async (tab) => {
        await seeRow(tab, call.recipientName);
        await tab.evaluate(clickRow(call.recipientName));
        await lookWhen(tab, "Der Anruf ist offen und nennt die Nummer", detailsHaveHeading(NUMBER_HEADING));
        assertSilentAbout(await shownDetails(tab), READ_ALONG, ...LIVE.transcript.map(({ text }) => text));
      });
    });
  }

  for (const size of [PHONE, DESKTOP]) {
    test(`${size.width} px: Wer ein laufendes Gespräch mitliest, sieht neue Sätze im offenen Fenster, auch wenn ein neuer Anruf dazukommt`, async () => {
      await withCalls({ size, calls: [LIVE] }, async (tab) => {
        await openCall(tab, { name: LIVE.recipientName, says: READ_ALONG });
        await tab.evaluate(clickButton(READ_ALONG));
        await lookWhen(tab, "Das Gespräch steht da", sheetSays(first.text));
        const third = { role: "caller", text: "Am zweiten Februar ist frei.", at: "2027-01-10T14:55:40+01:00" };
        answerStateWith(having({ calls: [JUST_ARRIVED, { ...LIVE, transcript: [...LIVE.transcript, third] }] }));
        await comeBackAfterAMinute(tab);
        await lookWhen(tab, "Der neue Satz steht da", sheetSays(third.text));
        assert.ok(await tab.evaluate(sheetSays(first.text)), "Der Anfang des Gesprächs ist weg");
      });
    });
  }
}

function foreignTextTests() {
  const attack = (where) => `<img src="x" onerror="window.__ausgefuehrt = '${where}'">${where}`;
  const hostile = {
    ...LIVE,
    recipientName: attack("Name"),
    goal: attack("Ziel"),
    summary: attack("Bericht"),
    transcript: [{ role: "caller", text: attack("Wortlaut"), at: null }],
    result: { reached: "person", counterpartyAnswer: { kind: "agreed", text: attack("Zusage") }, nextSteps: [{ who: "counterparty", what: attack("Schritt"), until: null }] },
  };

  for (const size of [PHONE, DESKTOP]) {
    test(`${size.width} px: HTML von Fremden erscheint als Text und wird nicht ausgeführt`, async () => {
      await withCalls({ size, calls: [hostile] }, async (tab) => {
        await openCall(tab, { name: hostile.recipientName, says: hostile.summary });
        await tab.evaluate(clickButton(READ_ALONG));
        await lookWhen(tab, "Der Wortlaut steht als Text da", sheetSays(hostile.transcript[0].text));
        assertSays(await shownDetails(tab), hostile.goal, hostile.result.counterpartyAnswer.text, ...stepTexts(hostile.result));
        assertSays([await tab.evaluate(rowText(hostile.recipientName))], hostile.goal);
        assert.equal(await tab.evaluate(`document.querySelectorAll('img[src="x"]').length`), 0, "Fremdes HTML ist Teil der Seite geworden");
        assert.equal(await tab.evaluate("window.__ausgefuehrt ?? null"), null, "Fremdes HTML wurde ausgeführt");
      });
    });
  }
}

async function openByKeyboard(tab, name) {
  await seeRow(tab, name);
  await tabUntil(tab, name, rowHasFocus(name));
  await tab.press("Enter");
}

function sheetTests() {
  for (const [size, ways, whatScrolls, assertScrolls] of [
    [PHONE, WAYS_TO_CLOSE_SHEET, "die Seite", assertPageScrolls],
    [DESKTOP, WAYS_TO_CLOSE_WINDOW, "die Liste der Anrufe", (tab) => assertCallListScrolls(tab, INBOUND.callerName)],
  ]) {
    for (const [way, close] of ways) {
      test(`${size.width} px: Das Fenster schließt durch ${way}. Danach steht der Fokus auf der Zeile, und ${whatScrolls} lässt sich scrollen`, async () => {
        await withCalls({ size, calls: SIX }, async (tab) => {
          await openByKeyboard(tab, INBOUND.callerName);
          await lookWhen(tab, "Das Fenster ist offen", sheetSays(INBOUND.summary));
          await close(tab);
          await tab.until("Das Fenster ist zu", NO_SHEET);
          assert.ok(await tab.evaluate(rowHasFocus(INBOUND.callerName)), "Der Fokus steht nicht auf der Zeile des Anrufs");
          await assertScrolls(tab);
        });
      });
    }

    test(`${size.width} px: Ein Klick in das Fenster schließt es nicht`, async () => {
      await withCalls({ size, calls: SIX }, async (tab) => {
        await openCall(tab, { name: OUTBOUND.recipientName, says: OUTBOUND.summary });
        await tapInto(tab, await tab.evaluate(inPage(`boxOfText(${JSON.stringify(OUTBOUND.summary)})`)));
        await tab.settle();
        assert.ok(await tab.evaluate(sheetSays(OUTBOUND.summary)), "Das Fenster ist zu");
      });
    });

    test(`${size.width} px: Auch am Ende eines sehr langen Berichts lässt sich das Fenster mit dem Kreuz schließen`, async () => {
      await withCalls({ size, calls: [LONG_CALL] }, async (tab) => {
        await openCall(tab, { name: LONG_CALL.recipientName, says: READ_ALONG });
        await tab.evaluate(clickButton(READ_ALONG));
        const [{ text: lastSentence }] = LONG_CALL.transcript;
        await lookWhen(tab, "Das Gespräch steht da", sheetSays(lastSentence));
        await tab.evaluate(inPage(`[...document.querySelectorAll("dialog[open] *")].findLast((one) => isShown(one) && oneLine(one.textContent) === ${JSON.stringify(lastSentence)}).scrollIntoView()`));
        await tapClose(tab);
        await tab.until("Das Fenster ist zu", NO_SHEET);
        assert.deepEqual(await tab.violations(), [], "Die Seite verstößt gegen die Content-Security-Policy des Gateways");
        assert.deepEqual(tab.foreign, [], "Die Seite fragt einen fremden Ursprung an");
      });
    });
  }

  test("1280 px: Wer im Fenster Text markiert und die Maus erst daneben loslässt, behält Fenster und Markierung. Ein Klick daneben schließt es danach", async () => {
    await withCalls({ calls: SIX }, async (tab) => {
      await openCall(tab, { name: OUTBOUND.recipientName, says: OUTBOUND.summary });
      await tab.settle();
      const text = await tab.evaluate(inPage(`boxOfText(${JSON.stringify(OUTBOUND.summary)})`));
      const { left } = await tab.evaluate(SHEET);
      const middle = (text.top + text.bottom) / TWICE;
      const beside = { left: left - BESIDE_WINDOW, top: middle };
      await tab.drag({ left: text.left + INTO_TEXT, top: middle }, beside);
      await tab.settle();
      assert.ok(await tab.evaluate(sheetSays(OUTBOUND.summary)), "Das Fenster ist beim Markieren zugegangen");
      assert.notEqual(await tab.evaluate("getSelection().toString().trim()"), "", "Die Markierung ist weg");
      await tab.clickAt(beside.left, beside.top);
      await tab.until("Das Fenster ist zu", NO_SHEET);
    });
  });

  test("Ein kurzes Ziehen schließt das Blatt am Handy nicht", async () => {
    await withCalls({ size: PHONE, calls: SIX }, async (tab) => {
      await openCall(tab, { name: OUTBOUND.recipientName, says: OUTBOUND.summary });
      await pullDown(tab, SHORT_PULL);
      await tab.settle();
      assert.ok(await tab.evaluate(sheetSays(OUTBOUND.summary)), "Das Blatt ist zu");
      await assertAtBottom(tab, "Das Blatt ist nach dem kurzen Ziehen nicht zurückgekehrt");
    });
  });

  test("Fasst der Kunde das Blatt noch einmal an, während es schon zugeht, öffnet der nächste Anruf trotzdem an seinem Platz", async () => {
    await withCalls({ size: PHONE, calls: SIX }, async (tab) => {
      await openCall(tab, { name: OUTBOUND.recipientName, says: OUTBOUND.summary });
      await tab.cdp("Animation.enable");
      await tab.cdp("Animation.setPlaybackRate", { playbackRate: SLOW_MOTION });
      await pullDown(tab);
      const secondGrip = await takeHandle(tab);
      await tab.until("Das Blatt ist zu", NO_SHEET);
      await secondGrip.pull(SECOND_PULL);
      await secondGrip.letGo();
      await tab.cdp("Animation.setPlaybackRate", { playbackRate: 1 });
      await openCall(tab, { name: INBOUND.callerName, says: INBOUND.summary });
      await assertAtBottom(tab, "Das Blatt öffnet verschoben");
    });
  });
}

function keyboardTests() {
  test("1280 px: Mit der Tastatur lässt sich auch der älteste Anruf öffnen und schließen", async () => {
    await withCalls({ size: DESKTOP, calls: SIX }, async (tab) => {
      const oldest = SIX.at(-1);
      await openByKeyboard(tab, oldest.recipientName);
      await lookWhen(tab, "Der Anruf ist offen", sheetSays(oldest.summary));
      await tab.press("Escape");
      await tab.until("Der Anruf ist zu", NO_SHEET);
      assert.ok(await tab.evaluate(rowHasFocus(oldest.recipientName)), "Der Fokus steht nicht auf der Zeile des Anrufs");
    });
  });

  test("900 px: Mit der Tastatur lassen sich ältere Anrufe zeigen und ein Anruf öffnen und schließen", async () => {
    await withCalls({ size: HALF_SCREEN, calls: SIX }, async (tab) => {
      await openByKeyboard(tab, MORE);
      const oldest = SIX.at(-1);
      await seeRow(tab, oldest.recipientName);
      assert.ok(await tab.evaluate(`document.querySelector("main").contains(document.activeElement)`), "Mit „Ältere Anrufe“ ist auch der Fokus verschwunden");
      await openByKeyboard(tab, oldest.recipientName);
      await lookWhen(tab, "Der Anruf ist offen", sheetSays(oldest.summary));
      await tab.press("Escape");
      await tab.until("Der Anruf ist zu", NO_SHEET);
      assert.ok(await tab.evaluate(rowHasFocus(oldest.recipientName)), "Der Fokus steht nicht auf der Zeile des Anrufs");
    });
  });
}

function refreshTests() {
  for (const size of [PHONE, DESKTOP]) {
    test(`${size.width} px: Trifft die Nummer im Hintergrund ein, bleibt der offene Anruf offen`, async () => {
      await withCalls({ size, calls: SIX, numberStatus: "provisioning" }, async (tab) => {
        await openCall(tab, { name: OUTBOUND.recipientName, says: OUTBOUND.summary });
        answerStateWith(having({ calls: SIX }));
        await lookWhen(tab, "Die Nummer ist da", textIsShown(NUMBER_SHOWN));
        assert.ok(await tab.evaluate(sheetSays(OUTBOUND.summary)), "Der Anruf ist zugegangen");
      });
    });
  }

  for (const { size, newest } of [
    { size: PHONE, newest: NEWEST_ON_PHONE },
    { size: DESKTOP, newest: NEWEST },
  ]) {
    test(`${size.width} px: Kommt ein neuer Anruf dazu, bleibt der offene offen, auch wenn er nicht mehr zu den neuesten gehört`, async () => {
      await withCalls({ size, calls: SIX }, async (tab) => {
        const lastShown = SIX[newest.length - 1];
        await openByKeyboard(tab, lastShown.recipientName);
        await lookWhen(tab, "Der Anruf ist offen", sheetSays(lastShown.summary));
        answerStateWith(having({ calls: [JUST_ARRIVED, ...SIX] }));
        await comeBackAfterAMinute(tab);
        await seeRow(tab, JUST_ARRIVED.recipientName);
        assert.ok(await tab.evaluate(sheetSays(lastShown.summary)), "Der offene Anruf ist zugegangen");
        assert.ok(!(await tab.evaluate(sheetSays(JUST_ARRIVED.summary))), "Statt des offenen Anrufs ist der neue offen");
        await tab.press("Escape");
        await tab.until("Das Fenster ist zu", NO_SHEET);
        assert.ok(await tab.evaluate(rowHasFocus(lastShown.recipientName)), "Der Fokus steht nicht mehr auf der Zeile des Anrufs");
      });
    });
  }

  for (const size of [PHONE, DESKTOP]) {
    test(`${size.width} px: Wer nach Mitternacht zurückkehrt, liest „Gestern“ statt „Heute“, und der offene Anruf bleibt offen`, async () => {
      await withCalls({ size, calls: SIX }, async (tab) => {
        await openCall(tab, { name: OUTBOUND.recipientName, says: OUTBOUND.summary });
        assertSays(await shownDetails(tab), "Heute, 10. Januar");
        await tab.evaluate(LEAVE_TAB);
        await tab.evaluate(`__spaeter(${TEN_HOURS_MS})`);
        await tab.evaluate(RETURN_TO_TAB);
        const today = rowText(OUTBOUND.recipientName);
        await lookWhen(tab, "Beim Anruf vom Vortag steht „Gestern“ statt „Heute“", `${today}.includes("Gestern") && !${today}.includes("Heute")`);
        const dayBefore = await tab.evaluate(rowText(INBOUND.callerName));
        assert.match(dayBefore, /9\. Jan/);
        assert.doesNotMatch(dayBefore, /Heute|Gestern/);
        assertSays(await shownDetails(tab), OUTBOUND.summary, "Gestern, 10. Januar");
      });
    });
  }

  test("390 px: Aufgeklappte ältere Anrufe bleiben stehen, wenn ein neuer Anruf dazukommt", async () => {
    await withCalls({ size: PHONE, calls: SIX }, async (tab) => {
      await seeRow(tab, MORE);
      await tab.evaluate(clickRow(MORE));
      await openCall(tab, { name: OLDER.at(-1), says: SIX.at(-1).summary });
      answerStateWith(having({ calls: [JUST_ARRIVED, ...SIX] }));
      await comeBackAfterAMinute(tab);
      await seeRow(tab, JUST_ARRIVED.recipientName);
      await assertRowsShown(tab, [...NEWEST, ...OLDER], true);
      await assertRowsShown(tab, [MORE], false);
      assert.ok(await tab.evaluate(sheetSays(SIX.at(-1).summary)), "Der offene Anruf ist zugegangen");
    });
  });

  for (const size of [PHONE, DESKTOP]) {
    test(`${size.width} px: Läuft die Anmeldung ab, ist der offene Anruf zu und kein Anruf mehr auf der Seite`, async () => {
      await withCalls({ size, calls: SIX }, async (tab) => {
        await openCall(tab, { name: OUTBOUND.recipientName, says: OUTBOUND.summary });
        answerStateWith(signedOut);
        await comeBackAfterAMinute(tab);
        const seen = await lookWhen(tab, "Der Weg zur Anmeldung steht da", linkIsShown(LOGIN_TARGET));
        await tab.until("Es liegt kein Blatt über der Anmeldung", NO_SHEET);
        const left = await tab.evaluate(WHOLE_DOCUMENT);
        const leaked = SIX.flatMap(({ recipientName, callerName, summary }) => [recipientName ?? callerName, summary]).filter((text) => left.includes(text));
        assert.deepEqual(leaked, [], "Diese Angaben des Kunden stehen noch im Dokument");
        assertSilentAbout(seen.texts, CONNECT_TITLE, MORE);
      });
    });
  }
}

const customerTexts = (calls) => calls.flatMap(({ recipientName, callerName, goal, summary, result, transcript }) => [
  recipientName, callerName, goal, summary, result?.counterpartyAnswer?.text, ...stepTexts(result), ...transcript.map(({ text }) => text),
]).filter(Boolean);

const LONG_WORD = "Donaudampfschifffahrtsgesellschaftskapitänswitwenrente".repeat(TWICE);
const LONG_TEXT = "Hermes hat alles besprochen und sich jeden Punkt noch einmal bestätigen lassen. ".repeat(MANY_TIMES).trim();
const LONG_CALL = Object.freeze({
  ...LIVE,
  recipientName: LONG_WORD,
  goal: LONG_WORD,
  summary: LONG_TEXT,
  result: { reached: "person", counterpartyAnswer: { kind: "agreed", text: LONG_WORD }, nextSteps: [{ who: "customer", what: LONG_WORD, until: null }] },
  transcript: [{ role: "agent", text: `${LONG_WORD} und auf Wiederhören`, at: null }],
});

function viewTests() {
  for (const { name, calls, open } of [
    { name: "Liste mit offenem Anruf", calls: SIX, open: OUTBOUND },
    { name: "Anruf mit Absage", calls: [{ ...OUTBOUND, result: { ...OUTBOUND.result, counterpartyAnswer: { kind: "declined", text: "Am Freitag ist geschlossen." } } }], open: OUTBOUND },
    { name: "Laufendes Gespräch", calls: [LIVE], open: LIVE },
    { name: "Gescheiterter Anruf", calls: [{ ...OUTBOUND, ...NOT_ANSWERED, status: "failed" }], open: OUTBOUND },
    { name: "Abgebrochener Anruf", calls: [{ ...OUTBOUND, ...NOT_ANSWERED, status: "cancelled" }], open: OUTBOUND },
    { name: "Unbekannter Anrufer ohne Auswertung", calls: [{ ...INBOUND, callerName: null, from: null, summary: null, result: null }], open: { recipientName: "Hermes answered for you" } },
    { name: "Anrufer mit unterdrückter Nummer", calls: [{ ...INBOUND, callerName: null, from: "unbekannt" }], open: { recipientName: INBOUND.summary } },
    { name: "Gescheiterter eingehender Anruf", calls: [{ ...INBOUND, ...NOT_ANSWERED, status: "failed" }], open: { recipientName: INBOUND.callerName } },
    { name: "Noch kein Anruf", calls: [], open: null },
  ]) {
    test(`${name}: DE schaltet jeden Text um, auch Zeitpunkt und Dauer`, async () => {
      await withTab({ lang: "en", reply: having({ calls }), beforeScripts: [FIXED_CLOCK] }, async (tab) => {
        await openPage(tab);
        const english = open ? open.recipientName : CONNECT_TITLE_EN;
        await lookWhen(tab, `„${english}“ steht da`, textIsShown(english));
        if (open) await tab.evaluate(clickRow(english));
        const before = await lookWhen(tab, "Die englische Fassung steht", open ? inPage(`Boolean(openSheet()) && document.documentElement.lang === "en"`) : textIsShown(english));
        assert.ok(await tab.evaluate(clickLanguage("DE")), "Im Fuß ist kein Knopf „DE“ zu sehen");
        const seen = await lookWhen(tab, "Die deutsche Fassung steht", open ? inPage(`Boolean(openSheet()) && document.documentElement.lang === "de"`) : textIsShown(CONNECT_TITLE));
        assertTranslated(seen, before, customerTexts(calls));
      });
    });
  }
}

describe("Neuer Kundenbereich /app: Anrufe mit Zusammenfassung", { skip: SKIP }, () => {
  before(startAccountSite);
  after(stopAccountSite);

  listTests();
  rowTests();
  headTests();
  nextIdeaTests();
  statusTests();
  usedMinutesTests();
  detailTests();
  answerTests();
  stepTests();
  conversationTests();
  foreignTextTests();
  sheetTests();
  keyboardTests();
  refreshTests();
  viewTests();
});
