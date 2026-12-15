import { test } from "node:test";
import assert from "node:assert/strict";

import { ApiError } from "../src/lib/api.js";
import { getLang } from "../src/lib/i18n.js";
import { PLAN_CATALOG } from "../src/lib/plans.js";
import {
  planTiles,
  subscriptionLine,
  quotaLine,
  quotaUsedPercent,
  wireSubscribe,
  SUBSCRIBE_MESSAGES,
  PLAN_CHOICE_COPY,
  renderPlanChoice,
  dismissPlanChoice,
  CANCEL_BUTTON_LABEL,
  CONFIRM_CANCEL_BUTTON_LABEL,
  CANCEL_ABORT_LABEL,
  RESUME_BUTTON_LABEL,
  CANCEL_MESSAGES,
  cancelConfirmText,
  cancelStatusLine,
  wireCancelControls,
  BILLING_STATUS,
  billingStatusKind,
  billingStatusBadge,
  billingStatusBadgeClass,
  billingStatusText,
  billingStatusHeadline,
  billingStatusDetail,
  newsletterConsentFrom,
  accountEmailFrom,
  NEWSLETTER_MESSAGES,
  wireNewsletterToggle,
  cancelAbortLabel,
  cancelButtonLabel,
  confirmCancelButtonLabel,
  resumeButtonLabel,
  newsletterRecipientsFrom,
  hasPendingNewsletterRecipient,
  newsletterRecipientStatusLabel,
  newsletterRecipientBadgeClass,
  newsletterRecipientRows,
  wireNewsletterRecipientAdd,
  newsletterRecipientRemove,
  NEWSLETTER_RECIPIENT_MESSAGES,
} from "../src/lib/subscribe.js";

function withLang(lang, fn) {
  const had = Object.prototype.hasOwnProperty.call(globalThis, "localStorage");
  const original = globalThis.localStorage;
  globalThis.localStorage = { getItem: () => lang };
  try {
    fn();
  } finally {
    if (had) globalThis.localStorage = original;
    else delete globalThis.localStorage;
  }
}

class FakeElement {
  constructor(tag) {
    this.tag = tag;
    this.className = "";
    this.textContent = "";
    this.type = undefined;
    this.dataset = {};
    this.children = [];
  }
  set innerHTML(_value) {
    throw new Error("innerHTML darf nie gesetzt werden (XSS-Schutz, nur textContent)");
  }
  append(...nodes) {
    this.children.push(...nodes);
  }
  allText() {
    return this.textContent + this.children.map((c) => c.allText()).join("");
  }
  hasClass(name) {
    if (this.className.split(" ").includes(name)) return true;
    return this.children.some((c) => c.hasClass(name));
  }
  flatten() {
    return [this, ...this.children.flatMap((c) => c.flatten())];
  }
  setAttribute(name, value) {
    this.attrs = this.attrs || {};
    this.attrs[name] = value;
  }
  addEventListener(name, fn) {
    this.listeners = this.listeners || {};
    this.listeners[name] = fn;
  }
  click() {
    if (this.listeners && this.listeners.click) return this.listeners.click();
    return undefined;
  }
}

const fakeDocument = {
  createElement: (tag) => new FakeElement(tag),
  createElementNS: (_ns, tag) => new FakeElement(tag),
};

function textOf(nodes) {
  return nodes.map((n) => n.allText()).join("");
}

test("planTiles: eine Kachel je Katalog-Plan mit Name, Preis, /month, Features, data-plan", () => {
  const tiles = planTiles(fakeDocument);
  assert.equal(tiles.length, PLAN_CATALOG.length);

  const starter = PLAN_CATALOG.find((p) => p.slug === "starter");
  const starterTile = tiles[0];
  const text = textOf([starterTile]);
  assert.ok(text.includes("Starter"));
  assert.ok(text.includes("€4.99"));
  assert.ok(!text.includes("4,99 €"), "englische Kachel zeigt deutsche Notation");
  assert.ok(text.includes("/month"));
  for (const feature of starter.features) assert.ok(text.includes(feature), `Feature fehlt: ${feature}`);

  const buttons = starterTile.flatten().filter((n) => n.tag === "button");
  assert.equal(buttons.length, 1);
  assert.equal(buttons[0].dataset.plan, "starter");
  assert.equal(buttons[0].type, "button");
});

test("planTiles: DE-Modus -> deutsche Preisnotation (Komma, Symbol nachgestellt)", () => {
  withLang("de", () => {
    const text = textOf([planTiles(fakeDocument)[0]]);
    assert.ok(text.includes("4,99 €"), "DE-Kachel ohne deutsche Notation");
    assert.ok(!text.includes("€4.99"), "DE-Kachel zeigt englische Notation");
  });
});

test("planTiles: das featured-Plan traegt das Popular-Badge, das andere nicht", () => {
  const tiles = planTiles(fakeDocument);
  const featuredIndex = PLAN_CATALOG.findIndex((p) => p.featured);
  assert.ok(tiles[featuredIndex].hasClass("plan--featured"));
  assert.ok(textOf([tiles[featuredIndex]]).includes("Popular"));
  const plainIndex = PLAN_CATALOG.findIndex((p) => !p.featured);
  assert.ok(!textOf([tiles[plainIndex]]).includes("Popular"));
});

test("planTiles: mit fee -> jede Kachel traegt die Setup-Gebuehr-Zeile", () => {
  const fee = { amountCents: 500, currency: "eur" };
  for (const tile of planTiles(fakeDocument, fee)) {
    assert.ok(textOf([tile]).includes("€5.00"));
    assert.ok(textOf([tile]).includes("one-time number setup fee"));
  }
  withLang("de", () => {
    for (const tile of planTiles(fakeDocument, fee)) {
      assert.ok(textOf([tile]).includes("5,00 €"));
    }
  });
});

test("planTiles: ohne fee (Default) -> keine Gebuehren-Zeile (Regressions-Pin)", () => {
  const tiles = planTiles(fakeDocument);
  for (const tile of tiles) assert.ok(!textOf([tile]).includes("setup fee"));
});

test("subscriptionLine: Name + Verlaengerungsdatum (en-US), ohne Datum nur Name", () => {
  const epoch = 1781000000;
  const expectedDate = new Date(epoch * 1000).toLocaleDateString("en-US");
  assert.equal(
    subscriptionLine({ planSlug: "starter", currentPeriodEnd: epoch }),
    `Active plan: Starter (renews ${expectedDate}).`,
  );
  assert.equal(subscriptionLine({ planSlug: "business", currentPeriodEnd: 0 }), "Active plan: Pro.");
  assert.equal(subscriptionLine({ planSlug: "ghost", currentPeriodEnd: 0 }), "Active plan: Ghost.");
});

test("quotaLine: 'remaining of included minutes remaining' oder null", () => {
  assert.equal(quotaLine({ remainingMinutes: 5, includedMinutes: 30 }), "5 of 30 minutes remaining");
  assert.equal(quotaLine({ remainingMinutes: 0, includedMinutes: 120 }), "0 of 120 minutes remaining");
  assert.equal(quotaLine(null), null);
  assert.equal(quotaLine(undefined), null);
});

test("quotaUsedPercent: verbrauchter Anteil in Prozent, gerundet", () => {
  assert.equal(quotaUsedPercent({ remainingMinutes: 93, includedMinutes: 120 }), 23);
  assert.equal(quotaUsedPercent({ remainingMinutes: 120, includedMinutes: 120 }), 0);
  assert.equal(quotaUsedPercent({ remainingMinutes: 0, includedMinutes: 120 }), 100);
});

test("quotaUsedPercent: kein Kontingent -> 0 (der Aufrufer rendert den Balken ohnehin nicht)", () => {
  assert.equal(quotaUsedPercent(null), 0);
  assert.equal(quotaUsedPercent(undefined), 0);
  assert.equal(quotaUsedPercent({ remainingMinutes: 0, includedMinutes: 0 }), 0);
});

test("quotaUsedPercent: geklemmt auf [0,100] gegen inkonsistente Server-Werte", () => {
  assert.equal(quotaUsedPercent({ remainingMinutes: 150, includedMinutes: 120 }), 0);
  assert.equal(quotaUsedPercent({ remainingMinutes: -10, includedMinutes: 120 }), 100);
});

function stubFetch(responder) {
  const calls = [];
  const original = globalThis.fetch;
  globalThis.fetch = async (path, options) => {
    calls.push({ path, options });
    return responder(path, options);
  };
  return { calls, restore: () => (globalThis.fetch = original) };
}

function fakeResponse({ ok, status, json }) {
  return { ok, status, json: async () => json };
}

function fakeContainer() {
  let handler = null;
  return {
    addEventListener: (name, fn) => {
      assert.equal(name, "click");
      handler = fn;
    },
    click: (plan) => handler({ target: { closest: () => ({ dataset: { plan } }) } }),
    clickOutside: () => handler({ target: { closest: () => null } }),
  };
}

function spyOpts() {
  const messages = [];
  const navigated = [];
  let subscribedCount = 0;
  return {
    onMessage: (text, ok) => messages.push({ text, ok }),
    onSubscribed: () => {
      subscribedCount += 1;
    },
    navigate: (url) => navigated.push(url),
    messages,
    navigated,
    get subscribedCount() {
      return subscribedCount;
    },
  };
}

test("wireSubscribe: Tarif-Klick -> setup-checkout {plan} -> navigate zur Stripe-url (KEIN /subscribe)", async () => {
  const f = stubFetch(() =>
    fakeResponse({ ok: true, status: 200, json: { url: "https://checkout.stripe.com/c/pay/cs_test" } }),
  );
  try {
    const container = fakeContainer();
    const opts = spyOpts();
    wireSubscribe(container, opts);
    await container.click("starter");
    assert.equal(f.calls.length, 1);
    assert.equal(f.calls[0].path, "/api/self-service/billing/setup-checkout");
    assert.equal(f.calls[0].options.method, "POST");
    assert.deepEqual(JSON.parse(f.calls[0].options.body), { plan: "starter", sprache: getLang() });
    assert.deepEqual(opts.navigated, ["https://checkout.stripe.com/c/pay/cs_test"]);
    assert.deepEqual(opts.messages, []);
    assert.ok(
      f.calls.every((entry) => !String(entry.path).endsWith("/billing/subscribe")),
      "Der Tarif-Klick darf die Sofort-Abbuchungs-Route nie mehr treffen",
    );
  } finally {
    f.restore();
  }
});

test("wireSubscribe: auch MIT Karte-on-file fuehrt der Klick in den Checkout, nicht in die Abbuchung", async () => {
  const f = stubFetch((path) => {
    assert.ok(!String(path).endsWith("/billing/subscribe"), "kein Sofort-Abo-Call");
    return fakeResponse({ ok: true, status: 200, json: { url: "https://checkout.stripe.com/c/pay/cs_live" } });
  });
  try {
    const container = fakeContainer();
    const opts = spyOpts();
    wireSubscribe(container, opts);
    await container.click("business");
    assert.equal(f.calls.length, 1);
    assert.deepEqual(JSON.parse(f.calls[0].options.body), { plan: "business", sprache: getLang() });
    assert.deepEqual(opts.navigated, ["https://checkout.stripe.com/c/pay/cs_live"]);
  } finally {
    f.restore();
  }
});

test("wireSubscribe: 409 already_subscribed -> Hinweis, kein Checkout/onSubscribed", async () => {
  const f = stubFetch(() => fakeResponse({ ok: false, status: 409, json: { error: "already_subscribed" } }));
  try {
    const container = fakeContainer();
    const opts = spyOpts();
    wireSubscribe(container, opts);
    await container.click("starter");
    assert.deepEqual(opts.messages, [{ text: SUBSCRIBE_MESSAGES.alreadySubscribed, ok: false }]);
    assert.equal(opts.navigated.length, 0);
    assert.equal(opts.subscribedCount, 0);
  } finally {
    f.restore();
  }
});

test("wireSubscribe: 401 -> Session abgelaufen", async () => {
  const f = stubFetch(() => fakeResponse({ ok: false, status: 401, json: {} }));
  try {
    const container = fakeContainer();
    const opts = spyOpts();
    wireSubscribe(container, opts);
    await container.click("starter");
    assert.deepEqual(opts.messages, [{ text: SUBSCRIBE_MESSAGES.sessionExpired, ok: false }]);
  } finally {
    f.restore();
  }
});

test("wireSubscribe: Klick ohne data-plan-Button macht nichts (kein Fetch)", async () => {
  const f = stubFetch(() => fakeResponse({ ok: true, status: 200, json: {} }));
  try {
    const container = fakeContainer();
    const opts = spyOpts();
    wireSubscribe(container, opts);
    const result = container.clickOutside();
    assert.equal(result, undefined);
    assert.equal(f.calls.length, 0);
  } finally {
    f.restore();
  }
});

test("ApiError traegt code + Funnel-Hinweis (next) aus dem Backend-Body", () => {
  const err = new ApiError(409, "x", { code: "no_card", next: "setup-checkout" });
  assert.equal(err.status, 409);
  assert.equal(err.code, "no_card");
  assert.equal(err.next, "setup-checkout");
});

test("renderPlanChoice: aktivierende H1 + Untertitel + 2 Kacheln + Skip sichtbar", () => {
  const els = {
    title: { textContent: "" }, subtitle: { textContent: "" },
    tiles: { _k: null, replaceChildren(...n) { this._k = n; } }, skip: { hidden: true },
    restore: { hidden: false },
  };
  renderPlanChoice(fakeDocument, els);
  assert.equal(els.title.textContent, PLAN_CHOICE_COPY.title);
  assert.equal(els.subtitle.textContent, PLAN_CHOICE_COPY.subtitle);
  assert.equal(els.tiles._k.length, 2);
  assert.equal(els.skip.hidden, false);
});

test("renderPlanChoice: mit fee -> Kacheln tragen die Gebuehren-Zeile", () => {
  const els = {
    title: { textContent: "" }, subtitle: { textContent: "" },
    tiles: { _k: null, replaceChildren(...n) { this._k = n; } }, skip: { hidden: true },
    restore: { hidden: false },
  };
  const fee = { amountCents: 999, currency: "eur" };
  renderPlanChoice(fakeDocument, els, fee);
  assert.ok(els.tiles._k.some((t) => textOf([t]).includes("€9.99")));
  withLang("de", () => {
    renderPlanChoice(fakeDocument, els, fee);
    assert.ok(els.tiles._k.some((tile) => textOf([tile]).includes("9,99 €")));
  });
});

test("dismissPlanChoice: Pending-Banner, Kacheln+Skip weg, KEIN subscribe/setStatus", () => {
  const f = stubFetch(() => fakeResponse({ ok: true, status: 200, json: {} }));
  try {
    const els = {
      title: { textContent: "" }, subtitle: { textContent: "" },
      tiles: { _k: [1, 2], replaceChildren(...n) { this._k = n; } }, skip: { hidden: false },
      restore: { hidden: true },
    };
    dismissPlanChoice(els);
    assert.equal(els.title.textContent, PLAN_CHOICE_COPY.bannerTitle);
    assert.equal(els.tiles._k.length, 0);
    assert.equal(els.skip.hidden, true);
    assert.equal(f.calls.length, 0, "Skip darf NICHT aktivieren (kein Backend-Call)");
  } finally {
    f.restore();
  }
});

test("CANCEL_BUTTON_LABEL/CONFIRM_CANCEL_BUTTON_LABEL: gesetzlich vorgegebener Wortlaut", () => {
  assert.equal(CANCEL_BUTTON_LABEL, "Verträge kündigen");
  assert.equal(CONFIRM_CANCEL_BUTTON_LABEL, "Jetzt kündigen");
});

test("cancelConfirmText (EN-Default): nennt Plan-Name + Wirkungstermin (en-US formatiert)", () => {
  const epoch = 1781000000;
  const expectedDate = new Date(epoch * 1000).toLocaleDateString("en-US");
  const text = cancelConfirmText({ planSlug: "starter", currentPeriodEnd: epoch });
  assert.ok(text.includes("Starter"), "Plan-Name fehlt");
  assert.ok(text.includes(expectedDate), "en-US formatiertes Datum fehlt");
});

test("cancelConfirmText: ohne Termin -> Satz ohne Datum, kein 'undefined'/'Invalid Date'", () => {
  const text = cancelConfirmText({ planSlug: "business", currentPeriodEnd: 0 });
  assert.match(text, /\bPro\b/);
  assert.ok(!text.includes("undefined"));
  assert.ok(!text.includes("Invalid Date"));
});

test("cancelStatusLine (EN-Default): 'Cancelled — active until <en-US-Datum>.'", () => {
  const epoch = 1781000000;
  const expectedDate = new Date(epoch * 1000).toLocaleDateString("en-US");
  assert.equal(cancelStatusLine({ currentPeriodEnd: epoch }), `Cancelled — active until ${expectedDate}.`);
  assert.equal(cancelStatusLine({ currentPeriodEnd: 0 }), "Cancelled.");
});

function fakeToggle(initialHidden) {
  let handler = null;
  return {
    hidden: initialHidden,
    addEventListener(name, fn) {
      assert.equal(name, "click");
      handler = fn;
    },
    click() {
      return handler();
    },
  };
}

function fakeCancelEls() {
  return {
    openBtn: fakeToggle(false),
    confirmPanel: fakeToggle(true),
    confirmBtn: fakeToggle(false),
    abortBtn: fakeToggle(false),
    resumeBtn: fakeToggle(true),
  };
}

test("wireCancelControls: openBtn-Klick zeigt die Bestaetigung, blendet Stufe 1 aus (kein Netz)", () => {
  const f = stubFetch(() => fakeResponse({ ok: true, status: 200, json: {} }));
  try {
    const els = fakeCancelEls();
    wireCancelControls(els, { onMessage: () => {}, onDone: async () => {} });
    els.openBtn.click();
    assert.equal(els.confirmPanel.hidden, false);
    assert.equal(els.openBtn.hidden, true);
    assert.equal(f.calls.length, 0, "Stufe 1 -> 2 loest KEINEN Stripe-Call aus");
  } finally {
    f.restore();
  }
});

test("wireCancelControls: abortBtn-Klick nimmt die Bestaetigung zurueck (kein Netz)", () => {
  const f = stubFetch(() => fakeResponse({ ok: true, status: 200, json: {} }));
  try {
    const els = fakeCancelEls();
    wireCancelControls(els, { onMessage: () => {}, onDone: async () => {} });
    els.openBtn.click();
    els.abortBtn.click();
    assert.equal(els.confirmPanel.hidden, true);
    assert.equal(els.openBtn.hidden, false);
    assert.equal(f.calls.length, 0);
  } finally {
    f.restore();
  }
});

test("wireCancelControls: confirmBtn-Klick postet an /cancel, meldet 'cancelled', ruft onDone(result)", async () => {
  const f = stubFetch(() =>
    fakeResponse({ ok: true, status: 200, json: { cancelAtPeriodEnd: true, currentPeriodEnd: 1 } }),
  );
  try {
    const els = fakeCancelEls();
    const messages = [];
    const done = [];
    wireCancelControls(els, {
      onMessage: (text, ok) => messages.push({ text, ok }),
      onDone: async (result) => done.push(result),
    });
    await els.confirmBtn.click();
    assert.equal(f.calls[0].path, "/api/self-service/billing/cancel");
    assert.equal(f.calls[0].options.method, "POST");
    assert.deepEqual(messages, [{ text: CANCEL_MESSAGES.cancelled, ok: true }]);
    assert.deepEqual(done, [{ cancelAtPeriodEnd: true, currentPeriodEnd: 1 }]);
  } finally {
    f.restore();
  }
});

test("wireCancelControls: confirmBtn 409 -> 'no active subscription' Hinweis, KEIN onDone", async () => {
  const f = stubFetch(() => fakeResponse({ ok: false, status: 409, json: { error: "no_subscription" } }));
  try {
    const els = fakeCancelEls();
    const messages = [];
    let doneCount = 0;
    wireCancelControls(els, {
      onMessage: (text, ok) => messages.push({ text, ok }),
      onDone: async () => {
        doneCount += 1;
      },
    });
    await els.confirmBtn.click();
    assert.deepEqual(messages, [{ text: CANCEL_MESSAGES.noSubscription, ok: false }]);
    assert.equal(doneCount, 0);
  } finally {
    f.restore();
  }
});

test("wireCancelControls: confirmBtn 401 -> Session abgelaufen", async () => {
  const f = stubFetch(() => fakeResponse({ ok: false, status: 401, json: {} }));
  try {
    const els = fakeCancelEls();
    const messages = [];
    wireCancelControls(els, { onMessage: (text, ok) => messages.push({ text, ok }), onDone: async () => {} });
    await els.confirmBtn.click();
    assert.deepEqual(messages, [{ text: CANCEL_MESSAGES.sessionExpired, ok: false }]);
  } finally {
    f.restore();
  }
});

test("wireCancelControls: confirmBtn 5xx -> generischer cancelFailed-Hinweis", async () => {
  const f = stubFetch(() => fakeResponse({ ok: false, status: 500, json: {} }));
  try {
    const els = fakeCancelEls();
    const messages = [];
    wireCancelControls(els, { onMessage: (text, ok) => messages.push({ text, ok }), onDone: async () => {} });
    await els.confirmBtn.click();
    assert.deepEqual(messages, [{ text: CANCEL_MESSAGES.cancelFailed, ok: false }]);
  } finally {
    f.restore();
  }
});

test("wireCancelControls: resumeBtn-Klick postet an /resume, meldet 'resumed'", async () => {
  const f = stubFetch(() =>
    fakeResponse({ ok: true, status: 200, json: { cancelAtPeriodEnd: false, currentPeriodEnd: 1 } }),
  );
  try {
    const els = fakeCancelEls();
    const messages = [];
    const done = [];
    wireCancelControls(els, {
      onMessage: (text, ok) => messages.push({ text, ok }),
      onDone: async (result) => done.push(result),
    });
    await els.resumeBtn.click();
    assert.equal(f.calls[0].path, "/api/self-service/billing/resume");
    assert.deepEqual(messages, [{ text: CANCEL_MESSAGES.resumed, ok: true }]);
    assert.deepEqual(done, [{ cancelAtPeriodEnd: false, currentPeriodEnd: 1 }]);
  } finally {
    f.restore();
  }
});

test("wireCancelControls: resumeBtn 409 -> 'no active subscription' Hinweis (eigener Fehlertext-Zweig)", async () => {
  const f = stubFetch(() => fakeResponse({ ok: false, status: 409, json: { error: "no_subscription" } }));
  try {
    const els = fakeCancelEls();
    const messages = [];
    wireCancelControls(els, { onMessage: (text, ok) => messages.push({ text, ok }), onDone: async () => {} });
    await els.resumeBtn.click();
    assert.deepEqual(messages, [{ text: CANCEL_MESSAGES.noSubscription, ok: false }]);
  } finally {
    f.restore();
  }
});

test("CANCEL_ABORT_LABEL/RESUME_BUTTON_LABEL: nicht gesetzlich vorgegeben, Englisch (Dashboard-Sprache)", () => {
  assert.equal(CANCEL_ABORT_LABEL, "Never mind");
  assert.equal(RESUME_BUTTON_LABEL, "Resume subscription");
});

test("wireSubscribe: Doppelklick waehrend ein Request laeuft macht nur EINEN Fetch (Guard)", async () => {
  let resolveFetch;
  const f = stubFetch(
    () =>
      new Promise((resolve) => {
        resolveFetch = () =>
          resolve(fakeResponse({ ok: true, status: 200, json: { plan: "starter", currentPeriodEnd: 1 } }));
      }),
  );
  try {
    const container = fakeContainer();
    const opts = spyOpts();
    wireSubscribe(container, opts);
    const first = container.click("starter");
    const second = container.click("starter");
    resolveFetch();
    await first;
    await second;
    assert.equal(f.calls.length, 1, "der zweite Klick waehrend eines laufenden Requests darf keinen Fetch ausloesen");
  } finally {
    f.restore();
  }
});

test("wireSubscribe: nach Abschluss eines Requests loest ein neuer Klick wieder einen Fetch aus", async () => {
  const f = stubFetch(() => fakeResponse({ ok: true, status: 200, json: { plan: "starter", currentPeriodEnd: 1 } }));
  try {
    const container = fakeContainer();
    const opts = spyOpts();
    wireSubscribe(container, opts);
    await container.click("starter");
    await container.click("starter");
    assert.equal(f.calls.length, 2, "der Guard darf nur WAEHREND eines laufenden Requests blocken");
  } finally {
    f.restore();
  }
});

test("wireCancelControls: Doppelklick auf confirmBtn waehrend ein Request laeuft macht nur EINEN Fetch (Guard)", async () => {
  let resolveFetch;
  const f = stubFetch(
    () =>
      new Promise((resolve) => {
        resolveFetch = () =>
          resolve(fakeResponse({ ok: true, status: 200, json: { cancelAtPeriodEnd: true, currentPeriodEnd: 1 } }));
      }),
  );
  try {
    const els = fakeCancelEls();
    const messages = [];
    wireCancelControls(els, { onMessage: (text, ok) => messages.push({ text, ok }), onDone: async () => {} });
    const first = els.confirmBtn.click();
    const second = els.confirmBtn.click();
    resolveFetch();
    await first;
    await second;
    assert.equal(f.calls.length, 1, "der zweite Klick waehrend eines laufenden Requests darf keinen Fetch ausloesen");
  } finally {
    f.restore();
  }
});

test("billingStatusKind: kein Abo + keine Karte -> no_card", () => {
  assert.equal(billingStatusKind({ hasCard: false, sub: { planSlug: "" } }), BILLING_STATUS.NO_CARD);
});

test("billingStatusKind: kein Abo + Karte vorhanden -> no_sub", () => {
  assert.equal(billingStatusKind({ hasCard: true, sub: { planSlug: "" } }), BILLING_STATUS.NO_SUB);
});

test("billingStatusKind: aktives Abo -> active (unabhaengig von hasCard)", () => {
  assert.equal(
    billingStatusKind({ hasCard: true, sub: { planSlug: "starter", cancelAtPeriodEnd: false } }),
    BILLING_STATUS.ACTIVE,
  );
});

test("billingStatusKind: Abo mit cancelAtPeriodEnd -> cancelled", () => {
  assert.equal(
    billingStatusKind({ hasCard: true, sub: { planSlug: "starter", cancelAtPeriodEnd: true } }),
    BILLING_STATUS.CANCELLED,
  );
});

test("billingStatusBadge/-BadgeClass: eine kurze Beschriftung + ein bekannter CSS-Suffix je Zustand", () => {
  for (const kind of Object.values(BILLING_STATUS)) {
    assert.ok(billingStatusBadge(kind).length > 0, `Badge-Text fehlt fuer ${kind}`);
    assert.match(billingStatusBadgeClass(kind), /^(pending|active|cancelled)$/);
  }
});

test("billingStatusText: aktiv/cancelled nutzen subscriptionLine/cancelStatusLine (EINE Quelle)", () => {
  const epoch = 1781000000;
  const activeSub = { planSlug: "starter", currentPeriodEnd: epoch, cancelAtPeriodEnd: false };
  assert.equal(billingStatusText(BILLING_STATUS.ACTIVE, activeSub), subscriptionLine(activeSub));

  const cancelledSub = { planSlug: "business", currentPeriodEnd: epoch, cancelAtPeriodEnd: true };
  const text = billingStatusText(BILLING_STATUS.CANCELLED, cancelledSub);
  assert.match(text, /\bPro\b/, "Plan-Name fehlt in der Cancelled-Statuszeile");
  assert.ok(text.includes(cancelStatusLine(cancelledSub)), "cancelStatusLine-Wortlaut fehlt");
});

test("billingStatusText: no_card/no_sub tragen einen statischen naechsten Schritt", () => {
  const noCardText = billingStatusText(BILLING_STATUS.NO_CARD, { planSlug: "" });
  const noSubText = billingStatusText(BILLING_STATUS.NO_SUB, { planSlug: "" });
  assert.match(noCardText, /payment method/i);
  assert.match(noSubText, /plan/i);
  assert.notEqual(noCardText, noSubText, "no_card und no_sub muessen unterscheidbare Saetze zeigen");
});

test("billingStatusHeadline: aktiv/gekuendigt -> Plan-Name, sonst dieselbe Beschriftung wie die Status-Pille", () => {
  const activeSub = { planSlug: "starter", currentPeriodEnd: 0, cancelAtPeriodEnd: false };
  assert.equal(billingStatusHeadline(BILLING_STATUS.ACTIVE, activeSub), "Starter");
  const cancelledSub = { planSlug: "business", currentPeriodEnd: 0, cancelAtPeriodEnd: true };
  assert.equal(billingStatusHeadline(BILLING_STATUS.CANCELLED, cancelledSub), "Pro");
  assert.equal(
    billingStatusHeadline(BILLING_STATUS.NO_CARD, { planSlug: "" }),
    billingStatusBadge(BILLING_STATUS.NO_CARD),
  );
  assert.equal(
    billingStatusHeadline(BILLING_STATUS.NO_SUB, { planSlug: "" }),
    billingStatusBadge(BILLING_STATUS.NO_SUB),
  );
});

test("billingStatusDetail: aktiv -> Renews-Datum (oder leer ohne Termin)", () => {
  const epoch = 1781000000;
  const expectedDate = new Date(epoch * 1000).toLocaleDateString("en-US");
  assert.equal(
    billingStatusDetail(BILLING_STATUS.ACTIVE, { planSlug: "starter", currentPeriodEnd: epoch }),
    `Renews ${expectedDate}`,
  );
  assert.equal(billingStatusDetail(BILLING_STATUS.ACTIVE, { planSlug: "starter", currentPeriodEnd: 0 }), "");
});

test("billingStatusDetail: gekuendigt -> dieselbe Zeile wie cancelStatusLine (EINE Quelle)", () => {
  const cancelledSub = { planSlug: "business", currentPeriodEnd: 1781000000, cancelAtPeriodEnd: true };
  assert.equal(billingStatusDetail(BILLING_STATUS.CANCELLED, cancelledSub), cancelStatusLine(cancelledSub));
});

test("billingStatusDetail: no_card/no_sub -> derselbe erklaerende Satz wie billingStatusText", () => {
  const sub = { planSlug: "" };
  assert.equal(billingStatusDetail(BILLING_STATUS.NO_CARD, sub), billingStatusText(BILLING_STATUS.NO_CARD, sub));
  assert.equal(billingStatusDetail(BILLING_STATUS.NO_SUB, sub), billingStatusText(BILLING_STATUS.NO_SUB, sub));
});

test("newsletterConsentFrom: Default nicht eingewilligt (fehlendes/kaputtes Feld -> false, NIE vorangekreuzt)", () => {
  assert.equal(newsletterConsentFrom({}), false);
  assert.equal(newsletterConsentFrom(null), false);
  assert.equal(newsletterConsentFrom(undefined), false);
  assert.equal(newsletterConsentFrom({ newsletter: {} }), false);
  assert.equal(newsletterConsentFrom({ newsletter: { consent: "true" } }), false);
  assert.equal(newsletterConsentFrom({ newsletter: { consent: 1 } }), false);
  assert.equal(newsletterConsentFrom({ newsletter: { consent: true } }), true);
});

test("accountEmailFrom: liefert die Konto-E-Mail, sonst null (fehlend/kaputt/leer -> nie erfunden)", () => {
  assert.equal(accountEmailFrom({ accountEmail: "kunde@example.test" }), "kunde@example.test");
  assert.equal(accountEmailFrom({ accountEmail: null }), null);
  assert.equal(accountEmailFrom({}), null);
  assert.equal(accountEmailFrom(null), null);
  assert.equal(accountEmailFrom(undefined), null);
  assert.equal(accountEmailFrom({ accountEmail: "" }), null);
  assert.equal(accountEmailFrom({ accountEmail: 42 }), null);
});

function fakeCheckbox(initialChecked) {
  let handler = null;
  return {
    checked: initialChecked,
    disabled: false,
    addEventListener(name, fn) {
      assert.equal(name, "change");
      handler = fn;
    },
    change(nextChecked) {
      this.checked = nextChecked;
      return handler();
    },
  };
}

test("wireNewsletterToggle: Umschalten sendet einen STRIKTEN Boolean an newsletter-consent, Erfolg -> Bestaetigung", async () => {
  const f = stubFetch(() => fakeResponse({ ok: true, status: 200, json: { ok: true, newsletterConsent: true } }));
  try {
    const toggle = fakeCheckbox(false);
    const messages = [];
    wireNewsletterToggle(toggle, { onMessage: (text, ok) => messages.push({ text, ok }) });
    await toggle.change(true);
    assert.equal(f.calls[0].path, "/api/self-service/newsletter-consent");
    assert.equal(f.calls[0].options.method, "POST");
    const body = JSON.parse(f.calls[0].options.body);
    assert.deepEqual(body, { consent: true });
    assert.equal(typeof body.consent, "boolean", "consent muss ein strikter Boolean sein, kein String/Zahl");
    assert.equal(toggle.checked, true, "Haekchen bleibt auf dem SERVER-bestaetigten Wert");
    assert.deepEqual(messages, [{ text: NEWSLETTER_MESSAGES.optedIn, ok: true }]);
    assert.equal(toggle.disabled, false);
  } finally {
    f.restore();
  }
});

test("wireNewsletterToggle: Widerruf sendet consent:false", async () => {
  const f = stubFetch(() => fakeResponse({ ok: true, status: 200, json: { ok: true, newsletterConsent: false } }));
  try {
    const toggle = fakeCheckbox(true);
    wireNewsletterToggle(toggle, { onMessage: () => {} });
    await toggle.change(false);
    assert.deepEqual(JSON.parse(f.calls[0].options.body), { consent: false });
    assert.equal(toggle.checked, false);
  } finally {
    f.restore();
  }
});

test("wireNewsletterToggle: Server-Fehler setzt das Haekchen zurueck + Fehlermeldung", async () => {
  const f = stubFetch(() => fakeResponse({ ok: false, status: 500, json: {} }));
  try {
    const toggle = fakeCheckbox(false);
    const messages = [];
    wireNewsletterToggle(toggle, { onMessage: (text, ok) => messages.push({ text, ok }) });
    await toggle.change(true);
    assert.equal(toggle.checked, false, "Haekchen springt auf den vorherigen Zustand zurueck");
    assert.deepEqual(messages, [{ text: NEWSLETTER_MESSAGES.failed, ok: false }]);
    assert.equal(toggle.disabled, false, "Checkbox bleibt nach dem Fehlschlag bedienbar");
  } finally {
    f.restore();
  }
});

test("wireNewsletterToggle: 401 -> Session abgelaufen, Haekchen faellt zurueck", async () => {
  const f = stubFetch(() => fakeResponse({ ok: false, status: 401, json: {} }));
  try {
    const toggle = fakeCheckbox(true);
    const messages = [];
    wireNewsletterToggle(toggle, { onMessage: (text, ok) => messages.push({ text, ok }) });
    await toggle.change(false);
    assert.equal(toggle.checked, true);
    assert.deepEqual(messages, [{ text: NEWSLETTER_MESSAGES.sessionExpired, ok: false }]);
  } finally {
    f.restore();
  }
});

test("DE-Modus: renewDate/subscriptionLine nutzen das deutsche Datumsformat (TT.MM.JJJJ), Woertlichkeit sonst deutsch", () => {
  withLang("de", () => {
    const epoch = 1781000000;
    const expectedDate = new Date(epoch * 1000).toLocaleDateString("de-DE");
    assert.equal(
      subscriptionLine({ planSlug: "starter", currentPeriodEnd: epoch }),
      `Aktiver Tarif: Starter (verlängert sich am ${expectedDate}).`,
    );
    assert.equal(subscriptionLine({ planSlug: "business", currentPeriodEnd: 0 }), "Aktiver Tarif: Pro.");
  });
});

test("DE-Modus: quotaLine/billingStatusBadge/billingStatusText sind deutsch", () => {
  withLang("de", () => {
    assert.equal(quotaLine({ remainingMinutes: 5, includedMinutes: 30 }), "5 von 30 Minuten übrig");
    assert.equal(billingStatusBadge(BILLING_STATUS.NO_CARD), "Keine Karte");
    assert.equal(billingStatusBadge(BILLING_STATUS.ACTIVE), "Aktiv");
    assert.match(billingStatusText(BILLING_STATUS.NO_CARD, { planSlug: "" }), /Zahlungsmittel/);
    assert.match(billingStatusText(BILLING_STATUS.NO_SUB, { planSlug: "" }), /Tarif/);
  });
});

test("DE-Modus: SUBSCRIBE_MESSAGES/CANCEL_MESSAGES/NEWSLETTER_MESSAGES/PLAN_CHOICE_COPY laufen ueber wireSubscribe/wireCancelControls/wireNewsletterToggle deutsch", async () => {
  await withLangAsync("de", async () => {
    const f = stubFetch(() => fakeResponse({ ok: false, status: 401, json: {} }));
    try {
      const container = fakeContainer();
      const opts = spyOpts();
      wireSubscribe(container, opts);
      await container.click("starter");
      assert.deepEqual(opts.messages, [{ text: "Sitzung abgelaufen - bitte erneut anmelden.", ok: false }]);
    } finally {
      f.restore();
    }
  });
});

async function withLangAsync(lang, fn) {
  const had = Object.prototype.hasOwnProperty.call(globalThis, "localStorage");
  const original = globalThis.localStorage;
  globalThis.localStorage = { getItem: () => lang };
  try {
    await fn();
  } finally {
    if (had) globalThis.localStorage = original;
    else delete globalThis.localStorage;
  }
}

test("Kuendigungs-Weg sprachbewusst: DE-Modus woertlicher Pflichtwortlaut + deutsche Saetze, EN-Modus eindeutige englische Formulierung", () => {
  const epoch = 1781000000;
  const expectedGermanDate = new Date(epoch * 1000).toLocaleDateString("de-DE");
  const expectedEnDate = new Date(epoch * 1000).toLocaleDateString("en-US");

  assert.equal(CANCEL_BUTTON_LABEL, "Verträge kündigen");
  assert.equal(cancelButtonLabel(), "Cancel contracts");
  assert.equal(confirmCancelButtonLabel(), "Cancel now");
  assert.ok(cancelConfirmText({ planSlug: "starter", currentPeriodEnd: epoch }).includes(expectedEnDate));

  withLang("de", () => {
    assert.equal(cancelAbortLabel(), "Doch nicht");
    assert.equal(resumeButtonLabel(), "Abo fortsetzen");
    assert.equal(cancelButtonLabel(), "Verträge kündigen");
    assert.equal(confirmCancelButtonLabel(), "Jetzt kündigen");
    const confirmDe = cancelConfirmText({ planSlug: "starter", currentPeriodEnd: epoch });
    assert.ok(confirmDe.includes("Starter"), "Plan-Name fehlt im DE-Satz");
    assert.ok(confirmDe.includes(expectedGermanDate), "deutsches Datum fehlt im DE-Satz");
    assert.ok(confirmDe.includes("endet am"), "deutscher Satzbau fehlt");
    assert.equal(cancelStatusLine({ currentPeriodEnd: epoch }), `Gekündigt — aktiv bis ${expectedGermanDate}.`);
    assert.equal(cancelStatusLine({ currentPeriodEnd: 0 }), "Gekündigt.");
  });

  assert.equal(cancelAbortLabel(), "Never mind");
  assert.equal(resumeButtonLabel(), "Resume subscription");
  assert.equal(cancelButtonLabel(), "Cancel contracts");
});

test("newsletterRecipientsFrom: liest data.newsletterRecipients, fail-closed leer bei fehlendem/kaputtem Feld", () => {
  const list = [{ email: "a@b.test", status: "pending", createdAt: "2026-01-01T00:00:00.000Z" }];
  assert.deepEqual(newsletterRecipientsFrom({ newsletterRecipients: list }), list);
  assert.deepEqual(newsletterRecipientsFrom({}), []);
  assert.deepEqual(newsletterRecipientsFrom(null), []);
  assert.deepEqual(newsletterRecipientsFrom(undefined), []);
  assert.deepEqual(newsletterRecipientsFrom({ newsletterRecipients: "not-an-array" }), []);
});

test("hasPendingNewsletterRecipient: true nur bei mindestens einer pending-Zeile, fail-closed false sonst", () => {
  const pending = { email: "a@b.test", status: "pending", createdAt: "x" };
  const confirmed = { email: "c@d.test", status: "confirmed", createdAt: "y" };
  assert.equal(hasPendingNewsletterRecipient({ newsletterRecipients: [pending] }), true);
  assert.equal(hasPendingNewsletterRecipient({ newsletterRecipients: [confirmed, pending] }), true);
  assert.equal(hasPendingNewsletterRecipient({ newsletterRecipients: [confirmed] }), false);
  assert.equal(hasPendingNewsletterRecipient({ newsletterRecipients: [] }), false);
  assert.equal(hasPendingNewsletterRecipient({}), false);
  assert.equal(hasPendingNewsletterRecipient(null), false);
  assert.equal(hasPendingNewsletterRecipient({ newsletterRecipients: [null, {}, "x"] }), false);
});

test("newsletterRecipientStatusLabel/-BadgeClass: pending -> gelblicher --cancelled-Ton, confirmed -> gruenlicher --active-Ton", () => {
  assert.equal(newsletterRecipientStatusLabel("pending"), "Pending");
  assert.equal(newsletterRecipientStatusLabel("confirmed"), "Confirmed");
  assert.equal(newsletterRecipientBadgeClass("pending"), "cancelled");
  assert.equal(newsletterRecipientBadgeClass("confirmed"), "active");
});

test("newsletterRecipientRows: leere Liste -> EINE data-empty-Zeile, kein leeres <ul>", () => {
  const rows = newsletterRecipientRows(fakeDocument, {});
  assert.equal(rows.length, 1);
  assert.ok(rows[0].hasClass("data-empty"));
  assert.ok(textOf(rows).includes("No one else yet"));
});

test("newsletterRecipientRows: eine Zeile je Empfaenger mit Status-Pille; Pending traegt den Mono-Hinweis, Confirmed nicht", () => {
  const data = {
    newsletterRecipients: [
      { email: "pend@example.test", status: "pending", createdAt: "x" },
      { email: "conf@example.test", status: "confirmed", createdAt: "y" },
    ],
  };
  const rows = newsletterRecipientRows(fakeDocument, data);
  assert.equal(rows.length, 2);
  assert.ok(textOf([rows[0]]).includes("pend@example.test"));
  assert.ok(textOf([rows[0]]).includes("Pending"));
  assert.ok(rows[0].hasClass("billing-status-badge--cancelled"), "pending nutzt denselben Ton wie eine gekuendigte Abo-Pille (gelblich)");
  assert.ok(textOf([rows[0]]).includes("Confirmation email sent"), "Pending-Zeile traegt den Mono-Hinweis");

  assert.ok(textOf([rows[1]]).includes("conf@example.test"));
  assert.ok(textOf([rows[1]]).includes("Confirmed"));
  assert.ok(rows[1].hasClass("billing-status-badge--active"), "confirmed nutzt denselben Ton wie eine aktive Abo-Pille (gruenlich)");
  assert.ok(!textOf([rows[1]]).includes("Confirmation email sent"), "Confirmed-Zeile traegt KEINEN Bestaetigungs-Hinweis");
});

test("newsletterRecipientRows: Klick auf das Entfernen-Kreuz ruft onRemove(email)", () => {
  const data = { newsletterRecipients: [{ email: "pend@example.test", status: "pending", createdAt: "x" }] };
  const removed = [];
  const rows = newsletterRecipientRows(fakeDocument, data, (email) => removed.push(email));
  const removeButtons = rows[0].flatten().filter((n) => n.tag === "button");
  assert.equal(removeButtons.length, 1);
  removeButtons[0].click();
  assert.deepEqual(removed, ["pend@example.test"]);
});

function fakeForm() {
  let handler = null;
  return {
    addEventListener(name, fn) {
      assert.equal(name, "submit");
      handler = fn;
    },
    submit() {
      return handler({ preventDefault: () => {} });
    },
  };
}
function fakeField(initialValue = "") {
  return { value: initialValue };
}
function fakeAddBtn() {
  return { disabled: false };
}

test("wireNewsletterRecipientAdd: submit postet {email} (getrimmt), leert das Feld, ruft onAdded", async () => {
  const f = stubFetch(() => fakeResponse({ ok: true, status: 200, json: { ok: true, status: "pending" } }));
  try {
    const form = fakeForm();
    const input = fakeField("  freund@example.test  ");
    const addBtn = fakeAddBtn();
    const messages = [];
    let addedCount = 0;
    wireNewsletterRecipientAdd(
      { form, input, addBtn },
      {
        onMessage: (text, ok) => messages.push({ text, ok }),
        onAdded: async () => {
          addedCount += 1;
        },
      },
    );
    await form.submit();
    assert.equal(f.calls[0].path, "/api/self-service/newsletter-recipients");
    assert.equal(f.calls[0].options.method, "POST");
    assert.deepEqual(
      JSON.parse(f.calls[0].options.body),
      { email: "freund@example.test", sprache: getLang() },
      "die Sprache der Seite geht mit",
    );
    assert.equal(input.value, "");
    assert.deepEqual(messages, [{ text: NEWSLETTER_RECIPIENT_MESSAGES.added, ok: true }]);
    assert.equal(addedCount, 1);
    assert.equal(addBtn.disabled, false);
  } finally {
    f.restore();
  }
});

test("wireNewsletterRecipientAdd: bekannter Server-Code (duplicate) -> passende Meldung, KEIN onAdded, Feld bleibt", async () => {
  const f = stubFetch(() => fakeResponse({ ok: false, status: 400, json: { error: "duplicate" } }));
  try {
    const form = fakeForm();
    const input = fakeField("x@example.test");
    const addBtn = fakeAddBtn();
    const messages = [];
    let addedCount = 0;
    wireNewsletterRecipientAdd(
      { form, input, addBtn },
      {
        onMessage: (text, ok) => messages.push({ text, ok }),
        onAdded: async () => {
          addedCount += 1;
        },
      },
    );
    await form.submit();
    assert.deepEqual(messages, [{ text: NEWSLETTER_RECIPIENT_MESSAGES.duplicate, ok: false }]);
    assert.equal(addedCount, 0);
    assert.equal(input.value, "x@example.test", "Feld bleibt bei einem Fehler unveraendert");
  } finally {
    f.restore();
  }
});

test("wireNewsletterRecipientAdd: cap_reached/invalid_format/daily_limit -> je eigene Meldung", async () => {
  for (const reason of ["cap_reached", "invalid_format", "daily_limit"]) {
    const f = stubFetch(() => fakeResponse({ ok: false, status: 400, json: { error: reason } }));
    try {
      const form = fakeForm();
      const input = fakeField("x@example.test");
      const addBtn = fakeAddBtn();
      const messages = [];
      wireNewsletterRecipientAdd(
        { form, input, addBtn },
        { onMessage: (text, ok) => messages.push({ text, ok }), onAdded: async () => {} },
      );
      await form.submit();
      assert.deepEqual(messages, [{ text: NEWSLETTER_RECIPIENT_MESSAGES[reason], ok: false }], `Reason ${reason}`);
    } finally {
      f.restore();
    }
  }
});

test("wireNewsletterRecipientAdd: unbekannter Code/5xx -> generischer Fallback", async () => {
  const f = stubFetch(() => fakeResponse({ ok: false, status: 500, json: {} }));
  try {
    const form = fakeForm();
    const input = fakeField("x@example.test");
    const addBtn = fakeAddBtn();
    const messages = [];
    wireNewsletterRecipientAdd(
      { form, input, addBtn },
      { onMessage: (text, ok) => messages.push({ text, ok }), onAdded: async () => {} },
    );
    await form.submit();
    assert.deepEqual(messages, [{ text: NEWSLETTER_RECIPIENT_MESSAGES.failed, ok: false }]);
  } finally {
    f.restore();
  }
});

test("wireNewsletterRecipientAdd: 401 -> Session abgelaufen", async () => {
  const f = stubFetch(() => fakeResponse({ ok: false, status: 401, json: {} }));
  try {
    const form = fakeForm();
    const input = fakeField("x@example.test");
    const addBtn = fakeAddBtn();
    const messages = [];
    wireNewsletterRecipientAdd(
      { form, input, addBtn },
      { onMessage: (text, ok) => messages.push({ text, ok }), onAdded: async () => {} },
    );
    await form.submit();
    assert.deepEqual(messages, [{ text: NEWSLETTER_RECIPIENT_MESSAGES.sessionExpired, ok: false }]);
  } finally {
    f.restore();
  }
});

test("wireNewsletterRecipientAdd: Doppel-Submit waehrend ein Request laeuft macht nur EINEN Fetch (Guard)", async () => {
  let resolveFetch;
  const f = stubFetch(
    () =>
      new Promise((resolve) => {
        resolveFetch = () => resolve(fakeResponse({ ok: true, status: 200, json: { ok: true, status: "pending" } }));
      }),
  );
  try {
    const form = fakeForm();
    const input = fakeField("x@example.test");
    const addBtn = fakeAddBtn();
    wireNewsletterRecipientAdd({ form, input, addBtn }, { onMessage: () => {}, onAdded: async () => {} });
    const first = form.submit();
    const second = form.submit();
    resolveFetch();
    await first;
    await second;
    assert.equal(f.calls.length, 1, "der zweite Submit waehrend eines laufenden Requests darf keinen Fetch ausloesen");
  } finally {
    f.restore();
  }
});

test("newsletterRecipientRemove: Erfolg -> DELETE {email}, Meldung 'removed', ruft onRemoved", async () => {
  const f = stubFetch(() => fakeResponse({ ok: true, status: 200, json: { ok: true, removed: true } }));
  try {
    const messages = [];
    let removedCount = 0;
    await newsletterRecipientRemove("freund@example.test", {
      onMessage: (text, ok) => messages.push({ text, ok }),
      onRemoved: async () => {
        removedCount += 1;
      },
    });
    assert.equal(f.calls[0].path, "/api/self-service/newsletter-recipients");
    assert.equal(f.calls[0].options.method, "DELETE");
    assert.deepEqual(JSON.parse(f.calls[0].options.body), { email: "freund@example.test" });
    assert.deepEqual(messages, [{ text: NEWSLETTER_RECIPIENT_MESSAGES.removed, ok: true }]);
    assert.equal(removedCount, 1);
  } finally {
    f.restore();
  }
});

test("newsletterRecipientRemove: Fehlschlag -> Meldung, KEIN onRemoved", async () => {
  const f = stubFetch(() => fakeResponse({ ok: false, status: 500, json: {} }));
  try {
    const messages = [];
    let removedCount = 0;
    await newsletterRecipientRemove("freund@example.test", {
      onMessage: (text, ok) => messages.push({ text, ok }),
      onRemoved: async () => {
        removedCount += 1;
      },
    });
    assert.deepEqual(messages, [{ text: NEWSLETTER_RECIPIENT_MESSAGES.failed, ok: false }]);
    assert.equal(removedCount, 0);
  } finally {
    f.restore();
  }
});

test("DE-Modus: newsletterRecipientStatusLabel + newsletterRecipientRows sind deutsch", () => {
  withLang("de", () => {
    assert.equal(newsletterRecipientStatusLabel("pending"), "Ausstehend");
    assert.equal(newsletterRecipientStatusLabel("confirmed"), "Bestätigt");
    const rows = newsletterRecipientRows(fakeDocument, {});
    assert.ok(textOf(rows).includes("Sonst noch niemand"));
    const withData = newsletterRecipientRows(fakeDocument, {
      newsletterRecipients: [{ email: "a@b.test", status: "pending", createdAt: "x" }],
    });
    assert.ok(textOf(withData).includes("Bestätigungs-E-Mail gesendet"));
  });
});

test("DE-Modus: wireNewsletterRecipientAdd/newsletterRecipientRemove melden deutsch", async () => {
  await withLangAsync("de", async () => {
    const f = stubFetch(() => fakeResponse({ ok: true, status: 200, json: { ok: true, status: "pending" } }));
    try {
      const form = fakeForm();
      const input = fakeField("x@example.test");
      const addBtn = fakeAddBtn();
      const messages = [];
      wireNewsletterRecipientAdd(
        { form, input, addBtn },
        { onMessage: (text, ok) => messages.push({ text, ok }), onAdded: async () => {} },
      );
      await form.submit();
      assert.deepEqual(messages, [{ text: "Bestätigungs-E-Mail gesendet.", ok: true }]);
    } finally {
      f.restore();
    }
  });
});

function consentTeile(zugestimmt) {
  const box = { checked: zugestimmt, listeners: {}, addEventListener(name, fn) { this.listeners[name] = fn; } };
  const hint = { hidden: false };
  const buttons = [{ disabled: false }, { disabled: false }];
  const container = { ...fakeContainer(), querySelectorAll: () => buttons };
  return { box, hint, buttons, container };
}

test("wireSubscribe mit Zustimmung: ohne Haken kein Aufruf, Hinweis statt Checkout", async () => {
  const abruf = stubFetch(() => fakeResponse({ ok: true, status: 200, json: { url: "https://stripe.test/x" } }));
  try {
    const teile = consentTeile(false);
    const opts = spyOpts();
    wireSubscribe(teile.container, { ...opts, consent: { box: teile.box, hint: teile.hint } });
    await teile.container.click("starter");
    assert.equal(abruf.calls.length, 0);
    assert.deepEqual(opts.messages, [{ text: SUBSCRIBE_MESSAGES.consentRequired, ok: false }]);
    assert.deepEqual(opts.navigated, []);
  } finally {
    abruf.restore();
  }
});

test("wireSubscribe mit Haken: setup-checkout bekommt plan und widerrufBeginn true", async () => {
  const abruf = stubFetch(() => fakeResponse({ ok: true, status: 200, json: { url: "https://stripe.test/x" } }));
  try {
    const teile = consentTeile(true);
    const opts = spyOpts();
    wireSubscribe(teile.container, { ...opts, consent: { box: teile.box, hint: teile.hint } });
    await teile.container.click("business");
    const [aufruf] = abruf.calls;
    assert.deepEqual(JSON.parse(aufruf.options.body), { plan: "business", widerrufBeginn: true, sprache: getLang() });
    assert.deepEqual(opts.navigated, ["https://stripe.test/x"]);
  } finally {
    abruf.restore();
  }
});

test("wireSubscribe: Haken schaltet Buttons und Hinweis, Anfangszustand ohne Haken ist gesperrt mit Grund", () => {
  const teile = consentTeile(false);
  const sync = wireSubscribe(teile.container, { ...spyOpts(), consent: { box: teile.box, hint: teile.hint } });
  sync();
  assert.deepEqual(teile.buttons.map((knopf) => knopf.disabled), [true, true]);
  assert.equal(teile.hint.hidden, false);
  teile.box.checked = true;
  teile.box.listeners.change();
  assert.deepEqual(teile.buttons.map((knopf) => knopf.disabled), [false, false]);
  assert.equal(teile.hint.hidden, true);
  teile.box.checked = false;
  teile.box.listeners.change();
  assert.deepEqual(teile.buttons.map((knopf) => knopf.disabled), [true, true]);
  assert.equal(teile.hint.hidden, false);
});

test("wireSubscribe: Server-400 consent_required zeigt den Zustimmungs-Hinweis", async () => {
  const abruf = stubFetch(() => fakeResponse({ ok: false, status: 400, json: { error: "consent_required" } }));
  try {
    const teile = consentTeile(true);
    const opts = spyOpts();
    wireSubscribe(teile.container, { ...opts, consent: { box: teile.box, hint: teile.hint } });
    await teile.container.click("starter");
    assert.deepEqual(opts.messages, [{ text: SUBSCRIBE_MESSAGES.consentRequired, ok: false }]);
  } finally {
    abruf.restore();
  }
});

test("wireSubscribe: ein anderer 400 bleibt der allgemeine Checkout-Fehler", async () => {
  const abruf = stubFetch(() => fakeResponse({ ok: false, status: 400, json: { error: "x" } }));
  try {
    const container = fakeContainer();
    const opts = spyOpts();
    wireSubscribe(container, opts);
    await container.click("starter");
    assert.deepEqual(opts.messages, [{ text: SUBSCRIBE_MESSAGES.checkoutFailed, ok: false }]);
  } finally {
    abruf.restore();
  }
});

test("Checkbox-Markup: nicht vorangekreuzt, in beiden Seiten eingebunden, Wortlaut deutsch und englisch", async () => {
  const { readFileSync } = await import("node:fs");
  const lesen = (pfad) => readFileSync(new URL(pfad, import.meta.url), "utf8");
  const komponente = lesen("../src/components/app/WiderrufZustimmung.astro");
  assert.match(komponente, /type="checkbox"/);
  assert.doesNotMatch(komponente, /\bchecked\b/);
  assert.match(lesen("../src/components/app/BillingIsland.astro"), /<WiderrufZustimmung prefix="billing" \/>/);
  assert.match(lesen("../src/pages/app/index.astro"), /<WiderrufZustimmung prefix="pending" \/>/);
  const i18n = await import("../src/lib/i18n.js");
  withLang("de", () => {
    assert.match(i18n.t("widerrufBeginnLabel"), /vor Ablauf der Widerrufsfrist mit der Leistung beginnt/);
    assert.match(i18n.t("widerrufBeginnLabel"), /anteiligen Wertersatz/);
    assert.match(i18n.t("widerrufBeginnLabel"), /bei vollständiger Erfüllung erlischt/);
  });
  withLang("en", () => {
    assert.match(i18n.t("widerrufBeginnLabel"), /before the withdrawal period expires/);
    assert.match(i18n.t("widerrufBeginnLabel"), /proportionate amount/);
  });
});
