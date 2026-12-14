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
  CANCEL_BUTTON_LABEL,
  CANCEL_BUTTON_LABEL_EN,
  CONFIRM_CANCEL_BUTTON_LABEL,
  CONFIRM_CANCEL_BUTTON_LABEL_EN,
  cancelButtonLabel,
  confirmCancelButtonLabel,
  planTiles,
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
    this.dataset = {};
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
  mitKlasse(klasse) {
    const eigene = this.className === klasse ? [this] : [];
    return [...eigene, ...this.children.flatMap((kind) => kind.mitKlasse(klasse))];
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

const KUENDIGUNGS_WORTLAUT = {
  de: { kuendigen: "Verträge kündigen", bestaetigen: "Jetzt kündigen" },
  en: { kuendigen: "Cancel contracts", bestaetigen: "Cancel now" },
};

function textTeile(wert) {
  return [wert].flat().map((teil) => (typeof teil === "string" ? teil : (teil?.text ?? "")));
}

test("§ 312k: die Kündigungsknöpfe tragen je Sprache genau den gesetzlichen Wortlaut", () => {
  assert.equal(CANCEL_BUTTON_LABEL, KUENDIGUNGS_WORTLAUT.de.kuendigen);
  assert.equal(CONFIRM_CANCEL_BUTTON_LABEL, KUENDIGUNGS_WORTLAUT.de.bestaetigen);
  assert.equal(CANCEL_BUTTON_LABEL_EN, KUENDIGUNGS_WORTLAUT.en.kuendigen);
  assert.equal(CONFIRM_CANCEL_BUTTON_LABEL_EN, KUENDIGUNGS_WORTLAUT.en.bestaetigen);
  for (const sprache of ["de", "en"]) {
    const angezeigt = mitSprache(sprache, () => ({
      kuendigen: cancelButtonLabel(),
      bestaetigen: confirmCancelButtonLabel(),
    }));
    assert.deepEqual(angezeigt, KUENDIGUNGS_WORTLAUT[sprache], `§ 312k-Wortlaut auf ${sprache} muss unverändert sein`);
  }
});

test("§ 312k: der Wortlaut der Kündigungsknöpfe steht in keinem Wert von STRINGS.de", () => {
  const verboten = [CANCEL_BUTTON_LABEL, CONFIRM_CANCEL_BUTTON_LABEL];
  const treffer = Object.entries(STRINGS.de).filter(([, wert]) =>
    textTeile(wert).some((teil) => verboten.some((wortlaut) => teil.includes(wortlaut))),
  );
  assert.deepEqual(treffer, [], "der gesetzlich vorgegebene § 312k-Wortlaut darf nie übersetzbar im Wörterbuch stehen");
});

const LEISTUNGSZEILEN = {
  de: [
    [
      "30 Gesprächsminuten pro Monat",
      "1 Telefonnummer",
      "Nimmt Anrufe an und fasst sie zusammen",
      "Anrufverlauf in deinem Bereich",
    ],
    ["120 Gesprächsminuten pro Monat", "1 Telefonnummer", "Ruft für dich an", "Bevorzugter Support"],
  ],
  en: [
    ["30 minutes of calls per month", "1 phone number", "Answer and summarise calls", "Call history in your area"],
    ["120 minutes of calls per month", "1 phone number", "Outgoing calls on your behalf", "Priority support"],
  ],
};

for (const sprache of ["de", "en"]) {
  test(`Tarifkacheln im Kundenbereich zeigen auf ${sprache} die Leistungszeilen in dieser Sprache (Starter, Pro)`, () => {
    const kacheln = mitSprache(sprache, () => planTiles(doc));
    const zeilen = kacheln.map((kachel) => kachel.mitKlasse("plan-feature").map((zeile) => zeile.textContent));
    assert.deepEqual(
      zeilen,
      LEISTUNGSZEILEN[sprache],
      `die Leistungszeilen der Tarifkacheln müssen auf ${sprache} in dieser Sprache erscheinen`,
    );
  });
}
