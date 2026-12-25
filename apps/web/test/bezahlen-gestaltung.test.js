import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  DESKTOP,
  EMAIL,
  HTTP,
  NAME,
  PHONE,
  READY_TO_PAY,
  RUNNING_SUBSCRIPTION,
  SHOWN,
  SKIP,
  buy,
  buyButton,
  field,
  fill,
  json,
  paymentPage,
  shownMessage,
  shownOrder,
} from "./bezahlseite.js";
import { AA_NORMAL_TEXT, RATIO_DECIMALS, contrastOf } from "./kontrast.js";
import { shownText } from "./neue-seite-im-browser.js";
import { assertReadable, focusLook, inPage, inScope } from "./startseite-im-browser.js";
import { declineAtStripe, seenByStripe } from "./stripe-attrappe.js";

const NARROWEST_SIDE_BY_SIDE = Object.freeze({ width: 1001, height: 800 });
const WIDEST_STACKED = Object.freeze({ width: 1000, height: 800 });
const MIN_TOUCH_PX = 44;
const MIN_FIELD_FONT_PX = 16;
const MOST_TAB_STOPS = 40;
const HALF = 2;
const WOFF2_START = "wOF2";
const FONT = "Space Grotesk";
const MIN_SHAPE_CONTRAST = 3;
const OUTSIDE_PX = 4;
const EDGE_PX = 10;
const MIN_CHANGED_SHARE = 0.05;
const MOST_TRIES = 100;
const INSIDE_PX = 8;
const VISIBLE_CHANGE = 1.5;
const MIN_LOCKED_SHARE = 0.1;
const MAX_NOISE_SHARE = 0.02;
const CONSENT_REQUEST = /\/checkout-bereit$/;
const DECLINED = "Deine Karte wurde abgelehnt.";
const ACCOUNT_EXISTS = json(HTTP.conflict, { error: "account_exists" });

const visit = paymentPage("bezahlen-gestaltung-");

function colorBytes(color) {
  const context = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d");
  if (!CSS.supports("color", color) || color.includes("var(")) return null;
  context.fillStyle = color;
  context.fillRect(0, 0, 1, 1);
  const { data } = context.getImageData(0, 0, 1, 1);
  return [...data];
}

async function readFile(address) {
  const file = await fetch(address);
  return file.text();
}

function textLooks() {
  const withText = inScope("*").filter((element) => [...element.childNodes].some((node) => node.nodeType === Node.TEXT_NODE && node.data.trim()));
  return withText.map((element) => {
    const grounds = [];
    for (let box = element; box; box = box.parentElement) grounds.unshift(colorBytes(getComputedStyle(box).backgroundColor));
    return { text: shownText(element), look: { color: colorBytes(getComputedStyle(element).color), background: grounds.pop(), backdrop: grounds } };
  });
}

function positions() {
  const around = (elements) => {
    const boxes = elements.map((element) => element.getBoundingClientRect());
    const edge = (name, pick) => pick(...boxes.map((box) => box[name]));
    return { left: edge("left", Math.min), right: edge("right", Math.max), top: edge("top", Math.min), bottom: edge("bottom", Math.max) };
  };
  return {
    amounts: around(inScope("*").filter((element) => element.children.length === 0 && element.textContent.includes("€") && !element.closest("form"))),
    form: around(inScope("input, iframe, form button")),
    windowHeight: innerHeight,
  };
}

function focusedControl() {
  const element = document.activeElement;
  return { index: inScope("a[href], button, input, summary, [tabindex='0']").indexOf(element), look: focusLook(element) };
}

const inOrderPage = (call) => inPage(call, { scope: "main", functions: [colorBytes, textLooks, positions, focusedControl] });

const STATES = [
  {
    what: "Bestellung, alle Angaben fehlen",
    async reach(tab, lang) {
      await shownOrder(tab);
      await buy(tab, lang);
    },
  },
  {
    what: "Zur E-Mail gibt es schon ein Konto",
    given: { ready: ACCOUNT_EXISTS },
    async reach(tab, lang) {
      await shownOrder(tab);
      await fill(tab, { name: NAME, email: EMAIL, consent: true });
      await buy(tab, lang);
      await tab.until("Die Meldung zum vorhandenen Konto steht da", `${SHOWN}.messages.some((message) => /schon ein Konto|already an account|already has an account/i.test(message))`);
    },
  },
  { what: "Die Zahlung ist gescheitert", given: { search: "?sub=failed" }, reach: shownOrder },
  { what: "Der Stand des Abos lässt sich nicht laden", given: { subscription: json(HTTP.serverError, {}) } },
  { what: "Das Zahlungsfeld lädt nicht", given: { checkout: json(HTTP.unavailable, {}) } },
  { what: "Buchen ist nicht möglich", given: { checkout: json(HTTP.forbidden, {}) } },
  { what: "Das Abo ist unklar", given: { subscription: json(HTTP.conflict, { error: "subscription_unclear" }) } },
  { what: "Bezahlt, aber das Konto gibt es schon", given: { search: "?sub=account_exists" } },
  { what: "Die Zahlung wird geprüft", given: { search: "?card=error" } },
  {
    what: "Das Abo läuft schon",
    given: { subscription: RUNNING_SUBSCRIPTION },
    reach: (tab) => tab.until("Der Verweis zum Kundenbereich steht da", `document.querySelector('main a[href="/app"]').checkVisibility()`),
  },
];
const VIEWS = [
  { size: PHONE, lang: "de", browserLanguage: "de-DE" },
  { size: PHONE, lang: "en", browserLanguage: "en-US" },
  { size: DESKTOP, lang: "de", browserLanguage: "de-DE" },
];

const hexOf = (bytes) => `#${Buffer.from(bytes).toString("hex")}`;

function ratioOf({ color, background, backdrop }) {
  return contrastOf({ color: hexOf(color), background: hexOf(background), backdrop: backdrop.map(hexOf) });
}

function assertContrast(looks, where) {
  assert.ok(looks.length > 0, `${where}: kein sichtbarer Text`);
  const ratios = looks.map(({ text, look }) => ({ text, ratio: ratioOf(look) }));
  const faint = ratios.filter(({ ratio }) => ratio < AA_NORMAL_TEXT).map(({ text, ratio }) => `„${text}“ ${ratio.toFixed(RATIO_DECIMALS)}:1`);
  assert.deepEqual(faint, [], `${where}: Text mit zu wenig Kontrast, nötig ${AA_NORMAL_TEXT}:1`);
}

describe("/neu/app/bezahlen: Aufteilung auf Handy und Desktop", { skip: SKIP }, () => {
  for (const size of [DESKTOP, NARROWEST_SIDE_BY_SIDE]) {
    test(`${size.width} px breit: Links steht die Bestellung mit den Beträgen, rechts daneben das Formular, beides ohne Rollen zu sehen`, async () => {
      await visit({ size }, async ({ tab }) => {
        await shownOrder(tab);
        const { amounts, form, windowHeight } = await tab.evaluate(inOrderPage("positions()"));
        const seen = JSON.stringify({ amounts, form });
        assert.ok(amounts.right <= form.left, `Das Formular steht nicht rechts neben den Beträgen: ${seen}`);
        assert.ok(amounts.bottom <= windowHeight && form.top < windowHeight, `Beträge oder Formular beginnen erst unterhalb des Fensters: ${seen}`);
        assertReadable(await tab.evaluate(inOrderPage("whatIsShown()")), `${size.width} px`);
      });
    });
  }

  for (const size of [WIDEST_STACKED, PHONE]) {
    test(`${size.width} px breit: Zuerst kommt die Bestellung mit den Beträgen, darunter das Formular`, async () => {
      await visit({ size }, async ({ tab }) => {
        await shownOrder(tab);
        const { amounts, form } = await tab.evaluate(inOrderPage("positions()"));
        assert.ok(amounts.bottom <= form.top, `Das Formular steht nicht unter den Beträgen: ${JSON.stringify({ amounts, form })}`);
      });
    });
  }

  test("Auf dem Handy sind Felder und Kaufknopf groß genug zum Tippen, und der Browser vergrößert die Seite beim Tippen nicht", async () => {
    await visit({ size: PHONE }, async ({ tab }) => {
      await shownOrder(tab);
      for (const [what, element] of Object.entries({ Name: field("name"), "E-Mail": field("email"), Kaufknopf: buyButton("de") })) {
        const { height, font } = await tab.evaluate(`((element) => ({ height: element.getBoundingClientRect().height, font: parseFloat(getComputedStyle(element).fontSize) }))(${element})`);
        assert.ok(height >= MIN_TOUCH_PX, `${what} ist nur ${height} px hoch, nötig sind ${MIN_TOUCH_PX} px`);
        assert.ok(font >= MIN_FIELD_FONT_PX, `${what} hat nur ${font} px Schrift, nötig sind ${MIN_FIELD_FONT_PX} px`);
      }
    });
  });
});

describe("/neu/app/bezahlen: Jede Ansicht ist lesbar", { skip: SKIP }, () => {
  for (const { what, given, reach = shownMessage } of STATES) {
    test(`${what}: Auf Handy und Desktop ist kein Text abgeschnitten oder verdeckt, und jeder hebt sich genug vom Grund ab`, async () => {
      for (const { size, lang, browserLanguage } of VIEWS) {
        await visit({ ...given, size, browserLanguage }, async ({ tab }) => {
          await reach(tab, lang);
          await tab.settle();
          const where = `${what}, ${size.width} px, ${lang}`;
          assertContrast(await tab.evaluate(inOrderPage("textLooks()")), where);
          assertReadable(await tab.evaluate(inOrderPage("whatIsShown()")), where);
        });
      }
    });
  }
});

describe("/neu/app/bezahlen: Der Fokus ist zu sehen", { skip: SKIP }, () => {
  test("Mit der Tabulatortaste ist jedes Bedienelement erreichbar und sieht mit Fokus anders aus als ohne", async () => {
    await visit({}, async ({ tab }) => {
      await shownOrder(tab);
      const controls = await tab.evaluate(inOrderPage("controls()"));
      const focused = new Map();
      for (let stop = 0; stop < MOST_TAB_STOPS && focused.size < controls.length; stop += 1) {
        await tab.press("Tab");
        const { index, look } = await tab.evaluate(inOrderPage("focusedControl()"));
        if (index >= 0) focused.set(index, look);
      }
      assert.equal(focused.size, controls.length, `Mit Tab sind nur ${focused.size} von ${controls.length} Bedienelementen erreichbar`);
      const unmarked = controls.map((control, index) => ({ ...control, index })).filter(({ look, index }) => look === focused.get(index));
      assert.deepEqual(unmarked, [], "Diese Bedienelemente zeigen den Fokus nicht");
    });
  });

  for (const { what, which, filled } of [
    { what: "Name", which: "name", filled: {} },
    { what: "Haken", which: "consent", filled: { name: NAME, email: EMAIL } },
  ]) {
    test(`${what} fehlt beim Absenden mit der Tastatur: Am markierten Feld ist zu sehen, dass der Fokus dort steht`, async () => {
      await visit({}, async ({ tab }) => {
        await shownOrder(tab);
        await fill(tab, filled);
        await tab.evaluate(`${buyButton("de")}.focus()`);
        await tab.press("Enter");
        await tab.until(`Der Fokus steht auf: ${what}`, `document.activeElement === ${field(which)}`);
        await tab.settle();
        const { look: withFocus } = await tab.evaluate(inOrderPage("focusedControl()"));
        await tab.evaluate("document.activeElement.blur()");
        await tab.settle();
        const without = await tab.evaluate(inOrderPage(`focusLook(${field(which)})`));
        assert.notEqual(withFocus, without, "Das als fehlend markierte Feld sieht mit Fokus genauso aus wie ohne");
      });
    });
  }
});

describe("/neu/app/bezahlen: Das Zahlungsfeld von Stripe sieht aus wie unser Formular", { skip: SKIP }, () => {
  test("Stripe bekommt die Farben unserer Felder, des Hinweises und des Kaufknopfs", async () => {
    await visit({}, async ({ tab }) => {
      await shownOrder(tab);
      await buy(tab);
      const { elementsOptions } = await seenByStripe(tab);
      const given = elementsOptions[0].appearance?.variables ?? {};
      const ours = {
        colorText: [field("name"), "color"],
        colorBackground: [field("name"), "backgroundColor"],
        colorPrimary: [buyButton("de"), "backgroundColor"],
        colorDanger: [`document.getElementById(${field("name")}.getAttribute("aria-describedby"))`, "color"],
      };
      for (const [name, [element, property]] of Object.entries(ours)) {
        const expected = await tab.evaluate(inOrderPage(`colorBytes(getComputedStyle(${element}).${property})`));
        const actual = await tab.evaluate(inOrderPage(`colorBytes(${JSON.stringify(given[name] ?? "")})`));
        assert.deepEqual(actual, expected, `${name} ist bei Stripe „${given[name]}“, unser Formular hat ${hexOf(expected)}`);
      }
    });
  });

  test(`Stripe bekommt ${FONT} als vollständige Adresse derselben Schriftdatei, die auch die Seite benutzt`, async () => {
    await visit({}, async ({ tab }) => {
      await shownOrder(tab);
      const { elementsOptions } = await seenByStripe(tab);
      const { appearance, fonts = [] } = elementsOptions[0];
      const firstFont = /^["']?([^"',]*)/.exec(appearance?.variables?.fontFamily ?? "")[1];
      assert.equal(firstFont, FONT, "Das Zahlungsfeld benutzt nicht unsere Schrift");

      const ours = fonts.filter(({ family }) => family === FONT);
      const addresses = ours.map(({ src = "" }) => /url\(\s*["']?([^"')]+)/.exec(src)?.[1] ?? src);
      assert.ok(addresses.length > 0, `Stripe bekommt keine Schriftdatei für ${FONT}`);
      const relative = addresses.filter((address) => !URL.canParse(address));
      assert.deepEqual(relative, [], "Der Rahmen von Stripe liegt auf fremder Adresse und findet eine Schrift nur mit vollständiger Adresse");
      assert.ok(addresses.some((address) => tab.requests.includes(address)), `Keine dieser Schriftdateien benutzt auch die Seite: ${addresses.join(" | ")}`);
      for (const address of addresses) {
        assert.match(new URL(address).pathname, /\.woff2$/, "Nur .woff2 gibt der Server für fremde Adressen frei");
        const content = await tab.evaluate(`(${readFile})(${JSON.stringify(address)})`);
        assert.ok(content.startsWith(WOFF2_START), `Unter ${address} liegt keine Schrift`);
      }
    });
  });
});

const RECORD_TRANSITIONS = `void (window.__uebergaenge = [], document.addEventListener("transitionrun", (event) => {
  const lasting = event.target.getAnimations().some((animation) => animation.effect.getComputedTiming().activeDuration > 50);
  if (lasting) window.__uebergaenge.push(event.propertyName);
}, true))`;

describe("/neu/app/bezahlen: Bewegungen sind abgeschaltet", { skip: SKIP }, () => {
  for (const size of [DESKTOP, PHONE]) {
    test(`${size.width} px breit: Beim Laden, unter der Maus und beim Absenden bewegt sich nichts`, async () => {
      await visit({ size, reducedMotion: true }, async ({ tab }) => {
        await shownOrder(tab);
        await tab.evaluate(RECORD_TRANSITIONS);
        const [left, top] = await tab.evaluate(`((button) => {
          button.scrollIntoView({ block: "center", behavior: "instant" });
          const box = button.getBoundingClientRect();
          return [box.left + box.width / ${HALF}, box.top + box.height / ${HALF}];
        })(${buyButton("de")})`);
        await tab.clickAt(left, top);
        await tab.until("Der Fokus steht auf dem ersten fehlenden Feld", `document.activeElement === ${field("name")}`);
        await tab.settle();
        const moved = [...(await tab.motions()), ...(await tab.evaluate("window.__uebergaenge"))];
        assert.deepEqual(moved, [], "Trotz abgeschalteter Bewegungen läuft eine Animation");
      });
    });
  }
});

async function decodePixels({ png, left, top, width, height }) {
  const CHANNELS = 4;
  const bytes = Uint8Array.from(atob(png), (char) => char.charCodeAt(0));
  const picture = await createImageBitmap(new Blob([bytes], { type: "image/png" }));
  const context = Object.assign(document.createElement("canvas"), { width: picture.width, height: picture.height }).getContext("2d");
  context.drawImage(picture, 0, 0);
  const { data } = context.getImageData(left, top, width, height);
  return Array.from({ length: width * height }, (none, index) => [...data.slice(index * CHANNELS, (index + 1) * CHANNELS)]);
}

async function pictureOf(tab, element) {
  const area = await tab.evaluate(`((element) => {
    Object.assign(element.style, { position: "relative", top: "0px" });
    element.scrollIntoView({ block: "center", behavior: "instant" });
    const { top: unaligned } = element.getBoundingClientRect();
    element.style.top = Math.round(unaligned) - unaligned + "px";
    const box = element.getBoundingClientRect();
    const [left, top] = [Math.round(box.left) - ${OUTSIDE_PX}, Math.round(box.top) - ${OUTSIDE_PX}];
    return { left, top, width: Math.round(box.width) + 2 * ${OUTSIDE_PX}, height: Math.round(box.height) + 2 * ${OUTSIDE_PX} };
  })(${element})`);
  await tab.settle();
  const { data: png } = await tab.cdp("Page.captureScreenshot", { format: "png" });
  return { ...area, pixels: await tab.evaluate(`(${decodePixels})(${JSON.stringify({ png, ...area })})`) };
}

const contrastBetween = (one, other) => contrastOf({ color: hexOf(one), background: hexOf(other), backdrop: [] });

function edgeContrast({ pixels, width, height }) {
  const middle = Math.floor(height / HALF) * width;
  const [ground, ...towardsInside] = pixels.slice(middle, middle + EDGE_PX);
  return Math.max(...towardsInside.map((pixel) => contrastBetween(pixel, ground)));
}

describe("/neu/app/bezahlen: Kontrastdesign von Windows", { skip: SKIP }, () => {
  for (const [what, contrastTheme] of [["helles", "light"], ["dunkles", "dark"]]) {
    test(`${what} Design: Felder, Haken und Kaufknopf haben einen sichtbaren Rand, und ein gesetzter Haken sieht anders aus als ein leerer`, async () => {
      await visit({ contrastTheme }, async ({ tab }) => {
        await shownOrder(tab);
        assert.equal(await tab.evaluate(`matchMedia("(forced-colors: active)").matches`), true, "Das Kontrastdesign ist nicht an, der Test misst nichts");
        const faint = [];
        for (const [name, element] of Object.entries({ Name: field("name"), "E-Mail": field("email"), Haken: field("consent"), Kaufknopf: buyButton("de") })) {
          const ratio = edgeContrast(await pictureOf(tab, element));
          if (ratio < MIN_SHAPE_CONTRAST) faint.push(`${name} ${ratio.toFixed(RATIO_DECIMALS)}:1`);
        }
        const empty = await pictureOf(tab, field("consent"));
        await fill(tab, { consent: true });
        const ticked = await pictureOf(tab, field("consent"));
        const changed = ticked.pixels.filter((pixel, index) => contrastBetween(pixel, empty.pixels[index]) >= MIN_SHAPE_CONTRAST).length / ticked.pixels.length;
        if (changed < MIN_CHANGED_SHARE) faint.push(`gesetzter Haken gegen leeren: nur ${changed.toFixed(RATIO_DECIMALS)} der Fläche anders, nötig ${MIN_CHANGED_SHARE}`);
        assert.deepEqual(faint, [], `Im Kontrastdesign nicht zu erkennen, nötig ${MIN_SHAPE_CONTRAST}:1`);
      });
    });
  }
});

function changedShare(one, other) {
  if (one.width !== other.width || one.height !== other.height) return 1;
  return one.pixels.filter((pixel, index) => contrastBetween(pixel, other.pixels[index]) >= VISIBLE_CHANGE).length / one.pixels.length;
}

function textContrast({ pixels, width, height }) {
  const margin = OUTSIDE_PX + INSIDE_PX;
  const isInside = (position, length) => position >= margin && position < length - margin;
  const inside = pixels.filter((pixel, index) => isInside(index % width, width) && isInside(Math.floor(index / width), height));
  const amounts = Map.groupBy(inside, hexOf);
  const [ground] = [...amounts.values()].sort((one, other) => other.length - one.length)[0];
  return Math.max(...[...amounts.values()].map(([pixel]) => contrastBetween(pixel, ground)));
}

describe("/neu/app/bezahlen: Der Kaufknopf zeigt, dass die Zahlung läuft", { skip: SKIP }, () => {
  const BUTTON = `document.querySelector("main form button")`;
  const messageShown = (part) => `${SHOWN}.messages.some((message) => message.includes(${JSON.stringify(part)}))`;

  for (const { what, size, reducedMotion } of [
    { what: "Rechner", size: DESKTOP, reducedMotion: false },
    { what: "Handy (320 px)", size: PHONE, reducedMotion: false },
    { what: "Handy (320 px), Bewegungen abgeschaltet", size: PHONE, reducedMotion: true },
  ]) {
    test(`${what}: Bis zur Antwort sieht er deutlich anders aus und bleibt lesbar, nach einer Störung oder Ablehnung sieht er aus wie am Anfang`, async () => {
      await visit({ size, reducedMotion, ready: null }, async ({ tab, answerWith }) => {
        await shownOrder(tab);
        await fill(tab, { name: NAME, email: EMAIL, consent: true });
        const before = await pictureOf(tab, BUTTON);
        await tab.evaluate(RECORD_TRANSITIONS);

        const held = tab.hold(CONSENT_REQUEST);
        await buy(tab);
        for (let tries = 0; held.count() === 0 && tries < MOST_TRIES; tries += 1) await tab.settle();
        assert.equal(held.count(), 1, "Die Anfrage an den Server läuft nicht, der Test misst nichts");
        const locked = await pictureOf(tab, BUTTON);
        const share = changedShare(before, locked);
        assert.ok(share >= MIN_LOCKED_SHARE, `Während der Zahlung sieht der Kaufknopf aus wie vorher: nur ${share.toFixed(RATIO_DECIMALS)} seiner Fläche ist anders, nötig ${MIN_LOCKED_SHARE}`);
        const ratio = textContrast(locked);
        assert.ok(ratio >= AA_NORMAL_TEXT, `Die Schrift auf dem gesperrten Kaufknopf hat nur ${ratio.toFixed(RATIO_DECIMALS)}:1 Kontrast, nötig ${AA_NORMAL_TEXT}:1`);
        if (reducedMotion) assert.deepEqual([...(await tab.motions()), ...(await tab.evaluate("window.__uebergaenge"))], [], "Trotz abgeschalteter Bewegungen läuft eine Animation");

        held.release();
        await tab.until("Die Störung wird gemeldet", messageShown("noch einmal"));
        const afterFailure = changedShare(before, await pictureOf(tab, BUTTON));
        assert.ok(afterFailure <= MAX_NOISE_SHARE, `Nach der Störung sieht der Kaufknopf nicht wieder aus wie am Anfang: ${afterFailure.toFixed(RATIO_DECIMALS)} der Fläche ist anders`);

        answerWith({ ready: READY_TO_PAY });
        await declineAtStripe(tab, DECLINED);
        await buy(tab);
        await tab.until("Die Ablehnung wird gemeldet", messageShown(DECLINED));
        const afterDecline = changedShare(before, await pictureOf(tab, BUTTON));
        assert.ok(afterDecline <= MAX_NOISE_SHARE, `Nach der Ablehnung sieht der Kaufknopf nicht wieder aus wie am Anfang: ${afterDecline.toFixed(RATIO_DECIMALS)} der Fläche ist anders`);
      });
    });
  }
});
