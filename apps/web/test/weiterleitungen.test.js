import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

import { parse } from "yaml";

const lies = (datei) => readFileSync(new URL(datei, import.meta.url), "utf8");
const nachAdresse = (regeln) => regeln.toSorted((eine, andere) => eine.source.localeCompare(andere.source));

function regelnVon(blueprint, website) {
  const { routes = [] } = parse(blueprint).services.find((dienst) => dienst.name === website);
  return routes;
}

const PRODUKTION = regelnVon(lies("../../../render.yaml"), "hermes-web");
const STAGING = regelnVon(lies("../../../render-staging.yaml"), "hermes-web-staging");

const NUR_DIESE_REGELN =
  "Die Regeln weichen ab. Platzhalter wie /:seite gehören nicht hinein, sie leiten nicht vorhandene Adressen endlos weiter statt 404 zu melden";

const AUF_DIE_HAUPTADRESSE = [
  { type: "redirect", source: "/agb", destination: "/agb/" },
  { type: "redirect", source: "/datenschutz", destination: "/datenschutz/" },
  { type: "redirect", source: "/de", destination: "/de/" },
  { type: "redirect", source: "/impressum", destination: "/impressum/" },
  { type: "redirect", source: "/kuendigen", destination: "/kuendigen/" },
  { type: "redirect", source: "/legal/imprint", destination: "/legal/imprint/" },
  { type: "redirect", source: "/legal/privacy", destination: "/legal/privacy/" },
  { type: "redirect", source: "/legal/terms", destination: "/legal/terms/" },
  { type: "redirect", source: "/minutenverbrauch", destination: "/minutenverbrauch/" },
  { type: "redirect", source: "/support", destination: "/support/" },
  { type: "redirect", source: "/widerruf", destination: "/widerruf/" },
];

test("sundartha.com leitet jede Unterseite ohne Schrägstrich auf ihre Hauptadresse, dazu nur /app/ und /auth/, sonst nichts", () => {
  assert.deepEqual(
    nachAdresse(PRODUKTION),
    nachAdresse([
      { type: "rewrite", source: "/app/*", destination: "/app/index.html" },
      { type: "redirect", source: "/auth/*", destination: "https://app.sundartha.com/auth/*" },
      ...AUF_DIE_HAUPTADRESSE,
    ]),
    NUR_DIESE_REGELN,
  );
});

test("Staging leitet jede Unterseite ohne Schrägstrich auf ihre Hauptadresse, sonst nichts", () => {
  assert.deepEqual(nachAdresse(STAGING), nachAdresse(AUF_DIE_HAUPTADRESSE), NUR_DIESE_REGELN);
});

test("Jede Seite der Sitemap außer der Startseite ist auf sundartha.com auch ohne Schrägstrich erreichbar und leitet auf ihre Hauptadresse", () => {
  const ziele = PRODUKTION.filter((regel) => `${regel.source}/` === regel.destination).map((regel) => `https://sundartha.com${regel.destination}`);
  const seiten = [...lies("../public/sitemap.xml").matchAll(/<loc>([^<]+)<\/loc>/g)].map(([, adresse]) => adresse);
  const ohneWeiterleitung = seiten.filter((adresse) => adresse !== "https://sundartha.com/" && !ziele.includes(adresse));
  assert.deepEqual(ohneWeiterleitung, [], `In render.yaml fehlt die Weiterleitung auf ${ohneWeiterleitung.join(", ")}`);
});
