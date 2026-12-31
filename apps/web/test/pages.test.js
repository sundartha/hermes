import { test, after } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { Window } from "happy-dom";
import {
  LEGAL_SLUGS,
  LEGAL_TRANSLATION_NOTICE,
  indexLegalContent,
  legalFooterLinks,
} from "../src/lib/legal.js";
import { GATEWAY_URL, builtSite, removeBuild, withoutShadowContent } from "./gebaute-seite.js";
import { STRINGS } from "../src/lib/i18n.js";
import { entwurfsvermerkeIn } from "../../../test/helpers/entwurfsvermerke.js";

const WEB_ROOT = fileURLToPath(new URL("..", import.meta.url));
const { workDir, distDir: DIST_DIR } = builtSite();
const TOOL_TEXTS = fileURLToPath(new URL("../../../test/sicherheit/werkzeugtexte.json", import.meta.url));
const LEGAL_CONTENT_DIR = join(WEB_ROOT, "src/data/legal");

const BRAND_RED = "#e60000";

const SITE_CHROME_MARKERS = ["by Sundartha", "hermes-wing.png"];

const MARKETING_PAGES = [
  "404.html",
  "kuendigen/index.html",
  "widerruf/index.html",
  "widerruf/rueckgaengig/index.html",
  "support/index.html",
  "minutenverbrauch/index.html",
];
const LEGAL_PAGES = [
  "impressum/index.html",
  "datenschutz/index.html",
  "agb/index.html",
];

const TRANSLATED_LEGAL_PAGES = ["legal/terms/index.html", "legal/privacy/index.html", "legal/imprint/index.html"];
const CUSTOMER_AREA = ["app/index.html", "app/bezahlen/index.html"];
const FOR_OPERATORS = ["app/wuensche/index.html"];
const REDIRECTS = {
  "so-funktionierts/index.html": "/#loslegen",
  "preise/index.html": "/#preise",
  "registrieren/index.html": "/#preise",
};
const SIGN_IN_REDIRECT = "auth/login/index.html";
const SEARCH_ENGINE_PROOF = /^google[0-9a-f]+\.html$/;
const GERMAN_HOME = "de/index.html";
const FOR_SEARCH_ENGINES = ["index.html", GERMAN_HOME, ...LEGAL_PAGES, "support/index.html", "minutenverbrauch/index.html", "kuendigen/index.html", "widerruf/index.html"];
const NOT_FOR_SEARCH_ENGINES = ["404.html", "widerruf/rueckgaengig/index.html", ...CUSTOMER_AREA, ...FOR_OPERATORS, ...TRANSLATED_LEGAL_PAGES, ...Object.keys(REDIRECTS)];
const IN_BOTH_LANGUAGES = ["index.html", ...MARKETING_PAGES, ...LEGAL_PAGES, ...TRANSLATED_LEGAL_PAGES, ...CUSTOMER_AREA];
const ALL_PAGES = [...IN_BOTH_LANGUAGES, GERMAN_HOME, ...FOR_OPERATORS];

function readDist(relativePath) {
  return readFileSync(join(DIST_DIR, relativePath), "utf8");
}

function linkedStylesheets(html) {
  const hrefs = [...html.matchAll(/<link[^>]+href="(\/[^"]+\.css)"/g)].map(
    (match) => match[1],
  );
  return hrefs.map((href) => readDist(href.replace(/^\//, "")));
}

after(() => removeBuild(workDir));

test("kein Markenrot (#e60000) im Output der Unterseiten (HTML + verlinkte CSS)", () => {
  for (const page of [...MARKETING_PAGES, ...LEGAL_PAGES]) {
    const html = readDist(page);
    const blobs = [html, ...linkedStylesheets(html)];
    for (const blob of blobs) {
      assert.ok(
        !blob.toLowerCase().includes(BRAND_RED),
        `${page} rendert Markenrot ${BRAND_RED}`,
      );
    }
  }
});

test("jede Unterseite nutzt das geteilte Site-Chrome", () => {
  for (const page of [...MARKETING_PAGES, ...LEGAL_PAGES]) {
    const html = readDist(page);
    for (const marker of SITE_CHROME_MARKERS) {
      assert.ok(html.includes(marker), `${page} fehlt Chrome-Marker "${marker}"`);
    }
  }
});

test("Der Build enthält genau die Seiten der Website, keine unter /neu/", () => {
  const built = readdirSync(DIST_DIR, { recursive: true }).filter((name) => name.endsWith(".html") && !SEARCH_ENGINE_PROOF.test(name));
  assert.deepEqual(built.sort(), [...ALL_PAGES, ...Object.keys(REDIRECTS), SIGN_IN_REDIRECT].sort());
});

const NEW_DESIGN_VARIABLES = ["--korn:", "--fliese:"];
const ONLY_IN_FORMER_WEBSITE = ["nbrand", "navmenu", "navlogin", "sdots", "sub-head", "--app-error"];

test("Jede Seite trägt die Gestaltung mit Korn und Fliese", () => {
  for (const page of ALL_PAGES) {
    const css = linkedStylesheets(readDist(page)).join("\n");
    const missing = NEW_DESIGN_VARIABLES.filter((variable) => !css.includes(variable));
    assert.deepEqual(missing, [], `${page} lädt kein Stylesheet, das diese Variablen festlegt`);
  }
});

test("Keine Seite bringt Stile oder Skripte der früheren Website mit", () => {
  const files = readdirSync(DIST_DIR, { recursive: true }).filter((name) => name.startsWith("_astro/") && /\.(css|js)$/.test(name));
  assert.ok(files.length > 0, "Keine Stile und Skripte im Build gefunden, die Prüfung sucht nichts");
  const leftovers = files.flatMap((name) => ONLY_IN_FORMER_WEBSITE.filter((marker) => readDist(name).includes(marker)).map((marker) => `${name}: ${marker}`));
  assert.deepEqual(leftovers, []);
});

const STILL_ON_THE_WEBSITE = "Cookie settings";
const TEXTS_OF_FORMER_WEBSITE = ["Give your AI wings", "My agent settings", "Mein Agent", "Outgoing calls on your behalf", "Priority support", "Bevorzugter Support"];

test("Kein Besucher lädt noch die Texte der früheren Website", () => {
  const scripts = readdirSync(DIST_DIR, { recursive: true }).filter((name) => name.startsWith("_astro/") && name.endsWith(".js"));
  const shipped = scripts.map(readDist).join("\n");
  assert.ok(shipped.includes(STILL_ON_THE_WEBSITE), "Das Wörterbuch der Website steht nicht in den Skripten, die Prüfung sucht nichts");
  assert.deepEqual(TEXTS_OF_FORMER_WEBSITE.filter((text) => shipped.includes(text)), []);
});

test("Jedes Skript und jeder Stil, den die Website ausliefert, wird von einer Seite geladen", () => {
  const files = readdirSync(DIST_DIR, { recursive: true });
  const pages = files.filter((name) => name.endsWith(".html")).map(readDist);
  const unused = files.filter((name) => /\.(css|js)$/.test(name) && !name.startsWith("_astro/") && !pages.some((html) => html.includes(`"/${name}"`)));
  assert.deepEqual(unused, [], "Diese Dateien aus apps/web/public lädt keine Seite mehr");
});

const SIGN_IN_PAGE_PICTURES = ["statue-960.webp", "statue-1800.webp", "hero-768.webp", "wing-128.png"].map((name) => `assets/home/${name}`);
const MAIL_PICTURES = "mail/";
const MEDIA_ENDINGS = "png|jpe?g|webp|avif|gif|svg|ico|mp4|webm|mp3|wav|m4a|ogg|woff2?|ttf|otf";
const MEDIA_FILE = new RegExp(`\\.(?:${MEDIA_ENDINGS})$`);
const MEDIA_ADDRESS = new RegExp(`(?<![\\w./-])(?:https://sundartha\\.com)?/([\\w-][\\w./-]*\\.(?:${MEDIA_ENDINGS}))(?![\\w-])`, "g");

const mediaNamedIn = (text) => [...text.matchAll(MEDIA_ADDRESS)].map(([, file]) => file);

function mediaNamedByWebsite(files) {
  const named = new Map();
  for (const source of files.filter((name) => /\.(html|css|js)$/.test(name))) {
    for (const file of mediaNamedIn(readDist(source))) named.set(file, source);
  }
  return named;
}

for (const file of SIGN_IN_PAGE_PICTURES) {
  test(`/${file} liegt auf der Website, die Anmeldeseite bei WorkOS lädt das Bild von dort`, () => {
    assert.ok(existsSync(join(DIST_DIR, file)), `/${file} fehlt. Keine eigene Seite nennt das Bild, aber die Anmeldeseite zeigt ohne es eine Lücke`);
    assert.ok(readFileSync(join(DIST_DIR, file)).length > 0, `/${file} ist leer`);
  });
}

test("Jedes Bild, Video und jede Schrift, die eine Seite, ein Stil oder ein Skript nennt, liegt auf der Website", () => {
  const sample = '<img src="/a/b.png"><img srcset="/c.webp 1x, /d.avif 2x"> url(/e.woff2) <meta content="https://sundartha.com/f.png"> https://fremd.example/g.png';
  assert.deepEqual(mediaNamedIn(sample), ["a/b.png", "c.webp", "d.avif", "e.woff2", "f.png"]);
  const named = mediaNamedByWebsite(readdirSync(DIST_DIR, { recursive: true }));
  assert.ok(named.size > 0, "Keine Bilder im Build genannt, die Prüfung sucht nichts");
  const missing = [...named].filter(([file]) => !existsSync(join(DIST_DIR, file))).map(([file, source]) => `/${file}, genannt in ${source}`);
  assert.deepEqual(missing, []);
});

test("Die Website liefert kein Bild, Video und keine Schrift aus, die niemand mehr lädt", () => {
  const files = readdirSync(DIST_DIR, { recursive: true });
  const named = mediaNamedByWebsite(files);
  const loadedElsewhere = (name) => name.startsWith(MAIL_PICTURES) || SIGN_IN_PAGE_PICTURES.includes(name);
  const unused = files.filter((name) => MEDIA_FILE.test(name) && !named.has(name) && !loadedElsewhere(name));
  assert.deepEqual(unused.sort(), [], "Diese Dateien nennt keine Seite, kein Stil und kein Skript");
});

test("Alle Seiten für Kunden sind im HTML englisch, bevor ein Skript die Sprache wählt", () => {
  for (const page of IN_BOTH_LANGUAGES) assert.match(readDist(page), /<html lang="en"/, `${page} sollte lang=en sein`);
});

test("Der Marken-Link nennt Vorleseprogrammen zuerst den sichtbaren Namen", () => {
  for (const page of ["index.html", ...MARKETING_PAGES, ...LEGAL_PAGES, ...TRANSLATED_LEGAL_PAGES]) {
    const brand = pageDocument(page).querySelector("header a.marke");
    assert.ok(brand, `${page}: kein Marken-Link im Kopf`);
    const visible = brand.textContent.replace(/\s+/g, " ").trim();
    const label = brand.getAttribute("aria-label");
    assert.ok(visible && label.startsWith(visible), `${page}: „${label}“ beginnt nicht mit „${visible}“`);
  }
});

const robotsOf = (page) => pageDocument(page).querySelector('meta[name="robots"]')?.getAttribute("content") ?? "";

for (const page of FOR_SEARCH_ENGINES) {
  test(`Suchmaschinen dürfen ${page} aufnehmen`, () => assert.equal(robotsOf(page), ""));
}

for (const page of NOT_FOR_SEARCH_ENGINES) {
  test(`Suchmaschinen sollen ${page} nicht aufnehmen`, () => assert.match(robotsOf(page), /\bnoindex\b/));
}

test("sitemap.xml nennt nur Seiten, die es gibt und die Suchmaschinen aufnehmen dürfen", () => {
  const sitemap = readFileSync(join(WEB_ROOT, "public/sitemap.xml"), "utf8");
  const listed = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(([, address]) => join(new URL(address).pathname, "index.html").slice(1));
  assert.ok(listed.includes("index.html"), "sitemap.xml nennt die Startseite nicht");
  assert.ok(listed.includes("minutenverbrauch/index.html"), "sitemap.xml nennt die Übersicht zum Minutenverbrauch nicht");
  assert.deepEqual(listed.filter((page) => !FOR_SEARCH_ENGINES.includes(page)), []);
});

test("Weichen: /so-funktionierts führt zu „Loslegen“, /preise und /registrieren führen zu den Preisen der Startseite", () => {
  for (const [page, target] of Object.entries(REDIRECTS)) {
    const html = readDist(page);
    assert.ok(
      html.includes(`<meta http-equiv="refresh" content="0; url=${target}">`),
      `${page}: Meta-Refresh auf ${target} fehlt`,
    );
    assert.ok(
      html.includes(`<a href="${target}">`),
      `${page}: sichtbarer Rueckfall-Link auf ${target} fehlt`,
    );
    assert.ok(
      html.includes('<link rel="canonical" href="https://sundartha.com/">'),
      `${page}: canonical auf die Startseite fehlt`,
    );
    assert.ok(!/<script(?![^>]*\bsrc=)[^>]*>/.test(html), `${page}: Inline-Script (CSP)`);
    assert.ok(!/\sstyle=/.test(html), `${page}: style-Attribut (CSP)`);
  }
});

test("Die Startseite nennt Starter für €7.99, Plus für €14.99 und Pro für €27.99", () => {
  const text = homeDocument().body.textContent;
  for (const [name, price] of [["Starter", "€7.99"], ["Plus", "€14.99"], ["Pro", "€27.99"]]) {
    assert.ok(text.includes(name), `Startseite: Tarif ${name} fehlt`);
    assert.ok(text.includes(price), `Startseite: Preis ${price} für ${name} fehlt`);
  }
});

for (const page of ["index.html", GERMAN_HOME]) {
  test(`${page}: Die Startseite nennt bei keinem Tarif eine Minutenzahl`, () => {
    const text = pageDocument(page).documentElement.textContent;
    assert.deepEqual(text.match(/\d+\s*(?:minutes|Minuten)/g) ?? [], []);
  });
}

const FORMER_PRICE = /(?<![\d.,])(?:4|9|19|36)[.,]99(?:\s|&nbsp;|&#160;)*(?:€|&euro;|EUR)|(?:€|&euro;|EUR)(?:\s|&nbsp;|&#160;)*(?:4|9|19|36)[.,]99(?!\d)|"(?:4|9|19|36)\.99"/;

for (const { text, former } of [
  { text: "4,99 €", former: true },
  { text: "€4.99", former: true },
  { text: '"price":"4.99"', former: true },
  { text: "9,99 €", former: true },
  { text: "19,99 €", former: true },
  { text: "€36.99", former: true },
  { text: '"price":"19.99"', former: true },
  { text: "7,99 €", former: false },
  { text: "14,99 €", former: false },
  { text: "€27.99", former: false },
  { text: '"price":"14.99"', former: false },
  { text: "5,99 €", former: false },
  { text: "12,99 €", former: false },
  { text: "€22.99", former: false },
]) {
  test(`Die Suche nach früheren Preisen ${former ? "findet" : "übergeht"} ${text}`, () => assert.equal(FORMER_PRICE.test(text), former));
}

test("Keine Seite und keine Textdatei der Website nennt noch einen früheren Preis (4,99 €, 9,99 €, 19,99 € oder 36,99 €)", () => {
  const files = readdirSync(DIST_DIR, { recursive: true }).filter((name) => /\.(html|md|txt)$/.test(name));
  for (const name of ["index.html", "index.md", "llms.txt", "agb/index.html"]) assert.ok(files.includes(name), `${name} fehlt im Build, die Prüfung sucht dort nichts`);
  assert.deepEqual(files.filter((name) => FORMER_PRICE.test(readDist(name))), [], "Diese Dateien nennen noch einen früheren Preis");
});

test("llms.txt nennt KI-Assistenten Starter für €7.99, Plus für €14.99 und Pro für €27.99 im Monat", () => {
  const prices = [...readDist("llms.txt").matchAll(/\b(Starter|Plus|Pro)\b[^\n€]*(€\d+\.\d{2})/g)].map(([, plan, price]) => `${plan}: ${price}`);
  assert.deepEqual([...new Set(prices)], ["Starter: €7.99", "Plus: €14.99", "Pro: €27.99"]);
});

function textKeysOf(html) {
  return [
    ...[...html.matchAll(/data-i18n="([^"]+)"/g)].map((match) => match[1]),
    ...[...html.matchAll(/data-i18n-attr="([^"]+)"/g)].flatMap((match) =>
      match[1].split(";").map((pair) => (pair.split(":")[1] ?? "").trim()),
    ),
  ];
}

test("Jeder Text, den eine Seite übersetzt, steht auf Englisch und Deutsch im Wörterbuch", () => {
  const sample = '<p data-i18n="one">x</p><img data-i18n-attr="alt:two;title:three">';
  assert.deepEqual(textKeysOf(sample), ["one", "two", "three"]);
  for (const page of IN_BOTH_LANGUAGES) {
    const keys = textKeysOf(withoutShadowContent(readDist(page)));
    assert.ok(keys.length > 0, `${page} übersetzt keinen Text`);
    for (const lang of ["en", "de"]) {
      const missing = keys.filter((key) => !STRINGS[lang][key]?.length);
      assert.deepEqual([...new Set(missing)], [], `${page}: Texte ohne Fassung in der Sprache ${lang}`);
    }
  }
});

test("EN-Rechtsseiten: gebaute Menge entspricht genau den gelieferten *.en.json", () => {
  const deliveredEnSlugs = LEGAL_SLUGS.filter((slug) =>
    existsSync(join(LEGAL_CONTENT_DIR, `${slug}.en.json`)),
  );
  const builtEnSlugs = existsSync(join(DIST_DIR, "legal"))
    ? readdirSync(join(DIST_DIR, "legal"))
    : [];
  assert.deepEqual(
    [...builtEnSlugs].sort(),
    [...deliveredEnSlugs].sort(),
    "gebaute EN-Rechtsseiten muessen genau den gelieferten *.en.json-Dateien entsprechen",
  );
});

test("EN-Rechtsseiten tragen die Vorrangklausel", () => {
  const deliveredEnSlugs = LEGAL_SLUGS.filter((slug) =>
    existsSync(join(LEGAL_CONTENT_DIR, `${slug}.en.json`)),
  );
  for (const slug of deliveredEnSlugs) {
    const html = readDist(`legal/${slug}/index.html`);
    assert.ok(html.includes(LEGAL_TRANSLATION_NOTICE), `legal/${slug} fehlt die Vorrangklausel`);
  }
});

for (const page of [...LEGAL_PAGES, ...TRANSLATED_LEGAL_PAGES]) {
  test(`Rechtstexte: /${page.replace("/index.html", "")} zeigt keinen Entwurfsvermerk ([OFFEN], [OPEN], "Dieser Entwurf") und nennt die Gesellschaft nicht "in Gründung"`, () => {
    const text = pageDocument(page).body.textContent.replace(/\s+/g, " ");
    assert.ok(text.includes("Sundartha UG (haftungsbeschränkt)"), "Testaufbau: der Rechtstext steht auf der Seite");
    assert.deepEqual(entwurfsvermerkeIn(text), []);
  });
}

for (const page of ["impressum/index.html", "legal/imprint/index.html"]) {
  for (const { heading, court } of [
    { heading: "Handelsregister", court: /Amtsgericht Neuss/ },
    { heading: "Commercial register", court: /Amtsgericht\)? of Neuss/ },
  ]) {
    test(`Impressum: /${page.replace("/index.html", "")} nennt unter "${heading}" das Amtsgericht Neuss und HRB 25796`, () => {
      const title = [...pageDocument(page).querySelectorAll("main h2")].find((node) => node.textContent.trim() === heading);
      assert.ok(title, `Abschnitt "${heading}" fehlt`);
      const text = title.nextElementSibling.textContent;
      assert.match(text, court);
      assert.match(text, /HRB 25796\b/);
    });
  }
}

for (const page of ["agb/index.html", "legal/terms/index.html"]) {
  for (const { heading, plans } of [
    {
      heading: "Tarife und Vergütung",
      plans: [
        "Starter zu 7,99 € je Monat",
        "Plus zu 14,99 € je Monat mit 2,5-mal so viel Gesprächszeit wie Starter",
        "Pro zu 27,99 € je Monat mit 5-mal so viel Gesprächszeit wie Starter",
      ],
    },
    {
      heading: "Plans and fees",
      plans: [
        "Starter at €7.99 per month",
        "Plus at €14.99 per month with 2.5 times as much talk time as Starter",
        "Pro at €27.99 per month with 5 times as much talk time as Starter",
      ],
    },
  ]) {
    test(`AGB: /${page.replace("/index.html", "")} nennt unter "${heading}" alle drei Tarife mit Preis und dem Verhältnis zu Starter, ohne Minutenzahl: ${plans.join(", ")}`, () => {
      const title = [...pageDocument(page).querySelectorAll("main h2")].find((node) => node.textContent.trim() === heading);
      assert.ok(title, `Abschnitt "${heading}" fehlt`);
      const items = [...title.nextElementSibling.querySelectorAll("li")].map((item) => item.textContent.replace(/\s+/g, " ").trim());
      assert.deepEqual(items, plans);
    });
  }
}

for (const page of ["agb/index.html", "legal/terms/index.html"]) {
  for (const { heading, statement } of [
    {
      heading: "Gesprächsminuten",
      statement:
        "Bei Anrufen zu bestimmten Zielen verbraucht eine Gesprächsminute mehrere deiner Minuten. " +
        "Wie viele, zeigt die Übersicht unter https://sundartha.com/minutenverbrauch; maßgeblich ist der Wert, der zu Beginn des Anrufs gilt.",
    },
    {
      heading: "Gesprächsminuten",
      statement:
        "Wie viel Prozent deiner Gesprächszeit noch übrig sind, siehst du im Kundenbereich. " +
        "Sind deine Minuten aufgebraucht, endet auch ein laufendes Gespräch,",
    },
    { heading: "Gesprächsminuten", statement: "Einen automatischen Aufpreis gibt es nicht." },
    {
      heading: "Call minutes",
      statement:
        "For calls to certain destinations, one minute of talk time uses several of your minutes. " +
        "The overview at https://sundartha.com/minutenverbrauch shows how many; the value that applies at the start of the call is decisive.",
    },
    {
      heading: "Call minutes",
      statement:
        "You can see in your customer area what percentage of your talk time is left. " +
        "Once your minutes are used up, a call in progress also ends,",
    },
    { heading: "Call minutes", statement: "There is never an automatic surcharge." },
  ]) {
    test(`AGB: /${page.replace("/index.html", "")} sagt unter "${heading}": ${statement}`, () => {
      const title = [...pageDocument(page).querySelectorAll("main h2")].find((node) => node.textContent.trim() === heading);
      assert.ok(title, `Abschnitt "${heading}" fehlt`);
      const text = title.nextElementSibling.textContent.replace(/\s+/g, " ");
      assert.ok(text.includes(statement), `"${statement}" fehlt in: ${text}`);
    });
  }
}

for (const page of ["agb/index.html", "legal/terms/index.html"]) {
  for (const { heading, fee } of [
    { heading: "Tarife und Vergütung", fee: "einmalige Einrichtungsgebühr von 2,00 €" },
    { heading: "Plans and fees", fee: "one-time setup fee of €2.00" },
  ]) {
    test(`AGB: /${page.replace("/index.html", "")} nennt unter "${heading}" die ${fee}`, () => {
      const title = [...pageDocument(page).querySelectorAll("main h2")].find((node) => node.textContent.trim() === heading);
      assert.ok(title, `Abschnitt "${heading}" fehlt`);
      const text = title.nextElementSibling.textContent.replace(/\s+/g, " ");
      assert.ok(text.includes(fee), `"${fee}" fehlt in: ${text}`);
    });
  }
}

test("AGB: /agb endet mit dem Abschnitt Schlussbestimmungen, danach steht weder ein Hinweis noch ein leerer Absatz", () => {
  const blocks = [...pageDocument("agb/index.html").querySelectorAll('main [data-lang-only="de"] h2, main [data-lang-only="de"] p')];
  const last = blocks.findLastIndex((node) => node.tagName === "H2");
  assert.equal(blocks[last]?.textContent.trim(), "Schlussbestimmungen");
  const own = blocks[last].nextElementSibling;
  const after = blocks.slice(last + 1);
  assert.ok(after.length > 0, "der Abschnitt hat einen Text");
  assert.deepEqual(after.filter((node) => !own.contains(node)).map((node) => node.textContent), [], "nach dem letzten Abschnitt folgt noch Text");
  assert.ok(after.every((node) => node.textContent.trim()), "im letzten Abschnitt steht ein leerer Absatz");
});

const PUBLIC_PAGES = ["index.html", ...MARKETING_PAGES, ...LEGAL_PAGES];

test("Cookie-Einwilligung: Banner + Wiederoeffnen-Link + viewport-fit auf jeder oeffentlichen Seite", () => {
  for (const page of PUBLIC_PAGES) {
    const html = readDist(page);
    assert.ok(html.includes("data-consent-root"), `${page} fehlt der Einwilligungs-Banner`);
    assert.ok(html.includes('data-consent-action="necessary"'), `${page}: "Nur notwendige" fehlt`);
    assert.ok(html.includes('data-consent-action="all"'), `${page}: "Alle akzeptieren" fehlt`);
    assert.ok(html.includes("data-consent-open"), `${page} fehlt "Cookie-Einstellungen"`);
    assert.match(html, /name="viewport" content="[^"]*viewport-fit=cover/, `${page} fehlt viewport-fit=cover`);
  }
});

test("Ohne PUBLIC_PIRSCH_CODE ist auf keiner öffentlichen Seite eine Statistik eingebaut", () => {
  for (const page of PUBLIC_PAGES) {
    assert.ok(!readDist(page).includes("data-statistik-code"), `${page} enthält die Statistik ohne Kennung`);
  }
});

function legalContent() {
  const modules = Object.fromEntries(
    readdirSync(LEGAL_CONTENT_DIR)
      .filter((name) => name.endsWith(".json"))
      .map((name) => [
        `../data/legal/${name}`,
        JSON.parse(readFileSync(join(LEGAL_CONTENT_DIR, name), "utf8")),
      ]),
  );
  return indexLegalContent(modules);
}

const SUPPORT_PAGE = "support/index.html";
const SUPPORT_CANONICAL = "https://sundartha.com/support";
const SUPPORT_CANONICAL_LINK = /<link rel="canonical" href="https:\/\/sundartha\.com\/support\/?"/;
const PUBLIC_CONTACT = "kontakt@sundartha.com";
const PUBLISHER_HOST = "sundartha.com";
const UNBACKED_PROMISE = /24\/7|\bSLA\b|within \d+|business days|\+\d{2}[\s\d]{6,}/i;
const INTERNAL_ID = /\b(T2-\d+|OW-[A-Z]|O-\d+|N-\d+|H-\d+)\b/;
const TRANSCRIPT_PROMISE = /with (its|their) transcripts?|and (its|their) transcripts?/i;
const TRANSCRIPT_DELETION_NOTE = /transcript[^.]*deleted[^.]*summary|summary[^.]*(saved|stored)[^.]*transcript[^.]*deleted/i;
const TRANSCRIPT_DEADLINE_NOTE = /transcript[^.]*24 hours after the call|24 hours after the call[^.]*transcript/i;
const RETIRED_TRANSCRIPT_CLAIMS = /read the word-for-word transcript|transcripts? (is|are) kept[^.]*retention period|diagnostic/i;
const PROVIDER_DELETION_NOTE = /delet[^.]*\bfew minutes|\bfew minutes[^.]*delet/i;
const PROVIDER_RETENTION_NOTE = /\b(one|1|a)[ -]day\b/i;
const OLDER_CONVERSATIONS_NOTE = /(older|earlier|change|switch)[^.]*(still|remain)|(still|remain)[^.]*(older|earlier|change|switch)/i;
const OLDER_CONVERSATIONS_DELETION = /delet[^.]*request|request[^.]*delet/i;
const RETIRED_PROVIDER_CLAIM = /not (currently )?(delete|deleted)( \w+)? automatically|not (currently )?automatically deleted?/i;
const GLUED_LINK = /[A-Za-z]<a\s/;

function visibleText(html) {
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/g, " ")
    .replace(/<[^>]+>/g, " ");
}

function metaDescription(html) {
  return (html.match(/<meta name="description" content="([^"]*)"/) || [])[1] || "";
}

function absoluteLinkHosts(html) {
  return [...html.matchAll(/(?:src|href)="(https?:\/\/[^"]+)"/g)].map(
    (match) => new URL(match[1]).hostname,
  );
}

test("Support-Seite: Positiv-Kontrolle - die Verbots-Regexe schlagen an", () => {
  for (const sample of ["We answer 24/7.", "Our SLA", "within 24 hours", "3 business days", "+49 176 1234567"]) {
    assert.match(sample, UNBACKED_PROMISE, `Regex verfehlt "${sample}"`);
  }
  for (const sample of ["see T2-19", "OW-K", "O-7", "N-12", "H-3"]) {
    assert.match(sample, INTERNAL_ID, `Regex verfehlt "${sample}"`);
  }
  for (const sample of ["each of your calls with its transcript", "your calls and their transcripts"]) {
    assert.match(sample, TRANSCRIPT_PROMISE, `Regex verfehlt "${sample}"`);
  }
  for (const sample of ["you can also read the word-for-word transcript of a call there", "word-for-word transcripts are kept in our own systems only within that retention period"]) {
    assert.match(sample, RETIRED_TRANSCRIPT_CLAIMS, `Regex verfehlt "${sample}"`);
  }
  for (const sample of ['by email<a href="mailto:x">', 'Our<a href="/kuendigen">']) {
    assert.match(sample, GLUED_LINK, `Regex verfehlt "${sample}"`);
  }
});

test("Support-Seite: indexierbar, kanonisch, Kontakt aus dem Bestand, keine erfundenen Zusagen", () => {
  const html = readDist(SUPPORT_PAGE);
  assert.ok(!html.includes('name="robots"'), "Support-Seite darf kein robots-Meta tragen (Produktion indexierbar)");
  assert.match(html, SUPPORT_CANONICAL_LINK, `Support-Seite fehlt canonical ${SUPPORT_CANONICAL}`);
  assert.ok(html.includes(`href="mailto:${PUBLIC_CONTACT}"`), "Support-Seite fehlt der mailto-Kontakt");
  assert.ok(html.includes('href="/kuendigen"'), "Support-Seite fehlt der Link auf /kuendigen");
  for (const { href } of legalFooterLinks(legalContent(), "de")) {
    assert.ok(html.includes(`href="${href}"`), `Support-Seite fehlt der Rechtslink ${href}`);
  }
  const text = `${visibleText(html)} ${metaDescription(html)}`;
  assert.doesNotMatch(text, UNBACKED_PROMISE, "Support-Seite verspricht etwas ohne Beleg");
  assert.doesNotMatch(text, INTERNAL_ID, "Support-Seite nennt eine interne Kennung");
  assert.doesNotMatch(text, TRANSCRIPT_PROMISE, "Support-Seite verspricht Transkripte im Kundenbereich");
  const flatText = text.replace(/\s+/g, " ");
  assert.match(flatText, TRANSCRIPT_DELETION_NOTE, "#8555 K7.2: Support-Seite sagt nicht, dass das Transkript mit dem Speichern der Zusammenfassung geloescht wird");
  assert.match(flatText, TRANSCRIPT_DEADLINE_NOTE, "#8555 K7.2: Support-Seite nennt nicht, dass das Transkript spaetestens 24 Stunden nach dem Anruf geloescht ist");
  assert.doesNotMatch(flatText, RETIRED_TRANSCRIPT_CLAIMS, "#8555 K7.2: Support-Seite zeigt das Transkript noch im Kundenbereich, laesst es bis zur Anruf-Frist liegen oder nennt eine Diagnose-Aufbewahrung");
  assert.doesNotMatch(html, GLUED_LINK, "Support-Seite klebt ein Wort an einen Link");
});

test("Support-Seite (#8556): Hermes loescht das Gespraech beim Plattform-Anbieter wenige Minuten nach dem Ende, dort gilt ein Tag Aufbewahrung, aeltere Gespraeche auf Anfrage", () => {
  const text = visibleText(readDist(SUPPORT_PAGE)).replace(/\s+/g, " ");
  const claims = [
    [PROVIDER_DELETION_NOTE, "Gespraech beim Anbieter wird wenige Minuten nach dem Ende geloescht"],
    [PROVIDER_RETENTION_NOTE, "Aufbewahrung von einem Tag beim Anbieter"],
    [OLDER_CONVERSATIONS_NOTE, "Gespraeche von vor der Umstellung koennen dort noch liegen"],
    [OLDER_CONVERSATIONS_DELETION, "aeltere Gespraeche werden auf Anfrage geloescht"],
  ];
  const missing = claims.filter(([pattern]) => !pattern.test(text)).map(([, claim]) => claim);
  assert.deepEqual(missing, [], "Aussagen, die auf /support fehlen");
});

test("Support-Seite (#8556): sagt nicht mehr, dass der Plattform-Anbieter Gespraeche nicht automatisch loescht", () => {
  const text = visibleText(readDist(SUPPORT_PAGE)).replace(/\s+/g, " ");
  assert.doesNotMatch(text, RETIRED_PROVIDER_CLAIM);
});

const MAIL_SERVICES = ["mail.google.com", "outlook.live.com"];

test("Support-Seite: keine Quelle und kein Link auf einen fremden Host, nur Gmail und Outlook zum Schreiben an uns", () => {
  const allowed = new Set([PUBLISHER_HOST, new URL(GATEWAY_URL).hostname, ...MAIL_SERVICES]);
  for (const host of absoluteLinkHosts(readDist(SUPPORT_PAGE))) {
    assert.ok(allowed.has(host), `Support-Seite verweist auf fremden Host ${host}`);
  }
});

test("Auf jeder öffentlichen Seite steht im Fuß, wie man uns erreicht", () => {
  for (const page of PUBLIC_PAGES) {
    assert.ok(pageDocument(page).querySelector(`footer a[href="mailto:${PUBLIC_CONTACT}"]`), `${page}: Kontakt fehlt im Fuß`);
  }
});

test("Sitemap enthaelt die Support-Seite", () => {
  const sitemap = readFileSync(join(WEB_ROOT, "public/sitemap.xml"), "utf8");
  assert.ok(sitemap.includes(`<loc>${SUPPORT_CANONICAL}</loc>`), "sitemap.xml fehlt /support");
});

const AGENT_GUIDE = "agents.md";
const HOME_PAGES = ["index.html", GERMAN_HOME];
const TOOLS_OF_HERMES = new Set(Object.values(JSON.parse(readFileSync(TOOL_TEXTS, "utf8"))).flatMap(Object.keys));
const FIELDS_IN_AGENT_GUIDE = ["call_id", "failure_reason", "in_progress", "invalid_token", "no_next_steps", "opening_sentence", "result_pending", "result_summary"];
const namesWithUnderscoreIn = (text) => [...new Set(text.match(/\b[a-z]+(?:_[a-z]+)+\b/g))];

test("agents.md nennt KI-Assistenten nur Werkzeuge, die Hermes hat, darunter place_call", () => {
  const names = namesWithUnderscoreIn(readDist(AGENT_GUIDE));
  assert.ok(names.includes("place_call"), "agents.md: place_call fehlt");
  const unknown = names.filter((name) => !TOOLS_OF_HERMES.has(name) && !FIELDS_IN_AGENT_GUIDE.includes(name));
  assert.deepEqual(unknown, [], "agents.md nennt Namen, die weder ein Werkzeug von Hermes noch ein bekanntes Feld sind");
});

test("Die Startseite nennt Besuchern nur Werkzeuge, die Hermes hat", () => {
  assert.deepEqual(namesWithUnderscoreIn(visibleText("<p>Erst place_call, dann <b>get_voicemail</b></p>")), ["place_call", "get_voicemail"]);
  for (const page of HOME_PAGES) {
    const unknown = namesWithUnderscoreIn(visibleText(readDist(page))).filter((name) => !TOOLS_OF_HERMES.has(name));
    assert.deepEqual(unknown, [], `${page} nennt Werkzeuge, die Hermes nicht hat`);
  }
});

const RETIRED_DEMO_CLAIMS = /added it to your calendar|Termin eingetragen|Summary & transcript|Zusammenfassung & Transkript/;

test("Startseite und agents.md versprechen weder Kalendereinträge noch ein Transkript", () => {
  for (const sample of ["I added it to your calendar", "Termin eingetragen", "Summary & transcript are waiting", "Zusammenfassung & Transkript liegen"]) {
    assert.match(sample, RETIRED_DEMO_CLAIMS, `Regex verfehlt "${sample}"`);
  }
  for (const file of [...HOME_PAGES, AGENT_GUIDE]) {
    assert.doesNotMatch(readDist(file), RETIRED_DEMO_CLAIMS, `${file} verspricht einen Kalendereintrag oder ein Transkript`);
  }
});

function pageDocument(page) {
  const window = new Window({
    settings: {
      disableJavaScriptEvaluation: true,
      disableJavaScriptFileLoading: true,
      disableCSSFileLoading: true,
    },
  });
  return new window.DOMParser().parseFromString(readDist(page), "text/html");
}

const homeDocument = () => pageDocument("index.html");
