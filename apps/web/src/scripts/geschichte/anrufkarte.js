import { Karte } from "../../../../../src/ui/widgets/call/karte.ts";
import { uebersetzungStarten } from "../../../../../src/ui/widgets/gemeinsam/uebersetzung.ts";
import { WIDGET_LABELS_META_KEY, WIDGET_LOCALE_META_KEY } from "../../../../../src/ui/widgets/gemeinsam/woerterbuch.ts";
import daten from "../../lib/geschichte/ablauf.json";
import { getLang, t } from "../../lib/i18n.js";
import { KARTE_DEUTSCH } from "../../lib/texte/geschichte.js";

const PX_JE_EINHEIT = 10;
const RUHE_MS = 150;
const IM_BILD_AB = 0.9;
const NUMMER = "+390655501742";
const DAUER_GESPRAECH_S = 6;
const DAUER_ERGEBNIS_S = 38;
const BESCHRIFTUNGEN = { de: KARTE_DEUTSCH, en: {} };

const { zeiten: ZEITEN } = daten.staende.find(({ teil }) => teil === "hermes-fenster");
const [GESPRAECH_AB, GESPRAECH_BIS] = ZEITEN.gespraech;
const SAETZE = daten.blasen
  .filter(({ da }) => da >= GESPRAECH_AB && da < GESPRAECH_BIS)
  .flatMap(({ sprecher, texte, ab, da }) => texte.map((schluessel, nummer) => ({
    role: sprecher === "hermes" ? "agent" : "counterparty",
    schluessel,
    ab: Math.max(da, ab[nummer]),
  })));

function einfacherText(schluessel) {
  const wert = t(schluessel);
  return typeof wert === "string" ? wert : wert.map((teil) => (typeof teil === "string" ? teil : " ")).join("");
}

function schattenAuchOhneDeklaratives(halter) {
  if (halter.shadowRoot) return halter.shadowRoot;
  const wurzel = halter.attachShadow({ mode: "open" });
  wurzel.append(halter.querySelector("template").content);
  return wurzel;
}

function fensterFuer(wurzel) {
  return {
    document: {
      readyState: "complete",
      documentElement: { lang: "" },
      querySelector: (auswahl) => wurzel.querySelector(auswahl),
      querySelectorAll: (auswahl) => wurzel.querySelectorAll(auswahl),
      createElement: (name) => document.createElement(name),
      addEventListener: () => {},
    },
    addEventListener: () => {},
    requestAnimationFrame: (rueckruf) => requestAnimationFrame(rueckruf),
    cancelAnimationFrame: (kennung) => cancelAnimationFrame(kennung),
    matchMedia: (abfrage) => matchMedia(abfrage),
  };
}

function speiseKarte(karte, phase, gesagt) {
  const anruf = { "to": NUMMER, "recipient_name": t("tag.taverne"), "objective": t("tag.auftrag") };
  if (phase === "ergebnis") {
    karte.anrufStatus({ ...anruf, "status": "completed", "duration_s": DAUER_ERGEBNIS_S });
    karte.anrufErgebnis({ ...anruf, "result_summary": t("tag.ergebnis"), "reached": "person", "next_steps": [] });
    return;
  }
  const zeilen = gesagt.map(({ role, schluessel }) => ({ role, "text": einfacherText(schluessel) }));
  const verbunden = phase === "gespraech" ? { "status": "in_progress", "duration_s": DAUER_GESPRAECH_S } : { "status": phase === "waehlt" ? "dialing" : "queued" };
  karte.anrufStatus({ ...anruf, ...verbunden, "last_transcript_lines": zeilen });
}

export function neueAnrufkarte({ "hermes-fenster": platz, anrufkarte: halter }) {
  const fenster = fensterFuer(schattenAuchOhneDeklaratives(halter));
  uebersetzungStarten(fenster);
  const karte = new Karte(fenster);
  karte.init();
  let gezeigt = "";
  let zuletzt = getLang();
  let weiter = 0;
  let scrollt = false;
  let faehrtHerein = false;
  let zuletztOffen = 0;
  let still = false;

  function haltStill() {
    still = scrollt || faehrtHerein;
    karte.haltStill(still);
    richteStrichAus();
  }

  function richteStrichAus() {
    if (!still) halter.setAttribute("data-strich", platz.dataset.stand);
  }

  function haltStillBisRuhe() {
    clearTimeout(weiter);
    scrollt = true;
    haltStill();
    weiter = setTimeout(() => {
      scrollt = false;
      haltStill();
    }, RUHE_MS);
  }

  function warteBisSieImBildIst(offen) {
    if (offen === zuletztOffen) return;
    const vorher = faehrtHerein;
    faehrtHerein = offen > zuletztOffen && offen < IM_BILD_AB;
    zuletztOffen = offen;
    if (faehrtHerein !== vorher) haltStill();
  }

  return {
    haltStillBisRuhe,
    messe() {
      halter.style.setProperty("transform", `scale(${parseFloat(getComputedStyle(platz).fontSize) / PX_JE_EINHEIT})`);
    },
    zeige(stand, offen) {
      warteBisSieImBildIst(offen);
      const sprache = getLang();
      const phase = platz.dataset.stand;
      const gesagt = phase === "gespraech" ? SAETZE.filter(({ ab }) => stand >= ab) : [];
      const neu = [sprache, phase, gesagt.length].join();
      if (neu === gezeigt) return;
      gezeigt = neu;
      if (sprache !== zuletzt) haltStillBisRuhe();
      zuletzt = sprache;
      fenster.HermesI18n.observe({ [WIDGET_LOCALE_META_KEY]: sprache, [WIDGET_LABELS_META_KEY]: BESCHRIFTUNGEN[sprache] });
      speiseKarte(karte, phase, gesagt);
      richteStrichAus();
    },
  };
}
