import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  hangUp,
  html,
  isShown,
  json,
  neverAnswer,
  openPage,
  stallInBody,
  startSite,
  textOf,
  until,
} from "./widerruf-seite.js";

const PAGE = "/widerruf";
const ENDPOINT = "/api/widerruf";
const CONTACT = "mailto:kontakt@sundartha.com";
const RECEIVED_AT = "24. Dezember 2026, 15:10 Uhr (deutsche Zeit)";
const HTTP_OK = 200;
const HTTP_BAD_REQUEST = 400;
const HTTP_TOO_MANY_REQUESTS = 429;
const HTTP_SERVER_ERROR = 500;
const HTTP_BAD_GATEWAY = 502;
const HTTP_SERVICE_UNAVAILABLE = 503;
const RECEIVED = json(HTTP_OK, { receivedAt: RECEIVED_AT, confirmationSent: true });
const DEADLINE_MS = 30_000;
const LAST_SECOND_MS = 1_000;
const SERVER_LIMITS = Object.freeze({ name: 120, vertrag: 300, email: 254 });
const INPUT = Object.freeze({
  name: "Erika Beispiel",
  vertrag: "Hermes Starter",
  email: "erika@example.com",
});

const FORM_TYPE = "application/x-www-form-urlencoded";
const HEADERS_WITHOUT_PREFLIGHT = new Set(["accept", "accept-language", "content-language", "content-type"]);
const SENDING = /wird\b[^.]*\bgesendet/i;
const CLAIMS_RECEIPT = /eingegangen/i;
const MAIL_STILL_COMING = /E-Mail[^.]*\bnoch\b|\bnoch\b[^.]*E-Mail/i;
const REJECTED = /nicht angenommen/i;
const CHECK_INPUT = /prüfe?\b/i;
const TRY_LATER = /später/i;
const NO_CONFIRMATION = /keine Bestätigung/i;
const MAY_HAVE_ARRIVED = /trotzdem[^.]*angekommen/i;
const LOOK_IN_MAILBOX = /Postfach/i;

let site;

before(async () => {
  site = await startSite(".widerruf-formular-");
});

after(async () => {
  await site?.close();
});

beforeEach(() => {
  site.gateway.requests.length = 0;
  site.gateway.preflightHeaders.length = 0;
  site.gateway.answer = neverAnswer;
});

function sent() {
  return site.gateway.requests.filter(({ path }) => path === ENDPOINT);
}

function visibleForm({ window, main }) {
  const form = main.querySelector("form");
  return form && isShown(window, form) ? form : null;
}

function fieldsOf(page) {
  const fields = [...page.main.querySelectorAll("input, textarea, select")];
  return fields.filter((field) => !["hidden", "submit"].includes(field.type) && isShown(page.window, field));
}

function valuesOf(page) {
  return Object.fromEntries(fieldsOf(page).map((field) => [field.name, field.value]));
}

function sendButton(page) {
  return visibleForm(page)?.querySelector('button:not([type="button"])') ?? null;
}

function isLocked(button) {
  return button.disabled || button.getAttribute("aria-disabled") === "true";
}

function fill(page, input) {
  for (const [name, value] of Object.entries(input)) {
    const field = fieldsOf(page).find((candidate) => candidate.name === name);
    assert.ok(field, `Feld ${name} fehlt`);
    field.value = value;
    field.dispatchEvent(new page.window.Event("input", { bubbles: true }));
  }
}

async function withForm(run, options) {
  const page = await openPage(site, PAGE, options);
  try {
    const initial = textOf(page.window, page.main);
    page.text = () => textOf(page.window, page.main);
    page.nowSays = (pattern) => pattern.test(page.text()) && !pattern.test(initial);
    await run(page);
  } finally {
    await page.window.happyDOM.close();
  }
}

async function submit(page, input = INPUT) {
  fill(page, input);
  sendButton(page).click();
  await until("Anfrage an den Server", () => sent().length > 0);
}

async function untilAnswered(page) {
  await until("Ergebnis auf der Seite", () => !page.nowSays(SENDING) && (!visibleForm(page) || !isLocked(sendButton(page))));
}

function assertResultFocused({ window, document, main }) {
  const focused = document.activeElement;
  assert.ok(main !== focused && main.contains(focused) && isShown(window, focused), "der Fokus steht nicht auf dem Ergebnis");
  assert.ok(!focused.matches("input, textarea, button"), "der Fokus steht noch im Formular statt auf dem Ergebnis");
  assert.notEqual(textOf(window, focused), "", "das Element mit dem Fokus hat keinen Text zum Vorlesen");
}

function assertNotReceived(page, input = INPUT) {
  assert.doesNotMatch(page.text(), CLAIMS_RECEIPT, "die Seite spricht von einem eingegangenen Widerruf");
  const contacts = [...page.main.querySelectorAll(`a[href="${CONTACT}"]`)];
  assert.ok(contacts.some((link) => isShown(page.window, link)), "der andere Weg über kontakt@sundartha.com fehlt");
  assert.ok(visibleForm(page), "das Formular ist weg, erneutes Absenden geht nicht");
  assert.deepEqual(valuesOf(page), input, "die Eingaben sind nicht stehen geblieben");
  assert.equal(isLocked(sendButton(page)), false, "der Knopf ist noch gesperrt");
  assert.equal(page.nowSays(SENDING), false, "die Seite sagt noch, dass gesendet wird");
  assertResultFocused(page);
}

function assertUnclear(page) {
  assert.ok(page.nowSays(NO_CONFIRMATION), `fehlende Bestätigung nicht genannt: ${page.text()}`);
  assert.ok(page.nowSays(MAY_HAVE_ARRIVED), `der Widerruf kann trotzdem angekommen sein, steht nicht da: ${page.text()}`);
  assert.ok(page.nowSays(LOOK_IN_MAILBOX), `Hinweis auf das Postfach fehlt: ${page.text()}`);
  assert.ok(!page.nowSays(REJECTED), "die Seite behauptet eine Ablehnung, obwohl der Ausgang unklar ist");
  assertNotReceived(page);
}

test("/widerruf fragt ohne Anmeldung genau Name, Vertrag und E-Mail-Adresse ab und nennt den Vertragspartner darüber", async () => {
  await withForm(async (page) => {
    const fields = fieldsOf(page);
    assert.deepEqual(fields.map((field) => field.name), ["name", "vertrag", "email"]);
    for (const [index, label] of [/Name/, /Vertrag/, /E-Mail/].entries()) {
      const shown = [...fields[index].labels].filter((element) => isShown(page.window, element));
      assert.match(shown.map((element) => element.textContent).join(" "), label, "sichtbare Beschriftung fehlt");
    }
    assert.equal(textOf(page.window, sendButton(page)), "Widerruf bestätigen");
    const text = page.text();
    const intro = text.slice(0, text.indexOf(textOf(page.window, visibleForm(page))));
    assert.match(intro, /widerruf/i);
    assert.match(intro, /Sundartha UG \(haftungsbeschränkt\)/);
  });
});

test("/widerruf sendet nichts, solange eines der drei Felder leer ist", async () => {
  for (const name of Object.keys(INPUT)) {
    await withForm(async (page) => {
      fill(page, { ...INPUT, [name]: "" });
      const field = fieldsOf(page).find((candidate) => candidate.name === name);
      assert.equal(field.required, true, `${name} ist nicht als Pflichtfeld gekennzeichnet`);
      sendButton(page).click();
      await page.window.happyDOM.waitUntilComplete();
      assert.deepEqual(sent(), [], `ohne ${name} wurde gesendet`);
      assert.doesNotMatch(page.text(), CLAIMS_RECEIPT);
    });
  }
});

test("/widerruf lässt sich auch ohne JavaScript an den Server absenden und nimmt keine längeren Angaben an als er", async () => {
  await withForm(
    async (page) => {
      const form = visibleForm(page);
      assert.ok(form, "Formular fehlt ohne JavaScript");
      assert.equal(form.getAttribute("action"), `${site.gateway.url}${ENDPOINT}`);
      assert.equal(form.method, "post");
      assert.equal(form.getAttribute("enctype") ?? FORM_TYPE, FORM_TYPE);
      const limits = Object.fromEntries(fieldsOf(page).map((field) => [field.name, field.maxLength]));
      assert.deepEqual(limits, SERVER_LIMITS);
    },
    { scripts: false },
  );
});

test("„Widerruf bestätigen“ schickt die Angaben ohne Rückfrage in genau einer gewöhnlichen Formularanfrage", async () => {
  await withForm(async (page) => {
    let questions = 0;
    const confirm = () => {
      questions += 1;
      return true;
    };
    Object.assign(page.window, { confirm });
    site.gateway.answer = RECEIVED;
    await submit(page);
    await untilAnswered(page);
    await page.window.happyDOM.waitUntilComplete();
    assert.equal(questions, 0, "die Seite fragt vor dem Senden noch einmal nach");
    assert.deepEqual(sent().map(({ method }) => method), ["POST"], "genau eine Anfrage");
    const [{ type, body }] = sent();
    assert.match(type, /^application\/x-www-form-urlencoded\b/);
    const custom = site.gateway.preflightHeaders.filter((header) => !HEADERS_WITHOUT_PREFLIGHT.has(header));
    assert.deepEqual(custom, [], "eigene Kopfzeilen lösen eine Vorabfrage (CORS-Preflight) aus, die der Server nicht beantwortet");
    assert.deepEqual(Object.fromEntries(new URLSearchParams(body)), { ...INPUT, sprache: "de" });
  });
});

test("Während der Widerruf gesendet wird, sagt die Seite das vorlesbar, und ein zweiter Klick sendet nicht noch einmal", async () => {
  await withForm(async (page) => {
    fill(page, INPUT);
    const button = sendButton(page);
    button.click();
    button.click();
    await until("Anfrage an den Server", () => sent().length > 0);
    await until("Hinweis, dass gesendet wird", () => page.nowSays(SENDING));
    assert.equal(isLocked(button), true, "der Knopf ist während des Sendens nicht gesperrt");
    const live = [...page.main.querySelectorAll('[role="status"], [role="alert"], [aria-live="polite"], [aria-live="assertive"]')];
    assert.ok(live.some((region) => SENDING.test(textOf(page.window, region))), "der Hinweis wird nicht vorgelesen");
    assert.doesNotMatch(page.text(), CLAIMS_RECEIPT, "die Seite behauptet den Eingang vor der Antwort");
    page.advance(DEADLINE_MS);
    await untilAnswered(page);
    assert.equal(sent().length, 1, "zwei schnelle Klicks haben mehr als eine Anfrage ausgelöst");
  });
});

test("Nach der Annahme stehen Eingangszeit und E-Mail-Adresse da, das Formular ist weg und bleibt weg", async () => {
  await withForm(async (page) => {
    site.gateway.answer = RECEIVED;
    await submit(page);
    await untilAnswered(page);
    const assertReceived = () => {
      assert.ok(page.text().includes(RECEIVED_AT), `Eingangszeit fehlt: ${page.text()}`);
      assert.match(page.text(), CLAIMS_RECEIPT);
      assert.ok(page.text().includes(INPUT.email), "die Adresse, an die die Bestätigung ging, fehlt");
      assert.ok(!page.nowSays(MAIL_STILL_COMING), "die Seite sagt, die E-Mail stehe noch aus, obwohl sie verschickt ist");
      assert.deepEqual(fieldsOf(page), [], "das Formular ist noch da");
    };
    assertReceived();
    assertResultFocused(page);
    page.advance(DEADLINE_MS);
    await page.window.happyDOM.waitUntilComplete();
    assertReceived();
  });
});

test("Ging die Bestätigungsmail noch nicht hinaus, ist der Widerruf trotzdem eingegangen und die E-Mail kommt noch", async () => {
  await withForm(async (page) => {
    site.gateway.answer = json(HTTP_OK, { receivedAt: RECEIVED_AT, confirmationSent: false });
    await submit(page);
    await untilAnswered(page);
    assert.ok(page.text().includes(RECEIVED_AT), `Eingangszeit fehlt: ${page.text()}`);
    assert.match(page.text(), CLAIMS_RECEIPT);
    assert.ok(page.nowSays(MAIL_STILL_COMING), `Hinweis auf die ausstehende E-Mail fehlt: ${page.text()}`);
    assert.deepEqual(fieldsOf(page), [], "das Formular ist noch da");
  });
});

for (const [status, error, advice] of [
  [HTTP_BAD_REQUEST, "invalid_input", CHECK_INPUT],
  [HTTP_TOO_MANY_REQUESTS, "rate_limited", TRY_LATER],
  [HTTP_SERVICE_UNAVAILABLE, "not_saved", TRY_LATER],
]) {
  test(`Lehnt der Server mit ${status} ab, sagt die Seite, dass der Widerruf nicht angenommen wurde, und was zu tun ist`, async () => {
    await withForm(async (page) => {
      site.gateway.answer = json(status, { error });
      await submit(page);
      await untilAnswered(page);
      assert.ok(page.nowSays(REJECTED), `Ablehnung nicht genannt: ${page.text()}`);
      assert.ok(page.nowSays(advice), `Rat ${advice} fehlt: ${page.text()}`);
      assert.ok(!page.nowSays(MAY_HAVE_ARRIVED), "die Seite hält den abgelehnten Widerruf für möglicherweise angekommen");
      assertNotReceived(page);
    });
  });
}

for (const [situation, answer] of [
  ["Bricht die Verbindung ab", hangUp],
  ["Fehlt in der Antwort die Eingangszeit", json(HTTP_OK, { confirmationSent: true })],
  ["Ist die Eingangszeit leer", json(HTTP_OK, { receivedAt: "", confirmationSent: true })],
  ["Ist die Eingangszeit kein Text", json(HTTP_OK, { receivedAt: 1, confirmationSent: true })],
  ["Ist die Antwort leer", json(HTTP_OK, null)],
  ["Ist die Antwort kein JSON", html(HTTP_OK, "<p>Wartung</p>")],
  ["Antwortet ein Proxy mit 502", html(HTTP_BAD_GATEWAY, "<p>Bad Gateway</p>")],
  ["Antwortet der Server mit 500", json(HTTP_SERVER_ERROR, { error: "internal" })],
]) {
  test(`${situation}, sagt die Seite, dass der Ausgang unklar ist, und behauptet keinen Eingang`, async () => {
    await withForm(async (page) => {
      site.gateway.answer = answer;
      await submit(page);
      await untilAnswered(page);
      assertUnclear(page);
    });
  });
}

for (const [situation, answer] of [
  ["gar nicht", neverAnswer],
  ["nur mit dem Anfang einer Antwort", stallInBody],
]) {
  test(`Antwortet der Server ${situation}, wartet die Seite 30 Sekunden und nennt den Ausgang dann unklar`, async () => {
    await withForm(async (page) => {
      site.gateway.answer = answer;
      await submit(page);
      await until("Hinweis, dass gesendet wird", () => page.nowSays(SENDING));
      page.advance(DEADLINE_MS - LAST_SECOND_MS);
      await new Promise((resolve) => setImmediate(resolve));
      assert.ok(page.nowSays(SENDING), "die Seite gibt vor Ablauf von 30 Sekunden auf");
      page.advance(LAST_SECOND_MS);
      await untilAnswered(page);
      assertUnclear(page);
    });
  });
}

test("Nach einem Fehlschlag gelingt erneutes Absenden mit denselben Angaben, und die Fehlermeldung ist weg", async () => {
  await withForm(async (page) => {
    site.gateway.answer = json(HTTP_SERVICE_UNAVAILABLE, { error: "not_saved" });
    await submit(page);
    await untilAnswered(page);
    site.gateway.answer = RECEIVED;
    sendButton(page).click();
    await until("Eingangszeit auf der Seite", () => page.text().includes(RECEIVED_AT));
    const [first, second, ...more] = sent();
    assert.deepEqual(more, []);
    assert.equal(second.body, first.body);
    assert.ok(!page.nowSays(REJECTED), "die alte Fehlermeldung steht noch neben der Bestätigung");
  });
});

test("Eingaben mit HTML kommen unverändert beim Server an und erscheinen auf der Seite als Text", async () => {
  const input = { name: "<b>Erika</b>", vertrag: "<b>Hermes</b> Starter", email: "erika&amp@example.com" };
  await withForm(async (page) => {
    const boldBefore = page.main.querySelectorAll("b").length;
    const assertNoMarkup = () => assert.equal(page.main.querySelectorAll("b").length, boldBefore, "eine Eingabe wurde als HTML eingesetzt");
    site.gateway.answer = json(HTTP_BAD_REQUEST, { error: "invalid_input" });
    await submit(page, input);
    await untilAnswered(page);
    assertNoMarkup();
    assertNotReceived(page, input);
    assert.deepEqual(Object.fromEntries(new URLSearchParams(sent()[0].body)), { ...input, sprache: "de" });
    site.gateway.answer = RECEIVED;
    sendButton(page).click();
    await until("Eingangszeit auf der Seite", () => page.text().includes(RECEIVED_AT));
    assertNoMarkup();
    assert.ok(page.text().includes(input.email), `die Adresse steht nicht so da, wie sie eingegeben wurde: ${page.text()}`);
  });
});
