import assert from "node:assert/strict";
import { copyFileSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import test from "node:test";

import { baueAb, starteAufbau } from "../../scripts/last/nachbau.mjs";
import { mitVerbindung } from "../gemeinsam/echtes-postgres.js";
import { neuerTempOrdner } from "../gemeinsam/temp-ordner.mjs";
import { ROOT } from "../helpers.js";
import { leseInhalt } from "./bestand-fuellen.mjs";
import { baueBestand, KOSTENLAUF_NIMMT_DEN_ANRUF_SOFORT, pruefeEndeVorDemErstenContainer, pruefeOhneAbbild, starteBestand } from "./bestand-nachbau-hilfe.js";
import { ohneDocker } from "./nachbau-hilfe.js";

const ZEITGRENZE_MS = 900_000;
const KUNDEN_JE_TEIL = 1150;
const ANRUFE_JE_TEIL = 57_500;
const TEIL_FEHLT = /\bTeil/;

const kundeNummer = (nummer) => `k6-bestand-${nummer}@last.invalid`;
const auftragMit = (nummer) => ({ echterKunde: kundeNummer(nummer), danach: [KOSTENLAUF_NIMMT_DEN_ANRUF_SOFORT] });
const zahlen = ({ kunden, anrufe }) => ({ kunden, anrufe });
const beschreibung = ({ ziel }) => JSON.parse(readFileSync(join(ziel, "beschreibung.json"), "utf8"));

async function baueTeil(t, { teil, vorher, auftrag }) {
  const schalter = ["--teil", String(teil), ...(vorher ? ["--vorher", vorher.ziel] : [])];
  const lauf = await baueBestand(t, { stufe: "S2", auftrag, schalter });
  assert.equal(lauf.status, 0, `Teil ${teil} endet mit 0:\n${lauf.ausgabe}`);
  return lauf;
}

function mitFremdemAbbild({ ziel }, anderes) {
  const ordner = neuerTempOrdner();
  copyFileSync(join(ziel, "beschreibung.json"), join(ordner, "beschreibung.json"));
  copyFileSync(join(anderes.ziel, "bestand.dump"), join(ordner, "bestand.dump"));
  return ordner;
}

test("Bestand im Nachbau in Teilen", { timeout: ZEITGRENZE_MS }, async (t) => {
  if (ohneDocker(t)) return;
  const erster = await baueTeil(t, { teil: 0, auftrag: auftragMit(0) });
  const zweiter = await baueTeil(t, { teil: 1, vorher: erster, auftrag: auftragMit(KUNDEN_JE_TEIL) });

  await t.test("der zweite Teil beginnt mit dem Bestand des ersten und legt nur seine eigenen Kunden ab der nächsten Nummer an", () => {
    const { bestand, vorher } = zweiter.beobachtung;
    assert.deepEqual(zahlen(erster.beobachtung.vorher), { kunden: 0, anrufe: 0 }, "der erste Teil beginnt leer");
    assert.deepEqual(zahlen(vorher), { kunden: KUNDEN_JE_TEIL, anrufe: ANRUFE_JE_TEIL });
    assert.deepEqual({ kundenAb: bestand.kundenAb, kunden: bestand.kunden }, { kundenAb: KUNDEN_JE_TEIL, kunden: KUNDEN_JE_TEIL });
  });

  await t.test("das Abbild des zweiten Teils enthält die Kunden und Anrufe beider Teile, und seine Beschreibung nennt die Summe", async (t2) => {
    const summe = { kunden: 2 * KUNDEN_JE_TEIL, anrufe: 2 * ANRUFE_JE_TEIL };
    const abbild = join(zweiter.ziel, "bestand.dump");
    const { stufe, groesseBytes, ...rest } = beschreibung(zweiter);
    assert.deepEqual({ stufe, groesseBytes, ...zahlen(rest) }, { stufe: "S2", groesseBytes: statSync(abbild).size, ...summe });
    const aufbau = await starteAufbau({ verzeichnis: ROOT, ohneCpuGrenze: true, abbild });
    t2.after(() => baueAb(aufbau));
    assert.deepEqual(zahlen(await mitVerbindung(aufbau.datenbank, leseInhalt)), summe);
  });

  await t.test("ein neuer Kunde des zweiten Teils bekommt eine andere Nummer als der Kunde des ersten", () => {
    const [alte, neue] = [erster, zweiter].map(({ beobachtung }) => beobachtung.kunde.nummer);
    assert.ok(neue);
    assert.notEqual(neue, alte);
  });

  await t.test("enthält das Abbild des vorigen Teils weniger, als seine Beschreibung sagt, endet der Teil rot vor der Last und nennt Ist und Soll", async (t2) => {
    const vorher = mitFremdemAbbild(zweiter, erster);
    const lauf = await starteBestand(t2, { stufe: "S2", schalter: ["--teil", "2", "--vorher", vorher] });
    assert.notEqual(lauf.status, 0, `ein falscher Vorgänger ist kein Erfolg:\n${lauf.ausgabe}`);
    assert.equal(lauf.beobachtung, undefined, "die Last beginnt nicht");
    pruefeOhneAbbild(lauf);
    const [ist, soll] = [1, 2].map((teile) => [teile * KUNDEN_JE_TEIL, teile * ANRUFE_JE_TEIL]);
    for (const [ort, text] of Object.entries({ Protokoll: lauf.ausgabe, Zusammenfassung: lauf.zusammenfassung })) {
      for (const zahl of [...ist, ...soll]) assert.match(text.replace(/(\d)\.(?=\d{3}\b)/g, "$1"), new RegExp(`\\b${zahl}\\b`), `${ort} nennt ${zahl}`);
    }
  });
});

const OHNE_VORGAENGER = {
  "ohne Angabe eines vorigen Teils": () => [],
  "mit einem leeren Ordner des vorigen Teils": () => ["--vorher", neuerTempOrdner()],
};

for (const [fall, vorher] of Object.entries(OHNE_VORGAENGER)) {
  test(`Bestand im Nachbau in Teilen: der zweite Teil endet ${fall} mit einem klaren Satz, bevor ein Container startet`, async (t) => {
    await pruefeEndeVorDemErstenContainer(t, { argumente: ["--stufe", "S2", "--teil", "1", ...vorher()], nennt: TEIL_FEHLT });
  });
}
