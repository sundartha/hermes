import { applyStaticTranslations } from "../../lib/i18n.js";
import { lege, schau, starteBewegungNeu } from "./ausstellung.js";
import { folgeBenutzung } from "./benutzung.js";

const TAKT_MS = 3400;
const SAETZE = {
  neueKarte: { wer: "hermes", text: "buchen.anruf1", stueck: "hoerer" },
  schonWieder: { wer: "bank", text: "buchen.anruf2", stueck: "karte" },
  massivesGold: { wer: "hermes", text: "buchen.anruf3", stueck: "karte" },
  unterschrift: { wer: "bank", text: "buchen.anruf4", stueck: "feder" },
  federWeg: { wer: "hermes", text: "buchen.anruf5", stueck: "feder" },
  andereAdresse: { wer: "bank", text: "buchen.anruf6", stueck: "hoerer" },
};
const SAETZE_AM_ZIEL = {
  name: ["neueKarte"],
  email: ["neueKarte"],
  zahlungsfeld: ["neueKarte", "schonWieder", "massivesGold"],
  zustimmung: ["unterschrift", "federWeg"],
  kaufen: ["andereAdresse"],
};

const amRechner = matchMedia("(min-width: 1001px)");
const anruf = schau.querySelector(".anruf");
const satz = anruf.querySelector("p");
const danachZeile = document.getElementById("danachZeile");
const gesagt = new Set();

let laufend = null;
let uhr = null;

function sprich([name, ...danach]) {
  clearTimeout(uhr);
  if (danach.length > 0) uhr = setTimeout(sprich, TAKT_MS, danach);
  if (name === laufend) return;
  laufend = name;
  gesagt.add(name);
  const { wer, text, stueck } = SAETZE[name];
  anruf.dataset.wer = wer;
  satz.dataset.i18n = text;
  applyStaticTranslations(anruf);
  schau.classList.add("spricht");
  starteBewegungNeu(anruf);
  lege(stueck);
}

const istPlatzUnterDerBestellung = () => amRechner.matches && danachZeile.hidden;

function setzeFort({ id }) {
  if (!istPlatzUnterDerBestellung()) return;
  const saetze = SAETZE_AM_ZIEL[id];
  const offen = saetze.filter((name) => !gesagt.has(name));
  sprich(offen.length > 0 ? offen : saetze.slice(-1));
}

function legeAuf() {
  clearTimeout(uhr);
  if (laufend === null) return;
  laufend = null;
  schau.classList.remove("spricht");
  lege("hoerer");
}

const ziele = Object.keys(SAETZE_AM_ZIEL).map((id) => `#${id}`).join();
folgeBenutzung(ziele, { benutzt: setzeFort, ruhe: legeAuf });
amRechner.addEventListener("change", legeAuf);
const beiWechselDerAnsicht = new MutationObserver(legeAuf);
beiWechselDerAnsicht.observe(anruf, { attributeFilter: ["hidden"] });
const legeAufWennPlatzFehlt = () => danachZeile.hidden || legeAuf();
const beiPreisNachRabatt = new MutationObserver(legeAufWennPlatzFehlt);
beiPreisNachRabatt.observe(danachZeile, { attributeFilter: ["hidden"] });
