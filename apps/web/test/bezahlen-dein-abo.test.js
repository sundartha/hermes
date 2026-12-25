import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  CANCELLED,
  DESKTOP,
  HTTP,
  PAID_INVOICES,
  PAYMENT_OPEN,
  PERIOD_END_DAY,
  PHONE,
  PLANS,
  PLAN_PRICES,
  PRO_UNTIL_STARTER,
  RUNNING_SUBSCRIPTION,
  SHOWN,
  SKIP,
  json,
  paymentPage,
  runningSubscription,
  shownManagement,
  upgradePreview,
  visibleControl,
} from "./bezahlseite.js";
import { colorBytes, tooSmall } from "./lesbarkeit.js";
import { isShown, shownText } from "./neue-seite-im-browser.js";
import { HALF, assertReadable, inPage, inScope, nameOf } from "./startseite-im-browser.js";

const SMALL_DESKTOP = Object.freeze({ width: 1001, height: 640 });
const TABLET_SIDEWAYS = Object.freeze({ width: 1024, height: 768 });
const COMMON_PHONE = Object.freeze({ width: 390, height: 844 });
const BROWSER_LANGUAGE = Object.freeze({ de: "de-DE", en: "en-US" });
const LANGUAGES = Object.keys(BROWSER_LANGUAGE);
const MIN_TOUCH_PX = 44;
const BARS_OF_PRO = 4;
const UPGRADE_CENTS = 355;
const PREVIEW_DATE = 1_799_000_123;
const DUE_CENTS = PAYMENT_OPEN.invoices[0].dueCents;
const SETUP_ID = "seti_attrappe";
const LEFT_WAITING = null;
const MOST_TRIES = 100;
const CONFIRM_REQUEST = /\/payment-method\/confirm$/;

const ROWS = Object.freeze({
  plan: { de: "Tarif", en: "Plan" },
  method: { de: "Zahlungsmittel", en: "Payment method" },
  invoices: { de: "Rechnungen", en: "Invoices" },
  cancel: { de: "Kündigen", en: "Cancel" },
});
const TO_STARTER = Object.freeze({ de: /^Zu Starter wechseln$/i, en: /^Switch to Starter$/i });
const TO_PRO = Object.freeze({ de: /^Jetzt für\s3,55\s€\szu Pro wechseln$/i, en: /^Switch to Pro now for\s€3\.55$/i });
const ANY_CHANGE = /^(?:(?:Zahlungsmittel )?(?:ändern|hinterlegen)|(?:change|add)(?: payment method)?)$/i;
const CHANGE_METHOD = Object.freeze({ de: "Zahlungsmittel ändern", en: "Change payment method" });
const CHANGE = Object.freeze({ de: "Ändern", en: "Change" });
const SAVE = /^Zahlungsmittel speichern$/i;
const ABORT = /^Abbrechen$/i;
const CANCEL_NOW = /^Jetzt kündigen$/i;
const STAY_ON_PRO = /^Bei Pro bleiben$/i;
const OPEN_CANCEL = /^Verträge hier kündigen$/i;
const STARTER_PRICE = Object.freeze({ de: "5,11 €", en: "€5.11" });
const PRO_PRICE_ALONE = Object.freeze({ de: /^10,31 €(?: im Monat)?$/, en: /^€10\.31(?: a month)?$/ });
const DUE_AMOUNT = Object.freeze({ de: "6,12 €", en: "€6.12" });
const TAX = Object.freeze({ de: /Steuer/i, en: /\btax\b/i });
const CANCELLATION = Object.freeze({ de: /Kündigung/i, en: /cancellation/i });

const visitPaymentSite = paymentPage("bezahlen-dein-abo-");
const visit = ({ lang = "de", ...given }, check) =>
  visitPaymentSite(
    {
      subscription: RUNNING_SUBSCRIPTION,
      state: json(HTTP.forbidden, { error: "tenant_not_active" }),
      plans: PLAN_PRICES,
      preview: upgradePreview(UPGRADE_CENTS, PREVIEW_DATE),
      setup: json(HTTP.ok, { clientSecret: `${SETUP_ID}_secret_attrappe` }),
      browserLanguage: BROWSER_LANGUAGE[lang],
      ...given,
    },
    check,
  );
const managed = (subscription) => runningSubscription({ invoices: PAID_INVOICES, ...subscription });
const PRO_FIELDS = Object.freeze({ planSlug: "business", priceCents: 999 });
const PRO = managed(PRO_FIELDS);
const UNPAID = managed(PAYMENT_OPEN);
const UNPAID_WITHOUT_KEY = managed({ ...PAYMENT_OPEN, publishableKey: null });

function labelOf(wording) {
  return inScope("*").find((element) => element.children.length === 0 && shownText(element) === wording) ?? null;
}

function rowOf(wording) {
  let row = labelOf(wording);
  while (row && ![...row.querySelectorAll("button, a")].some(isShown)) row = row.parentElement;
  return row;
}

function around(boxes) {
  const edge = (name, pick) => pick(...boxes.map((box) => box[name]));
  return { left: edge("left", Math.min), right: edge("right", Math.max), top: edge("top", Math.min), bottom: edge("bottom", Math.max) };
}

function partsOfRow(wording) {
  const row = rowOf(wording);
  if (!row) return null;
  const label = labelOf(wording);
  const controls = [...row.querySelectorAll("button, a")].filter(isShown);
  const details = [];
  const walker = document.createTreeWalker(row, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const { parentElement: parent, data } = walker.currentNode;
    if (!data.trim() || !isShown(parent) || label.contains(parent) || controls.some((control) => control.contains(parent))) continue;
    const range = document.createRange();
    range.selectNodeContents(walker.currentNode);
    details.push(...range.getClientRects());
  }
  return { label: around([label.getBoundingClientRect()]), details: around(details), controls: around(controls.map((control) => control.getBoundingClientRect())) };
}

function planBars(button) {
  const LONGEST_BAR_PX = 40;
  const box = button.closest("section");
  const bars = [...box.querySelectorAll("*")].filter((element) => {
    const { width, height } = element.getBoundingClientRect();
    const isPainted = colorBytes(getComputedStyle(element).backgroundColor).at(-1) > 0;
    return isShown(element) && element.children.length === 0 && !element.textContent.trim() && isPainted && width <= LONGEST_BAR_PX && width > height;
  });
  return { count: bars.length, lines: new Set(bars.map((bar) => Math.round(bar.getBoundingClientRect().top))).size };
}

function touchTargets() {
  const targets = inScope("button, a[href$='/pdf']").map((element) => ({ name: nameOf(element), box: element.getBoundingClientRect() }));
  const overlap = (one, other) => Math.min(one.right, other.right) - Math.max(one.left, other.left) > 1 && Math.min(one.bottom, other.bottom) - Math.max(one.top, other.top) > 1;
  return {
    names: targets.map(({ name }) => name),
    heights: targets.map(({ name, box }) => ({ name, height: box.height })),
    overlapping: targets.flatMap((one, index) => targets.slice(index + 1).filter((other) => overlap(one.box, other.box)).map((other) => `${one.name} und ${other.name}`)),
  };
}

function openPaymentBox() {
  const heading = [...document.querySelectorAll("main h2, main h3")].find((element) => isShown(element) && /Zahlung.{0,40}(?:nicht geklappt|offen)|payment.{0,40}(?:due|not|open)/i.test(shownText(element)));
  return heading?.closest("section") ?? null;
}

function seenInOpenPaymentBox() {
  const box = openPaymentBox();
  if (!box) return null;
  return {
    text: shownText(box),
    buttons: [...box.querySelectorAll("button")].filter(isShown).map(shownText),
    contact: [...box.querySelectorAll("a[href^='mailto:kontakt@sundartha.com']")].filter(isShown).length,
  };
}

const inAbo = (call) => inPage(call, { scope: "main", functions: [colorBytes, labelOf, rowOf, around, partsOfRow, planBars, touchTargets, openPaymentBox, seenInOpenPaymentBox] });
const row = (which, lang = "de") => `rowOf(${JSON.stringify(ROWS[which][lang])})`;
const shownButtonIn = (area) => `[...(${area}?.querySelectorAll("button") ?? [])].find(isShown)`;
const isUsable = (pattern) => `(${visibleControl(pattern)}?.matches(":enabled") ?? false)`;
const clickEveryChangeButton = `[...document.querySelectorAll("main button")].filter((button) => button.checkVisibility() && ${ANY_CHANGE}.test(button.innerText.trim())).forEach((button) => button.click())`;

async function buttonThere(tab, pattern) {
  await tab.until(`Der Knopf ${pattern} steht da`, isUsable(pattern));
  await tab.settle();
}

async function spokenName(tab, element) {
  const { result } = await tab.cdp("Runtime.evaluate", { expression: element });
  assert.ok(result.objectId, `Kein solches Element auf der Seite: ${element}`);
  const { nodes } = await tab.cdp("Accessibility.getPartialAXTree", { objectId: result.objectId, fetchRelatives: false });
  return nodes[0].name.value;
}

describe("/neu/app/bezahlen: Der Wechsel zu Starter ist eine Zeile in der Liste des Abos", { skip: SKIP }, () => {
  for (const lang of LANGUAGES) {
    test(`Pro läuft (${lang}): „${ROWS.plan[lang]}“ steht in derselben Liste wie Zahlungsmittel, Rechnungen und Kündigen und nennt vor dem Klick Preis, Tag und Steuer`, async () => {
      await visit({ lang, subscription: PRO }, async ({ tab, downgradeRequests }) => {
        await buttonThere(tab, TO_STARTER[lang]);
        const text = await tab.evaluate(inAbo(`${row("plan", lang)} && shownText(${row("plan", lang)})`));
        assert.ok(text, `Die Zeile „${ROWS.plan[lang]}“ fehlt`);
        assert.equal(await tab.evaluate(inAbo(`${row("plan", lang)}.contains(${visibleControl(TO_STARTER[lang])})`)), true, `Der Knopf zum Wechseln steht nicht in der Zeile „${ROWS.plan[lang]}“`);
        for (const other of ["method", "invoices", "cancel"]) {
          assert.equal(await tab.evaluate(inAbo(`${row("plan", lang)}.parentElement === ${row(other, lang)}?.parentElement`)), true, `„${ROWS.plan[lang]}“ und „${ROWS[other][lang]}“ stehen nicht in derselben Liste`);
        }
        assert.ok(text.includes(STARTER_PRICE[lang]), `Der Monatspreis von Starter fehlt (gesehen: ${text})`);
        assert.ok(text.includes(PERIOD_END_DAY[lang]), `Es fehlt, ab wann Starter gilt (gesehen: ${text})`);
        assert.match(text, TAX[lang], "Der Steuerhinweis fehlt");
        assert.doesNotMatch(text, CANCELLATION[lang], "Ohne Kündigung gibt es nichts aufzuheben");
        assert.deepEqual(downgradeRequests, []);
      });
    });

    test(`Pro ist gekündigt (${lang}): Die Zeile „${ROWS.plan[lang]}“ sagt vor dem Klick, dass der Wechsel die Kündigung aufhebt`, async () => {
      await visit({ lang, subscription: managed({ ...PRO_FIELDS, ...CANCELLED }) }, async ({ tab }) => {
        await buttonThere(tab, TO_STARTER[lang]);
        const text = await tab.evaluate(inAbo(`${row("plan", lang)} && shownText(${row("plan", lang)})`));
        assert.ok(text, `Die Zeile „${ROWS.plan[lang]}“ fehlt`);
        assert.match(text, CANCELLATION[lang]);
      });
    });
  }

  for (const [what, given, reach] of [
    ["Starter läuft", {}, (tab) => buttonThere(tab, TO_PRO.de)],
    ["Starter ist schon vorgemerkt", { subscription: managed(PRO_UNTIL_STARTER) }, (tab) => buttonThere(tab, STAY_ON_PRO)],
    [
      "Der Preis von Starter lädt nicht",
      { subscription: PRO, plans: json(HTTP.serverError, { error: "internal" }) },
      (tab) => tab.until("Die Seite hat nach den Preisen gefragt", `performance.getEntriesByType("resource").some(({ name }) => new URL(name).pathname === ${JSON.stringify(PLANS)})`),
    ],
  ]) {
    test(`${what}: In der Liste steht keine leere Zeile „Tarif“`, async () => {
      await visit(given, async ({ tab }) => {
        await reach(tab);
        await shownManagement(tab);
        assert.equal(await tab.evaluate(inAbo(`labelOf("Tarif") !== null`)), false);
      });
    });
  }
});

describe("/neu/app/bezahlen: Aufbau der Zeilen in „Dein Abo“", { skip: SKIP }, () => {
  const middle = ({ top, bottom }) => (top + bottom) / HALF;
  const isBeside = (one, other) => one.top < other.bottom && other.top < one.bottom;

  async function eachRow(size, check) {
    for (const lang of LANGUAGES) {
      await visit({ lang, size, subscription: PRO }, async ({ tab }) => {
        await buttonThere(tab, TO_STARTER[lang]);
        for (const [which, wording] of Object.entries(ROWS)) {
          const parts = await tab.evaluate(inAbo(`partsOfRow(${JSON.stringify(wording[lang])})`));
          assert.ok(parts, `Die Zeile „${wording[lang]}“ fehlt`);
          check(which, parts, `„${wording[lang]}“, ${size.width} px: ${JSON.stringify(parts)}`);
        }
      });
    }
  }

  for (const size of [DESKTOP, SMALL_DESKTOP]) {
    test(`${size.width} px breit: Bezeichnung, Angabe und Knopf stehen in jeder Zeile nebeneinander`, async () => {
      await eachRow(size, (which, { label, details, controls }, seen) => {
        assert.ok(label.right <= details.left && isBeside(label, details), `Die Angabe steht nicht rechts neben der Bezeichnung. ${seen}`);
        assert.ok(details.right <= controls.left && isBeside(details, controls), `Knopf oder Verweis steht nicht rechts neben der Angabe. ${seen}`);
      });
    });
  }

  for (const size of [COMMON_PHONE, PHONE]) {
    test(`${size.width} px breit: Bezeichnung, Angabe und Knopf stehen in jeder Zeile untereinander, bei den Rechnungen die Liste unter der Bezeichnung`, async () => {
      await eachRow(size, (which, { label, details, controls }, seen) => {
        assert.ok(middle(label) < details.top, `Die Angabe steht nicht unter der Bezeichnung. ${seen}`);
        if (which !== "invoices") assert.ok(details.bottom < middle(controls), `Der Knopf steht nicht unter der Angabe. ${seen}`);
      });
    });
  }
});

describe("/neu/app/bezahlen: Der Kasten für Pro", { skip: SKIP }, () => {
  for (const { lang, size } of [{ lang: "de", size: DESKTOP }, { lang: "en", size: COMMON_PHONE }]) {
    test(`Starter läuft (${lang}, ${size.width} px): Der Kasten zeigt vier Mengenbalken, den Monatspreis aus /api/plans für sich und den Knopf mit dem Betrag für heute`, async () => {
      await visit({ lang, size }, async ({ tab }) => {
        await buttonThere(tab, TO_PRO[lang]);
        const button = visibleControl(TO_PRO[lang]);
        assert.deepEqual(await tab.evaluate(inAbo(`planBars(${button})`)), { count: BARS_OF_PRO, lines: 1 }, "Es stehen nicht vier Mengenbalken in einer Reihe da");
        const texts = await tab.evaluate(inAbo(`[...${button}.closest("section").querySelectorAll("*")].filter(isShown).map(shownText)`));
        assert.ok(texts.some((text) => PRO_PRICE_ALONE[lang].test(text)), `Der Monatspreis von Pro steht nicht für sich da, höchstens im Fließtext (gesehen: ${texts.join(" | ")})`);
      });
    });
  }
});

describe("/neu/app/bezahlen: Der Kasten zur offenen Zahlung hilft gleich weiter", { skip: SKIP }, () => {
  const seenBox = async (tab) => {
    await shownManagement(tab);
    const box = await tab.evaluate(inAbo("seenInOpenPaymentBox()"));
    assert.ok(box, "Der Kasten zur offenen Zahlung fehlt");
    return box;
  };

  for (const lang of LANGUAGES) {
    test(`${lang}: Er nennt den Betrag und hat selbst den Knopf „${CHANGE_METHOD[lang]}“`, async () => {
      await visit({ lang, subscription: UNPAID }, async ({ tab }) => {
        const { text, buttons } = await seenBox(tab);
        assert.ok(text.includes(DUE_AMOUNT[lang]), `Der offene Betrag fehlt (gesehen: ${text})`);
        assert.deepEqual(buttons, [CHANGE_METHOD[lang]]);
      });
    });
  }

  for (const [where, area] of [["im Kasten", "openPaymentBox()"], ["in der Liste", row("method")]]) {
    const startButton = shownButtonIn(area);

    test(`Knopf ${where}: Auch bei Doppelklick und Klick auf den anderen Knopf öffnet sich nur ein Zahlungsfeld, das neue Zahlungsmittel wird einmal übernommen, und die Zahlung ist beglichen`, async () => {
      let current = UNPAID;
      const confirmMethod = () => {
        current = managed({ paymentMethod: { type: "card", last4: "5555" } });
        return LEFT_WAITING;
      };
      await visit({ subscription: () => current, confirmMethod }, async ({ tab, setupRequests, methodRequests }) => {
        await shownManagement(tab);
        assert.equal(await tab.evaluate(inAbo(`((button) => { button?.click(); button?.click(); return Boolean(button); })(${startButton})`)), true, `Der Knopf ${where} fehlt`);
        await tab.evaluate(clickEveryChangeButton);
        await tab.until("Das Zahlungsfeld und der Knopf zum Speichern stehen da", `${SHOWN}.paymentFields > 0 && ${isUsable(SAVE)}`);
        await tab.evaluate(clickEveryChangeButton);
        await tab.settle();
        assert.equal(await tab.evaluate(`${SHOWN}.paymentFields`), 1, "Es steht mehr als ein Zahlungsfeld da");
        assert.equal(setupRequests.length, 1, "Bei Stripe beginnt mehr als eine Einrichtung");

        const held = tab.hold(CONFIRM_REQUEST);
        await tab.evaluate(`${visibleControl(SAVE)}.click()`);
        for (let tries = 0; held.count() === 0 && tries < MOST_TRIES; tries += 1) await tab.settle();
        assert.equal(held.count(), 1, "Der Auftrag ist nicht unterwegs, der Test misst nichts");
        await tab.evaluate(clickEveryChangeButton);
        await tab.settle();
        assert.equal(setupRequests.length, 1, "Während der Auftrag läuft, beginnt eine zweite Einrichtung");
        held.release();

        await tab.until("Das Abo ist wieder aktiv", `/\\baktiv\\b/i.test(${SHOWN}.text)`);
        await shownManagement(tab);
        assert.equal(await tab.evaluate(inAbo("openPaymentBox() === null")), true, "Der Kasten zur offenen Zahlung steht noch da");
        assert.deepEqual(methodRequests, [{ method: "POST", body: { setupIntentId: SETUP_ID, announcedCents: DUE_CENTS } }]);
      });
    });

    test(`Knopf ${where}, dann „Abbrechen“: Der Fokus steht wieder auf einem Knopf zum Ändern, und beide Knöpfe sind wieder da`, async () => {
      await visit({ subscription: UNPAID }, async ({ tab, methodRequests }) => {
        await shownManagement(tab);
        assert.equal(await tab.evaluate(inAbo(`((button) => { button?.focus(); button?.click(); return Boolean(button); })(${startButton})`)), true, `Der Knopf ${where} fehlt`);
        await tab.until("Das Zahlungsfeld und der Knopf zum Speichern stehen da", `${SHOWN}.paymentFields === 1 && ${isUsable(SAVE)}`);
        await tab.evaluate(`${visibleControl(ABORT)}.click()`);
        const { buttons } = await seenBox(tab);
        assert.deepEqual(buttons, [CHANGE_METHOD.de]);
        assert.equal(await tab.evaluate(inAbo(`Boolean(${shownButtonIn(row("method"))})`)), true, "Der Knopf in der Liste fehlt");
        assert.match(await tab.evaluate("document.activeElement.innerText"), ANY_CHANGE, "Wer mit der Tastatur bedient, verliert nach dem Abbrechen seine Stelle");
        assert.deepEqual(methodRequests, []);
      });
    });
  }

  test("Ohne veröffentlichbaren Schlüssel nennt der Kasten den Betrag und statt des Knopfs den Kontakt", async () => {
    await visit({ subscription: UNPAID_WITHOUT_KEY }, async ({ tab }) => {
      const { text, buttons, contact } = await seenBox(tab);
      assert.ok(text.includes(DUE_AMOUNT.de), `Der offene Betrag fehlt (gesehen: ${text})`);
      assert.deepEqual(buttons, []);
      assert.equal(contact, 1, "Im Kasten fehlt der Kontakt");
    });
  });

  test("Ist nichts fällig (etwa bei pausiertem Abo), hat der Kasten keinen Knopf, sondern den Kontakt", async () => {
    await visit({ subscription: managed({ ...PAYMENT_OPEN, invoices: PAID_INVOICES }) }, async ({ tab }) => {
      const { buttons, contact } = await seenBox(tab);
      assert.deepEqual(buttons, [], "Ein neues Zahlungsmittel hilft hier nicht, der Knopf verspricht es aber");
      assert.equal(contact, 1, "Im Kasten fehlt der Kontakt");
    });
  });
});

describe("/neu/app/bezahlen: Der Knopf beim Zahlungsmittel ist kurz beschriftet und wird vollständig vorgelesen", { skip: SKIP }, () => {
  for (const lang of LANGUAGES) {
    test(`${lang}: Zu sehen ist „${CHANGE[lang]}“, vorgelesen wird „${CHANGE_METHOD[lang]}“`, async () => {
      await visit({ lang }, async ({ tab }) => {
        await shownManagement(tab);
        const button = shownButtonIn(row("method", lang));
        assert.equal(await tab.evaluate(inAbo(`shownText(${button})`)), CHANGE[lang]);
        assert.equal(await spokenName(tab, inAbo(button)), CHANGE_METHOD[lang]);
      });
    });
  }

  test("Ist noch kein Zahlungsmittel hinterlegt, sagt auch der vorgelesene Name „hinterlegen“", async () => {
    await visit({ subscription: runningSubscription({ paymentMethod: null }) }, async ({ tab }) => {
      await shownManagement(tab);
      assert.match(await spokenName(tab, inAbo(shownButtonIn(row("method")))), /hinterlegen/i);
    });
  });
});

describe("/neu/app/bezahlen: In „Dein Abo“ ist alles groß genug zum Lesen und Antippen", { skip: SKIP }, () => {
  const fieldOpen = async (tab) => {
    await buttonThere(tab, ANY_CHANGE);
    await tab.evaluate(`${visibleControl(ANY_CHANGE)}.click()`);
    await tab.until("Das Zahlungsfeld und der Knopf zum Speichern stehen da", `${SHOWN}.paymentFields === 1 && ${isUsable(SAVE)}`);
  };
  const STATES = [
    { what: "Starter läuft, mit Angebot für Pro", subscription: managed(), reach: (tab) => buttonThere(tab, TO_PRO.de) },
    { what: "Pro läuft, mit Wechsel zu Starter", subscription: PRO, reach: (tab) => buttonThere(tab, TO_STARTER.de) },
    { what: "Pro ist gekündigt", subscription: managed({ ...PRO_FIELDS, ...CANCELLED }), reach: (tab) => buttonThere(tab, TO_STARTER.de) },
    { what: "Starter ist vorgemerkt", subscription: managed(PRO_UNTIL_STARTER), reach: (tab) => buttonThere(tab, STAY_ON_PRO) },
    { what: "Eine Zahlung ist offen", subscription: UNPAID, reach: (tab) => buttonThere(tab, OPEN_CANCEL) },
    { what: "Eine Zahlung ist offen, der Schlüssel für Stripe fehlt", subscription: UNPAID_WITHOUT_KEY, reach: (tab) => buttonThere(tab, OPEN_CANCEL) },
    { what: "Das Zahlungsfeld ist offen", subscription: UNPAID, reach: fieldOpen },
    { what: "Der Kündigungsbereich ist offen", subscription: PRO, search: "#kuendigen", reach: (tab) => buttonThere(tab, CANCEL_NOW) },
  ];

  for (const { what, reach, ...given } of STATES) {
    test(`${what}: Jeder Knopf und jedes PDF ist mindestens ${MIN_TOUCH_PX} px hoch, und keines liegt auf einem anderen`, async () => {
      for (const size of [PHONE, COMMON_PHONE, TABLET_SIDEWAYS, DESKTOP]) {
        await visit({ ...given, size }, async ({ tab }) => {
          await reach(tab);
          await tab.settle();
          const { names, heights, overlapping } = await tab.evaluate(inAbo("touchTargets()"));
          assert.ok(names.filter((name) => /PDF/.test(name)).length === PAID_INVOICES.length && names.length > PAID_INVOICES.length, `Knöpfe oder PDF-Verweise fehlen, der Test misst nichts: ${names.join(" | ")}`);
          assert.deepEqual(heights.filter(({ height }) => height < MIN_TOUCH_PX), [], `${size.width} px: zu niedrig`);
          assert.deepEqual(overlapping, [], `${size.width} px: liegen übereinander`);
        });
      }
    });

    test(`${what}: Am Rechner ist die Schrift groß genug und kein Text abgeschnitten oder verdeckt`, async () => {
      for (const size of [SMALL_DESKTOP, TABLET_SIDEWAYS, DESKTOP]) {
        await visit({ ...given, size }, async ({ tab }) => {
          await reach(tab);
          await tab.settle();
          const seen = await tab.evaluate(inAbo("whatIsShown()"));
          assertReadable(seen, `${what}, ${size.width} px`);
          assert.deepEqual(tooSmall(seen.texts), [], `${size.width} px: Diese Texte sind zu klein`);
        });
      }
    });
  }
});
