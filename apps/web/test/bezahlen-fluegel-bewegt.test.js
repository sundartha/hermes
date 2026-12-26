import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { SKIP, paymentPage, shownMessage } from "./bezahlseite.js";
import { PAYMENT_FRAME, WIDEST_STACKED, flightSoFar, ofWing, orderingWithWing, untilAt, untilInLogo, untilWing } from "./fluegel-beim-bezahlen.js";
import { failPaymentField } from "./stripe-attrappe.js";
import { FIELDS, clickInto, focusOn } from "./telefonat-im-browser.js";

const LOW_DESKTOP = Object.freeze({ width: 1001, height: 480 });
const FOLLOWS_WITHIN_PX = 2;
const SCROLL_STEP_PX = 10;
const SCROLL_STEPS = 4;
const TALLER_FRAME_PX = 260;
const LEAST_SHIFT_PX = 20;
const VERY_TALL_FRAME_PX = 900;
const FIELD_NEAR_TOP_PX = 90;

const visit = paymentPage("bezahlen-fluegel-bewegt-");
const ordering = orderingWithWing(visit);

const twoFrames = "new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))";
const COLUMN = `(() => {
  let box = document.querySelector("main form");
  while (box && !(/auto|scroll/.test(getComputedStyle(box).overflowY) && box.scrollHeight > box.clientHeight)) box = box.parentElement;
  return box;
})()`;

describe("/neu/app/bezahlen: Der Flügel bleibt an seinem Feld, wenn sich die Seite bewegt", { skip: SKIP }, () => {
  const assertFollows = async (tab, which, before) => {
    const now = await tab.evaluate(ofWing(`offsetFrom(${FIELDS[which]})`));
    const off = Math.hypot(now.left - before.left, now.top - before.top);
    assert.ok(off <= FOLLOWS_WITHIN_PX, `Der Flügel ist ${Math.round(off)} px von seinem Platz am Feld entfernt`);
  };

  for (const { what, scroller } of [
    { what: "die rechte Spalte", scroller: COLUMN },
    { what: "die ganze Seite", scroller: "document.scrollingElement" },
  ]) {
    test(`Rollt ${what}, bleibt er am Feld. Ist es nicht mehr zu sehen, sitzt er im Logo, und kommt es wieder, ist er wieder dort`, async () => {
      await ordering({ size: LOW_DESKTOP }, async ({ tab }) => {
        await tab.evaluate(`${PAYMENT_FRAME}.style.height = "${VERY_TALL_FRAME_PX}px"`);
        await focusOn(tab, "email");
        await tab.evaluate(`${COLUMN}.scrollBy({ top: ${FIELDS.email}.getBoundingClientRect().top - ${FIELD_NEAR_TOP_PX}, behavior: "instant" })`);
        await untilAt(tab, "email", FIELDS.email);
        const place = await tab.evaluate(`${scroller}.scrollTop`);
        const before = await tab.evaluate(ofWing(`offsetFrom(${FIELDS.email})`));
        for (let step = 1; step <= SCROLL_STEPS; step += 1) {
          await tab.evaluate(`(${scroller}.scrollTo({ top: ${place + step * SCROLL_STEP_PX}, behavior: "instant" }), ${twoFrames})`);
          await assertFollows(tab, "email", before);
        }
        assert.ok((await tab.evaluate(`${scroller}.scrollTop`)) > place, "Es ist nichts gerollt, der Test misst nichts");
        await tab.evaluate(`${scroller}.scrollTo({ top: ${scroller}.scrollHeight, behavior: "instant" })`);
        const bottom = await tab.evaluate(`${FIELDS.email}.getBoundingClientRect().bottom`);
        assert.ok(bottom < 0, `Das Feld ist noch zu sehen (bis ${bottom} px), der Test misst nichts`);
        await untilInLogo(tab);
        await tab.evaluate(`${scroller}.scrollTo({ top: ${place}, behavior: "instant" })`);
        await untilAt(tab, "email", FIELDS.email);
        await flightSoFar(tab);
      });
    });
  }

  test("Wird das Zahlungsfeld von Stripe höher oder niedriger, wandert er mit seinem Feld mit", async () => {
    await ordering({}, async ({ tab }) => {
      await focusOn(tab, "consent");
      await untilAt(tab, "consent", FIELDS.consent);
      const before = await tab.evaluate(ofWing(`offsetFrom(${FIELDS.consent})`));
      const top = () => tab.evaluate(`${FIELDS.consent}.getBoundingClientRect().top`);
      for (const height of [`${TALLER_FRAME_PX}px`, ""]) {
        const earlier = await top();
        await tab.evaluate(`${PAYMENT_FRAME}.style.height = ${JSON.stringify(height)}`);
        assert.ok(Math.abs((await top()) - earlier) > LEAST_SHIFT_PX, "Das Feld hat sich nicht verschoben, der Test misst nichts");
        await untilWing(tab, "wieder am verschobenen Feld", `(({ left, top }) => Math.hypot(left - ${before.left}, top - ${before.top}) <= ${FOLLOWS_WITHIN_PX})(offsetFrom(${FIELDS.consent}))`);
      }
      await flightSoFar(tab);
    });
  });

  test("Verschwindet das Zahlungsfeld wegen einer Störung, sitzt er im Logo", async () => {
    await ordering({}, async ({ tab }) => {
      await clickInto(tab, "payment");
      await untilAt(tab, "payment", FIELDS.payment);
      await failPaymentField(tab);
      await shownMessage(tab);
      await untilInLogo(tab);
      await flightSoFar(tab);
    });
  });

  test("Wird das Fenster schmal, sitzt er im Logo", async () => {
    await ordering({}, async ({ tab }) => {
      await focusOn(tab, "email");
      await untilAt(tab, "email", FIELDS.email);
      await tab.resize(WIDEST_STACKED);
      await untilInLogo(tab);
    });
  });
});
