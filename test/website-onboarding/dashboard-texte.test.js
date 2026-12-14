import { test } from "node:test";
import assert from "node:assert/strict";
import { SELF_SERVICE_FREE_FIELDS, SELF_SERVICE_RESTRICT_ONLY_FIELDS } from "../../src/self-service.js";
import {
  SETTINGS_FREE_FIELDS,
  SETTINGS_RESTRICT_ONLY_FIELDS,
  SETTINGS_PERMISSION_TOGGLES,
  NUMBER_STATUS,
  NUMBER_REASON,
  numberPlaceholderText,
  numberPlaceholderAction,
  numberPlaceholderHint,
  callSubtitle,
  callStatusLabel,
  turnRoleLabel,
  settingsPermissionLabel,
  settingsPermissionHint,
  privateNumberStatusText,
  privateNumberMessage,
} from "../../apps/web/src/lib/api.js";
import { callRows, callDirectionLabel, fillCallModal } from "../../apps/web/src/lib/render.js";
import { STRINGS } from "../../apps/web/src/lib/i18n.js";
import {
  SUBSCRIBE_MESSAGES,
  SUBSCRIBE_MESSAGES_DE,
  CANCEL_MESSAGES,
  CANCEL_MESSAGES_DE,
  NEWSLETTER_MESSAGES,
  NEWSLETTER_MESSAGES_DE,
  PLAN_CHOICE_COPY,
  PLAN_CHOICE_COPY_DE,
  BILLING_STATUS_BADGE,
  BILLING_STATUS_BADGE_DE,
  CANCEL_BUTTON_LABEL,
  CONFIRM_CANCEL_BUTTON_LABEL,
} from "../../apps/web/src/lib/subscribe.js";

test("GAP-30 (SOLL, rot) - Frontend- und Server-Feldkatalog sind identisch", () => {
  assert.deepEqual(
    [...SETTINGS_FREE_FIELDS].sort(),
    [...SELF_SERVICE_FREE_FIELDS].sort(),
    "Frontend-FREE_FIELDS driftet vom Server-Vertrag - agentStyle fehlt der UI, allowCalendar/allowBooking kennt der Server nicht mehr",
  );
});

test("GAP-30 (Mechanismus, gruen) - die restrict-only-Liste ist zwischen beiden Paketen deckungsgleich", () => {
  assert.deepEqual(
    [...SETTINGS_RESTRICT_ONLY_FIELDS].sort(),
    [...SELF_SERVICE_RESTRICT_ONLY_FIELDS].sort(),
    "der Paritaets-Mechanismus traegt fuer restrict-only - der GAP-30-Befund betrifft genau EINE Liste (FREE_FIELDS), nicht beide",
  );
});

const DICT_PAIRS = [
  ["subscribe.js SUBSCRIBE_MESSAGES", SUBSCRIBE_MESSAGES, SUBSCRIBE_MESSAGES_DE],
  ["subscribe.js CANCEL_MESSAGES", CANCEL_MESSAGES, CANCEL_MESSAGES_DE],
  ["subscribe.js NEWSLETTER_MESSAGES", NEWSLETTER_MESSAGES, NEWSLETTER_MESSAGES_DE],
  ["subscribe.js PLAN_CHOICE_COPY", PLAN_CHOICE_COPY, PLAN_CHOICE_COPY_DE],
  ["subscribe.js BILLING_STATUS_BADGE", BILLING_STATUS_BADGE, BILLING_STATUS_BADGE_DE],
];

test("dashboard-i18n Etappe 2: jede DE-Uebersetzung hat einen EN-Zwilling (Schluesselparitaet der dynamischen Woerterbuecher)", () => {
  for (const [name, en, de] of DICT_PAIRS) {
    assert.deepEqual(
      Object.keys(de).sort(),
      Object.keys(en).sort(),
      `${name}: DE-Woerterbuch driftet von den EN-Schluesseln (fehlender/ueberzaehliger Key)`,
    );
  }
});

test("dashboard-i18n Etappe 2: die gesetzlich vorgegebenen 312k-Knopftexte tauchen in KEINEM dynamischen Woerterbuch auf", () => {
  const forbiddenValues = [CANCEL_BUTTON_LABEL, CONFIRM_CANCEL_BUTTON_LABEL];
  for (const [name, en, de] of DICT_PAIRS) {
    for (const [dictLabel, dict] of [["EN", en], ["DE", de]]) {
      for (const key of Object.keys(dict)) {
        assert.ok(!forbiddenValues.includes(key), `${name} (${dictLabel}): 312k-Wortlaut als Schluessel "${key}"`);
      }
      for (const value of Object.values(dict)) {
        assert.ok(
          !forbiddenValues.includes(value),
          `${name} (${dictLabel}): enthaelt den gesetzlich vorgegebenen 312k-Wortlaut "${value}" als Wert - das darf nie uebersetzbar werden`,
        );
      }
    }
  }
});

function istLeer(wert) {
  const teile = [wert].flat();
  const text = teile.map((teil) => (typeof teil === "string" ? teil : (teil?.text ?? ""))).join("");
  return text.trim() === "";
}

test("Wörterbuch: Englisch und Deutsch haben genau dieselben Schlüssel, und kein Eintrag ist leer", () => {
  assert.deepEqual(
    Object.keys(STRINGS.de).sort(),
    Object.keys(STRINGS.en).sort(),
    "STRINGS.en und STRINGS.de müssen genau dieselben Schlüssel haben",
  );
  for (const sprache of ["en", "de"]) {
    const leere = Object.entries(STRINGS[sprache]).filter(([, wert]) => istLeer(wert));
    assert.deepEqual(leere, [], `STRINGS.${sprache} darf keinen leeren Eintrag haben`);
  }
});

class Knoten {
  constructor(tag) {
    this.tag = tag;
    this.children = [];
    this.ownText = "";
  }
  set textContent(text) {
    this.ownText = String(text);
    this.children = [];
  }
  get textContent() {
    return this.ownText + this.children.map((kind) => kind.textContent).join("");
  }
  append(...kinder) {
    this.children.push(...kinder);
  }
  replaceChildren(...kinder) {
    this.ownText = "";
    this.children = kinder;
  }
  setAttribute() {}
  addEventListener() {}
  kind(...stellen) {
    return stellen.reduce((knoten, stelle) => knoten.children[stelle], this);
  }
  alleTexte() {
    return [this.ownText, ...this.children.flatMap((kind) => kind.alleTexte())].filter(Boolean);
  }
}

const doc = { createElement: (tag) => new Knoten(tag) };

function mitSprache(sprache, fn) {
  const vorher = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    writable: true,
    value: { getItem: () => sprache, setItem() {}, removeItem() {} },
  });
  try {
    return fn();
  } finally {
    if (vorher) Object.defineProperty(globalThis, "localStorage", vorher);
    else delete globalThis.localStorage;
  }
}

function woerterbuchWerte(sprache) {
  return new Set(Object.values(STRINGS[sprache]).flat().filter((wert) => typeof wert === "string"));
}

const ANRUFE = [
  { direction: "inbound", status: "active", from: "+49 151 1111111" },
  { direction: "outbound", status: "completed", to: "+49 151 2222222", summary: "Termin bestätigt" },
  { direction: "inbound", status: "cancelled", from: "+49 151 3333333" },
  { direction: "outbound", status: "failed", to: "+49 151 4444444" },
];

function angezeigteTexte() {
  const texte = [
    ...Object.values(NUMBER_STATUS).map((status) => numberPlaceholderText({ agent: { numberStatus: status } })),
    numberPlaceholderAction({ agent: { numberStatus: NUMBER_STATUS.FAILED } }).label,
    ...Object.values(NUMBER_REASON).map((grund) => numberPlaceholderHint({ agent: { numberStatusReason: grund } })),
    ...ANRUFE.flatMap((anruf) => [callSubtitle(anruf), callStatusLabel(anruf), callDirectionLabel(anruf)]),
    turnRoleLabel({ role: "caller" }),
    ...SETTINGS_PERMISSION_TOGGLES.flatMap(({ key }) => [settingsPermissionLabel(key), settingsPermissionHint(key)]),
    privateNumberStatusText({}),
    ...["saved", "removed", "missing", "invalid"].map((schluessel) => privateNumberMessage(schluessel)),
    ...callRows(doc, { calls: [] }).flatMap((zeile) => zeile.alleTexte()),
    ...callRows(doc, { calls: ANRUFE }).flatMap((zeile) => zeile.kind(0, 2).alleTexte()),
  ];
  for (const anruf of ANRUFE) {
    const ziele = {
      directionEl: new Knoten("p"),
      contactEl: new Knoten("div"),
      summaryEl: new Knoten("div"),
      transcriptEl: new Knoten("div"),
    };
    fillCallModal(doc, ziele, anruf);
    const kontaktBeschriftung = ziele.contactEl.kind(1, 0);
    texte.push(kontaktBeschriftung.textContent, ...ziele.transcriptEl.alleTexte());
    if (anruf.summary) texte.push(ziele.summaryEl.kind(0).textContent);
  }
  return texte;
}

for (const sprache of ["en", "de"]) {
  test(`Anrufliste, Nummer und Einstellungen zeigen auf ${sprache} nur Texte aus dem gemeinsamen Wörterbuch`, () => {
    const werte = woerterbuchWerte(sprache);
    const texte = mitSprache(sprache, angezeigteTexte);
    const fehlend = texte.filter((text) => !werte.has(text));
    assert.deepEqual(
      fehlend,
      [],
      `jeder angezeigte Text der Anrufliste, Nummer und Einstellungen muss aus STRINGS.${sprache} in apps/web/src/lib/i18n.js kommen`,
    );
  });
}
