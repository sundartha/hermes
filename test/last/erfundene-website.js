import { neuerTempOrdner } from "../gemeinsam/temp-ordner.mjs";
import { schreibeDateien } from "../helpers/workflow-aufruf.js";

const seite = (skript) => `<!DOCTYPE html><html><head>
<link rel="stylesheet" href="/_astro/gemeinsam.css">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<script type="module" src="${skript}"></script>
</head><body><p>Hermes</p></body></html>`;

export const KAUFSEITEN_UND_DATEIEN = Object.freeze(["/app", "/app/bezahlen", "/_astro/bezahlen.js", "/_astro/gemeinsam.css", "/_astro/konto.js", "/assets/schrift.woff2", "/favicon.svg"]);

export function schreibeWebsite(dateien) {
  const ordner = neuerTempOrdner();
  schreibeDateien(ordner, dateien);
  return ordner;
}

export function erfundeneWebsite() {
  return schreibeWebsite({
    "index.html": seite("/_astro/start.js"),
    "app/bezahlen/index.html": seite("/_astro/bezahlen.js"),
    "app/index.html": seite("/_astro/konto.js"),
    "_astro/gemeinsam.css": "@font-face{font-family:Schrift;src:url(/assets/schrift.woff2)format(\"woff2\")}body{font-family:Schrift}",
    "_astro/start.js": "export{};",
    "_astro/bezahlen.js": "export{};",
    "_astro/konto.js": "export{};",
    "assets/schrift.woff2": "erfundene Schrift",
    "favicon.svg": "<svg xmlns=\"http://www.w3.org/2000/svg\"/>",
  });
}
