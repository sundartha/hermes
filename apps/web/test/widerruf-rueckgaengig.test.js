import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  WITHDRAW_PAGES,
  assertResultFocused,
  chooseLanguage,
  chooseLanguageInOtherTab,
  hangUp,
  html,
  isLocked,
  isReadAloud,
  isShown,
  json,
  neverAnswer,
  openOtherLinkInSameTab,
  openPage,
  reloadPage,
  sentTo,
  skipToContent,
  startSite,
  textOf,
  until,
  untilLaterAnswerArrives,
} from "./widerruf-seite.js";

const ENDPOINT = "/api/widerruf/rueckgaengig";
const CONTACT = "mailto:kontakt@sundartha.com";
const STATISTICS_HOST = "https://api.pirsch.io";
const STATISTICS_CODE = "0123456789abcdefghijABCDEFGHIJ01";
const ANALYTICS = Object.freeze({ PUBLIC_PIRSCH_CODE: STATISTICS_CODE });
const LINK_UUID = randomUUID();
const SCHLUESSEL = `41.${LINK_UUID}`;
const HASH = `#schluessel=${SCHLUESSEL}`;
const OTHER_SCHLUESSEL = `42.${randomUUID()}`;
const OTHER_HASH = `#schluessel=${OTHER_SCHLUESSEL}`;
const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_NOT_FOUND = 404;
const HTTP_CONFLICT = 409;
const HTTP_TOO_MANY_REQUESTS = 429;
const HTTP_SERVER_ERROR = 500;
const HTTP_BAD_GATEWAY = 502;
const HTTP_SERVICE_UNAVAILABLE = 503;
const DEADLINE_MS = 30_000;
const LAST_SECOND_MS = 1_000;
const HEADERS_WITHOUT_PREFLIGHT = new Set(["accept", "accept-language", "content-language", "content-type"]);

const BUTTON = { de: "Widerruf rückgängig machen", en: "Undo withdrawal" };
const SENDING = { de: /wird\b[^.]*\bgesendet/i, en: /being sent/i };
const STATEMENTS = {
  de: {
    undone: /ist rückgängig gemacht/i,
    ended: /Abo ist (schon|bereits) beendet/i,
    invalid: /Link\b[^.]*\bungültig/i,
    unavailable: /gerade nicht möglich/i,
  },
  en: {
    undone: /has been undone/i,
    ended: /subscription has already ended/i,
    invalid: /link\b[^.]*\b(invalid|not valid)/i,
    unavailable: /not possible (right now|at the moment)/i,
  },
};
const ADVICE = {
  undone: { de: /mehrere[^.]*jeden[^.]*Link[^.]*E-Mail/i, en: /more than one[^.]*each[^.]*link[^.]*email/i },
  ended: { de: /neu abschließen/i, en: /subscribe again/i },
};
const NAMES_CONTACT = new Set(["invalid", "unavailable"]);
const OTHER_LANGUAGE = {
  de: /\b(the|your|withdrawal|has been|please)\b/i,
  en: /\b(der|die|das|dein|deine|du|wir|bitte|nicht|widerruf|rückgängig)\b/i,
};

const WITHOUT_SCRIPTS = {
  en: "This page needs JavaScript for that. Otherwise write to us at kontakt@sundartha.com.",
};

const undoneAnswer = (message) => json(HTTP_OK, { status: "undone", message });
const UNDONE = undoneAnswer("Der Widerruf ist rückgängig gemacht.");

let site;

before(async () => {
  site = await startSite(".widerruf-rueckgaengig-", ANALYTICS);
});

after(async () => {
  await site?.close();
});

beforeEach(() => {
  site.gateway.requests.length = 0;
  site.gateway.preflightHeaders.length = 0;
  site.gateway.answer = UNDONE;
});

function shownContacts({ window, main }) {
  return [...main.querySelectorAll(`a[href="${CONTACT}"]`)].filter((link) => isShown(window, link));
}

function assertContactShown(page) {
  const links = shownContacts(page).filter((link) => !link.closest("noscript"));
  assert.ok(links.length > 0, "der andere Weg über kontakt@sundartha.com fehlt");
}

const sent = () => sentTo(site, ENDPOINT);

async function openUndoPage(path, { run, options }) {
  const page = await openPage(site, path, { hash: HASH, ...options });
  try {
    page.text = () => textOf(page.window, page.main);
    await run(page);
  } finally {
    await page.window.happyDOM.close();
  }
}

function onEachPage(behaviour, run) {
  for (const addresses of WITHDRAW_PAGES) {
    const withPage = (check, options) => openUndoPage(addresses.undo, { run: check, options });
    test(`${addresses.undo}: ${behaviour}`, () => run(withPage, addresses));
  }
}

function undoButton({ window, main }) {
  const buttons = [...main.querySelectorAll("button")].filter((button) => isShown(window, button));
  return buttons.find((button) => Object.values(BUTTON).includes(textOf(window, button))) ?? null;
}

async function press(page) {
  const button = undoButton(page);
  assert.ok(button, `der Knopf „${BUTTON.de}“ fehlt: ${page.text()}`);
  assert.equal(isLocked(button), false, `der Knopf ist gesperrt: ${page.text()}`);
  const before = sent().length;
  button.click();
  await until("Anfrage an den Server", () => sent().length > before);
}

function isSending(page) {
  return Object.values(SENDING).some((notice) => notice.test(page.text()));
}

async function untilAnswered(page) {
  await until("Ergebnis auf der Seite", () => {
    const button = undoButton(page);
    return statementsOn(page).length > 0 && !isSending(page) && (!button || !isLocked(button));
  });
}

function statementsOn(page) {
  return Object.entries(STATEMENTS).flatMap(([lang, statements]) =>
    Object.entries(statements)
      .filter(([, pattern]) => pattern.test(page.text()))
      .map(([outcome]) => `${lang}:${outcome}`),
  );
}

function assertShowsOutcome(page, outcome, lang) {
  assert.deepEqual(statementsOn(page), [`${lang}:${outcome}`], `genau eine Aussage erwartet: ${page.text()}`);
  assert.doesNotMatch(page.text(), OTHER_LANGUAGE[lang], "auf der Seite steht Text in der anderen Sprache");
  if (ADVICE[outcome]) assert.match(page.text(), ADVICE[outcome][lang]);
  if (NAMES_CONTACT.has(outcome)) assertContactShown(page);
  const button = undoButton(page);
  if (outcome === "unavailable") {
    assert.ok(button && !isLocked(button), "der Knopf geht nicht wieder, ein neuer Versuch ist nicht möglich");
  } else {
    assert.ok(!button, "der Knopf ist noch da, obwohl es nichts mehr zu tun gibt");
  }
}

function assertOutcome(page, outcome, lang) {
  assertShowsOutcome(page, outcome, lang);
  assertResultFocused(page);
}

onEachPage("Das Öffnen des Links aus der E-Mail macht nichts rückgängig, die Seite wartet auf den Knopf", async (withPage) => {
  for (const lang of ["de", "en"]) {
    await withPage(async (page) => {
      await page.window.happyDOM.waitUntilComplete();
      assert.deepEqual(sent(), [], "schon das Öffnen hat eine Anfrage geschickt");
      const button = undoButton(page);
      assert.ok(button, `der Knopf fehlt: ${page.text()}`);
      assert.equal(textOf(page.window, button), BUTTON[lang]);
      assert.equal(isLocked(button), false, "der Knopf ist beim Öffnen gesperrt");
      assert.deepEqual(statementsOn(page), [], "vor dem Knopfdruck steht schon ein Ergebnis da");
      assert.doesNotMatch(page.text(), OTHER_LANGUAGE[lang], "auf der Seite steht Text in der anderen Sprache");
    }, { lang });
  }
});

onEachPage("„Widerruf rückgängig machen“ schickt den Schlüssel aus dem Link in genau einer gewöhnlichen Formularanfrage", async (withPage) => {
  await withPage(async (page) => {
    await press(page);
    await untilAnswered(page);
    await page.window.happyDOM.waitUntilComplete();
    assert.deepEqual(sent().map(({ method }) => method), ["POST"], "genau eine Anfrage");
    const [{ type, body }] = sent();
    assert.match(type, /^application\/x-www-form-urlencoded\b/);
    assert.deepEqual([...new URLSearchParams(body)], [["schluessel", SCHLUESSEL]]);
    const custom = site.gateway.preflightHeaders.filter((header) => !HEADERS_WITHOUT_PREFLIGHT.has(header));
    assert.deepEqual(custom, [], "eigene Kopfzeilen lösen eine Vorabfrage (CORS-Preflight) aus, die der Server nicht beantwortet");
  });
});

onEachPage("Während gesendet wird, sagt die Seite das vorlesbar, und ein zweiter Klick sendet nicht noch einmal", async (withPage) => {
  for (const lang of ["de", "en"]) {
    site.gateway.requests.length = 0;
    site.gateway.answer = UNDONE;
    await withPage(async (page) => {
      site.gateway.answer = neverAnswer;
      const button = undoButton(page);
      assert.ok(button, `der Knopf fehlt: ${page.text()}`);
      button.click();
      button.click();
      await until("Hinweis, dass gesendet wird", () => SENDING[lang].test(page.text()));
      await until("Anfrage an den Server", () => sent().length > 0);
      assert.ok(isReadAloud(page, SENDING[lang]), "der Hinweis wird nicht vorgelesen");
      assert.equal(isLocked(button), true, "der Knopf ist während des Sendens nicht gesperrt");
      assert.deepEqual(statementsOn(page), [], "vor der Antwort steht schon ein Ergebnis da");
      page.advance(DEADLINE_MS);
      await untilAnswered(page);
      assert.equal(sent().length, 1, "zwei schnelle Klicks haben mehr als eine Anfrage ausgelöst");
    }, { lang });
  }
});

for (const [situation, outcome, answerIn] of [
  ["Hat der Server den Widerruf rückgängig gemacht", "undone", {
    de: undoneAnswer("The withdrawal has been undone."),
    en: UNDONE,
  }],
  ["Ist das Abo schon beendet (409)", "ended", {
    de: json(HTTP_CONFLICT, { error: "already_ended", message: "The subscription has already ended. You can subscribe again at any time." }),
    en: json(HTTP_CONFLICT, { error: "already_ended", message: "Das Abo ist bereits beendet. Du kannst jederzeit neu abschließen." }),
  }],
  ["Kennt der Server den Schlüssel nicht (404)", "invalid", json(HTTP_NOT_FOUND, { error: "not_found" })],
  ["Nimmt der Server die Angabe nicht an (400)", "invalid", json(HTTP_BAD_REQUEST, { error: "invalid_input" })],
  ["Gab es zu viele Versuche (429)", "unavailable", json(HTTP_TOO_MANY_REQUESTS, { error: "rate_limited" })],
  ["Kann der Server nicht speichern (503)", "unavailable", json(HTTP_SERVICE_UNAVAILABLE, { error: "not_saved" })],
  ["Antwortet der Server mit 500", "unavailable", json(HTTP_SERVER_ERROR, { error: "internal" })],
  ["Antwortet ein Proxy mit 502", "unavailable", html(HTTP_BAD_GATEWAY, "<p>Bad Gateway</p>")],
  ["Bricht die Verbindung ab", "unavailable", hangUp],
]) {
  onEachPage(`${situation}, steht genau diese eine Aussage in der Sprache der Seite da`, async (withPage) => {
    for (const lang of ["de", "en"]) {
      await withPage(async (page) => {
        site.gateway.answer = answerIn[lang] ?? answerIn;
        await press(page);
        await untilAnswered(page);
        assertOutcome(page, outcome, lang);
      }, { lang });
    }
  });
}

for (const [situation, hash] of [
  ["Fehlt der Schlüssel in der Adresse", ""],
  ["Ist der Schlüssel in der Adresse leer", "#schluessel="],
]) {
  onEachPage(`${situation}, sagt die Seite spätestens nach dem Knopfdruck, dass der Link ungültig ist`, async (withPage) => {
    await withPage(async (page) => {
      site.gateway.answer = json(HTTP_BAD_REQUEST, { error: "invalid_input" });
      undoButton(page)?.click();
      await untilAnswered(page);
      assert.deepEqual(statementsOn(page), ["de:invalid"], page.text());
      assert.ok(!undoButton(page), "der Knopf ist noch da, obwohl der Link ungültig ist");
      assertContactShown(page);
    }, { hash });
  });
}

onEachPage("Antwortet der Server nicht, wartet die Seite 30 Sekunden und sagt dann, dass es gerade nicht möglich ist", async (withPage) => {
  await withPage(async (page) => {
    site.gateway.answer = neverAnswer;
    await press(page);
    await until("Hinweis, dass gesendet wird", () => isSending(page));
    page.advance(DEADLINE_MS - LAST_SECOND_MS);
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(isSending(page), "die Seite gibt vor Ablauf von 30 Sekunden auf");
    page.advance(LAST_SECOND_MS);
    await untilAnswered(page);
    assertOutcome(page, "unavailable", "de");
  });
});

onEachPage("War es gerade nicht möglich, gelingt ein neuer Versuch mit demselben Link, und die alte Meldung ist weg", async (withPage) => {
  await withPage(async (page) => {
    site.gateway.answer = json(HTTP_SERVICE_UNAVAILABLE, { error: "not_saved" });
    await press(page);
    await untilAnswered(page);
    assert.equal(page.window.location.hash, HASH, "der Schlüssel ist aus der Adresse verschwunden, Neuladen geht nicht mehr");
    site.gateway.answer = UNDONE;
    await press(page);
    await until("Bestätigung auf der Seite", () => STATEMENTS.de.undone.test(page.text()));
    assertOutcome(page, "undone", "de");
    const [first, second, ...more] = sent();
    assert.deepEqual(more, []);
    assert.equal(second.body, first.body);
  });
});

function assertLooksFreshlyOpened(page, freshText) {
  assert.equal(page.text(), freshText, "unter dem neuen Link steht noch etwas vom alten");
  const button = undoButton(page);
  assert.ok(button && !isLocked(button), "der Knopf für den neuen Link fehlt oder ist gesperrt");
}

const sentSchluessel = () => sent().map(({ body }) => new URLSearchParams(body).get("schluessel"));

for (const [situation, answer] of [
  ["Ist ein Widerruf rückgängig gemacht", UNDONE],
  ["War das Abo schon beendet", json(HTTP_CONFLICT, { error: "already_ended" })],
  ["War der erste Link ungültig", json(HTTP_NOT_FOUND, { error: "not_found" })],
  ["War es beim ersten Link gerade nicht möglich", json(HTTP_SERVICE_UNAVAILABLE, { error: "not_saved" })],
]) {
  onEachPage(`${situation} und öffnet der Kunde im selben Tab den Link aus einer anderen E-Mail, gilt die Seite diesem Link`, async (withPage) => {
    await withPage(async (page) => {
      const freshText = page.text();
      site.gateway.answer = answer;
      await press(page);
      await untilAnswered(page);
      await openOtherLinkInSameTab(site, page, OTHER_HASH);
      await page.window.happyDOM.waitUntilComplete();
      assertLooksFreshlyOpened(page, freshText);
      assert.deepEqual(sentSchluessel(), [SCHLUESSEL], "schon das Öffnen des zweiten Links hat etwas gesendet");
      site.gateway.answer = UNDONE;
      await press(page);
      await untilAnswered(page);
      assertOutcome(page, "undone", "de");
      assert.deepEqual(sentSchluessel(), [SCHLUESSEL, OTHER_SCHLUESSEL]);
    });
  });
}

function holdAnswers() {
  const waiting = [];
  site.gateway.answer = (res) => waiting.push(res);
  return waiting;
}

onEachPage("Öffnet der Kunde den zweiten Link, während der erste noch gesendet wird, erscheint die Antwort zum ersten nicht mehr", async (withPage) => {
  await withPage(async (page) => {
    const freshText = page.text();
    const waiting = holdAnswers();
    await press(page);
    await openOtherLinkInSameTab(site, page, OTHER_HASH);
    assertLooksFreshlyOpened(page, freshText);
    UNDONE(waiting[0]);
    await page.window.happyDOM.waitUntilComplete();
    assertLooksFreshlyOpened(page, freshText);
    assert.deepEqual(sentSchluessel(), [SCHLUESSEL], "schon das Öffnen des zweiten Links hat etwas gesendet");
  });
});

onEachPage("Kommt die Antwort zum ersten Link erst, während der zweite gesendet wird, zählt nur die Antwort zum zweiten", async (withPage) => {
  await withPage(async (page) => {
    const waiting = holdAnswers();
    await press(page);
    await openOtherLinkInSameTab(site, page, OTHER_HASH);
    await press(page);
    assert.deepEqual(sentSchluessel(), [SCHLUESSEL, OTHER_SCHLUESSEL]);
    UNDONE(waiting[0]);
    await untilLaterAnswerArrives(site, page);
    assert.deepEqual(statementsOn(page), [], `die Antwort zum ersten Link steht unter dem zweiten: ${page.text()}`);
    assert.ok(isSending(page) && isLocked(undoButton(page)), "der zweite Link wird noch gesendet, die Seite zeigt das nicht mehr");
    json(HTTP_NOT_FOUND, { error: "not_found" })(waiting[1]);
    await untilAnswered(page);
    assertOutcome(page, "invalid", "de");
  });
});

onEachPage("Wer vor dem Knopfdruck „Zum Inhalt springen“ benutzt, macht den Widerruf danach mit seinem Link rückgängig", async (withPage) => {
  await withPage(async (page) => {
    const freshText = page.text();
    await skipToContent(site, page);
    assertLooksFreshlyOpened(page, freshText);
    assert.deepEqual(sent(), [], "schon der Sprunglink hat eine Anfrage geschickt");
    await press(page);
    await untilAnswered(page);
    assert.deepEqual(sentSchluessel(), [SCHLUESSEL], "der Schlüssel aus dem Link ist verloren gegangen");
    assertOutcome(page, "undone", "de");
  });
});

for (const [situation, outcome, answer] of [
  ["rückgängig gemacht", "undone", UNDONE],
  ["Abo schon beendet", "ended", json(HTTP_CONFLICT, { error: "already_ended" })],
  ["Link ungültig", "invalid", json(HTTP_NOT_FOUND, { error: "not_found" })],
  ["gerade nicht möglich", "unavailable", json(HTTP_SERVICE_UNAVAILABLE, { error: "not_saved" })],
]) {
  onEachPage(`Das Ergebnis „${situation}“ bleibt stehen, wenn der Kunde danach „Zum Inhalt springen“ benutzt`, async (withPage) => {
    await withPage(async (page) => {
      site.gateway.answer = answer;
      await press(page);
      await untilAnswered(page);
      await skipToContent(site, page);
      assertShowsOutcome(page, outcome, "de");
      assert.deepEqual(sentSchluessel(), [SCHLUESSEL]);
    });
  });
}

onEachPage("Benutzt der Kunde „Zum Inhalt springen“, während gesendet wird, erscheint die Antwort trotzdem, und es bleibt bei einer Anfrage", async (withPage) => {
  await withPage(async (page) => {
    const waiting = holdAnswers();
    await press(page);
    await skipToContent(site, page);
    assert.ok(isSending(page), `die Seite sagt nicht mehr, dass gesendet wird: ${page.text()}`);
    assert.ok(isLocked(undoButton(page)), "der Knopf ist während des Sendens nicht mehr gesperrt");
    UNDONE(waiting[0]);
    await untilAnswered(page);
    assertOutcome(page, "undone", "de");
    assert.deepEqual(sentSchluessel(), [SCHLUESSEL]);
  });
});

onEachPage("Auch wer nach „Zum Inhalt springen“ die Seite neu lädt, macht den Widerruf mit seinem Link rückgängig", async (withPage) => {
  await withPage(async (page) => {
    await skipToContent(site, page);
    await reloadPage(site, page);
    await press(page);
    await untilAnswered(page);
    assert.deepEqual(sentSchluessel(), [SCHLUESSEL], "der Schlüssel ist nach dem Neuladen verloren");
    assertOutcome(page, "undone", "de");
  });
});

onEachPage("Öffnet der Kunde nach „Zum Inhalt springen“ im selben Tab den Link aus einer anderen E-Mail, gilt die Seite diesem Link", async (withPage) => {
  await withPage(async (page) => {
    const freshText = page.text();
    await press(page);
    await untilAnswered(page);
    await skipToContent(site, page);
    await openOtherLinkInSameTab(site, page, OTHER_HASH);
    assertLooksFreshlyOpened(page, freshText);
    await skipToContent(site, page);
    await press(page);
    await untilAnswered(page);
    assert.deepEqual(sentSchluessel(), [SCHLUESSEL, OTHER_SCHLUESSEL]);
    assertOutcome(page, "undone", "de");
  });
});

onEachPage("EN und DE im Fuß schalten Knopf, Hinweis und Ergebnis um", async (withPage) => {
  await withPage(async (page) => {
    let respond;
    site.gateway.answer = (res) => {
      respond = () => UNDONE(res);
    };
    chooseLanguage(page, "en");
    assert.equal(textOf(page.window, undoButton(page)), BUTTON.en);
    await press(page);
    await until("englischer Hinweis, dass gesendet wird", () => SENDING.en.test(page.text()));
    chooseLanguage(page, "de");
    assert.match(page.text(), SENDING.de);
    respond();
    await untilAnswered(page);
    assertOutcome(page, "undone", "de");
    chooseLanguage(page, "en");
    assert.deepEqual(statementsOn(page), ["en:undone"], page.text());
  });
});

onEachPage("Wählt jemand in einem anderen Tab Englisch, bleibt die offene deutsche Seite auch beim Ergebnis deutsch", async (withPage) => {
  await withPage(async (page) => {
    chooseLanguageInOtherTab(page, "en");
    site.gateway.answer = neverAnswer;
    await press(page);
    await until("deutscher Hinweis, dass gesendet wird", () => SENDING.de.test(page.text()));
    page.advance(DEADLINE_MS);
    await untilAnswered(page);
    assertOutcome(page, "unavailable", "de");
  });
});

onEachPage("Ohne JavaScript nennt die Seite kontakt@sundartha.com, weil der Knopf dann nichts tun kann", async (withPage, { langWithoutScripts }) => {
  await withPage((page) => {
    assert.ok(shownContacts(page).length > 0, "ohne JavaScript steht die Kontaktadresse nicht da");
    const { textContent: hint } = page.main.querySelector("noscript");
    const wording = hint.replaceAll("\u00AD", "").replace(/\s+/g, " ");
    assert.equal(wording.trim(), WITHOUT_SCRIPTS[langWithoutScripts]);
    assert.equal(page.document.documentElement.lang, langWithoutScripts);
    assert.doesNotMatch(page.text(), OTHER_LANGUAGE[langWithoutScripts], "ohne JavaScript steht Text in der anderen Sprache da");
  }, { scripts: false });
});

onEachPage("Suchmaschinen sollen die Seite nicht aufnehmen: noindex, kein Eintrag in der Sitemap, in robots.txt nicht gesperrt", async (withPage, { undo }) => {
  await withPage(({ document }) => {
    assert.match(document.querySelector('meta[name="robots"]')?.content ?? "", /\bnoindex\b/);
  }, { scripts: false });
  assert.doesNotMatch(readFileSync(join(site.distDir, "sitemap.xml"), "utf8"), /rueckgaengig/);
  const blocked = [...readFileSync(join(site.distDir, "robots.txt"), "utf8").matchAll(/^Disallow:[ \t]*(\S+)/gim)];
  const hidesNoindex = blocked.map(([, path]) => path).filter((path) => undo.startsWith(path));
  assert.deepEqual(hidesNoindex, [], "gesperrte Seiten lesen Suchmaschinen nicht und sehen das noindex nie");
});

async function acceptAllCookies(page) {
  const button = page.document.querySelector('[data-consent-action="all"]');
  assert.ok(isShown(page.window, button), "die Cookie-Karte ist nicht offen");
  button.click();
  await page.window.happyDOM.waitUntilComplete();
}

onEachPage("Auch wer allen Cookies zustimmt, lädt auf der Rückgängig-Seite keine Statistik, auf dem Formular schon", async (withPage, { form: formPath }) => {
  const askedStatistics = ({ outgoing }) => outgoing.some(({ url }) => url.startsWith(STATISTICS_HOST));
  await withPage(async (page) => {
    await acceptAllCookies(page);
    assert.equal(askedStatistics(page), false, "der Statistikdienst wird geladen und könnte den Schlüssel lesen");
    const markup = page.document.documentElement.outerHTML;
    assert.ok(!markup.includes(STATISTICS_CODE), "die Statistik steht auf der Seite");
  });
  const form = await openPage(site, formPath);
  try {
    await acceptAllCookies(form);
    assert.equal(askedStatistics(form), true, `auf ${formPath} fehlt die Statistik nach der Zustimmung`);
  } finally {
    await form.window.happyDOM.close();
  }
});

onEachPage("Den Schlüssel bekommt nur die Anfrage zum Rückgängigmachen, auch nicht das Protokoll der Cookie-Entscheidung", async (withPage) => {
  await withPage(async (page) => {
    await acceptAllCookies(page);
    assert.ok(page.outgoing.some(({ url }) => url.endsWith("/api/cookie-consent")), "die Cookie-Entscheidung wurde nicht protokolliert");
    await press(page);
    await untilAnswered(page);
    await page.window.happyDOM.waitUntilComplete();
    const leaks = [];
    for (const { url, content } of page.outgoing) {
      const text = typeof content === "string" ? content : await content.text();
      if (`${url} ${text}`.includes(LINK_UUID)) leaks.push(url);
    }
    for (const { path, body } of site.gateway.requests) {
      if (path !== ENDPOINT && `${path} ${body}`.includes(LINK_UUID)) leaks.push(path);
    }
    assert.deepEqual(leaks, [], "der Schlüssel steht in einer anderen Anfrage");
  });
});
