import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { uhrVorstellen } from "../../../test/helpers/test-uhr.js";
import {
  ACCOUNT_PAGE, ANONYMOUS, CANCELLED, DONE, HTTP, NOT_ACTIVATED, OWN_SUBSCRIPTION, PAYMENT_OPEN, RUNNING_SUBSCRIPTION, SHOWN, SKIP, STORAGE_LOCKED, WITHOUT_SUBSCRIPTION,
  accountMatching, assertMessageWithContact, assertNoOrder, atSignIn, json, openedManagement, paymentPage, runningSubscription, shownManagement, shownOrder, visibleControl,
} from "./bezahlseite.js";
import { NO_SHEET } from "./neuer-kundenbereich-blatt.js";
import { ONE_MINUTE_MS, cardSays } from "./neuer-kundenbereich-im-browser.js";
import { ZEITGRENZE_MS } from "./neuer-kundenbereich-nach-kauf.js";

const PAYMENT_PAGE = "/app/bezahlen";
const PAGE_BEFORE = "/impressum";
const CANCEL_ADDRESSES = [`${ACCOUNT_PAGE}#kuendigen`, `${PAYMENT_PAGE}#kuendigen`];
const PORTAL_ADDRESSES = [`${ACCOUNT_PAGE}#kundenportal`, `${ACCOUNT_PAGE}#abrechnung`, `${PAYMENT_PAGE}#kundenportal`];
const BROWSER_LANGUAGE = Object.freeze({ de: "de-DE", en: "en-US" });
const CANCEL_NOW = /^(?:Jetzt kündigen|Cancel now)$/i;
const NO_SUBSCRIPTION = Object.freeze({ de: /kein laufendes Abo/i, en: /no (?:running |active |current )?subscription|not have an? (?:running |active |current )?subscription/i });
const NOT_ACTIVATED_YET = "noch nicht freigeschaltet";
const LONG_ENOUGH_FOR_A_LOOP_MS = 1500;
const STILL_REMEMBERED_MINUTES = 14;
const FORGOTTEN_MINUTES = 16;
const SETUP_ID = "seti_attrappe";
const NEW_CARD = "5555";
const BACK_FROM_STRIPE = `setup_intent=${SETUP_ID}&setup_intent_client_secret=${SETUP_ID}_secret_attrappe&redirect_status=succeeded&angekuendigt=0`;
const LOW_PHONE = Object.freeze({ width: 390, height: 600 });
const LOADS_SLOW_IMAGE = `document.addEventListener("DOMContentLoaded", () => { new Image().src = "/api/self-service/billing/status"; });`;
const CANCEL_LINK = `[...document.querySelectorAll("footer a")].find((link) => link.checkVisibility() && link.innerText.trim() === "Verträge hier kündigen")`;

const ACCOUNT_KNOWS_NONE = (language) => accountMatching(WITHOUT_SUBSCRIPTION, language);
const ACCOUNT_IS_ACTIVE = (language) => accountMatching(RUNNING_SUBSCRIPTION, language);
const STATE_BROKEN = json(HTTP.serverError, { error: "internal" });
const ACCOUNT_DISAGREES = [["kennt das Konto kein Abo und keine Nummer", ACCOUNT_KNOWS_NONE], ["ist das Konto noch nicht freigeschaltet (403)", NOT_ACTIVATED], ["lässt sich der Kontostand nicht laden (500)", STATE_BROKEN]];
const SIGNED_OUT = Object.freeze({ subscription: ANONYMOUS, state: ANONYMOUS });
const SIGNED_IN = Object.freeze({ subscription: RUNNING_SUBSCRIPTION, state: undefined });
const ALREADY_SUBSCRIBED = json(HTTP.conflict, { error: "subscription_exists", zustand: "aktiv" });

const visitSite = paymentPage("neuer-kundenbereich-adressen-");

const startsOnPageBefore = (given, check) => visitSite({ page: PAGE_BEFORE, subscription: RUNNING_SUBSCRIPTION, testuhr: true, ...given }, check);

const comesTo = (address, given, check) =>
  startsOnPageBefore(given, async (visit) => {
    await visit.tab.open(address);
    await check(visit);
  });

const cancelAreaIsOpen = `Boolean(${visibleControl(CANCEL_NOW)})`;
const timesLoaded = (tab, page) => tab.requests.filter((url) => new URL(url).pathname.replace(/\/$/, "") === page).length;

async function shownCancelArea(tab) {
  await tab.until("Der Kündigungsbereich ist offen", cancelAreaIsOpen);
  return shownManagement(tab);
}

async function shownWithoutCancelArea(tab) {
  await shownManagement(tab);
  assert.equal(await tab.evaluate(cancelAreaIsOpen), false, "Der Kündigungsbereich ist offen, obwohl der Kunde nur sein Abo sehen will");
}

async function closeWindow(tab) {
  await tab.press("Escape");
  await tab.until("Das Fenster ist zu", NO_SHEET);
}

function heldBack(reply) {
  const { promise: released, resolve: release } = Promise.withResolvers();
  const { promise: asked, resolve: noteAsked } = Promise.withResolvers();
  const answer = async () => {
    noteAsked();
    await released;
    return reply();
  };
  return { answer, asked, release };
}

async function closeWhileLoading(tab, { asked, release }) {
  await asked;
  await tab.until("Das Fenster ist offen und lädt noch", `!(${NO_SHEET})`);
  await closeWindow(tab);
  release();
}

async function staysClosed(tab) {
  await tab.until("Die Karte zeigt das Abo", cardSays("Verwalten"));
  await uhrVorstellen(tab, LONG_ENOUGH_FOR_A_LOOP_MS);
  assert.equal(await tab.evaluate(`location.pathname.replace(/\\/$/, "")`), ACCOUNT_PAGE);
  assert.equal(await tab.evaluate(NO_SHEET), true, "Das Fenster öffnet ein zweites Mal, obwohl der Kunde nur /app aufruft");
}

async function comesToRestOn(tab, page, { mostLoads }) {
  await uhrVorstellen(tab, LONG_ENOUGH_FOR_A_LOOP_MS);
  assert.equal(await tab.evaluate(`location.pathname.replace(/\\/$/, "")`), page, "Der Browser kommt nicht zur Ruhe");
  for (const [address, most] of Object.entries(mostLoads)) {
    const loaded = timesLoaded(tab, address);
    assert.ok(loaded <= most, `${address} wurde ${loaded}-mal geladen, erlaubt ist ${most}-mal`);
  }
}

function assertLinkToCancelPage(seen) {
  assert.ok(seen.links.some(({ href }) => new URL(href).pathname === "/kuendigen"), `Der Verweis auf /kuendigen fehlt (gesehen: ${seen.links.map(({ href }) => href).join(" | ")})`);
}

describe("Kundenbereich: Alte Adressen öffnen Abo und Kündigen auf /app", { skip: SKIP }, () => {
  for (const address of [...CANCEL_ADDRESSES, `${PAYMENT_PAGE}?tarif=starter#kuendigen`]) {
    test(`${address} mit laufendem Abo: Auf /app ist der Kündigungsbereich offen, gekündigt ist noch nichts, und „Zurück“ führt auf die Seite davor`, { timeout: ZEITGRENZE_MS }, async () => {
      await comesTo(address, {}, async ({ tab, orders, cancelRequests }) => {
        await shownCancelArea(tab);
        assert.deepEqual(cancelRequests, []);
        assert.deepEqual(orders, []);
        await tab.back(PAGE_BEFORE);
      });
    });
  }

  for (const address of CANCEL_ADDRESSES) {
    test(`${address}, der Kontostand lässt sich nicht laden (500), das Abo schon: Der Kunde kann trotzdem kündigen`, { timeout: ZEITGRENZE_MS }, async () => {
      let subscription = RUNNING_SUBSCRIPTION;
      const cancel = () => {
        subscription = runningSubscription(CANCELLED);
        return DONE;
      };
      await comesTo(address, { subscription: () => subscription, state: STATE_BROKEN, cancel }, async ({ tab, orders, cancelRequests }) => {
        await shownCancelArea(tab);
        assert.deepEqual(cancelRequests, []);
        await tab.evaluate(`${visibleControl(CANCEL_NOW)}.click()`);
        await tab.until("Das Ende steht da", `/Endet am 15\\. Januar/.test(${SHOWN}.text)`);
        assert.equal(cancelRequests.length, 1);
        assert.deepEqual(orders, []);
      });
    });
  }

  test(`${CANCEL_ADDRESSES[0]} ohne laufendes Abo, der Kunde schließt das Fenster, während es noch lädt: Er bleibt auf /app und landet nicht beim Kauf`, { timeout: ZEITGRENZE_MS }, async () => {
    const loading = heldBack(() => WITHOUT_SUBSCRIPTION);
    await comesTo(CANCEL_ADDRESSES[0], { subscription: loading.answer, state: ACCOUNT_KNOWS_NONE }, async ({ tab, orders }) => {
      await closeWhileLoading(tab, loading);
      await comesToRestOn(tab, ACCOUNT_PAGE, { mostLoads: { [PAYMENT_PAGE]: 0, [ACCOUNT_PAGE]: 1 } });
      assert.equal(await tab.evaluate(NO_SHEET), true, "Das Fenster geht wieder auf, obwohl der Kunde es geschlossen hat");
      assert.deepEqual(orders, []);
    });
  });

  for (const address of PORTAL_ADDRESSES) {
    test(`${address} mit laufendem Abo: Auf /app ist das Abo-Fenster offen, der Kündigungsbereich zu, und „Zurück“ führt auf die Seite davor`, { timeout: ZEITGRENZE_MS }, async () => {
      await comesTo(address, {}, async ({ tab, orders }) => {
        await shownWithoutCancelArea(tab);
        assert.deepEqual(orders, []);
        await tab.back(PAGE_BEFORE);
      });
    });
  }

  test(`${ACCOUNT_PAGE}#abo auf einem niedrigen Handy, die Seite lädt langsam zu Ende: Das Fenster bleibt oben, wo Tarif und Preis stehen`, { timeout: ZEITGRENZE_MS }, async () => {
    const given = { size: LOW_PHONE, subscription: runningSubscription(PAYMENT_OPEN), billingStatus: DONE, beforeScripts: [LOADS_SLOW_IMAGE] };
    await startsOnPageBefore(given, async ({ tab, answerWith }) => {
      const slowImage = heldBack(() => DONE);
      answerWith({ billingStatus: slowImage.answer });
      const finishLoadingOnceShown = async () => {
        await slowImage.asked;
        await tab.until("Das Abo steht im Fenster, während die Seite noch lädt", `document.readyState !== "complete" && ${SHOWN}.inWindow && ${SHOWN}.text.includes("€")`);
        slowImage.release();
      };
      await Promise.all([tab.open(`${ACCOUNT_PAGE}#abo`), finishLoadingOnceShown()]);
      await shownManagement(tab);
      const scrolled = await tab.evaluate(`[...document.querySelectorAll("dialog[open], dialog[open] *")].map((element) => element.scrollTop).filter(Boolean)`);
      assert.deepEqual(scrolled, [], "Das Fenster ist von selbst nach unten gerutscht (px)");
    });
  });

  for (const lang of ["de", "en"]) {
    for (const address of CANCEL_ADDRESSES) {
      for (const [what, state] of ACCOUNT_DISAGREES) {
        test(`${address} ohne laufendes Abo (${lang}), dabei ${what}: Die Seite sagt es, führt zu /kuendigen und verkauft nichts`, { timeout: ZEITGRENZE_MS }, async () => {
          await comesTo(address, { subscription: WITHOUT_SUBSCRIPTION, state, browserLanguage: BROWSER_LANGUAGE[lang] }, async ({ tab, orders }) => {
            await tab.until("Die Seite sagt, dass es kein laufendes Abo gibt", `${NO_SUBSCRIPTION[lang]}.test(${SHOWN}.text)`);
            await uhrVorstellen(tab, LONG_ENOUGH_FOR_A_LOOP_MS);
            const seen = await tab.evaluate(SHOWN);
            assert.match(seen.text, NO_SUBSCRIPTION[lang], "Die Auskunft verschwindet wieder");
            assertLinkToCancelPage(seen);
            assertNoOrder(seen);
            assert.deepEqual(orders, []);
          });
        });
      }
    }
  }

  for (const address of PORTAL_ADDRESSES) {
    test(`${address} ohne laufendes Abo: Die Bestellung auf ${PAYMENT_PAGE} steht da`, { timeout: ZEITGRENZE_MS }, async () => {
      await comesTo(address, { subscription: WITHOUT_SUBSCRIPTION }, async ({ tab, orders }) => {
        assert.equal((await shownOrder(tab)).path, PAYMENT_PAGE);
        assert.equal(orders.length, 1);
      });
    });
  }
});

describe("Kundenbereich: Die Bezahlseite leitet Kunden mit Abo nach /app", { skip: SKIP }, () => {
  for (const address of [PAYMENT_PAGE, `${PAYMENT_PAGE}?tarif=starter`, `${PAYMENT_PAGE}?tarif=business`]) {
    test(`${address}: Auf /app ist das Abo-Fenster offen, nichts wird bestellt, und „Zurück“ führt auf die Seite davor`, { timeout: ZEITGRENZE_MS }, async () => {
      await comesTo(address, {}, async ({ tab, orders }) => {
        await shownWithoutCancelArea(tab);
        assert.deepEqual(orders, []);
        await tab.back(PAGE_BEFORE);
      });
    });
  }

  for (const [what, state] of ACCOUNT_DISAGREES) {
    test(`Stripe kennt das Abo, dabei ${what}: Der Browser bleibt auf /app, das Abo-Fenster steht offen, und Kündigen geht`, { timeout: ZEITGRENZE_MS }, async () => {
      let subscription = RUNNING_SUBSCRIPTION;
      const cancel = () => {
        subscription = runningSubscription(CANCELLED);
        return DONE;
      };
      await comesTo(PAYMENT_PAGE, { subscription: () => subscription, state, cancel }, async ({ tab, cancelRequests }) => {
        await shownManagement(tab);
        await comesToRestOn(tab, ACCOUNT_PAGE, { mostLoads: { [PAYMENT_PAGE]: 1, [ACCOUNT_PAGE]: 1 } });
        await tab.evaluate(`${visibleControl(/^Verträge hier kündigen$/)}.click()`);
        await shownCancelArea(tab);
        await tab.evaluate(`${visibleControl(CANCEL_NOW)}.click()`);
        await tab.until("Das Ende steht da", `/Endet am 15\\. Januar/.test(${SHOWN}.text)`);
        await comesToRestOn(tab, ACCOUNT_PAGE, { mostLoads: { [PAYMENT_PAGE]: 1, [ACCOUNT_PAGE]: 1 } });
        assert.equal(cancelRequests.length, 1);
      });
    });
  }

  test("Konto noch nicht freigeschaltet (403), Abo bei Stripe: Hinter dem geschlossenen Fenster steht das auf /app, und der Browser geht nicht weg", { timeout: ZEITGRENZE_MS }, async () => {
    await comesTo(PAYMENT_PAGE, { state: NOT_ACTIVATED }, async ({ tab }) => {
      await shownManagement(tab);
      await closeWindow(tab);
      await tab.until(`„${NOT_ACTIVATED_YET}“ steht da`, `document.body.innerText.includes(${JSON.stringify(NOT_ACTIVATED_YET)})`);
      await comesToRestOn(tab, ACCOUNT_PAGE, { mostLoads: { [PAYMENT_PAGE]: 1, [ACCOUNT_PAGE]: 1 } });
    });
  });
});

describe("Kundenbereich: Das Konto nennt ein Abo, Stripe kennt keines", { skip: SKIP }, () => {
  const openViaCard = async (tab) => {
    await tab.until("„Verwalten“ steht in der Karte", cardSays("Verwalten"));
    await tab.evaluate(`[...document.querySelectorAll("aside button")].find((button) => button.innerText.trim() === "Verwalten").click()`);
  };

  for (const [how, address, open] of [["Klick auf „Verwalten“", ACCOUNT_PAGE, openViaCard], [`Aufruf von ${ACCOUNT_PAGE}${OWN_SUBSCRIPTION}`, `${ACCOUNT_PAGE}${OWN_SUBSCRIPTION}`, () => {}]]) {
    const given = { subscription: WITHOUT_SUBSCRIPTION, state: ACCOUNT_IS_ACTIVE };

    test(`${how}, und die Kasse meldet ein bestehendes Abo: Der Browser bleibt auf ${PAYMENT_PAGE} mit „unklar“, Kontakt und /kuendigen`, { timeout: ZEITGRENZE_MS }, async () => {
      await comesTo(address, { ...given, checkout: ALREADY_SUBSCRIBED }, async ({ tab }) => {
        await open(tab);
        await tab.until("Die Seite sagt, dass sie das Abo nicht zuordnen kann", `/nicht eindeutig zuordnen/i.test(${SHOWN}.text)`);
        await comesToRestOn(tab, PAYMENT_PAGE, { mostLoads: { [PAYMENT_PAGE]: 1, [ACCOUNT_PAGE]: 1 } });
        const seen = await tab.evaluate(SHOWN);
        assertMessageWithContact(seen);
        assertLinkToCancelPage(seen);
        assertNoOrder(seen);
      });
    });

    test(`${how}, und die Kasse nimmt die Bestellung an: Der Kunde kann neu buchen`, { timeout: ZEITGRENZE_MS }, async () => {
      await comesTo(address, given, async ({ tab }) => {
        await open(tab);
        assert.equal((await shownOrder(tab)).path, PAYMENT_PAGE);
      });
    });
  }
});

describe("Kundenbereich: Die Rückkehr vom Zahlungsdienst geht nicht verloren", { skip: SKIP }, () => {
  function takesNewCard() {
    let subscription = RUNNING_SUBSCRIPTION;
    return {
      subscription: () => subscription,
      confirmMethod() {
        subscription = runningSubscription({ paymentMethod: { id: "pm_neu", type: "card", last4: NEW_CARD } });
        return DONE;
      },
    };
  }

  async function assertTakenOnce(tab, methodRequests) {
    await tab.until("Das neue Zahlungsmittel steht im Fenster", `${SHOWN}.inWindow && ${SHOWN}.text.includes("${NEW_CARD}")`);
    await shownManagement(tab);
    await uhrVorstellen(tab, LONG_ENOUGH_FOR_A_LOOP_MS);
    assert.deepEqual(methodRequests.map(({ body }) => body), [{ setupIntentId: SETUP_ID, announcedCents: 0 }]);
    assert.doesNotMatch(await tab.evaluate("location.href"), /setup_intent|redirect_status|angekuendigt/, "Die Angaben von Stripe stehen noch in der Adresse");
  }

  for (const [what, state] of ACCOUNT_DISAGREES) {
    test(`${ACCOUNT_PAGE}?setup_intent=…, dabei ${what}: Das Abo-Fenster ist offen, und genau ein Auftrag geht hinaus`, { timeout: ZEITGRENZE_MS }, async () => {
      await comesTo(`${ACCOUNT_PAGE}?${BACK_FROM_STRIPE}`, { ...takesNewCard(), state }, async ({ tab, methodRequests }) => {
        await assertTakenOnce(tab, methodRequests);
        assert.equal(timesLoaded(tab, PAYMENT_PAGE), 0, "Der Kunde wird über die Bezahlseite geschickt");
      });
    });
  }

  test("Schließt der Kunde das Fenster, während es nach der Rückkehr noch lädt, geht das neue Zahlungsmittel nicht verloren: Beim nächsten Öffnen steht es da, mit genau einem Auftrag", { timeout: ZEITGRENZE_MS }, async () => {
    const { subscription, confirmMethod } = takesNewCard();
    const loading = heldBack(subscription);
    await comesTo(`${ACCOUNT_PAGE}?${BACK_FROM_STRIPE}`, { subscription: loading.answer, confirmMethod, state: ACCOUNT_IS_ACTIVE }, async ({ tab, methodRequests }) => {
      await closeWhileLoading(tab, loading);
      await openedManagement(tab);
      await assertTakenOnce(tab, methodRequests);
    });
  });

  const OLD_RETURN = `${PAYMENT_PAGE}?tarif=starter&${BACK_FROM_STRIPE}`;

  test(`${PAYMENT_PAGE}?tarif=starter&setup_intent=…, vor der Umstellung begonnen: Auf /app geht genau ein Auftrag hinaus`, { timeout: ZEITGRENZE_MS }, async () => {
    await comesTo(OLD_RETURN, takesNewCard(), async ({ tab, methodRequests, orders }) => {
      await assertTakenOnce(tab, methodRequests);
      assert.deepEqual(orders, []);
    });
  });

  test(`${PAYMENT_PAGE}?tarif=starter&setup_intent=… mit abgelaufener Anmeldung: Erst nach der Anmeldung geht genau ein Auftrag hinaus`, { timeout: ZEITGRENZE_MS }, async () => {
    await comesTo(OLD_RETURN, SIGNED_OUT, async ({ tab, methodRequests, orders, answerWith }) => {
      await atSignIn(tab);
      assert.deepEqual(methodRequests, []);
      answerWith({ ...takesNewCard(), state: undefined });
      await tab.open(ACCOUNT_PAGE);
      await assertTakenOnce(tab, methodRequests);
      assert.deepEqual(orders, []);
    });
  });
});

async function signInAndReturn({ tab, answerWith }, more) {
  answerWith({ ...SIGNED_IN, ...more });
  await tab.open(ACCOUNT_PAGE);
}

describe("Kundenbereich: Abgemeldet über eine alte Adresse", { skip: SKIP }, () => {
  for (const address of CANCEL_ADDRESSES) {
    test(`${address}: Es geht direkt zur Anmeldung, bestellt wird nichts, und „Zurück“ führt auf die Seite davor`, { timeout: ZEITGRENZE_MS }, async () => {
      await comesTo(address, SIGNED_OUT, async ({ tab, orders }) => {
        await atSignIn(tab);
        assert.deepEqual(orders, []);
        await tab.back(PAGE_BEFORE);
      });
    });

    test(`${address}: Nach der Anmeldung ist der Kündigungsbereich offen, aber nur einmal`, { timeout: ZEITGRENZE_MS }, async () => {
      await comesTo(address, SIGNED_OUT, async (visit) => {
        const { tab, orders, cancelRequests } = visit;
        await atSignIn(tab);
        await signInAndReturn(visit);
        await shownCancelArea(tab);
        await closeWindow(tab);
        await tab.open(ACCOUNT_PAGE);
        await staysClosed(tab);
        assert.deepEqual(cancelRequests, []);
        assert.deepEqual(orders, []);
      });
    });

    test(`${address}, das Konto ist noch nicht freigeschaltet (403): Nach der Anmeldung ist der Kündigungsbereich offen, aber nur einmal`, { timeout: ZEITGRENZE_MS }, async () => {
      await comesTo(address, SIGNED_OUT, async (visit) => {
        const { tab, cancelRequests } = visit;
        await atSignIn(tab);
        await signInAndReturn(visit, { state: NOT_ACTIVATED });
        await shownCancelArea(tab);
        await closeWindow(tab);
        await tab.open(ACCOUNT_PAGE);
        await shownWithoutCancelArea(tab);
        assert.deepEqual(cancelRequests, []);
      });
    });
  }

  for (const address of PORTAL_ADDRESSES) {
    test(`${address}: Es geht direkt zur Anmeldung, danach ist das Abo-Fenster offen, aber nur einmal`, { timeout: ZEITGRENZE_MS }, async () => {
      await comesTo(address, SIGNED_OUT, async (visit) => {
        const { tab, orders } = visit;
        await atSignIn(tab);
        assert.deepEqual(orders, []);
        await signInAndReturn(visit);
        await shownWithoutCancelArea(tab);
        await closeWindow(tab);
        await tab.open(ACCOUNT_PAGE);
        await staysClosed(tab);
      });
    });

    test(`${address}, das Konto ist noch nicht freigeschaltet (403): Nach der Anmeldung ist das Abo-Fenster ohne Umweg offen`, { timeout: ZEITGRENZE_MS }, async () => {
      await comesTo(address, SIGNED_OUT, async (visit) => {
        const { tab } = visit;
        await atSignIn(tab);
        const before = timesLoaded(tab, PAYMENT_PAGE);
        await signInAndReturn(visit, { state: NOT_ACTIVATED });
        await shownWithoutCancelArea(tab);
        assert.equal(timesLoaded(tab, PAYMENT_PAGE), before, "Der Kunde wird über die Bezahlseite geschickt");
      });
    });
  }
});

describe("Kundenbereich: Was sich /app über die Anmeldung hinweg merkt", { skip: SKIP }, () => {
  test("Dauert die Anmeldung 14 Minuten, ist der Kündigungsbereich danach noch offen, nach 16 Minuten nicht mehr", { timeout: ZEITGRENZE_MS }, async () => {
    for (const [minutes, check] of [[STILL_REMEMBERED_MINUTES, shownCancelArea], [FORGOTTEN_MINUTES, staysClosed]]) {
      await comesTo(CANCEL_ADDRESSES[0], SIGNED_OUT, async (visit) => {
        await atSignIn(visit.tab);
        await uhrVorstellen(visit.tab, minutes * ONE_MINUTE_MS);
        await signInAndReturn(visit);
        await check(visit.tab);
      });
    }
  });

  test("Sperrt der Browser den Speicher, geht es trotzdem zur Anmeldung, und der Link öffnet danach den Kündigungsbereich", { timeout: ZEITGRENZE_MS }, async () => {
    await comesTo(CANCEL_ADDRESSES[0], { ...SIGNED_OUT, beforeScripts: [STORAGE_LOCKED] }, async ({ tab, answerWith }) => {
      await atSignIn(tab);
      answerWith(SIGNED_IN);
      await tab.open(CANCEL_ADDRESSES[0]);
      await shownCancelArea(tab);
    });
  });

  test("Wollte der Kunde erst kündigen und dann nur sein Abo sehen, öffnet nach der Anmeldung das Abo ohne Kündigungsbereich", { timeout: ZEITGRENZE_MS }, async () => {
    await comesTo(CANCEL_ADDRESSES[0], SIGNED_OUT, async (visit) => {
      await atSignIn(visit.tab);
      await visit.tab.open(PORTAL_ADDRESSES[0]);
      await atSignIn(visit.tab);
      await signInAndReturn(visit);
      await shownWithoutCancelArea(visit.tab);
    });
  });

  test("Bricht der Besucher die Anmeldung zum Kündigen ab und wählt einen Tarif, steht die Bestellung da", { timeout: ZEITGRENZE_MS }, async () => {
    await comesTo(CANCEL_ADDRESSES[0], SIGNED_OUT, async ({ tab }) => {
      await atSignIn(tab);
      await tab.open(`${PAYMENT_PAGE}?tarif=starter`);
      assert.equal((await shownOrder(tab)).path, PAYMENT_PAGE);
    });
  });

  test("Hat der Kunde nach der Anmeldung zum Kündigen kein laufendes Abo, sagt die Seite es und verkauft nichts", { timeout: ZEITGRENZE_MS }, async () => {
    await comesTo(CANCEL_ADDRESSES[0], SIGNED_OUT, async (visit) => {
      await atSignIn(visit.tab);
      await signInAndReturn(visit, { subscription: WITHOUT_SUBSCRIPTION });
      await visit.tab.until("Die Seite sagt, dass es kein laufendes Abo gibt", `${NO_SUBSCRIPTION.de}.test(${SHOWN}.text)`);
      assertLinkToCancelPage(await visit.tab.evaluate(SHOWN));
      assert.deepEqual(visit.orders, []);
    });
  });
});

describe("Kundenbereich: „Verträge hier kündigen“ im Fuß von /app", { skip: SKIP }, () => {
  const clickInFooter = async (tab) => {
    await tab.until("„Verwalten“ steht in der Karte", cardSays("Verwalten"));
    await tab.clickOn("„Verträge hier kündigen“ im Fuß", CANCEL_LINK);
  };

  test("Mit laufendem Abo öffnet der Verweis den Kündigungsbereich, auch ein zweites Mal nach dem Schließen, und kündigt nichts", { timeout: ZEITGRENZE_MS }, async () => {
    await comesTo(ACCOUNT_PAGE, {}, async ({ tab, cancelRequests }) => {
      await clickInFooter(tab);
      await shownCancelArea(tab);
      await closeWindow(tab);
      await clickInFooter(tab);
      await shownCancelArea(tab);
      assert.deepEqual(cancelRequests, []);
    });
  });

  test("Nach dem Schließen vergisst /app den Wunsch: „Verwalten“ zeigt das Abo ohne Kündigungsbereich, und nach dem Neuladen bleibt das Fenster zu", { timeout: ZEITGRENZE_MS }, async () => {
    await comesTo(ACCOUNT_PAGE, {}, async ({ tab }) => {
      await clickInFooter(tab);
      await shownCancelArea(tab);
      await closeWindow(tab);
      await openedManagement(tab);
      await shownWithoutCancelArea(tab);
      await closeWindow(tab);
      await tab.reload();
      await staysClosed(tab);
    });
  });
});
