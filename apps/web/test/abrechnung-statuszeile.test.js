import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { buildSite, removeBuild } from "./gebaute-seite.js";
import { PENDING_STATUS_LINES } from "./aktivierung-dom-shell.js";

const CARD_RUNNER = fileURLToPath(new URL("./abrechnung-dom-shell.js", import.meta.url));
const PENDING_RUNNER = fileURLToPath(new URL("./aktivierung-dom-shell.js", import.meta.url));
const WORK_PREFIX = ".abrechnung-statuszeile-";
const BUILD_DIR = "dist-abrechnung-statuszeile";
const ORIGIN = "https://app.hermes.test";
const run = promisify(execFile);

const PORTAL = "/api/self-service/billing/portal";
const KUENDIGEN_IM_PORTAL = "/api/self-service/billing/portal?ziel=kuendigen";
const PRO_IM_PORTAL = "/api/self-service/billing/portal?ziel=pro";
const PERIODENENDE_2027_01_31 = 1_801_353_600;

const ZEILEN = Object.freeze({
  aktiv: {
    en: "Active · Number +4930123456 · 412 minutes left · Next: manage plan, card and invoices in the customer portal · Contact: kontakt@sundartha.com",
    de: "Aktiv · Nummer +4930123456 · 412 Minuten übrig · Nächster Schritt: Tarif, Karte und Rechnungen im Kundenportal verwalten · Kontakt: kontakt@sundartha.com",
  },
  aktivGekuendigt: {
    en: "Active until 2027-01-31 · Number +4930123456 · 412 minutes left · Next: you can withdraw the cancellation in the customer portal · Contact: kontakt@sundartha.com",
    de: "Aktiv bis 2027-01-31 · Nummer +4930123456 · 412 Minuten übrig · Nächster Schritt: Kündigung im Kundenportal zurücknehmen · Kontakt: kontakt@sundartha.com",
  },
  zahlungOffen: {
    en: "Payment due · Number +4930123456 · 412 minutes left · Next: pay the open invoice in the customer portal · Contact: kontakt@sundartha.com",
    de: "Zahlung offen · Nummer +4930123456 · 412 Minuten übrig · Nächster Schritt: offene Rechnung im Kundenportal bezahlen · Kontakt: kontakt@sundartha.com",
  },
  beendet: {
    en: "Ended · No number · No minutes · Next: choose a new plan under Billing · Contact: kontakt@sundartha.com",
    de: "Beendet · Keine Nummer · Keine Minuten · Nächster Schritt: unter Abrechnung einen neuen Tarif wählen · Kontakt: kontakt@sundartha.com",
  },
  ohneAbo: {
    en: "No plan · No number · No minutes · Next: choose a plan under Billing · Contact: kontakt@sundartha.com",
    de: "Kein Tarif · Keine Nummer · Keine Minuten · Nächster Schritt: unter Abrechnung einen Tarif wählen · Kontakt: kontakt@sundartha.com",
  },
  ohneZustand: {
    en: "Status being checked · No number · No minutes · Next: reload this page in a few minutes · Contact: kontakt@sundartha.com",
    de: "Zustand wird geprüft · Keine Nummer · Keine Minuten · Nächster Schritt: diese Seite in einigen Minuten neu laden · Kontakt: kontakt@sundartha.com",
  },
});

const FAELLE = [
  {
    name: "aktiv",
    subscription: { planSlug: "starter", zustand: "aktiv", cancelAtPeriodEnd: false, currentPeriodEnd: PERIODENENDE_2027_01_31 },
    zeilen: ZEILEN.aktiv,
    laufend: true,
    wechselZuPro: true,
  },
  {
    name: "aktiv, schon Pro",
    subscription: { planSlug: "business", zustand: "aktiv", cancelAtPeriodEnd: false, currentPeriodEnd: PERIODENENDE_2027_01_31 },
    zeilen: ZEILEN.aktiv,
    laufend: true,
    wechselZuPro: false,
  },
  {
    name: "aktiv mit vorgemerkter Kündigung",
    subscription: { planSlug: "starter", zustand: "aktiv", cancelAtPeriodEnd: true, currentPeriodEnd: PERIODENENDE_2027_01_31 },
    zeilen: ZEILEN.aktivGekuendigt,
    laufend: true,
    wechselZuPro: false,
  },
  {
    name: "zahlung_offen",
    subscription: { planSlug: "business", zustand: "zahlung_offen", cancelAtPeriodEnd: false, currentPeriodEnd: PERIODENENDE_2027_01_31 },
    zeilen: ZEILEN.zahlungOffen,
    laufend: true,
    wechselZuPro: false,
  },
  {
    name: "zahlung_offen mit Starter",
    subscription: { planSlug: "starter", zustand: "zahlung_offen", cancelAtPeriodEnd: false, currentPeriodEnd: PERIODENENDE_2027_01_31 },
    zeilen: ZEILEN.zahlungOffen,
    laufend: true,
    wechselZuPro: false,
  },
  {
    name: "beendet, Tarif und Periode noch in der Kopie",
    subscription: { planSlug: "starter", zustand: "beendet", cancelAtPeriodEnd: false, currentPeriodEnd: PERIODENENDE_2027_01_31 },
    zeilen: ZEILEN.beendet,
    laufend: false,
    wechselZuPro: false,
  },
  {
    name: "ohne_abo",
    subscription: { planSlug: null, zustand: "ohne_abo", cancelAtPeriodEnd: false, currentPeriodEnd: null },
    zeilen: ZEILEN.ohneAbo,
    laufend: false,
    wechselZuPro: false,
  },
  {
    name: "Zustand leer",
    subscription: { planSlug: null, zustand: null, cancelAtPeriodEnd: false, currentPeriodEnd: null },
    zeilen: ZEILEN.ohneZustand,
    laufend: false,
    wechselZuPro: false,
  },
  {
    name: "Zustand leer, Starter noch in der Kopie",
    subscription: { planSlug: "starter", zustand: null, cancelAtPeriodEnd: false, currentPeriodEnd: PERIODENENDE_2027_01_31 },
    zeilen: ZEILEN.ohneZustand,
    laufend: false,
    wechselZuPro: false,
  },
];

const BESCHRIFTUNG = Object.freeze({
  de: { portal: "Abo verwalten", switchPro: "Auf Pro wechseln", cancel: "Verträge hier kündigen" },
  en: { portal: "Manage subscription", switchPro: "Switch to Pro", cancel: "Cancel contracts here" },
});

let distDir;
let workDir;

before(() => {
  ({ workDir, distDir } = buildSite(WORK_PREFIX, BUILD_DIR));
});

after(() => {
  removeBuild(workDir);
});

async function openCard(target, lang, scenario) {
  const { stdout } = await run(process.execPath, [CARD_RUNNER, distDir, target, lang, JSON.stringify(scenario)]);
  return JSON.parse(stdout);
}

async function openPending(lang) {
  const { stdout } = await run(process.execPath, [PENDING_RUNNER, distDir, lang]);
  return JSON.parse(stdout);
}

function pathOf(href) {
  const url = new URL(href, ORIGIN);
  return `${url.pathname}${url.search}`;
}

function assertRunsClean(seen, label) {
  assert.deepEqual(seen.errors, [], `${label}: Fehler beim Ausführen der Shell`);
  assert.deepEqual(seen.external, [], `${label}: Aufruf außerhalb der Probe-Adresse`);
  assert.equal(seen.cardShown, true, `${label}: Abrechnungskarte nicht sichtbar, Shell lief nicht durch`);
}

for (const fall of FAELLE) {
  for (const lang of ["de", "en"]) {
    test(`Abrechnungskarte (${lang}), ${fall.name}: Statuszeile des Servers, Links und Tarifkacheln nach Zustand`, async () => {
      const seen = await openCard("/app/", lang, { subscription: fall.subscription, statusLines: fall.zeilen });
      const label = `${fall.name} (${lang})`;
      assertRunsClean(seen, label);
      assert.ok(seen.stateQueries.includes(`?sprache=${lang}`), `${label}: Zustand nicht in der Sprache der Seite abgefragt`);
      assert.equal(seen.statusText, fall.zeilen[lang], `${label}: die Karte zeigt genau die Statuszeile aus der Antwort des Servers in der Sprache der Seite`);
      assert.equal(seen.portal.shown, fall.laufend, `${label}: Link „Abo verwalten“ ${fall.laufend ? "fehlt" : "darf ohne laufendes Abo nicht stehen"}`);
      assert.equal(seen.cancel.shown, fall.laufend, `${label}: Kündigungslink ${fall.laufend ? "fehlt" : "darf ohne laufendes Abo nicht stehen"}`);
      if (fall.laufend) {
        assert.equal(seen.portal.text, BESCHRIFTUNG[lang].portal, `${label}: Beschriftung des Portal-Links`);
        assert.equal(pathOf(seen.portal.href), PORTAL, `${label}: Portal-Link zeigt auf die Portal-Route`);
        assert.equal(seen.cancel.text, BESCHRIFTUNG[lang].cancel, `${label}: Beschriftung des Kündigungslinks`);
        assert.equal(pathOf(seen.cancel.href), KUENDIGEN_IM_PORTAL, `${label}: Kündigungslink zeigt auf den Direktlink ins Portal`);
      }
      assert.equal(seen.tilesShown, !fall.laufend, `${label}: Tarifkacheln ${fall.laufend ? "dürfen mit laufendem Abo nicht stehen" : "fehlen ohne laufendes Abo"}`);
    });
  }
}

for (const fall of FAELLE) {
  for (const lang of ["de", "en"]) {
    test(`Knopf „${BESCHRIFTUNG[lang].switchPro}“ (${lang}), ${fall.name}: ${fall.wechselZuPro ? "sichtbar und führt auf den Wechsel zu Pro" : "nicht sichtbar"}`, async () => {
      const seen = await openCard("/app/", lang, { subscription: fall.subscription, statusLines: fall.zeilen });
      const label = `${fall.name} (${lang})`;
      assertRunsClean(seen, label);
      assert.equal(
        seen.switchPro.shown,
        fall.wechselZuPro,
        `${label}: Knopf zum Wechsel auf Pro ${fall.wechselZuPro ? "fehlt" : "darf nur bei laufendem Starter-Abo ohne vorgemerkte Kündigung stehen"}`,
      );
      if (fall.wechselZuPro) {
        assert.equal(seen.switchPro.text, BESCHRIFTUNG[lang].switchPro, `${label}: Beschriftung des Knopfs`);
        assert.equal(pathOf(seen.switchPro.href), PRO_IM_PORTAL, `${label}: Knopf führt auf die Stripe-Bestätigungsseite für Pro`);
      }
    });
  }
}

test("Anker #kundenportal: angemeldet mit laufendem Abo geht es direkt auf die Portal-Route", async () => {
  const seen = await openCard("/app/#kundenportal", "de", {
    subscription: FAELLE[0].subscription,
    statusLines: ZEILEN.aktiv,
    waitForAssign: true,
  });
  assertRunsClean(seen, "#kundenportal");
  assert.deepEqual(seen.assigned.map(pathOf), [PORTAL], "der Anker #kundenportal führt angemeldet auf /api/self-service/billing/portal");
});

test("Anker #kuendigen: angemeldet mit laufendem Abo geht es direkt auf den Kündigungs-Direktlink", async () => {
  const seen = await openCard("/app/#kuendigen", "de", {
    subscription: FAELLE[0].subscription,
    statusLines: ZEILEN.aktiv,
    waitForAssign: true,
  });
  assertRunsClean(seen, "#kuendigen");
  assert.deepEqual(seen.assigned.map(pathOf), [KUENDIGEN_IM_PORTAL], "der Anker #kuendigen führt angemeldet auf den Kündigungs-Direktlink");
});

for (const lang of ["de", "en"]) {
  test(`Wartende Konten (${lang}): der Bereich zeigt die Statuszeile des Servers in der Sprache der Seite`, async () => {
    const seen = await openPending(lang);
    assert.deepEqual(seen.errors, [], "Fehler beim Ausführen der Shell");
    assert.deepEqual(seen.external, [], "Aufruf außerhalb der Probe-Adresse");
    assert.equal(seen.pendingShown, true, "die Aktivierungs-Region ist sichtbar");
    assert.ok(
      seen.billingStatusQueries.includes(`?sprache=${lang}`),
      `der Zahlungsstatus wird in der Sprache der Seite abgefragt (?sprache=${lang}), gesehen: ${JSON.stringify(seen.billingStatusQueries)}`,
    );
    assert.ok(
      seen.pendingText.includes(PENDING_STATUS_LINES[lang]),
      `der Bereich der wartenden Konten zeigt die Statuszeile „${PENDING_STATUS_LINES[lang]}“`,
    );
  });
}
