import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  BUY,
  CONSENT,
  HTTP,
  PHONE,
  SHOWN,
  SKIP,
  STARTER,
  STARTER_EN,
  WITHOUT_SUBSCRIPTION,
  assertAmounts,
  checkoutReady,
  json,
  paymentPage,
  sessionOf,
  shownOrder,
} from "./bezahlseite.js";
import { CARD_INCOMPLETE, amount, cardAtStripe, seenByStripe } from "./stripe-attrappe.js";

const NAME = "Max Muster";
const EMAIL = "max@kunde.example";
const ACCOUNT_EMAIL = "konto@kunde.example";
const LONGEST_NAME = 150;
const MOST_TAB_STOPS = 40;
const STARTER_SEARCH = { search: "?tarif=starter" };

const visit = paymentPage("bezahlen-kauf-");

function findField(which) {
  const labels = { name: /^name/i, email: /^e-?mail/i };
  const inputs = [...document.querySelectorAll("main input")];
  const candidates = inputs.filter((input) => input.checkVisibility());
  const labelOf = (input) => input.ariaLabel ?? input.labels[0]?.innerText ?? "";
  if (which === "consent") return candidates.find((input) => input.type === "checkbox");
  return candidates.find((input) => labels[which].test(labelOf(input).trim()));
}
const field = (which) => `(${findField})(${JSON.stringify(which)})`;
const buyButton = (lang) => `[...document.querySelectorAll("main button")].find((button) => button.checkVisibility() && button.innerText.trim() === ${JSON.stringify(BUY[lang])})`;

function wordsAt(input) {
  const ids = ["aria-describedby", "aria-errormessage"].flatMap((name) => (input.getAttribute(name) ?? "").split(/\s+/));
  const texts = [...input.labels, ...ids.map((id) => document.getElementById(id))];
  const visible = texts.filter((element) => element?.checkVisibility());
  return visible.map((element) => element.innerText.trim()).join(" ");
}
const wordsAtField = (which) => `(${wordsAt})(${field(which)})`;

function nearestToPaymentField(message) {
  const shown = (selector) => [...document.querySelectorAll(selector)].filter((element) => element.checkVisibility());
  const holding = shown("main *").filter((element) => element.innerText?.includes(message));
  const hint = holding.at(-1)?.getBoundingClientRect();
  if (!hint) return null;
  const gapTo = (element) => {
    const box = element.getBoundingClientRect();
    return Math.max(box.top - hint.bottom, hint.top - box.bottom, 0);
  };
  const [nearest] = shown("main iframe, main input, main button").sort((one, other) => gapTo(one) - gapTo(other));
  return nearest.tagName;
}

async function fill(tab, { name, email, consent }) {
  for (const [which, text] of Object.entries({ name, email })) {
    if (text === undefined) continue;
    assert.equal(await tab.evaluate(`(() => { const input = ${field(which)}; input?.focus(); input?.select(); return Boolean(input); })()`), true, `Das Feld ${which} mit sichtbarer Beschriftung fehlt`);
    await tab.type(text);
  }
  if (consent) assert.equal(await tab.evaluate(`(() => { const box = ${field("consent")}; box?.click(); return box?.checked ?? false; })()`), true, "Der Haken für die Zustimmung fehlt oder lässt sich nicht setzen");
}

async function buy(tab, lang = "de") {
  assert.equal(await tab.evaluate(`(() => { const button = ${buyButton(lang)}; button?.click(); return Boolean(button); })()`), true, `Der Knopf „${BUY[lang]}“ fehlt`);
}

async function confirmedPurchases(tab) {
  await tab.until("Stripe bekommt die Bestätigung", `window.__stripeAttrappe.confirmations.length > 0`);
  await tab.settle();
  return (await seenByStripe(tab)).confirmations;
}

async function assertNothingSent({ tab, readyRequests }) {
  await tab.settle();
  assert.deepEqual(readyRequests, [], "Der Server bekommt trotzdem checkout-bereit");
  assert.deepEqual((await seenByStripe(tab)).confirmations, [], "Bei Stripe wird trotzdem bezahlt");
}

const readyRequest = (sprache) => ({ method: "POST", body: { email: EMAIL, sprache, zustimmung: { fassung: CONSENT.fassung } } });
const purchase = (more) => ({ email: EMAIL, name: NAME, billingAddress: null, total: STARTER.today.amount, serverUpdates: ["success"], ...more });

describe("/neu/app/bezahlen: Kaufen ohne Anmeldung", { skip: SKIP }, () => {
  test("Der Haken ist nicht vorausgewählt, daneben steht der Zustimmungstext vom Server und der Verweis auf die AGB", async () => {
    await visit(STARTER_SEARCH, async ({ tab }) => {
      const { footerLinks } = await shownOrder(tab);
      const consent = await tab.evaluate(`(() => {
        const box = ${field("consent")};
        return box && { checked: box.checked, words: ${wordsAtField("consent")}, links: [...box.labels].flatMap((label) => [...label.querySelectorAll("a")]).map(({ href }) => href) };
      })()`);
      assert.ok(consent, "Es gibt keinen Haken für die Zustimmung");
      assert.equal(consent.checked, false, "Der Haken ist vorausgewählt");
      assert.ok(consent.words.includes(CONSENT.text), `Der Zustimmungstext des Servers fehlt am Haken (gesehen: „${consent.words}“)`);
      const terms = footerLinks.find(({ text }) => text === "AGB");
      assert.ok(consent.links.includes(terms.href), "Am Haken fehlt der Verweis auf die AGB");
    });
  });

  for (const { what, size, browserLanguage, lang, amounts } of [
    { what: "Deutsch am Rechner", lang: "de", browserLanguage: "de-DE", amounts: STARTER },
    { what: "Englisch auf dem Handy (320 px)", lang: "en", browserLanguage: "en-US", size: PHONE, amounts: STARTER_EN },
  ]) {
    test(`${what}: Der Server hält die Zustimmung fest, dann bezahlt der Käufer bei Stripe mit seinem Namen, seiner E-Mail und dem gezeigten Betrag`, async () => {
      await visit({ ...STARTER_SEARCH, browserLanguage, session: sessionOf(amounts), ...(size && { size }) }, async ({ tab, readyRequests }) => {
        assertAmounts(await shownOrder(tab), amounts, lang);
        await fill(tab, { name: NAME, email: EMAIL, consent: true });
        await buy(tab, lang);
        assert.deepEqual(await confirmedPurchases(tab), [purchase({ total: amounts.today.amount })]);
        assert.deepEqual(readyRequests, [readyRequest(lang)]);
        assert.ok((await tab.evaluate(SHOWN)).overflow <= 0, "Das Formular ragt über den Rand");
      });
    });
  }

  test("Ein Doppelklick auf den Kaufknopf bezahlt nur einmal, ein weiterer Klick danach auch nicht noch einmal", async () => {
    await visit(STARTER_SEARCH, async ({ tab, readyRequests }) => {
      await shownOrder(tab);
      await fill(tab, { name: NAME, email: EMAIL, consent: true });
      await tab.evaluate(`(() => { const button = ${buyButton("de")}; button?.click(); button?.click(); })()`);
      await confirmedPurchases(tab);
      await tab.evaluate(`(${buyButton("de")})?.click()`);
      assert.deepEqual(await confirmedPurchases(tab), [purchase()]);
      assert.equal(readyRequests.length, 1, "Der Server bekommt checkout-bereit genau einmal");
    });
  });

  test("Der ganze Kauf geht nur mit der Tastatur: Tabulator, Tippen, Leertaste, Eingabetaste", async () => {
    await visit(STARTER_SEARCH, async ({ tab }) => {
      await shownOrder(tab);
      const tabTo = async (what, target) => {
        const reached = `(() => { const target = ${target}; return Boolean(target) && target === document.activeElement; })()`;
        for (let stops = 0; stops < MOST_TAB_STOPS && !(await tab.evaluate(reached)); stops += 1) await tab.press("Tab");
        assert.ok(await tab.evaluate(reached), `Mit der Tabulatortaste nicht erreichbar: ${what}`);
      };
      await tabTo("Name", field("name"));
      await tab.type(NAME);
      await tabTo("E-Mail", field("email"));
      await tab.type(EMAIL);
      await tabTo("Haken", field("consent"));
      await tab.press("Space");
      await tabTo("Kaufknopf", buyButton("de"));
      await tab.press("Enter");
      assert.deepEqual(await confirmedPurchases(tab), [purchase()]);
    });
  });

  test(`Ein Name mit mehr als ${LONGEST_NAME} Zeichen lässt sich nicht eingeben, weil Stripe ihn ablehnt`, async () => {
    await visit(STARTER_SEARCH, async ({ tab }) => {
      await shownOrder(tab);
      await fill(tab, { name: "x".repeat(LONGEST_NAME + 1) });
      assert.equal(await tab.evaluate(`${field("name")}.value.length`), LONGEST_NAME);
    });
  });
});

describe("/neu/app/bezahlen: Es wird noch nicht bezahlt", { skip: SKIP }, () => {
  for (const { what, given, missing, then } of [
    { what: "Alles fehlt", given: {}, missing: "name", then: { name: NAME, email: EMAIL, consent: true } },
    { what: "Der Name besteht nur aus Leerzeichen", given: { name: "   ", email: EMAIL, consent: true }, missing: "name", then: { name: NAME } },
    { what: "Die E-Mail fehlt", given: { name: NAME, consent: true }, missing: "email", then: { email: EMAIL } },
    { what: "Die E-Mail ist ungültig, und der Haken fehlt", given: { name: NAME, email: "max.kunde.example" }, missing: "email", then: { email: EMAIL, consent: true } },
    { what: "Der Haken fehlt", given: { name: NAME, email: EMAIL }, missing: "consent", then: { consent: true } },
  ]) {
    test(`${what}: Fokus und Hinweis am ersten fehlenden Feld, nichts geht hinaus, und nach dem Ausfüllen klappt der Kauf`, async () => {
      await visit(STARTER_SEARCH, async ({ tab, readyRequests }) => {
        await shownOrder(tab);
        await fill(tab, given);
        const before = await tab.evaluate(`${field(missing)} ? ${wordsAtField(missing)} : null`);
        await buy(tab);
        await tab.until(`Das Feld ${missing} hat den Fokus`, `document.activeElement === ${field(missing)}`);
        await tab.until(`Am Feld ${missing} steht ein Hinweis`, `${wordsAtField(missing)}.length > ${before.length}`);
        await assertNothingSent({ tab, readyRequests });

        await fill(tab, then);
        await buy(tab);
        assert.deepEqual(await confirmedPurchases(tab), [purchase()]);
      });
    });
  }

  test("Die Kartendaten sind unvollständig: Der Hinweis steht am Zahlungsfeld, nichts geht hinaus, und mit vollständiger Karte klappt der Kauf", async () => {
    await visit(STARTER_SEARCH, async ({ tab, readyRequests }) => {
      await shownOrder(tab);
      await cardAtStripe(tab, { complete: false });
      await fill(tab, { name: NAME, email: EMAIL, consent: true });
      await buy(tab);
      await tab.until("Der Hinweis von Stripe steht da", `${SHOWN}.messages.some((message) => message.includes(${JSON.stringify(CARD_INCOMPLETE)}))`);
      assert.equal(await tab.evaluate(`(${nearestToPaymentField})(${JSON.stringify(CARD_INCOMPLETE)})`), "IFRAME", "Der Hinweis steht nicht am Zahlungsfeld");
      await assertNothingSent({ tab, readyRequests });

      await cardAtStripe(tab, { complete: true });
      await buy(tab);
      assert.deepEqual(await confirmedPurchases(tab), [purchase()]);
    });
  });

  test("Der Server kann die Zustimmung nicht festhalten: Bei Stripe wird nicht bezahlt", async () => {
    await visit({ ...STARTER_SEARCH, ready: json(HTTP.badGateway, { error: "billing_unavailable" }) }, async ({ tab, readyRequests }) => {
      await shownOrder(tab);
      await fill(tab, { name: NAME, email: EMAIL, consent: true });
      await buy(tab);
      await tab.until("Stripe weiß, dass die Aktualisierung über den Server gescheitert ist", `window.__stripeAttrappe.serverUpdates.includes("error")`);
      await tab.settle();
      assert.equal(readyRequests.length, 1);
      assert.deepEqual((await seenByStripe(tab)).confirmations, []);
    });
  });

  test("Der Betrag ändert sich zwischen Klick und Bestätigung: Es wird nicht bezahlt, der neue Betrag und eine Meldung stehen da, erst ein zweiter Klick bezahlt ihn", async () => {
    const changed = { month: amount("5,15 €"), setup: amount("2,24 €"), today: amount("7,39 €") };
    await visit(STARTER_SEARCH, async ({ tab, answerWith }) => {
      assertAmounts(await shownOrder(tab), STARTER);
      await fill(tab, { name: NAME, email: EMAIL, consent: true });
      answerWith({ session: sessionOf(changed) });
      await buy(tab);
      await tab.until("Eine Meldung erklärt, warum noch nicht bezahlt ist", `window.__stripeAttrappe.serverUpdates.length === 1 && ${SHOWN}.messages.length > 0`);
      await tab.settle();
      assert.deepEqual((await seenByStripe(tab)).confirmations, [], "Stripe bucht einen Betrag ab, den der Käufer beim Klick nicht gesehen hat");
      assertAmounts(await tab.evaluate(SHOWN), changed);

      await buy(tab);
      assert.deepEqual(await confirmedPurchases(tab), [purchase({ total: changed.today.amount, serverUpdates: ["success", "success"] })]);
    });
  });
});

describe("/neu/app/bezahlen: Kaufen als angemeldeter Kunde ohne Abo", { skip: SKIP }, () => {
  test("Er sieht weder Name noch E-Mail als Feld und bezahlt mit der E-Mail seines Kontos, ohne dass Stripe einen Namen bekommt", async () => {
    await visit({ ...STARTER_SEARCH, subscription: WITHOUT_SUBSCRIPTION, checkout: checkoutReady(ACCOUNT_EMAIL) }, async ({ tab, readyRequests }) => {
      await shownOrder(tab);
      await fill(tab, { consent: true });
      const fields = await tab.evaluate(`[...document.querySelectorAll("main input")].filter((input) => input.checkVisibility()).map(({ type }) => type)`);
      assert.deepEqual(fields, ["checkbox"], "Außer dem Haken gibt es kein Feld");
      await buy(tab);
      assert.deepEqual(await confirmedPurchases(tab), [purchase({ email: ACCOUNT_EMAIL, name: null })]);
      assert.equal(readyRequests.length, 1);
      const { email = ACCOUNT_EMAIL, ...rest } = readyRequests[0].body;
      assert.deepEqual({ email, ...rest }, { email: ACCOUNT_EMAIL, sprache: "de", zustimmung: { fassung: CONSENT.fassung } });
    });
  });
});
