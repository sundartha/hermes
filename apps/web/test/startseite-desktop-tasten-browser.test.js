import assert from "node:assert/strict";
import { test } from "node:test";
import { describeHome } from "./halte-im-browser.js";
import { FAST_ANIMATIONS, whenScrollingRests } from "./neue-seite-im-browser.js";
import { DESKTOP_VERSION, HALF, inPage, sceneStops } from "./startseite-im-browser.js";

const LAPTOP = Object.freeze({ width: 1440, height: 900 });
const MOST_TABS = 60;

function focusedControl() {
  const element = document.activeElement;
  const { top, bottom } = element.getBoundingClientRect();
  return { name: element.getAttribute("aria-label") ?? element.innerText, inWindow: bottom > 0 && top < innerHeight, inFooter: element.closest("footer") !== null, control: element.matches("a, button, input, textarea, summary") };
}

function controlsFrom(id) {
  const sections = [document.getElementById(id)];
  while (sections.at(-1).nextElementSibling) sections.push(sections.at(-1).nextElementSibling);
  return sections.flatMap((section) => [...section.querySelectorAll('a[href], button:not(:disabled):not([tabindex="-1"])')]).filter((element) => element.checkVisibility({ visibilityProperty: true })).map((element) => element.getAttribute("aria-label") ?? element.innerText);
}

const FUNCTIONS = [whenScrollingRests, sceneStops, focusedControl, controlsFrom];
const ask = (tab, call) => tab.evaluate(inPage(call, { scope: DESKTOP_VERSION, functions: FUNCTIONS }));

async function goToScene(tab, place) {
  await tab.evaluate(`scrollTo({ top: ${place}, behavior: "instant" })`);
  await ask(tab, "whenScrollingRests()");
}

async function pressAndLook(tab, key) {
  await tab.press(key);
  return Math.round(await ask(tab, "whenScrollingRests()"));
}

function keyTests(onComputer) {
  test("Wer den Cookie-Hinweis wegklickt und Tab drückt, beginnt oben auf der Seite", () =>
    onComputer(LAPTOP, async (tab) => {
      assert.equal(await pressAndLook(tab, "Tab"), 0);
      assert.equal((await ask(tab, "focusedControl()")).name, "Skip to content");
    }));

  for (const [name, key] of Object.entries({ "die Leertaste": "Space", Tab: "Tab", "Pfeil nach unten": "ArrowDown" })) {
    test(`Jeder Druck auf ${name} führt genau an den Anfang der nächsten Szene`, () =>
      onComputer(LAPTOP, async (tab) => {
        const scenes = await ask(tab, "sceneStops()");
        await goToScene(tab, scenes[0]);
        const places = [scenes[0]];
        while (places.length < scenes.length) places.push(await pressAndLook(tab, key));
        assert.deepEqual(places, scenes);
      }));
  }

  test("Umschalt+Tab führt Szene für Szene zurück", () =>
    onComputer(LAPTOP, async (tab) => {
      const scenes = await ask(tab, "sceneStops()");
      await goToScene(tab, scenes.at(-1));
      const places = [scenes.at(-1)];
      while (places.length < scenes.length - 1) places.push(await pressAndLook(tab, "BackTab"));
      assert.deepEqual(places, scenes.slice(1).toReversed());
    }));

  test("Wer „With sound“ angeklickt hat, kommt mit der Leertaste trotzdem zur nächsten Szene, und der Ton bleibt an", () =>
    onComputer(LAPTOP, async (tab) => {
      const [, second, third] = await ask(tab, "sceneStops()");
      await goToScene(tab, second);
      const sound = `document.querySelector('[data-geschichte="desktop"] button[aria-pressed]')`;
      const { left, top, width, height } = await tab.evaluate(`${sound}.getBoundingClientRect().toJSON()`);
      await tab.clickAt(left + width / HALF, top + height / HALF);
      assert.equal(await tab.evaluate(`${sound}.getAttribute("aria-pressed")`), "true", "Der Klick schaltet den Ton nicht ein");
      assert.equal(await pressAndLook(tab, "Space"), third);
      assert.equal(await tab.evaluate(`${sound}.getAttribute("aria-pressed")`), "true", "Die Leertaste hat den Ton wieder ausgeschaltet");
    }));

  test("Nach der letzten Szene erreicht man mit Tab jeden Knopf bis zum Seitenende, und jeder ist im Bild", () =>
    onComputer(LAPTOP, async (tab) => {
      const scenes = await ask(tab, "sceneStops()");
      await goToScene(tab, scenes.at(-1));
      const reached = [];
      for (let press = 0; press < MOST_TABS; press += 1) {
        await pressAndLook(tab, "Tab");
        const focus = await ask(tab, "focusedControl()");
        if (reached.length > 0 && !focus.control) break;
        reached.push(focus);
      }
      assert.deepEqual(reached.filter(({ inWindow }) => !inWindow).map(({ name }) => name), [], "Diese Knöpfe sind beim Durchgehen nicht im Bild");
      const names = reached.map(({ name }) => name);
      const wanted = await ask(tab, `controlsFrom("schutz")`);
      assert.deepEqual(wanted.filter((name) => !names.includes(name)), [], "Diese Knöpfe erreicht Tab nicht");
      assert.ok(reached.at(-1).inFooter, `Tab endet bei „${names.at(-1)}“ statt in der Fußzeile`);
    }));
}

describeHome("Startseite am Desktop: Mit der Tastatur von Halt zu Halt", (inTab) => {
  keyTests((size, check) => inTab({ ...size, ...FAST_ANIMATIONS }, check));
});
