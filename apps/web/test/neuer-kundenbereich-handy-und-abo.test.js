import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { inPage } from "./neuer-kundenbereich-blatt.js";
import { CALL, SKIP, account, cardSays, lookWhen, openPage, startAccountSite, stopAccountSite, withTab } from "./neuer-kundenbereich-im-browser.js";

const PACKS = Object.freeze([{ id: "klein", minutes: 20, amountCents: 499, currency: "eur" }]);
const ROUNDING = 1;
const PLAN = "Pro";
const WORDS = Object.freeze({
  de: { phone: "Dein Handy", noPhone: "Noch keins", subscription: "Abo", ends: "Endet am 14. Januar" },
  en: { phone: "Your phone", noPhone: "None yet", subscription: "Subscription", ends: "Ends on January 14" },
});
const SIZES = Object.freeze([{ width: 402, height: 714 }, { width: 360, height: 640 }]);

const lineInCard = (text) => inPage(`(() => {
  const line = [...shownCard().querySelectorAll("*")].findLast((element) => isShown(element) && oneLine(element.innerText) === ${JSON.stringify(text)});
  return line ? boxOf(line) : null;
})()`);

async function boxOfLine(tab, text) {
  const box = await tab.evaluate(lineInCard(text));
  assert.ok(box, `In der Karte steht keine Zeile „${text}“`);
  return box;
}

async function linesOfBothNotes({ lang, cancelled }) {
  const { phone, noPhone, subscription, ends } = WORDS[lang];
  const plan = cancelled ? ends : PLAN;
  const reply = ({ language }) => account({ language, calls: [CALL], minutePacks: { packs: PACKS }, cancelAtPeriodEnd: cancelled });
  const lines = new Map();
  await withTab({ size: SIZES[0], lang, reply }, async (tab) => {
    await openPage(tab);
    await lookWhen(tab, `In der Karte steht „${plan}“`, cardSays(plan));
    for (const size of SIZES) {
      await tab.resize(size);
      lines.set(size, {
        phone: { label: await boxOfLine(tab, phone), value: await boxOfLine(tab, noPhone) },
        subscription: { label: await boxOfLine(tab, subscription), value: await boxOfLine(tab, plan) },
      });
    }
  });
  return lines;
}

const gap = ({ label, value }) => value.top - label.bottom;

function assertClose(actual, expected, message) {
  assert.ok(Math.abs(actual - expected) <= ROUNDING, `${message}: ${actual.toFixed(1)} px statt ${expected.toFixed(1)} px`);
}

describe("Neuer Kundenbereich /app: Nach einer Kündigung stehen „Dein Handy“ und „Abo“ am Handy ordentlich nebeneinander", { skip: SKIP }, () => {
  const notes = { de: {}, en: {} };

  before(async () => {
    await startAccountSite();
    for (const lang of ["de", "en"]) {
      notes[lang].running = await linesOfBothNotes({ lang, cancelled: false });
      notes[lang].cancelled = await linesOfBothNotes({ lang, cancelled: true });
    }
  });
  after(stopAccountSite);

  for (const { size, lang } of SIZES.flatMap((one) => [{ size: one, lang: "de" }, { size: one, lang: "en" }])) {
    const { phone, noPhone, subscription, ends } = WORDS[lang];
    const where = `${size.width} × ${size.height} px (${lang})`;

    test(`${where}: „${phone}“ steht auf der Höhe von „${subscription}“ und „${noPhone}“ auf der Höhe von „${ends}“`, () => {
      const cancelled = notes[lang].cancelled.get(size);
      assertClose(cancelled.phone.label.top, cancelled.subscription.label.top, `„${phone}“ beginnt nicht auf der Höhe von „${subscription}“`);
      assertClose(cancelled.phone.value.top, cancelled.subscription.value.top, `„${noPhone}“ beginnt nicht auf der Höhe von „${ends}“`);
    });

    test(`${where}: Beschriftung und Wert stehen in beiden Karten so dicht beisammen wie bei laufendem Abo`, () => {
      const running = notes[lang].running.get(size);
      const cancelled = notes[lang].cancelled.get(size);
      assertClose(gap(cancelled.phone), gap(running.phone), `Abstand zwischen „${phone}“ und „${noPhone}“ nach der Kündigung`);
      assertClose(gap(cancelled.subscription), gap(running.subscription), `Abstand zwischen „${subscription}“ und „${ends}“ nach der Kündigung`);
    });
  }
});
