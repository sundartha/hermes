import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import { bausteinPruefung, karteAus, zuordnung } from "../../tools/bausteine.mjs";
import { echteKarte } from "../helpers/bausteinkarte.js";
import * as direktiven from "../../src/telephony/directives.ts";

const WURZEL = fileURLToPath(new URL("../../", import.meta.url));
const QUELLE = /\.[cm]?[jt]s$/;
const STT_PROFIL = "src/begriffe/stt-profile.ts";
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
    ABGEHOBEN: "abgehoben",
    KLINGELT: "klingelt",
    AUFGELEGT: "aufgelegt",
    WIEDERGABE_ENDE: "wiedergabe_ende",
  });
});

test("Telefonie-Eingang: registry.ts reicht die Direktiven weiter, sie liefern dieselben Objekte wie bisher", async () => {
  const eingang = await import("../../src/telephony/registry.ts");
  assert.equal(eingang.DIRECTIVE?.HANGUP, "hangup");
  assert.deepEqual(eingang.DIRECTIVE, direktiven.DIRECTIVE);
  assert.deepEqual(eingang.hangup?.(), { kind: "hangup" });
  assert.deepEqual(eingang.redirect?.("u"), { kind: "redirect", url: "u" });
  assert.deepEqual(eingang.say?.("Hallo"), direktiven.say("Hallo"));
  assert.deepEqual(eingang.say?.("Hello", "en-female-neural", "https://a/b.mp3"), direktiven.say("Hello", "en-female-neural", "https://a/b.mp3"));
  assert.deepEqual(eingang.sayWithVoiceId?.({ text: "Hallo", voiceId: "v1" }), direktiven.sayWithVoiceId({ text: "Hallo", voiceId: "v1" }));
  assert.deepEqual(eingang.sayWithVoiceId?.({ text: "Hallo", voiceId: "" }), direktiven.sayWithVoiceId({ text: "Hallo", voiceId: "" }));
  const sip = { uri: "sip:a@b", username: "u", password: "p", callerId: "+4930", timeoutS: 20, answerOnBridge: true };
  assert.deepEqual(eingang.dialSip?.(sip), direktiven.dialSip(sip));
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
});
