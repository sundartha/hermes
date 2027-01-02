import assert from "node:assert/strict";
import { after, before, describe } from "node:test";
import { resizablePages } from "./gemeinsame-seite.js";
import { inPage } from "./neuer-kundenbereich-blatt.js";
import {
  PAGE, SKIP, lookWhen, notActivated, openAccountTab, serverError, startAccountSite, stopAccountSite, textIsShown,
} from "./neuer-kundenbereich-im-browser.js";

const HTTP_OK = 200;
const BREATHING_ROOM_PX = 8;
const NARROWEST = Object.freeze({ width: 1000, height: 760 });
const MESSAGES = Object.freeze([
  { title: "Das hat nicht geklappt", lang: "de", page: PAGE, reply: serverError },
  { title: "That didn’t work", lang: "en", page: PAGE, reply: serverError },
  { title: "Dein Konto ist noch nicht freigeschaltet", lang: "de", page: `${PAGE}?sub=ok`, reply: notActivated },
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

const { onResized, describePages } = resizablePages(async ({ size, lang, situation }) => {
  const { page, reply } = MESSAGES.find(({ title }) => title === situation);
  const tab = await openAccountTab({ reply, size, lang });
  assert.equal(await tab.open(page), HTTP_OK);
  await lookWhen(tab, `„${situation}“ steht da`, textIsShown(situation));
  return tab;
});

describe("Kundenbereich /app im breiten Fenster: Der Flügel verdeckt keine Meldung", { skip: SKIP }, () => {
  before(startAccountSite);
  after(stopAccountSite);

  for (const { title, lang } of MESSAGES) {
    onResized(`1000 × 760 px, „${title}“: Der Flügel hält mindestens ${BREATHING_ROOM_PX} px Abstand zur Überschrift`, { situation: title, lang, size: NARROWEST }, async (tab) => {
      const gap = Math.min(...(await tab.evaluate(GAPS_TO_TITLE)));
      assert.ok(gap >= BREATHING_ROOM_PX, `Zwischen Flügel und Überschrift sind ${gap} px, mindestens ${BREATHING_ROOM_PX} px sollen es sein (negativ heißt überschnitten)`);
    });
  }

  describePages();
});
