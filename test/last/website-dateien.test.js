import assert from "node:assert/strict";
import test from "node:test";

import { dateienDerSeite } from "../../scripts/last/website-dateien.mjs";
import { schreibeWebsite } from "./erfundene-website.js";

const kopf = (inhalt) => ({ "index.html": `<!DOCTYPE html><html><head>${inhalt}</head><body></body></html>` });
const rumpf = (inhalt) => ({ "index.html": `<!DOCTYPE html><html><head></head><body>${inhalt}</body></html>` });
const mitStylesheet = (css, dateien = {}) => ({ ...kopf('<link rel="stylesheet" href="/_astro/a.css">'), "_astro/a.css": css, ...dateien });
const mitSkript = (js, dateien = {}) => ({ ...kopf('<script type="module" src="/_astro/a.js"></script>'), "_astro/a.js": js, ...dateien });
const schriftregel = (bereich) => `@font-face{font-family:Haus Schrift;src:url(/schrift.woff2)format("woff2")${bereich}}`;
const schrift = (bereich) => `${schriftregel(bereich)}p{font-family:"Haus Schrift",serif}`;

for (const [fall, website, erwartet] of [
  ["Skripte, Stylesheets, Symbole und Bilder der Seite", { "index.html": '<link rel="stylesheet" href="/_astro/a.css"><link rel="icon" href="/favicon.svg?v=2"><script type="module" src="/_astro/a.js"></script><img src="/bild.png" alt="">', "_astro/a.css": "p{margin:0}", "_astro/a.js": "export{};", "bild.png": "", "favicon.svg": "" }, ["/_astro/a.css", "/_astro/a.js", "/bild.png", "/favicon.svg?v=2"]],
  ["statische Importe eines Skripts, auch über mehrere Stufen und im Kreis", mitSkript('import{a as b}from"./b.js";import"./c.js";b();', { "_astro/b.js": 'export{x as a}from"./d.js";', "_astro/c.js": "c();", "_astro/d.js": 'import"./b.js";export const x=1;' }), ["/_astro/a.js", "/_astro/b.js", "/_astro/c.js", "/_astro/d.js"]],
  ["nachgeladene Skripte (dynamischer Import) samt deren Importen", mitSkript('import("./nachgeladen.js");', { "_astro/nachgeladen.js": 'import"./tiefer.js";', "_astro/tiefer.js": "" }), ["/_astro/a.js", "/_astro/nachgeladen.js", "/_astro/tiefer.js"]],
  ["Bilder aus einem Stylesheet, mit und ohne Anführungszeichen, relativ zum Stylesheet", mitStylesheet('p{background:url("../bilder/a.png")}b{background:url(/bilder/b.png)}', { "bilder/a.png": "", "bilder/b.png": "" }), ["/_astro/a.css", "/bilder/a.png", "/bilder/b.png"]],
  ["eine Schrift ohne Angabe zu ihren Zeichen", mitStylesheet(schrift(""), { "schrift.woff2": "" }), ["/_astro/a.css", "/schrift.woff2"]],
  ["eine Schrift mit lateinischen Zeichen", mitStylesheet(schrift(";unicode-range:U+??,U+131,U+2000-206F"), { "schrift.woff2": "" }), ["/_astro/a.css", "/schrift.woff2"]],
  ["eine Schrift mit lateinischen Zeichen in der langen Schreibweise", mitStylesheet(schrift(";unicode-range:U+0000-00FF,U+0131"), { "schrift.woff2": "" }), ["/_astro/a.css", "/schrift.woff2"]],
  ["keine Schrift, deren Zeichen die Seite nicht braucht", mitStylesheet(schrift(";unicode-range:U+100-2BA,U+1E00-1E9F"), { "schrift.woff2": "" }), ["/_astro/a.css"]],
  ["eine Schrift, die ein anderes Stylesheet der Seite über eine Variable benutzt", { ...kopf('<link rel="stylesheet" href="/_astro/a.css"><link rel="stylesheet" href="/_astro/b.css">'), "_astro/a.css": schriftregel(""), "_astro/b.css": ':root{--haus:"Haus Schrift",serif}p{font-family:var(--haus)}', "schrift.woff2": "" }, ["/_astro/a.css", "/_astro/b.css", "/schrift.woff2"]],
  ["keine Schrift, die kein Stylesheet der Seite benutzt", mitStylesheet(`${schriftregel("")}p{font-family:Andere,serif}`, { "schrift.woff2": "" }), ["/_astro/a.css"]],
  ["keine Bilder, die der Browser erst beim Scrollen lädt", rumpf('<img src="/spaet.png" alt="" loading="lazy">'), []],
  ["keine fremden Adressen", rumpf('<script src="https://js.example.invalid/v3"></script><img src="//bilder.example.invalid/a.png" alt="">'), []],
  ["keine Bilder, die schon in der Seite oder im Stylesheet stehen", { ...mitStylesheet("p{background:url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'/%3E\")}"), "index.html": '<link rel="stylesheet" href="/_astro/a.css"><img src="data:image/png;base64,iVBORw0KGgo=" alt="">' }, ["/_astro/a.css"]],
  ["keine Verweise auf andere Seiten und andere Fassungen", { "index.html": '<link rel="alternate" type="text/markdown" href="/index.md"><link rel="canonical" href="/"><a href="/preise">Preise</a>', "index.md": "", "preise/index.html": "" }, []],
  ["jede Datei nur einmal", { ...mitStylesheet("p{background:url(/bild.png)}", { "bild.png": "" }), "index.html": '<link rel="stylesheet" href="/_astro/a.css"><img src="/bild.png" alt=""><img src="/bild.png" alt="">' }, ["/_astro/a.css", "/bild.png"]],
]) {
  test(`Ein Browser lädt beim Öffnen einer Seite: ${fall}`, () => {
    assert.deepEqual([...dateienDerSeite(schreibeWebsite(website), "/")].sort(), erwartet);
  });
}

for (const [seite, datei] of [
  ["/", "/start.js"],
  ["/app", "/konto.js"],
  ["/app/bezahlen", "/bezahlen.js"],
]) {
  test(`Für die Seite ${seite} zählen nur ihre eigenen Dateien`, () => {
    const skript = (name) => `<script type="module" src="${name}"></script>`;
    const website = { "index.html": skript("/start.js"), "app/index.html": skript("/konto.js"), "app/bezahlen/index.html": skript("/bezahlen.js"), "start.js": "", "konto.js": "", "bezahlen.js": "" };
    assert.deepEqual([...dateienDerSeite(schreibeWebsite(website), seite)], [datei]);
  });
}
