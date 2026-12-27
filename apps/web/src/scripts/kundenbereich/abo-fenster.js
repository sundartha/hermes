import { AUTH_STATE } from "../../lib/api.js";
import { LOGIN_URL } from "../../lib/routes.js";
import "../bezahlen/kuendigen.js";
import { verbergeMeldung } from "../bezahlen/meldung.js";
import { zeigeAnsicht } from "../bezahlen/seite.js";
import { auftragLaeuft } from "../bezahlen/sperre.js";
import { standDesAbos, verwalteAnAnderemOrt, zeigeStand } from "../bezahlen/stand.js";
import "../bezahlen/starter.js";
import { leereVerwaltung } from "../bezahlen/verwaltung.js";
import "../bezahlen/wechsel.js";
import {
  gemerkteEinrichtung,
  gibUngespeichertesFeldAuf,
  merkeEinrichtung,
  nimmEinrichtungAusDerAdresse,
  speichertGerade,
  uebernimmZahlungsmittel,
  vergissEinrichtung,
} from "../bezahlen/zahlungsmittel.js";
import { wireSheet } from "./blatt.js";
import { reload, section } from "./sitzung.js";

const byId = (id) => document.getElementById(id);
const opener = byId("kb-abo-oeffnen");
const sheet = byId("kb-abo-fenster");
const sheetBody = byId("kb-abo-fenster-rumpf");
const drawer = wireSheet("kb-abo-fenster");

let latestLoad = 0;

function setupFromStripe() {
  const returned = nimmEinrichtungAusDerAdresse();
  if (returned) merkeEinrichtung(returned);
  return returned ?? gemerkteEinrichtung();
}
let pendingSetup = setupFromStripe();

function supersede() {
  latestLoad += 1;
  return latestLoad;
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
  if (found.ansicht === "frei") return zeigeAnsicht("keinAbo");
  zeigeStand(found);
  if (!found.stand || !pendingSetup) return;
  const setup = pendingSetup;
  pendingSetup = null;
  vergissEinrichtung();
  await uebernimmZahlungsmittel(setup);
}

function open() {
  drawer.open();
  sheetBody.scrollTop = 0;
  const showsRunningOrder = auftragLaeuft() || speichertGerade();
  if (!showsRunningOrder) load();
}

function forget() {
  supersede();
  leereVerwaltung();
  if (sheet.open) drawer.shut();
}

verwalteAnAnderemOrt({
  anmeldung: () => LOGIN_URL,
  nachAuftrag(found) {
    supersede();
    drawer.open();
    const signInHintStaysOpen = found?.angemeldet === false;
    if (!signInHintStaysOpen) reload();
  },
});
opener.addEventListener("click", open);
for (const retry of sheet.querySelectorAll("[data-erneut]")) retry.addEventListener("click", load);
sheet.addEventListener("close", () => {
  gibUngespeichertesFeldAuf();
  opener.focus({ preventScroll: true });
});
section({
  select: ({ state }) => state === AUTH_STATE.AUTHENTICATED,
  draw(signedIn) {
    if (!signedIn) return forget();
    if (pendingSetup) open();
  },
});
