import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import {
  PREFILL_ENDPOINT,
  WITHDRAW_PAGES,
  fieldsOf,
  fill,
  hangUp,
  heldAnswer,
  isShown,
  json,
  neverAnswer,
  openPage,
  sendButton,
  sentTo,
  startSite,
  textOf,
  until,
  valuesOf,
} from "./widerruf-seite.js";

const HTTP_OK = 200;
const HTTP_UNAUTHORIZED = 401;
const HTTP_FORBIDDEN = 403;
const HTTP_SERVER_ERROR = 500;
const HTTP_SERVICE_UNAVAILABLE = 503;
const PREFILL_DEADLINE_MS = 5_000;
const BEFORE_DEADLINE_MS = 4_000;
const ACCOUNT = Object.freeze({
  name: "Erika Beispiel",
  vertrag: "Hermes Starter",
  email: "erika@kunde.example",
});
const EMPTY = Object.freeze({ name: "", vertrag: "", email: "" });
const RECEIVED = json(HTTP_OK, {
  receivedAt: "24. Dezember 2026, 15:10 Uhr (deutsche Zeit)",
  confirmationSent: true,
});
const CLAIMS_RECEIPT = /eingegangen/i;

let site;

before(async () => {
  site = await startSite(".widerruf-vorausfuellen-");
});

after(async () => {
  await site?.close();
});

beforeEach(() => {
  site.gateway.requests.length = 0;
  site.gateway.answer = neverAnswer;
  site.gateway.prefill = json(HTTP_OK, ACCOUNT);
});

async function openForm(path, { options, run }) {
  const page = await openPage(site, path, { signedIn: true, ...options });
  try {
    await run(page);
  } finally {
    await page.window.happyDOM.close();
  }
}

async function untilPrefillAsked() {
  await until(
    "Abruf der Angaben zum Vorausfüllen",
    () => sentTo(site, PREFILL_ENDPOINT).length > 0,
  );
}

function sentWithdrawal() {
  const posts = sentTo(site);
  assert.equal(posts.length, 1, `statt genau eines Widerrufs gingen ${posts.length} an den Server`);
  return Object.fromEntries(
    [...new URLSearchParams(posts[0].body)].filter(([name]) => name !== "sprache"),
  );
}

async function submitAndExpectReceipt(page) {
  site.gateway.answer = RECEIVED;
  sendButton(page).click();
  await until("Widerruf an den Server gesendet", () => sentTo(site).length > 0);
  await until("Eingang auf der Seite bestätigt", () =>
    CLAIMS_RECEIPT.test(textOf(page.window, page.main)),
  );
}

function shownMessages(page) {
  const regions = [...page.main.querySelectorAll('[role="status"], [role="alert"], [aria-live]')];
  const texts = regions
    .filter((region) => isShown(page.window, region))
    .map((region) => textOf(page.window, region));
  return texts.filter(Boolean);
}

function onEachPage(behaviour, run) {
  for (const { form } of WITHDRAW_PAGES) {
    const withPage = (options, check) => openForm(form, { options, run: check });
    const signedOutPageText = async () => {
      let text;
      await withPage({ signedIn: false }, (page) => {
        text = textOf(page.window, page.main);
      });
      return text;
    };
    test(`${form}: ${behaviour}`, () => run(withPage, signedOutPageText));
  }
}

function assertUntouchedAndSendable(page, baseline, what) {
  assert.deepEqual(valuesOf(page), EMPTY, `${what}: die Felder sind nicht leer geblieben`);
  assert.deepEqual(shownMessages(page), [], `${what}: die Seite zeigt eine Meldung`);
  assert.equal(
    textOf(page.window, page.main),
    baseline,
    `${what}: die Seite sieht anders aus als ohne Anmeldung`,
  );
}

onEachPage("Öffnet ein angemeldeter Kunde die Seite auf sundartha.com, stehen Name, Vertrag und E-Mail-Adresse aus seinem Konto schon in den Feldern", async (withPage) => {
  await withPage({}, async (page) => {
    assert.deepEqual(
      valuesOf(page),
      ACCOUNT,
      "die Felder sind nicht mit den Angaben aus dem Konto gefüllt",
    );
    for (const field of fieldsOf(page)) {
      assert.ok(
        !field.readOnly && !field.disabled,
        `das Feld ${field.name} lässt sich nicht ändern`,
      );
    }
  });
});

onEachPage("Ohne Anmeldung bei app.sundartha.com bleiben die Felder auf sundartha.com leer, die Angaben gibt es nur mit der Sitzung", async (withPage) => {
  await withPage({ signedIn: false }, async (page) => {
    assert.deepEqual(valuesOf(page), EMPTY);
  });
});

onEachPage("Öffnet ein angemeldeter Kunde die Seite unter app.sundartha.com, sind die Felder ebenfalls gefüllt", async (withPage) => {
  await withPage({ onGatewayAddress: true }, async (page) => {
    assert.deepEqual(
      valuesOf(page),
      ACCOUNT,
      "unter der Adresse des Servers sind die Felder nicht gefüllt",
    );
  });
});

onEachPage("Ändert der Kunde ein vorausgefülltes Feld, wird gesendet, was in den Feldern steht", async (withPage) => {
  await withPage({}, async (page) => {
    assert.deepEqual(valuesOf(page), ACCOUNT, "Testaufbau: die Felder sind vorausgefüllt");
    fill(page, { name: "Erika Neu", vertrag: "Hermes Starter vom 20.12.2026" });
    await submitAndExpectReceipt(page);
    assert.deepEqual(sentWithdrawal(), {
      name: "Erika Neu",
      vertrag: "Hermes Starter vom 20.12.2026",
      email: ACCOUNT.email,
    });
  });
});

onEachPage("Hat der Kunde schon etwas eingetippt, bevor die Angaben ankommen, bleibt seine Eingabe stehen; nur leere Felder werden gefüllt", async (withPage) => {
  const held = heldAnswer();
  site.gateway.prefill = held.answer;
  await withPage({ waitForRequests: false }, async (page) => {
    await untilPrefillAsked();
    fill(page, { name: "Selbst Getippt" });
    held.release(json(HTTP_OK, ACCOUNT));
    await page.window.happyDOM.waitUntilComplete();
    assert.deepEqual(valuesOf(page), {
      name: "Selbst Getippt",
      vertrag: ACCOUNT.vertrag,
      email: ACCOUNT.email,
    });
  });
});

for (const [what, answer] of [
  ["401 (nicht angemeldet)", json(HTTP_UNAUTHORIZED, { error: "unauthorized" })],
  ["403", json(HTTP_FORBIDDEN, { error: "forbidden" })],
  ["500", json(HTTP_SERVER_ERROR, { error: "internal_error" })],
  ["503", json(HTTP_SERVICE_UNAVAILABLE, { error: "unavailable" })],
  ["fehlendem Netz", hangUp],
]) {
  onEachPage(`Bei ${what} beim Abruf der Angaben bleiben die Felder leer, es erscheint keine Meldung, und der Widerruf lässt sich absenden`, async (withPage, signedOutPageText) => {
    const baseline = await signedOutPageText();
    site.gateway.requests.length = 0;
    site.gateway.prefill = answer;
    await withPage({}, async (page) => {
      assert.equal(
        sentTo(site, PREFILL_ENDPOINT).length,
        1,
        "Testaufbau: die Seite hat die Angaben abgerufen",
      );
      assertUntouchedAndSendable(page, baseline, what);
      fill(page, ACCOUNT);
      await submitAndExpectReceipt(page);
      assert.deepEqual(sentWithdrawal(), ACCOUNT);
    });
  });
}

onEachPage("Solange der Abruf der Angaben hängt, lässt sich der Widerruf schon absenden", async (withPage) => {
  site.gateway.prefill = heldAnswer().answer;
  await withPage({ waitForRequests: false }, async (page) => {
    await untilPrefillAsked();
    fill(page, ACCOUNT);
    await submitAndExpectReceipt(page);
    assert.deepEqual(sentWithdrawal(), ACCOUNT);
  });
});

onEachPage("Kommen die Angaben erst nach 5 Sekunden, bleiben die Felder leer und die Seite zeigt keine Meldung", async (withPage, signedOutPageText) => {
  const baseline = await signedOutPageText();
  site.gateway.requests.length = 0;
  const held = heldAnswer();
  site.gateway.prefill = held.answer;
  await withPage({ waitForRequests: false }, async (page) => {
    await untilPrefillAsked();
    page.advance(PREFILL_DEADLINE_MS);
    held.release(json(HTTP_OK, ACCOUNT));
    await page.window.happyDOM.waitUntilComplete();
    assertUntouchedAndSendable(page, baseline, "Antwort nach 5 Sekunden");
    fill(page, ACCOUNT);
    await submitAndExpectReceipt(page);
  });
});

onEachPage("Kommen die Angaben nach 4 Sekunden, werden die Felder noch gefüllt", async (withPage) => {
  const held = heldAnswer();
  site.gateway.prefill = held.answer;
  await withPage({ waitForRequests: false }, async (page) => {
    await untilPrefillAsked();
    page.advance(BEFORE_DEADLINE_MS);
    held.release(json(HTTP_OK, ACCOUNT));
    await page.window.happyDOM.waitUntilComplete();
    assert.deepEqual(valuesOf(page), ACCOUNT);
  });
});
