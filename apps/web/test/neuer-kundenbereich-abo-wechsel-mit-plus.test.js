import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  CANCELLED,
  DONE,
  HTTP,
  PERIOD_END_DAY,
  PHONE,
  PLAN_PRICES,
  RUNNING_SUBSCRIPTION,
  SHOWN,
  SKIP,
  json,
  pressWithKeyboard,
  runningSubscription,
  shownManagement,
  subscriptionWindow,
  upgradePreview,
  visibleControl,
} from "./bezahlseite.js";
import { bankAsksForApproval, finishApproval } from "./stripe-attrappe.js";

const BROWSER_LANGUAGE = Object.freeze({ de: "de-DE", en: "en-US" });
const PERIOD_END = 1_800_000_000;
const PLUS_DATE = 1_799_000_123;
const PRO_DATE = 1_799_000_456;
const FULL_PLUS_CENTS = 811;
const CREDIT_CENTS = 333;
const PLUS_CENTS_TODAY = 478;
const PRO_CENTS_TODAY = 698;
const PREVIEWS = Object.freeze({ plus: upgradePreview(PLUS_CENTS_TODAY, PLUS_DATE, CREDIT_CENTS), business: upgradePreview(PRO_CENTS_TODAY, PRO_DATE, CREDIT_CENTS) });

const BUTTON = Object.freeze({
  toPlus: { de: /^Jetzt für\s4,78\s€\szu Plus wechseln$/, en: /^Switch to Plus now for\s€4\.78$/ },
  toPro: { de: /^Jetzt für\s6,98\s€\szu Pro wechseln$/, en: /^Switch to Pro now for\s€6\.98$/ },
  downToPlus: { de: /^Zu Plus wechseln$/, en: /^Switch to Plus$/ },
  downToStarter: { de: /^Zu Starter wechseln$/, en: /^Switch to Starter$/ },
  stayOnPlus: { de: /^Bei Plus bleiben$/, en: /^Stay on Plus$/ },
  stayOnPro: { de: /^Bei Pro bleiben$/, en: /^Stay on Pro$/ },
});
const MINUTE_COUNT = /\d\s*(?:Minuten|minutes)/;
const CHANGES_PLAN = /wechseln$|bleiben$|^switch to|^stay on/i;

const STARTER_AT_TODAYS_PRICE = runningSubscription({ planSlug: "starter", priceCents: 511 });
const STARTER_AT_EARLIER_PRICE = runningSubscription({ planSlug: "starter", priceCents: 499 });
const PLUS_FIELDS = Object.freeze({ planSlug: "plus", priceCents: 811 });
const PRO_FIELDS = Object.freeze({ planSlug: "business", priceCents: 1031 });
const PLUS = runningSubscription(PLUS_FIELDS);
const PRO = runningSubscription(PRO_FIELDS);
const PLUS_THEN_STARTER = runningSubscription({ ...PLUS_FIELDS, scheduledChange: { planSlug: "starter", at: PERIOD_END } });
const PRO_THEN_PLUS = runningSubscription({ ...PRO_FIELDS, scheduledChange: { planSlug: "plus", at: PERIOD_END } });
const PAYMENT_REFUSED = json(HTTP.paymentRequired, { error: "payment_failed" });
const NEEDS_APPROVAL = json(HTTP.ok, { status: "requires_action", clientSecret: "pi_attrappe_secret_attrappe" });
const conflict = (error) => json(HTTP.conflict, { error });

const PLANS_FROM_PREVIOUS_SERVER = json(HTTP.ok, [
  { slug: "starter", name: "Starter", amountCents: 511, currency: "eur", cadence: "month", includedMinutes: 25, numberCount: 1, featured: false },
  { slug: "plus", name: "Plus", amountCents: 811, currency: "eur", cadence: "month", includedMinutes: 60, numberCount: 1, featured: true },
  { slug: "business", name: "Pro", amountCents: 1031, currency: "eur", cadence: "month", includedMinutes: 120, numberCount: 1, featured: false },
]);

const visitWindow = subscriptionWindow();
const visit = ({ lang = "de", ...given }, check) =>
  visitWindow({ subscription: RUNNING_SUBSCRIPTION, plans: PLAN_PRICES, preview: (plan) => PREVIEWS[plan], browserLanguage: BROWSER_LANGUAGE[lang], ...given }, check);

function leadsTo({ before, order, after, answer = DONE }) {
  let current = before;
  return {
    subscription: () => current,
    [order]() {
      current = after;
      return answer;
    },
  };
}

const usable = (pattern) => `${visibleControl(pattern)}?.disabled === false`;
const messageMatches = (pattern) => `${SHOWN}.messages.some((message) => ${pattern}.test(message))`;
const planButtons = ({ choices }) => choices.filter((label) => CHANGES_PLAN.test(label));
const offerText = (tab, pattern) => tab.evaluate(`${visibleControl(pattern)}.closest("section, dd").innerText.replace(/\\s+/g, " ")`);

async function look(tab, what, condition) {
  await tab.until(what, condition);
  return shownManagement(tab);
}

async function offered(tab, ...patterns) {
  const seen = await look(tab, `Diese Knöpfe stehen da: ${patterns.join(", ")}`, patterns.map(usable).join(" && "));
  const others = planButtons(seen).filter((label) => !patterns.some((pattern) => pattern.test(label)));
  assert.deepEqual(others, [], "Die Seite bietet einen Tarif an, der hier nicht passt");
  assert.ok(seen.overflow <= 0, `waagrechter Überlauf von ${seen.overflow} px`);
  return seen;
}

async function assertOffer(tab, pattern, expected) {
  const text = await offerText(tab, pattern);
  assert.deepEqual(expected.filter((part) => !text.includes(part)), [], `Im Angebot fehlt etwas (gesehen: ${text})`);
  assert.doesNotMatch(text, MINUTE_COUNT, "Das Angebot nennt eine Minutenzahl");
}

describe("/app, Fenster „Dein Abo“: Welche Tarife ein Kunde angeboten bekommt", { skip: SKIP }, () => {
  for (const { lang, size, plus, pro } of [
    { lang: "de", plus: ["Hermes Plus 2,5-mal so viel Gesprächszeit wie Starter, jeden Monat 8,11 €", "4,78 €"], pro: ["Hermes Pro 5-mal so viel Gesprächszeit wie Starter, jeden Monat 10,31 €", "6,98 €"] },
    { lang: "en", size: PHONE, plus: ["Hermes Plus 2.5 times as much talk time as Starter, every month €8.11", "€4.78"], pro: ["Hermes Pro 5 times as much talk time as Starter, every month €10.31", "€6.98"] },
  ]) {
    test(`Starter läuft (${lang}): Plus und Pro stehen da, jeder mit seiner Gesprächszeit im Vergleich zu Starter, seinem Monatspreis und seinem Betrag für heute, ohne Minutenzahl`, async () => {
      await visit({ lang, size, subscription: STARTER_AT_TODAYS_PRICE }, async ({ tab }) => {
        await offered(tab, BUTTON.toPlus[lang], BUTTON.toPro[lang]);
        for (const [pattern, expected] of [[BUTTON.toPlus[lang], plus], [BUTTON.toPro[lang], pro]]) {
          await assertOffer(tab, pattern, expected);
        }
      });
    });

    test(`Plus läuft (${lang}): Pro gibt es sofort, Starter zum Ende des bezahlten Monats, und bis dahin bleibt Plus`, async () => {
      await visit({ lang, size, subscription: PLUS }, async ({ tab }) => {
        await offered(tab, BUTTON.toPro[lang], BUTTON.downToStarter[lang]);
        const text = await offerText(tab, BUTTON.downToStarter[lang]);
        assert.ok(text.includes(PERIOD_END_DAY[lang]), `Es fehlt, ab wann Starter gilt (gesehen: ${text})`);
        assert.match(text, { de: /Bis dahin bleibt Plus/, en: /Until then you stay on Plus/ }[lang]);
      });
    });

    test(`Pro läuft (${lang}): Plus und Starter gibt es zum Ende des bezahlten Monats`, async () => {
      await visit({ lang, size, subscription: PRO }, async ({ tab }) => {
        await offered(tab, BUTTON.downToPlus[lang], BUTTON.downToStarter[lang]);
        const text = await offerText(tab, BUTTON.downToPlus[lang]);
        assert.ok(text.includes({ de: "8,11 €", en: "€8.11" }[lang]), `Der Monatspreis von Plus fehlt (gesehen: ${text})`);
      });
    });
  }

  for (const { lang, offer } of [
    { lang: "de", offer: "Dein neuer Monat beginnt heute, mit der vollen Gesprächszeit von Plus. Plus kostet 8,11 € im Monat, inklusive Mehrwertsteuer. Für das, was von deinem jetzigen Monat übrig ist, ziehen wir 3,33 € ab. Heute zahlst du 4,78 €." },
    { lang: "en", offer: "Your new month starts today, with the full talk time of Plus. Plus is €8.11 a month, VAT included. We take off €3.33 for what is left of your current month. Today you pay €4.78." },
  ]) {
    test(`Starter läuft (${lang}): Vor dem Klick auf Plus steht da, dass heute ein neuer Monat beginnt, was abgezogen wird und was der Kunde zahlt`, async () => {
      await visit({ lang }, async ({ tab }) => {
        await offered(tab, BUTTON.toPlus[lang], BUTTON.toPro[lang]);
        const text = (await offerText(tab, BUTTON.toPlus[lang])).replace(/\s/g, " ");
        assert.ok(text.includes(offer), `Im Angebot fehlt „${offer}“ (gesehen: ${text})`);
      });
    });
  }

  test("Starter läuft, und der bisherige Server nennt noch 60 und 120 Minuten: Das Angebot sagt trotzdem 2,5-mal so viel für Plus und 5-mal so viel für Pro, zum Preis vom Server und ohne Minutenzahl", async () => {
    await visit({ subscription: STARTER_AT_TODAYS_PRICE, plans: PLANS_FROM_PREVIOUS_SERVER }, async ({ tab }) => {
      await offered(tab, BUTTON.toPlus.de, BUTTON.toPro.de);
      for (const [pattern, expected] of [
        [BUTTON.toPlus.de, ["Hermes Plus 2,5-mal so viel Gesprächszeit wie Starter, jeden Monat 8,11 €", "mit der vollen Gesprächszeit von Plus."]],
        [BUTTON.toPro.de, ["Hermes Pro 5-mal so viel Gesprächszeit wie Starter, jeden Monat 10,31 €", "mit der vollen Gesprächszeit von Pro."]],
      ]) {
        await assertOffer(tab, pattern, expected);
      }
    });
  });

  test("Starter läuft, alle Minuten sind verbraucht: Es wird nichts abgezogen, und das Angebot nennt nur den vollen Preis", async () => {
    await visit({ preview: () => upgradePreview(FULL_PLUS_CENTS, PLUS_DATE, 0) }, async ({ tab }) => {
      const toPlus = /^Jetzt für\s8,11\s€\szu Plus wechseln$/;
      await look(tab, "Das Angebot für Plus steht da", usable(toPlus));
      const text = (await offerText(tab, toPlus)).replace(/\s/g, " ");
      const offer = "Dein neuer Monat beginnt heute, mit der vollen Gesprächszeit von Plus. Plus kostet 8,11 € im Monat, inklusive Mehrwertsteuer. Heute zahlst du 8,11 €.";
      assert.ok(text.includes(offer), `Im Angebot fehlt „${offer}“ (gesehen: ${text})`);
      assert.doesNotMatch(text, /ziehen wir/);
    });
  });

  for (const { lang, withVat } of [
    { lang: "de", withVat: "im Monat, inklusive Mehrwertsteuer" },
    { lang: "en", withVat: "a month, VAT included" },
  ]) {
    test(`Plus läuft (${lang}): Der neue Monatspreis enthält die Mehrwertsteuer, beim Wechsel nach oben und nach unten`, async () => {
      await visit({ lang, subscription: PLUS }, async ({ tab }) => {
        await offered(tab, BUTTON.toPro[lang], BUTTON.downToStarter[lang]);
        for (const pattern of [BUTTON.toPro[lang], BUTTON.downToStarter[lang]]) {
          const text = await offerText(tab, pattern);
          assert.ok(text.includes(withVat), `„${withVat}“ fehlt (gesehen: ${text})`);
        }
      });
    });
  }

  test("Pro läuft zum alten Preis von 7,99 €: Plus für 8,11 € wäre teurer und kleiner, also steht nur Starter da", async () => {
    await visit({ subscription: runningSubscription({ ...PRO_FIELDS, priceCents: 799 }) }, async ({ tab }) => {
      await offered(tab, BUTTON.downToStarter.de);
    });
  });

  test("Ein Kunde zahlt für seinen Tarif noch genau so viel, wie Starter neu kostet: Starter steht nicht da, denn er bekäme für dasselbe Geld weniger", async () => {
    await visit({ subscription: runningSubscription({ ...PLUS_FIELDS, priceCents: 511 }) }, async ({ tab }) => {
      await offered(tab, BUTTON.toPro.de);
    });
  });

  test("Plus läuft, Starter ist vorgemerkt: Es gibt nur „Bei Plus bleiben“, denn der Server nimmt vorher keinen anderen Wechsel an", async () => {
    await visit({ subscription: PLUS_THEN_STARTER }, async ({ tab }) => {
      await offered(tab, BUTTON.stayOnPlus.de);
    });
  });

  test("Die Vorschau für Plus scheitert (502): Pro steht trotzdem da", async () => {
    await visit({ preview: (plan) => (plan === "plus" ? json(HTTP.badGateway, { error: "billing_unavailable" }) : PREVIEWS[plan]) }, async ({ tab }) => {
      await offered(tab, BUTTON.toPro.de);
    });
  });
});

describe("/app, Fenster „Dein Abo“: Wechsel zu Plus und von Plus weg", { skip: SKIP }, () => {
  test("Von Starter zu Plus: Bestellt wird Plus mit seiner Vorschau, danach läuft Plus, und Pro lässt sich weiter bestellen", async () => {
    await visit(leadsTo({ before: RUNNING_SUBSCRIPTION, order: "upgrade", after: PLUS }), async ({ tab, upgradeRequests }) => {
      await offered(tab, BUTTON.toPlus.de, BUTTON.toPro.de);
      await pressWithKeyboard(tab, BUTTON.toPlus.de);
      const { title } = await look(tab, "Die Meldung sagt, dass Plus gilt", messageMatches(/^Plus gilt jetzt\./));
      assert.match(title, /\bPlus\b/);
      assert.deepEqual(upgradeRequests, [{ method: "POST", body: { plan: "plus", prorationDate: PLUS_DATE, creditCents: CREDIT_CENTS, liftsCancellation: false } }]);
      await offered(tab, BUTTON.toPro.de, BUTTON.downToStarter.de);
    });
  });

  test("Wer zu Plus wechselt, kann währenddessen nicht auch Pro bestellen", async () => {
    await visit(leadsTo({ before: RUNNING_SUBSCRIPTION, order: "upgrade", after: PLUS }), async ({ tab, upgradeRequests }) => {
      await offered(tab, BUTTON.toPlus.de, BUTTON.toPro.de);
      await tab.evaluate(`((plus, pro) => { plus.click(); pro.click(); })(${visibleControl(BUTTON.toPlus.de)}, ${visibleControl(BUTTON.toPro.de)})`);
      await look(tab, "Die Meldung sagt, dass Plus gilt", messageMatches(/^Plus gilt jetzt\./));
      assert.deepEqual(upgradeRequests.map(({ body }) => body.plan), ["plus"]);
    });
  });

  test("Von Plus zu Pro, die Zahlung scheitert (402): Die Meldung sagt, dass Plus bleibt", async () => {
    await visit({ subscription: PLUS, upgrade: PAYMENT_REFUSED }, async ({ tab }) => {
      await offered(tab, BUTTON.toPro.de, BUTTON.downToStarter.de);
      await pressWithKeyboard(tab, BUTTON.toPro.de);
      await look(tab, "Die Meldung sagt, dass Plus bleibt", messageMatches(/Zahlung hat nicht geklappt, Plus bleibt/));
    });
  });

  test("Von Starter zu Plus, während ein Gespräch läuft (409): Die Meldung sagt, dass es nach dem Auflegen geht, und Plus lässt sich dann bestellen", async () => {
    await visit({ upgrade: conflict("call_in_progress") }, async ({ tab }) => {
      await offered(tab, BUTTON.toPlus.de, BUTTON.toPro.de);
      await pressWithKeyboard(tab, BUTTON.toPlus.de);
      await look(tab, "Die Meldung nennt das laufende Gespräch", messageMatches(/Gerade läuft ein Gespräch.*nach dem Auflegen/));
      await offered(tab, BUTTON.toPlus.de, BUTTON.toPro.de);
    });
  });

  test("Von Starter zu Plus, der Kunde gibt die Zahlung bei der Bank nicht frei: Abgebrochen wird der Wechsel zu Plus", async () => {
    await visit({ upgrade: NEEDS_APPROVAL, abortUpgrade: DONE }, async ({ tab, abortRequests }) => {
      await offered(tab, BUTTON.toPlus.de, BUTTON.toPro.de);
      await pressWithKeyboard(tab, BUTTON.toPlus.de);
      await bankAsksForApproval(tab);
      await finishApproval(tab, { approved: false });
      await look(tab, "Die Meldung sagt, dass Starter bleibt", messageMatches(/nicht freigegeben, Starter bleibt/));
      assert.deepEqual(abortRequests, [{ method: "POST", body: { plan: "plus" } }]);
    });
  });

  test("Alter Tab, inzwischen läuft Pro, der Kunde klickt auf Plus (409): Die Meldung behauptet nicht, dass Starter bleibt", async () => {
    await visit(leadsTo({ before: RUNNING_SUBSCRIPTION, order: "upgrade", after: PRO, answer: conflict("upgrade_not_possible") }), async ({ tab }) => {
      await offered(tab, BUTTON.toPlus.de, BUTTON.toPro.de);
      await pressWithKeyboard(tab, BUTTON.toPlus.de);
      const { title } = await look(tab, "Die Meldung sagt, dass Pro bleibt", messageMatches(/nicht möglich, Pro bleibt/));
      assert.match(title, /\bPro\b/);
    });
  });

  test("Von Pro zu Plus: Vorgemerkt wird Plus, bis dahin bleibt Pro", async () => {
    await visit(leadsTo({ before: PRO, order: "downgrade", after: PRO_THEN_PLUS }), async ({ tab, downgradeRequests }) => {
      await offered(tab, BUTTON.downToPlus.de, BUTTON.downToStarter.de);
      await pressWithKeyboard(tab, BUTTON.downToPlus.de);
      const { text } = await look(tab, "Die Meldung sagt, dass der Wechsel zu Plus gespeichert ist", messageMatches(/Wechsel zu Plus ist gespeichert/));
      assert.match(text, /Ab dem 15\. Januar gilt Plus\. Bis dahin bleibt Pro\./);
      assert.deepEqual(downgradeRequests, [{ method: "POST", body: { plan: "plus", liftsCancellation: false } }]);
      await offered(tab, BUTTON.stayOnPro.de);
    });
  });

  test("„Bei Plus bleiben“: Der Wechsel zu Starter ist aufgehoben, Plus läuft weiter", async () => {
    await visit(leadsTo({ before: PLUS_THEN_STARTER, order: "keepPro", after: PLUS }), async ({ tab, keepProRequests }) => {
      await offered(tab, BUTTON.stayOnPlus.de);
      await pressWithKeyboard(tab, BUTTON.stayOnPlus.de);
      await look(tab, "Die Meldung sagt, dass Plus weiterläuft", messageMatches(/Wechsel zu Starter ist aufgehoben\. Plus läuft weiter/));
      assert.deepEqual(keepProRequests, [{ method: "POST", body: { plan: "plus" } }]);
    });
  });

  test("Pro läuft, Plus ist vorgemerkt, der Kunde öffnet das Kündigen: Die Seite sagt, dass die Kündigung den Wechsel zu Plus aufhebt", async () => {
    await visit({ search: "#kuendigen", subscription: PRO_THEN_PLUS }, async ({ tab }) => {
      await look(tab, "Der Hinweis steht da", `/hebt den Wechsel zu Plus auf.*läuft Pro weiter/.test(${SHOWN}.text)`);
    });
  });

  test("Gekündigtes Plus: Beide Angebote sagen vorher, dass der Wechsel die Kündigung aufhebt", async () => {
    await visit({ subscription: runningSubscription({ ...PLUS_FIELDS, ...CANCELLED }) }, async ({ tab }) => {
      await offered(tab, BUTTON.toPro.de, BUTTON.downToStarter.de);
      for (const pattern of [BUTTON.toPro.de, BUTTON.downToStarter.de]) assert.match(await offerText(tab, pattern), /hebt deine Kündigung auf/);
    });
  });
});

describe("/app, Fenster „Dein Abo“: Kunden zu einem früheren Preis", { skip: SKIP }, () => {
  test("Starter läuft zu einem früheren Preis mit anderen Minuten: Das Angebot nennt Preis, neuen Monat und Betrag, aber nicht, wie viel mehr Gesprächszeit es als Starter ist, denn für diesen Kunden wäre das falsch", async () => {
    await visit({ subscription: STARTER_AT_EARLIER_PRICE }, async ({ tab }) => {
      await offered(tab, BUTTON.toPlus.de, BUTTON.toPro.de);
      for (const [pattern, expected] of [
        [BUTTON.toPlus.de, ["Hermes Plus 8,11 €", "mit der vollen Gesprächszeit von Plus.", "Heute zahlst du 4,78 €."]],
        [BUTTON.toPro.de, ["Hermes Pro 10,31 €", "mit der vollen Gesprächszeit von Pro.", "Heute zahlst du 6,98 €."]],
      ]) {
        await assertOffer(tab, pattern, expected);
        assert.doesNotMatch(await offerText(tab, pattern), /-mal so viel|wie Starter/, "Das Angebot vergleicht die Gesprächszeit mit Starter");
      }
    });
  });

  test("Von Starter zum früheren Preis zu Plus zum heutigen: Danach steht bei Pro wieder, dass es 5-mal so viel Gesprächszeit wie Starter hat", async () => {
    await visit(leadsTo({ before: STARTER_AT_EARLIER_PRICE, order: "upgrade", after: PLUS }), async ({ tab }) => {
      await offered(tab, BUTTON.toPlus.de, BUTTON.toPro.de);
      await pressWithKeyboard(tab, BUTTON.toPlus.de);
      await look(tab, "Die Meldung sagt, dass Plus gilt", messageMatches(/^Plus gilt jetzt\./));
      await offered(tab, BUTTON.toPro.de, BUTTON.downToStarter.de);
      await assertOffer(tab, BUTTON.toPro.de, ["Hermes Pro 5-mal so viel Gesprächszeit wie Starter, jeden Monat 10,31 €"]);
    });
  });
});
