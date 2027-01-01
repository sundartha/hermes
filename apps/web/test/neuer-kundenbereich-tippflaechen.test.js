import assert from "node:assert/strict";
import { after, before, describe } from "node:test";
import { widerrufZustimmung } from "../../../src/i18n/widerruf-zustimmung-text.ts";
import { resizablePages } from "./gemeinsame-seite.js";
import { inPage } from "./neuer-kundenbereich-blatt.js";
import {
  CALL, NUMBER_SHOWN, PAGE, SKIP, account, json, lookWhen, notActivated, openAccountTab, signedOut, startAccountSite, stopAccountSite, textIsShown,
} from "./neuer-kundenbereich-im-browser.js";
import { PENDING, SUBSCRIPTION_ENDED } from "./neuer-kundenbereich-nach-kauf.js";

const FINGER_PX = 44;
const IPADS = Object.freeze([
  { width: 834, height: 1112 },
  { width: 1194, height: 752 },
  { width: 1032, height: 1294 },
  { width: 1376, height: 940 },
]);
const HTTP_OK = 200;
const BILLING_STATUS_PATH = "/api/self-service/billing/status";
const BRAND = Object.freeze({ de: "Hermes von Sundartha", en: "Hermes by Sundartha" });
const CONTACT = "kontakt@sundartha.com";
const PACKS = Object.freeze([{ slug: "small", minutes: 10, amountCents: 599, currency: "eur", featured: false }]);

const customer = (calls) => ({ language }) => {
  const { status, body } = account({ language, calls, privateNumber: "+491701234567", minutePacks: { packs: PACKS, zustimmung: widerrufZustimmung(language) } });
  return json(status, { ...JSON.parse(body), emailBerichtigbar: true });
};
const endedSubscription = ({ url }) => (new URL(url).pathname === BILLING_STATUS_PATH ? SUBSCRIPTION_ENDED : null);

const NEWEST = "Agrippa";
const CALLS = Object.freeze([NEWEST, "Brutus", "Cicero", "Drusus", "Ennius", "Fabius"].map((recipientName) => ({ ...CALL, id: `call_${recipientName}`, recipientName })));
const SIGNED_IN = Object.freeze({
  de: [BRAND.de, "Abmelden", "Minuten dazubuchen", "Verwalten", "Ändern", "Ändern", "Code zeigen", "Mehr dazu"],
  en: [BRAND.en, "Sign out", "Add minutes", "Manage", "Change", "Change", "Show code", "Learn more"],
});

const SITUATIONS = Object.freeze([
  {
    name: "Bezahlt, aber noch nicht angemeldet",
    page: `${PAGE}${PENDING}`,
    given: { reply: signedOut },
    shown: { de: "Deine Zahlung ist da", en: "Your payment has arrived" },
    targets: {
      de: [BRAND.de, "Noch einmal prüfen", "Anmelden", CONTACT],
      en: [BRAND.en, "Check again", "Sign in", CONTACT],
    },
  },
  {
    name: "Vom Bezahlen zurück, aber das Abo ist beendet",
    page: `${PAGE}${PENDING}`,
    given: { reply: notActivated, answer: endedSubscription },
    shown: { de: "Wir sehen gerade kein laufendes Abo", en: "We do not see an active subscription" },
    targets: { de: [BRAND.de, CONTACT], en: [BRAND.en, CONTACT] },
  },
  {
    name: "Angemeldet, noch ohne Anrufe",
    page: PAGE,
    given: { reply: customer([]) },
    shown: { de: NUMBER_SHOWN, en: NUMBER_SHOWN },
    targets: SIGNED_IN,
  },
  {
    name: "Angemeldet, mit sechs Anrufen",
    page: PAGE,
    given: { reply: customer(CALLS) },
    shown: { de: NUMBER_SHOWN, en: NUMBER_SHOWN },
    targets: { de: [...SIGNED_IN.de, NEWEST], en: [...SIGNED_IN.en, NEWEST] },
  },
]);

const TOUCH_SCREEN = `matchMedia("(pointer: coarse)").matches`;
const SIDEWAYS_PX = "document.documentElement.scrollWidth - document.documentElement.clientWidth";
const TAPPABLE_HEIGHTS = inPage(`[...document.querySelectorAll("header a, header button, main a, main button")].filter(isShown).map((target) => {
  target.scrollIntoView({ block: "center", behavior: "instant" });
  const { left, right } = boxOf(target);
  const rows = Array.from({ length: innerHeight }, (_, row) => document.elementFromPoint((left + right) / 2, row));
  return { name: oneLine(target.textContent), height: rows.filter((hit) => hit?.closest("a, button") === target).length };
})`);

const { onResized, describePages } = resizablePages(async ({ size, lang, touch, situation }) => {
  const { page, given, shown } = SITUATIONS.find(({ name }) => name === situation);
  const tab = await openAccountTab({ ...given, size, lang, touch });
  assert.equal(await tab.open(page), HTTP_OK);
  assert.equal(await tab.evaluate(TOUCH_SCREEN), true, "Der Browser stellt keinen Touchscreen nach, der Test misst nichts");
  await lookWhen(tab, `„${shown[lang]}“ steht da`, textIsShown(shown[lang]));
  return tab;
});

describe("Kundenbereich /app auf dem iPad: Der Finger trifft jeden Knopf und Verweis in Kopf, Anrufen und Karte", { skip: SKIP }, () => {
  before(startAccountSite);
  after(stopAccountSite);

  for (const situation of SITUATIONS) {
    for (const size of IPADS) {
      for (const lang of ["de", "en"]) {
        const where = `${situation.name}, ${size.width} × ${size.height} px (${lang})`;

        const view = { situation: situation.name, lang, touch: true, size };

        onResized(`${where}: Jeder Knopf und Verweis ist mindestens ${FINGER_PX} px hoch antippbar`, view, async (tab) => {
          const found = await tab.evaluate(TAPPABLE_HEIGHTS);
          const expected = situation.targets[lang];
          const present = found.map(({ name }) => expected.find((wanted) => name.includes(wanted))).filter(Boolean);
          assert.deepEqual(present.sort(), [...expected].sort(), "Diese Knöpfe und Verweise müssen auf der Seite stehen, sonst misst der Test sie nicht");
          const tooSmall = found.filter(({ height }) => height < FINGER_PX).map(({ name, height }) => `„${name}“: ${height} px`);
          assert.deepEqual(tooSmall, [], `Zu klein für den Finger, erwartet sind mindestens ${FINGER_PX} px`);
        });

        onResized(`${where}: Die Seite lässt sich nicht seitlich schieben`, view, async (tab) => {
          assert.equal(await tab.evaluate(SIDEWAYS_PX), 0, "So viele px ragt die Seite seitlich über das Fenster hinaus");
        });
      }
    }
  }

  describePages();
});
