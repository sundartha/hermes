import assert from "node:assert/strict";
import { after, test } from "node:test";

import { steuereTestUhr } from "../../src/utils/zeitquelle.ts";
import { GEKUENDIGT, kopieVon, starterBestand } from "../gemeinsam/stripe-bestand.js";
import { KUENDIGUNG, starteMailAblauf, starterAbo } from "./kundenmail-ablauf.js";

const NACH_DEM_ERNEUTEN_VERSUCH_MS = 5 * 60_000 + 1000;

const { angemeldeterKunde, betreffeAn, lehneNaechsteMailAb, mailsAn, startetNeu, stripeMeldet } = await starteMailAblauf({ after });

async function kuendigtImPortal(name) {
  await angemeldeterKunde(name, starterBestand(name, { abos: [starterAbo(name)] }), kopieVon(name));
  await stripeMeldet(starterAbo(name, GEKUENDIGT));
}

test("Das Abo wurde auf der deutschen Seite gekauft, der Kunde kündigt im Kundenportal von Stripe: genau eine Bestätigung kommt, auf Deutsch, mit Eingang, Vertrag und Ende", async () => {
  await kuendigtImPortal("deutsch");

  assert.deepEqual(await betreffeAn("deutsch"), [KUENDIGUNG]);
  const [{ text }] = await mailsAn("deutsch");
  const angaben = text.split("\n").filter((zeile) => /^(Eingegangen|Vertrag|Endet am):/.test(zeile));
  assert.deepEqual(angaben, ["Eingegangen: 01.01.2026, 01:00 Uhr", "Vertrag: Hermes Starter", "Endet am: 01.01.2030"]);
});

test("Brevo lehnt die Bestätigung ab, danach startet Hermes neu: der nächste Lauf nach fünf Minuten schickt dieselbe deutsche Mail, weitere Läufe schicken keine mehr", async () => {
  steuereTestUhr({ art: "anhalten" });
  await kuendigtImPortal("neustart");
  await lehneNaechsteMailAb("neustart");
  const [abgelehnt, ...weitere] = await mailsAn("neustart");
  assert.equal(abgelehnt.betreff, KUENDIGUNG);
  assert.deepEqual(weitere, []);

  const hermes = await startetNeu();
  steuereTestUhr({ art: "vorstellen", ms: NACH_DEM_ERNEUTEN_VERSUCH_MS });
  assert.deepEqual(await hermes.mailsAn("neustart"), [abgelehnt, abgelehnt], "Anfragen an Brevo: die abgelehnte und der erneute Versuch");
  steuereTestUhr({ art: "vorstellen", ms: NACH_DEM_ERNEUTEN_VERSUCH_MS });
  assert.deepEqual(await hermes.mailsAn("neustart"), [abgelehnt, abgelehnt], "nach dem gelungenen Versand kommt keine weitere Anfrage");
});
