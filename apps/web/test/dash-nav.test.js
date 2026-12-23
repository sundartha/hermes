import { test } from "node:test";
import assert from "node:assert/strict";
import { SCROLL_OFFSET_PX, markSection } from "../src/lib/dash-nav.js";

const CALLS = 0;
const SETTINGS = 1;
const BILLING = 2;
const HEAD = 260;
const GAP = 24;
const FOOT = 80;
const STEPS = 400;
const SPACE_ABOVE_SECTION = 96;
const QUARTER = 0.25;

function pageOf({ view, calls, settings, billing }) {
  const starts = [];
  let end = HEAD;
  for (const height of [calls, settings, billing]) {
    starts.push(end);
    end += height + GAP;
  }
  return { starts, view, max: Math.max(0, end + FOOT - view) };
}

const PAGE = pageOf({ view: 900, calls: 420, settings: 900, billing: 760 });
const ENDS_BEFORE_SETTINGS = pageOf({ view: 1400, calls: 300, settings: 820, billing: 180 });
const NO_SCROLL = pageOf({ view: 2000, calls: 300, settings: 700, billing: 220 });

const PAGES = [
  ["Notebook, volle Daten", PAGE],
  ["großer Bildschirm, volle Daten", pageOf({ view: 1080, calls: 420, settings: 900, billing: 760 })],
  ["großer Bildschirm, kurze Abrechnungskarte", pageOf({ view: 1080, calls: 300, settings: 700, billing: 220 })],
  ["hohes Fenster, kurze Abrechnungskarte", pageOf({ view: 1100, calls: 300, settings: 820, billing: 180 })],
  ["sehr hohes Fenster, kaum Scrollweg", ENDS_BEFORE_SETTINGS],
  ["Handy, lange Karten", pageOf({ view: 844, calls: 900, settings: 1500, billing: 1200 })],
  ["Handy, kurze Abrechnungskarte", pageOf({ view: 844, calls: 500, settings: 1300, billing: 160 })],
];

const landingOf = (page, index) => Math.min(Math.max(page.starts[index] - SCROLL_OFFSET_PX, 0), page.max);

function visitor(page, scrollTop = 0) {
  let click = null;
  let position = scrollTop;
  const look = () => {
    const marked = markSection({ ...page, scrollTop: position, click });
    click = marked.click;
    return marked.active;
  };
  return {
    look,
    click(index) {
      const landing = landingOf(page, index);
      click = { index, landing, distance: Math.abs(landing - position) };
      return look();
    },
    scrollTo(target) {
      const from = position;
      const seen = [];
      for (let step = 1; step <= STEPS; step += 1) {
        position = from + ((target - from) * step) / STEPS;
        const active = look();
        if (seen.at(-1) !== active) seen.push(active);
      }
      return seen;
    },
  };
}

test("Dashboard-Menü: Sprungziel lässt 96 px Platz über dem Abschnitt", () => {
  assert.equal(SCROLL_OFFSET_PX, SPACE_ABOVE_SECTION);
});

test("Dashboard-Menü: frisch geladen ist „Anrufe“ markiert", () => {
  for (const [name, page] of [...PAGES, ["Seite ohne Scrollweg", NO_SCROLL]]) {
    assert.equal(visitor(page).look(), CALLS, name);
  }
});

test("Dashboard-Menü: Scrollen bis ans Ende markiert jeden Punkt einmal, zuletzt „Abrechnung“", () => {
  for (const [name, page] of PAGES) {
    assert.deepEqual(visitor(page).scrollTo(page.max), [CALLS, SETTINGS, BILLING], name);
  }
});

test("Dashboard-Menü: Zurückscrollen führt über „Einstellungen“ zu „Anrufe“", () => {
  for (const [name, page] of PAGES) {
    assert.deepEqual(visitor(page, page.max).scrollTo(0), [BILLING, SETTINGS, CALLS], name);
  }
});

test("Dashboard-Menü: ein Klick markiert den Punkt sofort, unterwegs und am Ziel", () => {
  for (const [name, page] of PAGES) {
    for (const start of [0, page.max]) {
      for (const index of [CALLS, SETTINGS, BILLING]) {
        const label = `${name}, von ${start} px zu Punkt ${index}`;
        const guest = visitor(page, start);
        assert.equal(guest.click(index), index, `${label}: direkt nach dem Klick`);
        assert.deepEqual(guest.scrollTo(landingOf(page, index)), [index], `${label}: unterwegs`);
        assert.equal(guest.look(), index, `${label}: am Ziel, etwa nach einer Größenänderung`);
      }
    }
  }
});

test("Dashboard-Menü: nach einem Klick folgt die Markierung wieder dem Scrollen", () => {
  for (const [name, page] of PAGES) {
    for (const index of [CALLS, SETTINGS, BILLING]) {
      const guest = visitor(page);
      guest.click(index);
      guest.scrollTo(landingOf(page, index));
      assert.equal(guest.scrollTo(0).at(-1), CALLS, `${name}, Punkt ${index}: danach ganz nach oben`);
      assert.equal(guest.scrollTo(page.max).at(-1), BILLING, `${name}, Punkt ${index}: danach ans Seitenende`);
    }
  }
});

test("Dashboard-Menü: „Einstellungen“ bleibt nach dem Klick markiert, wenn die Seite vor dem Sprungziel endet", () => {
  const page = ENDS_BEFORE_SETTINGS;
  assert.ok(page.starts[SETTINGS] - SCROLL_OFFSET_PX > page.max, "Beispielseite endet nicht vor dem Sprungziel");
  const guest = visitor(page);
  guest.click(SETTINGS);
  assert.deepEqual(guest.scrollTo(page.max), [SETTINGS]);
});

test("Dashboard-Menü: ohne Scrollweg markiert ein Klick den gewählten Punkt", () => {
  const guest = visitor(NO_SCROLL);
  for (const index of [BILLING, SETTINGS, CALLS]) {
    assert.equal(guest.click(index), index);
    assert.equal(guest.look(), index);
  }
});

test("Dashboard-Menü: wer das Scrollen nach einem Klick abbricht und umkehrt, sieht wieder seinen Abschnitt", () => {
  const guest = visitor(PAGE);
  guest.click(BILLING);
  assert.deepEqual(guest.scrollTo(landingOf(PAGE, BILLING) * QUARTER), [BILLING]);
  assert.equal(guest.scrollTo(0).at(-1), CALLS);
});
