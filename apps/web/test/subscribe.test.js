import { test } from "node:test";
import assert from "node:assert/strict";

import { ApiError } from "../src/lib/api.js";
import { getLang } from "../src/lib/i18n.js";
import { PLAN_CATALOG } from "../src/lib/plans.js";
import {
  planTiles,
  quotaLine,
  quotaUsedPercent,
  wireSubscribe,
  SUBSCRIBE_MESSAGES,
  PLAN_CHOICE_COPY,
  renderPlanChoice,
  dismissPlanChoice,
  CANCEL_BUTTON_LABEL,
  cancelButtonLabel,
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
}

const fakeDocument = {
  createElement: (tag) => new FakeElement(tag),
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

test("CANCEL_BUTTON_LABEL: Wortlaut des Kündigungslinks ins Kundenportal", () => {
  assert.equal(CANCEL_BUTTON_LABEL, "Verträge hier kündigen");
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

test("DE-Modus: quotaLine ist deutsch", () => {
  withLang("de", () => {
    assert.equal(quotaLine({ remainingMinutes: 5, includedMinutes: 30 }), "5 von 30 Minuten übrig");
  });
});

test("DE-Modus: SUBSCRIBE_MESSAGES/PLAN_CHOICE_COPY laufen ueber wireSubscribe deutsch", async () => {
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

const GERMAN_CHECKOUT_ERRORS = [
  { status: 409, error: "already_subscribed", text: "Du hast bereits ein Abo." },
  { status: 500, error: "internal", text: "Checkout konnte nicht gestartet werden." },
];

for (const { status, error, text } of GERMAN_CHECKOUT_ERRORS) {
  test(`Tarifwahl auf Deutsch: Antwort ${status} ${error} zeigt "${text}"`, async () => {
    await withLangAsync("de", async () => {
      const stub = stubFetch(() => fakeResponse({ ok: false, status, json: { error } }));
      try {
        const container = fakeContainer();
        const opts = spyOpts();
        wireSubscribe(container, opts);
        await container.click("starter");
        assert.deepEqual(opts.messages, [{ text, ok: false }]);
      } finally {
        stub.restore();
      }
    });
  });
}

test("Kuendigungs-Weg sprachbewusst: DE-Modus woertlicher Linktext, EN-Modus eindeutige englische Formulierung", () => {
  assert.equal(CANCEL_BUTTON_LABEL, "Verträge hier kündigen");
  assert.equal(cancelButtonLabel(), "Cancel contracts here");

  withLang("de", () => {
    assert.equal(cancelButtonLabel(), "Verträge hier kündigen");
  });

  assert.equal(cancelButtonLabel(), "Cancel contracts here");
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

test("wireSubscribe: ein 400 consent_required ist der allgemeine Checkout-Fehler, kein eigener Zustimmungs-Hinweis", async () => {
  const abruf = stubFetch(() => fakeResponse({ ok: false, status: 400, json: { error: "consent_required" } }));
  try {
    const container = fakeContainer();
    const opts = spyOpts();
    wireSubscribe(container, opts);
    await container.click("starter");
    assert.deepEqual(
      opts.messages,
      [{ text: SUBSCRIBE_MESSAGES.checkoutFailed, ok: false }],
      "die Zustimmung gibt der Kunde auf der Stripe-Seite, Hermes kennt keinen eigenen Hinweis dazu",
    );
  } finally {
    abruf.restore();
  }
});

test("Kein eigenes Häkchen im Web: kein Zustimmungs-Baustein in den Seiten, keine Zustimmungs-Texte", async () => {
  const { existsSync, readFileSync } = await import("node:fs");
  const pfad = (relativ) => new URL(relativ, import.meta.url);
  assert.equal(
    existsSync(pfad("../src/components/app/WiderrufZustimmung.astro")),
    false,
    "der Häkchen-Baustein des Webs entfällt, das Pflicht-Häkchen steht auf der Stripe-Seite",
  );
  for (const seite of ["../src/components/app/BillingIsland.astro", "../src/pages/app/index.astro"]) {
    assert.doesNotMatch(readFileSync(pfad(seite), "utf8"), /WiderrufZustimmung/, `${seite} bindet kein eigenes Häkchen ein`);
  }
  const { STRINGS } = await import("../src/lib/i18n.js");
  for (const sprache of ["de", "en"]) {
    for (const schluessel of ["widerrufBeginnLabel", "widerrufBeginnHint", "subMsg_consentRequired"]) {
      assert.equal(STRINGS[sprache][schluessel], undefined, `${sprache}: kein Text ${schluessel} mehr`);
    }
  }
  assert.equal(SUBSCRIBE_MESSAGES.consentRequired, undefined, "keine Meldung consentRequired mehr");
});
