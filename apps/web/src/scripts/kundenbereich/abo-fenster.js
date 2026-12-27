import { AUTH_STATE } from "../../lib/api.js";
import { PAYMENT_PAGE_PATH } from "../../lib/routes.js";
import { CANCEL_HASH, SUBSCRIPTION_HASH, forgetWindow, rememberWindow, rememberedWindow, windowFor } from "../../lib/window-intent.js";
import { gemerkteEinrichtung, merkeEinrichtung, nimmEinrichtungAusDerAdresse, vergissEinrichtung } from "../bezahlen/einrichtung.js";
import { oeffneKuendigung } from "../bezahlen/kuendigen.js";
import { verbergeMeldung } from "../bezahlen/meldung.js";
import { zeigeAnsicht } from "../bezahlen/seite.js";
import { auftragLaeuft } from "../bezahlen/sperre.js";
import { beiAuftragsende, zeigeStand } from "../bezahlen/stand-anzeige.js";
import { standDesAbos } from "../bezahlen/stand.js";
import "../bezahlen/starter.js";
import { leereVerwaltung } from "../bezahlen/verwaltung.js";
import "../bezahlen/wechsel.js";
import { gibUngespeichertesFeldAuf, speichertGerade, uebernimmZahlungsmittel } from "../bezahlen/zahlungsmittel.js";
import { beiRueckkehrAusZwischenspeicher } from "../zurueck-taste.js";
import { wireSheet } from "./blatt.js";
import { reload, section } from "./sitzung.js";

const byId = (id) => document.getElementById(id);
const opener = byId("kb-abo-oeffnen");
const sheet = byId("kb-abo-fenster");
const sheetBody = byId("kb-abo-fenster-rumpf");
const drawer = wireSheet("kb-abo-fenster");

let latestLoad = 0;
let mayBeSignedIn = false;

function windowFromAddress() {
  const wanted = windowFor(location.hash);
  if (wanted) rememberWindow(wanted);
  return wanted;
}
let wantedWindow = windowFromAddress() ?? rememberedWindow();

function setupFromStripe() {
  const returned = nimmEinrichtungAusDerAdresse();
  if (returned) merkeEinrichtung(returned);
  return returned ?? gemerkteEinrichtung();
}
let pendingSetup = setupFromStripe();

function takeWindow() {
  const wanted = wantedWindow;
  wantedWindow = null;
  forgetWindow();
  return wanted;
}

function takeSetup() {
  const setup = pendingSetup;
  pendingSetup = null;
  vergissEinrichtung();
  return setup;
}

function supersede() {
  latestLoad += 1;
  return latestLoad;
}

function withoutSubscription(cancels) {
  if (cancels) zeigeAnsicht("keinAbo");
  else if (sheet.open) location.replace(PAYMENT_PAGE_PATH);
}

async function load() {
  const current = supersede();
  verbergeMeldung();
  zeigeAnsicht("laden");
  const found = await standDesAbos();
  if (current !== latestLoad) return;
  if (found.angemeldet === false) {
    zeigeAnsicht("standFehlt");
    return reload();
  }
  if (found.ansicht !== "frei") zeigeStand(found);
  const isUnknown = !found.stand && found.ansicht !== "frei";
  if (isUnknown) return;
  const cancels = takeWindow() === CANCEL_HASH;
  const setup = takeSetup();
  if (!found.stand) return withoutSubscription(cancels);
  if (cancels) return oeffneKuendigung(found.stand);
  if (setup) await uebernimmZahlungsmittel(setup);
}

function refresh() {
  const showsRunningOrder = auftragLaeuft() || speichertGerade();
  if (!showsRunningOrder) load();
}

function open() {
  drawer.open();
  sheetBody.scrollTop = 0;
  refresh();
}

function forget() {
  supersede();
  leereVerwaltung();
  if (sheet.open) drawer.shut();
}

function followAddress() {
  const wanted = windowFromAddress();
  if (!wanted) {
    if (sheet.open) drawer.shut();
    return;
  }
  wantedWindow = wanted;
  if (mayBeSignedIn) open();
}

function removeWindowFromAddress() {
  if (windowFor(location.hash)) history.replaceState(history.state, "", location.pathname + location.search);
}

beiAuftragsende(() => {
  supersede();
  drawer.open();
  reload();
});
opener.addEventListener("click", () => location.replace(SUBSCRIPTION_HASH));
window.addEventListener("hashchange", followAddress);
for (const retry of sheet.querySelectorAll("[data-erneut]")) retry.addEventListener("click", load);
sheet.addEventListener("close", () => {
  gibUngespeichertesFeldAuf();
  removeWindowFromAddress();
  if (mayBeSignedIn) takeWindow();
  const focusIsLost = document.activeElement === document.body;
  if (focusIsLost) opener.focus({ preventScroll: true });
});
beiRueckkehrAusZwischenspeicher(() => {
  if (sheet.open) refresh();
});
section({
  select: ({ state }) => state !== AUTH_STATE.ANONYMOUS,
  draw(notSignedOut) {
    mayBeSignedIn = notSignedOut;
    if (!mayBeSignedIn) return forget();
    if (wantedWindow || pendingSetup) open();
  },
});
