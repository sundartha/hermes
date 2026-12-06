import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const KARTE = "tools/bausteine.json";

export const FIXTURE_KARTE = {
  schichten: [["start"], ["betrieb", "anrufe", "rueckfrage", "posteingang", "abrechnung", "nummern"], ["basis"]],
  bausteine: [
    { baustein: "start", zweck: "Start", quellen: ["src/server.js"], eingaenge: [], nutzt: [] },
    { baustein: "basis", zweck: "Basis", quellen: ["src/utils/"], eingaenge: "alle", nutzt: [] },
    { baustein: "betrieb", zweck: "Betrieb", quellen: ["src/betrieb/"], eingaenge: ["src/betrieb/lage.ts"], nutzt: [], fachlogik: [] },
    {
      baustein: "anrufe",
      zweck: "Anrufe",
      quellen: ["src/telephony/", "src/elevenlabs/"],
      eingaenge: ["src/telephony/call-finish.ts"],
      nutzt: [],
      fachlogik: ["^src/telephony/(anruf-fristen|call-dedup)\\.[jt]s$", "^src/elevenlabs/medienweg\\.[jt]s$"],
    },
    { baustein: "rueckfrage", zweck: "Rückfrage", quellen: ["src/consult/"], eingaenge: [], nutzt: [], fachlogik: ["^src/consult/question\\.[jt]s$"] },
    { baustein: "posteingang", zweck: "Posteingang", quellen: ["src/routes/api-inbox.ts"], eingaenge: [], nutzt: [], fachlogik: [] },
    { baustein: "abrechnung", zweck: "Abrechnung", quellen: ["src/billing/"], eingaenge: ["src/billing/activation.ts"], nutzt: [], fachlogik: [] },
    { baustein: "nummern", zweck: "Nummern", quellen: ["src/worker/"], eingaenge: ["src/worker/provisioning.ts"], nutzt: [], fachlogik: [] },
  ],
  altlast: [],
  javascriptBestand: [],
  testEingaenge: ["^src/routes/api-inbox\\.[jt]s$", "^src/telephony/call-finish\\.[jt]s$", "^src/betrieb/lage\\.[jt]s$"],
};

export function schreibeFixtureKarte(wurzel) {
  mkdirSync(join(wurzel, "tools"), { recursive: true });
  writeFileSync(join(wurzel, KARTE), `${JSON.stringify(FIXTURE_KARTE, null, 2)}\n`);
}

export function echteKarte() {
  return JSON.parse(readFileSync(fileURLToPath(new URL(`../../${KARTE}`, import.meta.url)), "utf8"));
}

function alsMuster(liste) {
  return (liste ?? []).map((muster) => new RegExp(muster));
}

export function testZugangsMuster(karte) {
  return alsMuster(karte.testEingaenge);
}

export function fachlogikMuster(karte, baustein) {
  return alsMuster(karte.bausteine.find((eintrag) => eintrag.baustein === baustein)?.fachlogik);
}
