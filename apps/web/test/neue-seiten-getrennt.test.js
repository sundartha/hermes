import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { isolatedEnvironment } from "../../../test/gemeinsam/umgebung.mjs";
import { buildSite, removeBuild } from "./gebaute-seite.js";

const SITEMAP = fileURLToPath(new URL("../public/sitemap.xml", import.meta.url));
const NEW_PAGE = join("neu", "404", "index.html");
const NEW_HOME = join("neu", "index.html");
const NEW_DESIGN_VARIABLES = ["--korn", "--fliese"];
const POINTS_TO_NEW = /\b(?:href|src|srcset|action|content|data-[a-z-]+)\s*=\s*["'][^"']*\/neu(?:[/"'?#]|$)/i;
const STYLESHEET = /<link\b[^>]*\brel=["']stylesheet["'][^>]*>/gi;
const HREF = /\bhref=["']([^"']+)["']/i;
const FEWEST_TODAY_PAGES = 10;

let site;

before(() => {
  site = buildSite("neue-seiten-getrennt-", "dist", { env: { ...isolatedEnvironment(), PUBLIC_GATEWAY_URL: "https://gateway.example" } });
});

after(() => removeBuild(site?.workDir));

function htmlFiles(dir) {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return htmlFiles(path);
    return entry.name.endsWith(".html") ? [path] : [];
  });
}

function isNewPage(file) {
  return relative(site.distDir, file).split(sep)[0] === "neu";
}

function stylesheetsOf(html) {
  return [...html.matchAll(STYLESHEET)].map(([tag]) => HREF.exec(tag)?.[1]).filter(Boolean);
}

function cssOf(href) {
  return readFileSync(join(site.distDir, href.replace(/^\//, "").split(/[?#]/)[0]), "utf8");
}

test("/neu/404 wird gebaut und trägt noindex", () => {
  const file = join(site.distDir, NEW_PAGE);
  assert.ok(existsSync(file), `Der Build legt keine Seite ${NEW_PAGE} an`);
  const html = readFileSync(file, "utf8");
  assert.match(html, /<meta\s+name=["']robots["']\s+content=["']noindex["']/i, "/neu/404 fehlt <meta name=\"robots\" content=\"noindex\">");
});

test("Die neue Startseite /neu/ wird gebaut und trägt noindex", () => {
  const file = join(site.distDir, NEW_HOME);
  assert.ok(existsSync(file), `Der Build legt keine Seite ${NEW_HOME} an`);
  const html = readFileSync(file, "utf8");
  assert.match(html, /<meta\s+name=["']robots["']\s+content=["']noindex["']/i, "/neu/ fehlt <meta name=\"robots\" content=\"noindex\">");
});

test("sitemap.xml nennt keine Adresse unter /neu/", () => {
  const sitemap = readFileSync(SITEMAP, "utf8");
  const locations = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(([, loc]) => new URL(loc).pathname);
  assert.ok(locations.length > 0, "sitemap.xml ohne <loc> - die Prüfung sucht nichts");
  assert.deepEqual(locations.filter((path) => path === "/neu" || path.startsWith("/neu/")), []);
});

test("Die neue Seite lädt die Stilvariablen der neuen Gestaltung", () => {
  const file = join(site.distDir, NEW_PAGE);
  assert.ok(existsSync(file), `Der Build legt keine Seite ${NEW_PAGE} an`);
  const css = stylesheetsOf(readFileSync(file, "utf8")).map(cssOf).join("\n");
  for (const variable of NEW_DESIGN_VARIABLES) {
    assert.ok(css.includes(`${variable}:`), `/neu/404 lädt kein Stylesheet, das ${variable} festlegt`);
  }
});

test("Keine heutige Seite verweist auf /neu/ oder lädt die Stilvariablen der neuen Gestaltung", () => {
  const pages = htmlFiles(site.distDir).filter((file) => !isNewPage(file));
  assert.ok(pages.length > FEWEST_TODAY_PAGES, `nur ${pages.length} heutige Seiten gebaut - die Prüfung sucht nichts`);
  for (const file of pages) {
    const name = relative(site.distDir, file);
    const html = readFileSync(file, "utf8");
    const hit = POINTS_TO_NEW.exec(html);
    assert.equal(hit, null, `${name} verweist auf eine neue Seite: ${hit?.[0]}`);
    for (const href of stylesheetsOf(html)) {
      const css = cssOf(href);
      for (const variable of NEW_DESIGN_VARIABLES) {
        assert.ok(!css.includes(variable), `${name} lädt ${href}, und darin steht ${variable} der neuen Gestaltung`);
      }
    }
  }
});
