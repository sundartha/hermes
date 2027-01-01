import assert from "node:assert/strict";
import { after, before, describe } from "node:test";
import { resizablePages } from "./gemeinsame-seite.js";
import { inPage } from "./neuer-kundenbereich-blatt.js";
import {
  CALL, NUMBER_SHOWN, PHONE, SKIP, account, lookWhen, openAccountTab, openPage, startAccountSite, stopAccountSite, textIsShown,
} from "./neuer-kundenbereich-im-browser.js";

const PHONE_WITH_BROWSER_BARS = Object.freeze({ width: 390, height: 664 });
const SMALL_PHONE = Object.freeze({ width: 360, height: 640 });
const TALK_TIME = Object.freeze({ de: "Gesprächszeit übrig", en: "Talk time left" });
const PACKS = Object.freeze([{ id: "klein", minutes: 20, amountCents: 499, currency: "eur" }]);
const SIX = Object.freeze(["Agrippa", "Brutus", "Cicero", "Drusus", "Ennius", "Fabius"].map((name) => ({ ...CALL, id: `call_${name}`, recipientName: name })));
const TWO = 2;
const NONE_ONE_AND_TWO = Object.freeze([0, 1, TWO]);
const accountWithCalls = (count) => ({ language }) => account({ language, calls: SIX.slice(0, count), privateNumber: "+491701234567", minutePacks: { packs: PACKS } });

const viewOf = (text) => inPage(`(() => {
  const note = [...document.querySelectorAll("aside section")].find((section) => isShown(section) && oneLine(section.innerText).includes(${JSON.stringify(text)}));
  const { top, bottom } = note.getBoundingClientRect();
  return { top: Math.round(top), bottom: Math.round(bottom), screen: innerHeight };
})()`);
const AT_THE_END = "scrollY > 0 && Math.ceil(scrollY + innerHeight) >= document.documentElement.scrollHeight";

const { onResized, describePages } = resizablePages(async ({ size, lang, calls }) => {
  const tab = await openAccountTab({ size, lang, reply: accountWithCalls(calls) });
  await openPage(tab);
  await lookWhen(tab, `Die Nummer steht als „${NUMBER_SHOWN}“ da`, textIsShown(NUMBER_SHOWN));
  return tab;
});

const onPhone = (name, { calls = SIX.length, ...view }, check) => onResized(name, { situation: `${calls} Anrufe`, calls, ...view }, check);

describe("Neuer Kundenbereich /app: Am Handy gibt es zwei Ansichten, erst Anrufe und Nummer, dann der Rest", { skip: SKIP }, () => {
  before(startAccountSite);
  after(stopAccountSite);

  for (const size of [PHONE, PHONE_WITH_BROWSER_BARS, SMALL_PHONE]) {
    for (const lang of ["de", "en"]) {
      onPhone(`${size.width} × ${size.height} px (${lang}): Ohne Scrollen ist der Zettel mit der Nummer von Hermes ganz zu sehen`, { size, lang }, async (tab) => {
        const { bottom, screen } = await tab.evaluate(viewOf(NUMBER_SHOWN));
        assert.ok(bottom <= screen, `Der Zettel endet bei ${bottom} px, der Bildschirm bei ${screen} px`);
      });

      onPhone(`${size.width} × ${size.height} px (${lang}): Ganz unten ist die Nummer nicht mehr zu sehen, die Gesprächszeit aber ganz`, { size, lang }, async (tab) => {
        await tab.evaluate("scrollTo(0, document.documentElement.scrollHeight)");
        await tab.until("Die Seite steht ganz unten", AT_THE_END);
        const number = await tab.evaluate(viewOf(NUMBER_SHOWN));
        const talkTime = await tab.evaluate(viewOf(TALK_TIME[lang]));
        assert.ok(number.bottom <= 0, `Vom Zettel mit der Nummer sind noch ${number.bottom} px zu sehen`);
        assert.ok(talkTime.top >= 0, `Der Zettel mit der Gesprächszeit ist oben um ${-talkTime.top} px abgeschnitten`);
      });
    }
  }

  for (const calls of NONE_ONE_AND_TWO) {
    for (const [size, lang] of [[PHONE, "en"], [PHONE_WITH_BROWSER_BARS, "de"]]) {
      onPhone(`Bei ${calls} Anrufen auf ${size.width} × ${size.height} px (${lang}): Ohne Scrollen ist die Nummer ganz zu sehen und die Gesprächszeit noch gar nicht`, { size, lang, calls }, async (tab) => {
        const number = await tab.evaluate(viewOf(NUMBER_SHOWN));
        const talkTime = await tab.evaluate(viewOf(TALK_TIME[lang]));
        assert.ok(number.bottom <= number.screen, `Der Zettel mit der Nummer endet bei ${number.bottom} px, der Bildschirm bei ${number.screen} px`);
        assert.ok(talkTime.top >= talkTime.screen, `Die Gesprächszeit beginnt schon bei ${talkTime.top} px, der Bildschirm endet bei ${talkTime.screen} px`);
      });

      onPhone(`Bei ${calls} Anrufen auf ${size.width} × ${size.height} px (${lang}): Ganz unten ist die Nummer nicht mehr zu sehen`, { size, lang, calls }, async (tab) => {
        await tab.evaluate("scrollTo(0, document.documentElement.scrollHeight)");
        await tab.until("Die Seite steht ganz unten", AT_THE_END);
        const number = await tab.evaluate(viewOf(NUMBER_SHOWN));
        assert.ok(number.bottom <= 0, `Vom Zettel mit der Nummer sind noch ${number.bottom} px zu sehen`);
      });
    }
  }

  describePages();
});
