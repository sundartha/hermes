import assert from "node:assert/strict";
import { test } from "node:test";

import { STRINGS, t } from "../../apps/web/src/lib/i18n.js";
import { HOME_GERMAN } from "../../apps/web/src/lib/home-german.js";
import { PLAN_CATALOG } from "../../apps/web/src/lib/plans.js";
import { CANCEL_BUTTON_LABEL } from "../../apps/web/src/lib/subscribe.js";

const SPEICHERNAME_SPRACHWAHL = "hermes.lang.v2";

function mitGespeicherterSprache(lang, fn) {
  const vorher = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
  const speicher = new Map(lang ? [[SPEICHERNAME_SPRACHWAHL, lang]] : []);
  Object.defineProperty(globalThis, "localStorage", {
    configurable: true,
    writable: true,
    value: {
      getItem: (key) => (speicher.has(key) ? speicher.get(key) : null),
      setItem: (key, value) => speicher.set(key, String(value)),
      removeItem: (key) => speicher.delete(key),
    },
  });
  try {
    return fn();
  } finally {
    if (vorher) Object.defineProperty(globalThis, "localStorage", vorher);
    else delete globalThis.localStorage;
  }
}

function textVon(wert) {
  if (typeof wert === "string") return wert;
  if (Array.isArray(wert)) return wert.map(textVon).join("");
  if (wert && typeof wert === "object") return textVon(wert.text ?? "");
  return "";
}

test("Startseite: HOME_GERMAN ist das gemeinsame deutsche Wörterbuch STRINGS.de", () => {
  assert.equal(HOME_GERMAN, STRINGS.de, "home-german.js soll nur noch auf STRINGS.de aus i18n.js verweisen");
});

test("Startseite: deutsche Texte der Startseite kommen wortgleich über t(key, \"de\")", () => {
  assert.equal(t("skip", "de"), "Zum Inhalt springen", "t(\"skip\", \"de\") soll den deutschen Startseitentext liefern");
  assert.equal(t("navPricing", "de"), "Preise");
  assert.equal(t("uc1Title", "de"), "Du sitzt im Meeting. Anna ruft an.");
  assert.equal(t("ckAcceptAll", "de"), "Alle akzeptieren");
  assert.equal(t("perMonth", "de"), "pro Monat, inkl. MwSt.");
});

test("Startseite: Listenwerte reicht t(key, \"de\") unverändert durch", () => {
  assert.deepEqual(
    t("heroTitle", "de"),
    ["Gib deiner KI eine ", { tag: "em", text: "Telefon­nummer." }],
    "der Listenwert heroTitle soll mit Text und { tag, text } unverändert aus STRINGS.de kommen",
  );
  assert.deepEqual(t("ckText", "de"), [
    "Nur, was die Seite braucht. Statistik oder Marketing nur mit deiner Zustimmung. ",
    { tag: "a", href: "/datenschutz", text: "Datenschutz" },
  ]);
  assert.deepEqual(t("closeText", "de"), [
    "Nimm dir Zeit für das, was zählt. ",
    { tag: "em", className: "serif", text: "Hermes übernimmt die Anrufe." },
  ]);
});

test("Startseite: jeder Tarif aus PLAN_CATALOG hat seinen deutschen Wählen-Knopf in STRINGS.de", () => {
  for (const plan of PLAN_CATALOG) {
    assert.equal(
      t(`chooseAria_${plan.slug}`, "de"),
      `${plan.name} wählen`,
      `chooseAria_${plan.slug} soll in STRINGS.de „${plan.name} wählen“ sein`,
    );
    assert.deepEqual(t(`choose_${plan.slug}`, "de"), [
      { tag: "span", className: "hidem", text: `${plan.name} wählen` },
      { tag: "span", className: "showm", text: "Wählen" },
    ]);
  }
});

test("Startseite: der § 312k-Wortlaut steht in keinem Wert von STRINGS.de", () => {
  for (const [key, wert] of Object.entries(STRINGS.de)) {
    assert.ok(!textVon(wert).includes(CANCEL_BUTTON_LABEL), `STRINGS.de.${key} enthält „${CANCEL_BUTTON_LABEL}“`);
  }
});

test("Startseite: t(key) ohne Sprache folgt weiter der gespeicherten Wahl", () => {
  mitGespeicherterSprache("de", () => assert.equal(t("signIn"), "Anmelden"));
  mitGespeicherterSprache("en", () => assert.equal(t("signIn"), "Sign in"));
});
