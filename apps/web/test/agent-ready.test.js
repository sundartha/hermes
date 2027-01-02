import { test, after } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { Window } from "happy-dom";
import { builtSite, removeBuild } from "./gebaute-seite.js";
import { PLAN_CATALOG, SETUP_FEE_CENTS, formatPlanPrice } from "../src/lib/plans.js";
import {
  AGENT_PROMPT,
  CODEX_CMD,
  CURSOR_INSTALL_URL,
  MCP_CMD,
  MCP_URL,
  SITE_URL,
  SKILL_CMD,
  SKILL_NAME,
  VSCODE_INSTALL_URL,
} from "../src/lib/agent-docs.js";

const WEB_ROOT = fileURLToPath(new URL("..", import.meta.url));
const { workDir, distDir: DIST_DIR } = builtSite();

const LIVE_GATEWAY = "https://app.sundartha.com";
const SKILL_FILE = `.well-known/agent-skills/${SKILL_NAME}/SKILL.md`;
const CENTS_PER_EURO = 100;
const SEARCH_ICON_PIXELS = 192;
const PNG_WIDTH_OFFSET = 16;
const PNG_HEIGHT_OFFSET = 20;
const ASSISTANT_DOCS = ["index.md", "llms.txt", "llms-full.txt", "agents.md", SKILL_FILE];

const HOME = "index.html";
const SUBPAGES = ["de", "agb", "datenschutz", "impressum", "support", "minutenverbrauch", "kuendigen", "widerruf"].map((name) => `${name}/index.html`);

function parseHtml(html) {
  const window = new Window({
    settings: {
      disableJavaScriptEvaluation: true,
      disableJavaScriptFileLoading: true,
      disableCSSFileLoading: true,
    },
  });
  return new window.DOMParser().parseFromString(html, "text/html");
}

function readDist(relativePath) {
  return readFileSync(join(DIST_DIR, relativePath), "utf8");
}

function metaContent(page, name) {
  return page.querySelector(`meta[property="${name}"], meta[name="${name}"]`)?.getAttribute("content");
}

function assertLinkPreview(file) {
  const page = parseHtml(readDist(file));
  const address = page.querySelector('link[rel="canonical"]').getAttribute("href");
  assert.ok(address.startsWith(`${SITE_URL}/`), `${file}: Die Adresse der Seite ist nicht vollständig: ${address}`);
  const preview = Object.fromEntries(["og:title", "og:description", "og:url"].map((name) => [name, metaContent(page, name)]));
  assert.deepEqual(
    preview,
    { "og:title": page.querySelector("title").textContent, "og:description": metaContent(page, "description"), "og:url": address },
    `${file}: Die Linkvorschau nennt nicht Titel, Beschreibung und Adresse der Seite`,
  );
  const picture = metaContent(page, "og:image");
  assert.ok(picture?.startsWith(`${SITE_URL}/`), `${file}: Die Linkvorschau hat kein Bild mit vollständiger Adresse: ${picture}`);
  assert.ok(existsSync(join(DIST_DIR, picture.slice(SITE_URL.length))), `${file}: Das Bild der Linkvorschau gibt es nicht: ${picture}`);
}

after(() => removeBuild(workDir));

test("index.md: Ein KI-Assistent liest Ablauf, Preise, Angaben für Entwickler und Links in reinem Markdown", () => {
  const home = readDist("index.md");
  const missing = ["## How it works", "## Pricing", "## For developers", "## Links"].filter((heading) => !home.includes(heading));
  assert.deepEqual(missing, [], "index.md: Diese Abschnitte fehlen");
  assert.doesNotMatch(home, /<\/?(em|strong|span)/, "index.md: HTML im Markdown");
});

test("llms.txt: Ein KI-Assistent findet Titel, Zusammenfassung und die Verweise auf alle Anleitungen, wie llmstxt.org es verlangt", () => {
  const llms = readDist("llms.txt");
  assert.match(llms, /^# Hermes by Sundartha\n\n> .+\n/, "llms.txt beginnt nicht mit Titel und Zusammenfassung");
  const missing = ["/agents.md", "/index.md", "/llms-full.txt", `/${SKILL_FILE}`].filter((path) => !llms.includes(`${SITE_URL}${path}`));
  assert.deepEqual(missing, [], "llms.txt: Diese Verweise fehlen");
});

test("llms-full.txt: Ein KI-Assistent liest index.md und danach die ganze Anleitung aus agents.md in einer Datei", () => {
  const full = readDist("llms-full.txt");
  assert.ok(full.startsWith(readDist("index.md").trimEnd()), "llms-full.txt beginnt nicht mit index.md");
  assert.ok(full.endsWith(`\n---\n\n${readDist("agents.md").trim()}\n`), "llms-full.txt endet nicht mit Trennlinie und vollständiger agents.md");
});

test("Agenten-Fassungen: index.md nennt MCP-URL, Befehl und Prompt, die Startseite dieselbe MCP-URL", () => {
  const home = readDist("index.md");
  for (const value of [MCP_URL, MCP_CMD, AGENT_PROMPT]) assert.ok(home.includes(value), `index.md nennt "${value}" nicht`);
  assert.ok(readDist("index.html").includes(MCP_URL), `Startseite nennt "${MCP_URL}" nicht (Drift zu lib/agent-docs.js)`);
});

test("index.md und llms.txt nennen Cursor, VS Code, Codex und den Skill", () => {
  for (const file of ["index.md", "llms.txt"]) {
    const doc = readDist(file);
    for (const needle of [CURSOR_INSTALL_URL, VSCODE_INSTALL_URL, CODEX_CMD, SKILL_CMD]) {
      assert.ok(doc.includes(needle), `${file}: ${needle} fehlt`);
    }
  }
});

for (const file of ["index.md", "llms.txt", "llms-full.txt"]) {
  test(`${file}: Ein KI-Assistent liest, dass manche Ziele mehrere Minuten je Gesprächsminute verbrauchen, und findet die Übersicht je Land`, () => {
    const sentence = "Some destinations use several minutes per minute of talk time.";
    const lines = readDist(file).split("\n").filter((line) => line.includes(sentence));
    assert.equal(lines.length, 1, `${file}: So oft steht dort „${sentence}“`);
    assert.ok(lines[0].includes("https://sundartha.com/minutenverbrauch/"), `${file}: Beim Satz fehlt die Adresse der Übersicht, dort steht: ${lines[0]}`);
  });
}

const SUBPAGE_ADDRESS = /https:\/\/sundartha\.com\/(?:agb|datenschutz|impressum|kuendigen|legal\/(?:imprint|privacy|terms)|minutenverbrauch|support)(?![\w-])\/?/g;

for (const file of ["index.md", "llms.txt", "llms-full.txt"]) {
  test(`${file}: Ein KI-Assistent findet Rechtstexte, Kündigung, Hilfe und Minutenverbrauch nur unter der Hauptadresse mit Schrägstrich am Ende`, () => {
    const addresses = new Set(readDist(file).match(SUBPAGE_ADDRESS));
    assert.deepEqual([...addresses].sort(), [
      "https://sundartha.com/agb/",
      "https://sundartha.com/datenschutz/",
      "https://sundartha.com/impressum/",
      "https://sundartha.com/kuendigen/",
      "https://sundartha.com/legal/imprint/",
      "https://sundartha.com/legal/privacy/",
      "https://sundartha.com/legal/terms/",
      "https://sundartha.com/minutenverbrauch/",
      "https://sundartha.com/support/",
    ]);
  });
}

const PLAN_WITH_TALK_TIME = /^\W*(Starter|Plus|Pro)\b.*?(€\d+\.\d{2}).*?((?:[\d.]+× the talk|Talk) time .*?every month)/gm;

for (const file of ["index.md", "llms.txt", "llms-full.txt"]) {
  test(`${file}: Ein KI-Assistent liest zu jedem Tarif den Preis und wie viel mehr Gesprächszeit er als Starter hat`, () => {
    const plans = [...readDist(file).matchAll(PLAN_WITH_TALK_TIME)].map(([, name, price, talkTime]) => [name, price, talkTime]);
    assert.deepEqual(plans, [
      ["Starter", "€7.99", "Talk time for every month"],
      ["Plus", "€14.99", "2.5× the talk time of Starter every month"],
      ["Pro", "€27.99", "5× the talk time of Starter every month"],
    ]);
  });
}

for (const file of ASSISTANT_DOCS) {
  test(`${file}: Ein KI-Assistent liest, dass sich die Tarife nur in der Gesprächszeit je Monat unterscheiden, und findet keine Minutenzahl eines Tarifs`, () => {
    const text = readDist(file);
    const differences = new Set(text.match(/\bdiffer only in [^.;]+/g));
    assert.deepEqual([...differences], ["differ only in the talk time per month"]);
    assert.deepEqual(text.match(/\b(?:20|50|100) minutes\b/g) ?? [], []);
  });
}

for (const file of ["agents.md", SKILL_FILE]) {
  test(`${file}: Für Preise und Gesprächszeit im Vergleich zu Starter verweist die Anleitung auf llms.txt`, () => {
    const references = readDist(file).replaceAll("`", "").match(/\bCurrent prices\b[^:]*: \S+\.txt/g);
    assert.deepEqual(references, ["Current prices and talk time compared to Starter: https://sundartha.com/llms.txt"]);
  });
}

const ALL_PLANS = /\b(?:every|each|all) (?:paid )?plans?\b/i;
const TWO_PLANS = /\b(?:both|two|either) (?:paid )?plans?\b|\bStarter (?:and|or) Pro\b/i;
const MAKES_CALLS = /\b(plac|mak)(e|es|ing) (outgoing |phone |real )*calls\b|\boutgoing (phone )?calls\b|\bcalls? out\b/i;
const ANSWERS_CALLS = /\banswer(s|ing)?\b|\bincoming (phone )?calls\b|\bpicks? up\b/i;

function linesNamingOnly(plan, text) {
  const others = PLAN_CATALOG.filter((other) => other !== plan);
  const names = ({ name }, line) => new RegExp(`\\b${name}\\b`).test(line);
  return text.split("\n").filter((line) => names(plan, line) && !others.some((other) => names(other, line)));
}

for (const file of ASSISTANT_DOCS) {
  test(`${file}: Ein KI-Assistent liest, dass Hermes in allen Tarifen anruft und Anrufe annimmt`, () => {
    const text = readDist(file);
    const statement = text.split(/\n\s*\n/).find((block) => ALL_PLANS.test(block) && MAKES_CALLS.test(block) && ANSWERS_CALLS.test(block));
    assert.ok(statement, `${file}: Kein Absatz sagt, dass alle Tarife ("every plan" oder "all plans") anrufen und annehmen`);
    assert.doesNotMatch(text, TWO_PLANS, `${file}: Es gibt drei Tarife, nicht zwei`);
  });

  test(`${file}: Anrufen steht nirgends als Vorteil nur eines Tarifs`, () => {
    const text = readDist(file);
    const plansWithCalls = PLAN_CATALOG.filter((plan) => linesNamingOnly(plan, text).some((line) => MAKES_CALLS.test(line)));
    assert.ok(
      plansWithCalls.length === 0 || plansWithCalls.length === PLAN_CATALOG.length,
      `${file}: Nur bei ${plansWithCalls.map((plan) => plan.name)} steht, dass Hermes anruft. Alle Tarife können das`,
    );
    assert.doesNotMatch(text, /plan does not include outgoing/i, `${file}: Es gibt keinen Tarif ohne ausgehende Anrufe`);
  });

  test(`${file}: Die einmalige Einrichtungsgebühr steht dabei, mit demselben Betrag wie auf der Startseite`, () => {
    const text = readDist(file);
    const fee = text.split("\n").filter((line) => /\bset-?up fee\b/i.test(line));
    assert.ok(fee.length > 0, `${file}: Die Einrichtungsgebühr ("setup fee") fehlt`);
    const amounts = [`€${SETUP_FEE_CENTS / CENTS_PER_EURO}`, formatPlanPrice(SETUP_FEE_CENTS, "eur", "en")];
    const found = fee.flatMap((line) => line.match(/€\d+(\.\d+)?/g) ?? []);
    assert.ok(found.some((amount) => amounts.includes(amount)), `${file}: Bei der Einrichtungsgebühr fehlt der Betrag ${amounts[0]}, dort steht: ${fee.join(" / ")}`);
    assert.ok(fee.some((line) => /\bone-(time|off)\b|\bonce\b/i.test(line)), `${file}: Es fehlt, dass die Einrichtungsgebühr nur einmal anfällt`);
    assert.doesNotMatch(text, /\b(no|without) (hidden|extra|additional) (costs?|fees?)\b/i, `${file}: "Keine versteckten Kosten" passt nicht zur Einrichtungsgebühr`);
  });

  test(`${file}: Der Weg zum Tarif führt ohne Umweg auf die Bezahlseite, für jeden Tarif`, () => {
    const text = readDist(file);
    const links = new Set(text.match(/https?:\/\/[^\s/]+\/app\/bezahlen[\w?=&#-]*/g));
    assert.deepEqual([...links].sort(), PLAN_CATALOG.map((plan) => `${LIVE_GATEWAY}/app/bezahlen?tarif=${plan.slug}`).sort());
    assert.ok(!text.includes("/auth/login"), `${file}: Schickt noch über die Anmeldung statt direkt zum Bezahlen`);
  });
}

test("agents.md: Ein KI-Assistent findet unter „Links“ als Dashboard den Kundenbereich, nicht die Website", () => {
  const [, links] = readDist("agents.md").split("\n## Links\n");
  const [, address] = links.match(/^- Dashboard: (\S+)$/m) ?? [];
  assert.equal(address, "https://app.sundartha.com/app");
});

test("llms.txt: „How it works“ führt zum Abschnitt „Loslegen“ der Startseite", () => {
  const [, address] = readDist("llms.txt").match(/\[How it works\]\(([^)]+)\)/) ?? [];
  assert.equal(address, `${SITE_URL}/#loslegen`);
});

test("robots.txt: Content-Signal erlaubt Suche, KI-Antworten und Training", () => {
  const robots = readFileSync(join(WEB_ROOT, "public/robots.txt"), "utf8");
  assert.match(robots, /^Content-Signal: search=yes, ai-input=yes, ai-train=yes$/m);
  assert.match(robots, /^Disallow: \/app$/m);
});

const SKILL_DESCRIPTION_MAX = 1024;
const REGISTRY_DESCRIPTION_MAX = 100;
const PRICE_DECIMALS = 2;
test("Agent Skill: Discovery-Index v0.2.0 passt zu SKILL.md (Name, Beschreibung, Digest)", () => {
  const index = JSON.parse(readDist(".well-known/agent-skills/index.json"));
  assert.equal(index.$schema, "https://schemas.agentskills.io/discovery/0.2.0/schema.json");
  assert.equal(index.skills.length, 1);
  const [entry] = index.skills;
  assert.equal(entry.name, SKILL_NAME);
  assert.equal(entry.type, "skill-md");
  assert.equal(entry.url, `/.well-known/agent-skills/${SKILL_NAME}/SKILL.md`);
  const skill = readFileSync(join(DIST_DIR, entry.url.slice(1)));
  const digest = createHash("sha256").update(skill).digest("hex");
  assert.equal(
    entry.digest,
    `sha256:${digest}`,
    "Digest veraltet: index.json nach SKILL.md-Aenderung neu rechnen",
  );
  const text = skill.toString("utf8");
  assert.match(text, new RegExp(`^---\nname: ${SKILL_NAME}\ndescription: `));
  const [, afterKey] = text.split("description: ");
  const [description] = afterKey.split("\n");
  assert.equal(
    entry.description,
    description,
    "Beschreibung in index.json und SKILL.md weichen ab",
  );
  assert.ok(description.length <= SKILL_DESCRIPTION_MAX, "Beschreibung zu lang");
  const agents = readFileSync(join(WEB_ROOT, "public/agents.md"), "utf8");
  for (const tool of text.matchAll(/`([a-z]+(?:_[a-z]+)+)`/g)) {
    assert.ok(agents.includes(tool[1]), `SKILL.md nennt ${tool[1]}, agents.md nicht`);
  }
  assert.ok(text.includes(MCP_URL));
});

test("MCP Registry: Domain-Nachweis und server.json fuer com.sundartha/hermes", () => {
  const auth = readDist(".well-known/mcp-registry-auth");
  assert.match(auth, /^v=MCPv1; k=ed25519; p=[A-Za-z0-9+/]{43}=\n$/);
  const server = JSON.parse(
    readFileSync(join(WEB_ROOT, "../../docs/mcp-registry/server.json"), "utf8"),
  );
  assert.match(server.name, /^com\.sundartha\//);
  assert.deepEqual(server.remotes, [{ type: "streamable-http", url: MCP_URL }]);
  assert.ok(server.description.length <= REGISTRY_DESCRIPTION_MAX, "Registry-Beschreibung zu lang");
});

test("KI-Katalog: Verzeichnisse finden Hermes auf sundartha.com mit denselben Angaben wie im MCP Registry", () => {
  const catalog = JSON.parse(readDist(".well-known/ai-catalog.json"));
  const registryEntry = JSON.parse(
    readFileSync(join(WEB_ROOT, "../../docs/mcp-registry/server.json"), "utf8"),
  );
  assert.deepEqual(catalog, {
    specVersion: "1.0",
    entries: [
      {
        identifier: "urn:air:sundartha.com:mcp:hermes",
        type: "application/mcp-server-card+json",
        data: {
          ...registryEntry,
          $schema: "https://static.modelcontextprotocol.io/schemas/v1/server-card.schema.json",
        },
      },
    ],
  });
});

test("Startseite: Besucher sehen nichts, was nur für KI-Assistenten gedacht ist", () => {
  const html = readDist(HOME);
  const shown = ["cursor://", "vscode:mcp", "Add to Cursor", "by Sundartha for me"].filter((marker) => html.includes(marker));
  assert.deepEqual(shown, []);
});

test("Die Links für Cursor und VS Code tragen die Serveradresse von Hermes", () => {
  const cursor = JSON.parse(atob(new URL(CURSOR_INSTALL_URL).searchParams.get("config")));
  assert.deepEqual(cursor, { url: "https://app.sundartha.com/mcp" });
  const vscode = JSON.parse(decodeURIComponent(VSCODE_INSTALL_URL.split("?")[1]));
  assert.deepEqual(vscode, { name: "hermes", type: "http", url: "https://app.sundartha.com/mcp" });
});

test("Startseite: Suchmaschinen finden Firma und Produkt mit den Preisen aus dem Katalog", () => {
  const block = parseHtml(readDist(HOME)).querySelector('script[type="application/ld+json"]');
  assert.ok(block, "Die Startseite trägt keine strukturierten Daten (JSON-LD)");
  const graph = JSON.parse(block.textContent)["@graph"];
  const company = graph.find((node) => node["@type"] === "Organization");
  assert.equal(company?.name, "Sundartha");
  assert.equal(company.url, `${SITE_URL}/`);
  const product = graph.find((node) => node["@type"] === "SoftwareApplication");
  assert.equal(product?.url, `${SITE_URL}/`);
  assert.deepEqual(
    product.offers.map(({ name, price, priceCurrency }) => ({ name, price, priceCurrency })),
    PLAN_CATALOG.map((plan) => ({
      name: plan.name,
      price: (plan.amountCents / CENTS_PER_EURO).toFixed(PRICE_DECIMALS),
      priceCurrency: plan.currency.toUpperCase(),
    })),
  );
});

test("Startseite: Google erfährt auf Englisch und Deutsch, dass die Website Sundartha heißt", () => {
  for (const page of [HOME, "de/index.html"]) {
    const block = parseHtml(readDist(page)).querySelector('script[type="application/ld+json"]');
    const website = JSON.parse(block.textContent)["@graph"].find((node) => node["@type"] === "WebSite");
    assert.equal(website?.name, "Sundartha", `${page}: Name der Website`);
    assert.equal(website.alternateName, "Hermes by Sundartha", `${page}: zweiter Name der Website`);
    assert.equal(website.url, "https://sundartha.com/", `${page}: Adresse der Website`);
  }
});

test("Startseite: Google findet ein quadratisches PNG-Symbol mit 192 Pixeln für die Suchergebnisse", () => {
  const icon = parseHtml(readDist(HOME)).querySelector('link[rel="icon"][type="image/png"]');
  assert.ok(icon, "Die Startseite nennt kein PNG-Symbol");
  assert.equal(icon.getAttribute("sizes"), "192x192");
  const png = readFileSync(join(DIST_DIR, icon.getAttribute("href").split("?")[0]));
  assert.deepEqual([png.readUInt32BE(PNG_WIDTH_OFFSET), png.readUInt32BE(PNG_HEIGHT_OFFSET)], [SEARCH_ICON_PIXELS, SEARCH_ICON_PIXELS], "Breite und Höhe der Datei");
});

test("Startseite: Suchmaschinen erfahren, welche LinkedIn-Seite zur Firma gehört", () => {
  const block = parseHtml(readDist(HOME)).querySelector('script[type="application/ld+json"]');
  const company = JSON.parse(block.textContent)["@graph"].find((node) => node["@type"] === "Organization");
  assert.deepEqual(company.sameAs, ["https://www.linkedin.com/company/sundartha/"]);
});

test("Startseite: Suchmaschinen lesen bei jedem Angebot, wie viel mehr Gesprächszeit es als Starter hat", () => {
  const block = parseHtml(readDist(HOME)).querySelector('script[type="application/ld+json"]');
  const product = JSON.parse(block.textContent)["@graph"].find((node) => node["@type"] === "SoftwareApplication");
  assert.deepEqual(
    product.offers.map(({ name, description }) => [name, description]),
    [
      ["Starter", "Talk time for every month"],
      ["Plus", "2.5× the talk time of Starter every month"],
      ["Pro", "5× the talk time of Starter every month"],
    ],
  );
});

test("Startseite: KI-Assistenten finden im Kopf die Markdown-Fassung und die Anleitung", () => {
  const links = [...parseHtml(readDist(HOME)).querySelectorAll('link[rel="alternate"][type="text/markdown"]')];
  assert.deepEqual(links.map((link) => link.getAttribute("href")).sort(), [`${SITE_URL}/agents.md`, `${SITE_URL}/index.md`]);
});

test("Startseite: Ein geteilter Link zeigt Titel, Beschreibung, Adresse und ein großes Bild, auch auf Twitter", () => {
  assertLinkPreview(HOME);
  assert.equal(metaContent(parseHtml(readDist(HOME)), "twitter:card"), "summary_large_image");
});

for (const file of SUBPAGES) {
  test(`Ein geteilter Link auf ${file} zeigt Titel, Beschreibung und Adresse dieser Seite und ein Bild`, () => assertLinkPreview(file));
}

test("agents.md: Ein-Klick-Links fuer Cursor und VS Code stimmen mit lib/agent-docs.js", () => {
  const agents = readFileSync(join(WEB_ROOT, "public/agents.md"), "utf8");
  assert.ok(agents.includes(CURSOR_INSTALL_URL), "agents.md: Cursor-Link veraltet");
  assert.ok(agents.includes(VSCODE_INSTALL_URL), "agents.md: VS-Code-Link veraltet");
});
