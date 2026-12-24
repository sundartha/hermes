import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { bausteinPruefung, karteAus, zuordnung } from "../../tools/bausteine.mjs";
import { echteKarte } from "../helpers/bausteinkarte.js";

const WURZEL = fileURLToPath(new URL("../../", import.meta.url));
const QUELLE = /\.[cm]?[jt]s$/;
const STT_PROFIL = "src/begriffe/stt-profile.ts";
const DIREKTIVEN = "src/begriffe/directives.ts";
const ANBIETER_FAEHIGKEITEN = "src/begriffe/anbieter-faehigkeiten.ts";
const TELEFONIE = "telefonie";
const EINGANG = "src/telephony/registry.ts";
const WEG_GLEICH_WELCHE_ENDUNG = EINGANG.replace(/\.ts$/, "");
const FREMDER_IMPORTEUR = "src/anrufe/routen/voice.ts";
const FRUEHERE_EINGAENGE = ["src/telephony/directives.ts", "src/telephony/call-control-ereignis.ts"];

const roh = echteKarte();
const karte = karteAus(roh);
const telefonie = roh.bausteine.find((eintrag) => eintrag.baustein === TELEFONIE);

function pruefeImport(von, nach) {
  return bausteinPruefung(karte, { dateien: [], importe: [{ von, nach }] });
}

test("Telefonie-Eingang: der Baustein telefonie hat in der echten Karte genau den einen Eingang src/telephony/registry.ts", () => {
  assert.deepEqual(telefonie.eingaenge, [EINGANG], `erwartet genau einen Eingang ${EINGANG}, bekommen: ${JSON.stringify(telefonie.eingaenge)}`);
});

for (const datei of FRUEHERE_EINGAENGE) {
  test(`Telefonie-Eingang: importiert anrufe ${datei}, meldet die Prüfung genau einen Eingangs-Befund mit registry.ts als Weg`, () => {
    const ergebnis = pruefeImport(FREMDER_IMPORTEUR, datei);
    assert.equal(ergebnis.eingaenge.length, 1, `erwartet genau einen Eingangs-Befund für ${FREMDER_IMPORTEUR} → ${datei}, bekommen: ${JSON.stringify(ergebnis.eingaenge)}`);
    assert.ok(ergebnis.eingaenge[0].includes(`${datei} ist kein Eingang von ${TELEFONIE}`), `Der Befund nennt ${datei} als fehlenden Eingang: ${ergebnis.eingaenge[0]}`);
    assert.ok(ergebnis.eingaenge[0].includes(`${WEG_GLEICH_WELCHE_ENDUNG}.`), `Der Befund nennt ${EINGANG} als Weg: ${ergebnis.eingaenge[0]}`);
    assert.deepEqual(ergebnis.richtung, []);
  });
}

test("Telefonie-Eingang: ein Import von registry.ts aus anrufe ist kein Eingangs-Befund", () => {
  assert.deepEqual(pruefeImport(FREMDER_IMPORTEUR, EINGANG).eingaenge, []);
});

test("Telefonie-Eingang: registry.ts reicht die Ereignisse der Anrufsteuerung mit unveränderten Werten weiter", async () => {
  const eingang = await import("../../src/telephony/registry.ts");
  assert.deepEqual(eingang.CALL_CONTROL_EREIGNIS, {
    ANGELEGT: "angelegt",
    ABGEHOBEN: "abgehoben",
    KLINGELT: "klingelt",
    AUFGELEGT: "aufgelegt",
    WIEDERGABE_ENDE: "wiedergabe_ende",
  });
});

test("Telefonie-Eingang: registry.ts reicht weder Direktiven noch Anbieterfähigkeiten weiter, es gibt für sie genau einen Weg über die Begriffe", async () => {
  const eingang = await import("../../src/telephony/registry.ts");
  const weitergereicht = ["DIRECTIVE", "say", "sayWithVoiceId", "hangup", "redirect", "dialSip", "CAPABILITY", "providerSupports"].filter((name) => name in eingang);
  assert.deepEqual(weitergereicht, [], `registry.ts reicht noch weiter: ${weitergereicht.join(", ")}`);
  for (const pfad of [DIREKTIVEN, ANBIETER_FAEHIGKEITEN]) assert.equal(zuordnung(karte, pfad).baustein?.baustein, "begriffe", `${pfad} gehört zu den Begriffen`);
  const direktiven = await import("../../src/begriffe/directives.ts");
  assert.deepEqual(direktiven.hangup(), { kind: "hangup" });
  const faehigkeiten = await import("../../src/begriffe/anbieter-faehigkeiten.ts");
  assert.equal(faehigkeiten.providerSupports("telnyx", faehigkeiten.CAPABILITY.PLAY_AUDIO_TTS), true);
});

test("Telefonie-Ordner: jede Quelldatei unter src/telephony/ gehört zum Baustein telefonie, das Sprachprofil liegt bei den Begriffen", () => {
  const dateien = execFileSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard", "src/telephony", "src/begriffe"], { cwd: WURZEL, encoding: "utf8" })
    .split("\0")
    .filter((pfad) => QUELLE.test(pfad));
  const fremd = dateien
    .filter((pfad) => pfad.startsWith("src/telephony/"))
    .map((pfad) => `${pfad} → ${zuordnung(karte, pfad).baustein?.baustein}`)
    .filter((eintrag) => !eintrag.endsWith(` → ${TELEFONIE}`));
  assert.deepEqual(fremd, [], "im Telefonie-Ordner liegt eine Datei eines anderen Bausteins");
  assert.ok(dateien.includes(STT_PROFIL), `${STT_PROFIL} fehlt`);
  assert.equal(zuordnung(karte, STT_PROFIL).baustein?.baustein, "begriffe");
  assert.ok(dateien.includes(DIREKTIVEN), `${DIREKTIVEN} fehlt`);
  assert.ok(!dateien.includes("src/telephony/directives.ts"), "src/telephony/directives.ts liegt noch im Telefonie-Ordner");
});
