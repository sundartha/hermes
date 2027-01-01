import assert from "node:assert/strict";
import { after, before, describe } from "node:test";
import { resizablePages } from "./gemeinsame-seite.js";
import { inPage } from "./neuer-kundenbereich-blatt.js";
import {
  NUMBER_SHOWN, PAGE, SKIP, TAB_AND_CLOCK, answerStateWith, comeBackAfterAMinute, lookWhen, notActivated, openAccountTab, serverError, signedOut, startAccountSite, stopAccountSite, textIsShown,
} from "./neuer-kundenbereich-im-browser.js";
import { PENDING, SUBSCRIPTION_ENDED } from "./neuer-kundenbereich-nach-kauf.js";

const HTTP_OK = 200;
const BILLING_STATUS_PATH = "/api/self-service/billing/status";
const BREATHING_ROOM_PX = 8;
const NARROWEST = Object.freeze({ width: 1000, height: 760 });
const WIDE_WINDOWS = Object.freeze([
  NARROWEST,
  { width: 1024, height: 768 },
  { width: 1180, height: 746 },
  { width: 1194, height: 752 },
  { width: 1280, height: 800 },
  { width: 1440, height: 900 },
]);

const endedSubscription = ({ url }) => (new URL(url).pathname === BILLING_STATUS_PATH ? SUBSCRIPTION_ENDED : null);

async function letLoginExpire(tab) {
  await lookWhen(tab, "Die Nummer steht da", textIsShown(NUMBER_SHOWN));
  answerStateWith(signedOut);
  await comeBackAfterAMinute(tab);
}

const FAILURE = Object.freeze({
  page: PAGE,
  given: { reply: serverError },
  title: { de: "Das hat nicht geklappt", en: "That didn’t work" },
});
const OTHER_MESSAGES = Object.freeze([
  {
    page: `${PAGE}?sub=ok`,
    given: { reply: notActivated },
    title: { de: "Dein Konto ist noch nicht freigeschaltet", en: "Your account is not activated yet" },
  },
  {
    page: `${PAGE}${PENDING}`,
    given: { reply: signedOut },
    title: { de: "Deine Zahlung ist da", en: "Your payment has arrived" },
  },
  {
    page: `${PAGE}${PENDING}`,
    given: { reply: notActivated, answer: endedSubscription },
    title: { de: "Wir sehen gerade kein laufendes Abo", en: "We do not see an active subscription" },
  },
  {
    page: PAGE,
    given: { beforeScripts: [TAB_AND_CLOCK] },
    arrive: letLoginExpire,
    title: { de: "Deine Anmeldung ist abgelaufen", en: "Your session has expired" },
  },
]);
const VIEWS = Object.freeze([
  ...WIDE_WINDOWS.map((size) => ({ message: FAILURE, size })),
  ...OTHER_MESSAGES.map((message) => ({ message, size: NARROWEST })),
]);

const atBothEndsOfFloating = (measure) => inPage(`(() => {
  const wing = [...document.querySelectorAll("header img")].find((image) => isShown(image) && !image.closest("a, picture"));
  const message = [...document.querySelectorAll("header section")].find(isShown);
  const gapTo = (box) => {
    const { left, right, top, bottom } = wing.getBoundingClientRect();
    return Math.floor(Math.max(box.left - right, left - box.right, box.top - bottom, top - box.bottom));
  };
  return [0, 0.5].map((share) => {
    for (const floating of wing.getAnimations()) {
      floating.pause();
      floating.currentTime = share * floating.effect.getTiming().duration;
    }
    return (${measure})();
  });
})()`);

const GAPS_TO_TITLE = atBothEndsOfFloating(`() => {
  const words = document.createRange();
  words.selectNodeContents(message.querySelector("h1"));
  return gapTo(words.getBoundingClientRect());
}`);

const TOUCHED = atBothEndsOfFloating(`() => {
  const targets = [...message.querySelectorAll("a, button")].filter(isShown);
  if (!targets.length) throw new Error("In der Meldung steht weder Knopf noch Verweis, der Test misst nichts");
  const surroundings = [
    ["Büste", document.querySelector("header picture img")],
    ["Streifen oben", document.querySelector(".kb-streifen")],
    ["Mosaik unten", document.querySelector(".borte")],
    ...targets.map((target) => [oneLine(target.innerText), target]),
  ];
  const { left, right, top, bottom } = wing.getBoundingClientRect();
  const cutOff = left < 0 || top < 0 || right > innerWidth || bottom > innerHeight;
  return [...surroundings.filter(([, element]) => gapTo(element.getBoundingClientRect()) <= 0).map(([name]) => name), ...(cutOff ? ["Fensterrand"] : [])];
}`);

const { onResized, describePages } = resizablePages(async ({ size, lang, situation }) => {
  const { page, given, title, arrive = () => null } = [FAILURE, ...OTHER_MESSAGES].find((message) => message.title[lang] === situation);
  const tab = await openAccountTab({ ...given, size, lang });
  assert.equal(await tab.open(page), HTTP_OK);
  await arrive(tab);
  await lookWhen(tab, `„${title[lang]}“ steht da`, textIsShown(title[lang]));
  return tab;
});

describe("Kundenbereich /app im breiten Fenster: Der Flügel verdeckt keine Meldung", { skip: SKIP }, () => {
  before(startAccountSite);
  after(stopAccountSite);

  for (const { message, size } of VIEWS) {
    for (const lang of ["de", "en"]) {
      const where = `${size.width} × ${size.height} px, „${message.title[lang]}“`;

      const view = { situation: message.title[lang], lang, size };

      onResized(`${where}: Der Flügel hält mindestens ${BREATHING_ROOM_PX} px Abstand zur Überschrift`, view, async (tab) => {
        const gap = Math.min(...(await tab.evaluate(GAPS_TO_TITLE)));
        assert.ok(gap >= BREATHING_ROOM_PX, `Zwischen Flügel und Überschrift sind ${gap} px, mindestens ${BREATHING_ROOM_PX} px sollen es sein (negativ heißt überschnitten)`);
      });

      onResized(`${where}: Der Flügel ist ganz im Fenster und berührt weder Büste noch Knopf noch Borte`, view, async (tab) => {
        assert.deepEqual((await tab.evaluate(TOUCHED)).flat(), [], "Das berührt der Flügel");
      });
    }
  }

  describePages();
});
