import { UI_READY_EVENT, UI_READY_FLAG } from "./bruecke-host.ts";
import { Werkzeuge, type WerkzeugFenster } from "./werkzeuge.ts";
import { loescheWecker, MS_PER_SECOND, stelleWecker } from "./zeitquelle.ts";

const TOOL_SEND_FEEDBACK = "send_feedback";
const TEXT_MAX = 2000;
const ANTWORT_FRIST_S = 60;
const OFFEN = "data-feedback";
const TITEL_ID = "feedback-titel";

const OEFFNEN = "Send feedback";
const SCHLIESSEN = "Back";
const FRAGE = "What would you like to tell us?";
const DANKE = "Thank you.";
const ANGEKOMMEN = "Your feedback has reached the Hermes team.";
const GESCHEITERT = "Not sent. Please try again later, and leave out passwords and card numbers. If it still fails, refresh or reconnect Hermes in your assistant's settings.";

interface Fenster extends WerkzeugFenster {
  readonly document: Document;
  addEventListener(art: string, hoerer: (ereignis: { data?: unknown } | null) => void, optionen?: { once: boolean }): void;
  HermesI18n?: WerkzeugFenster["HermesI18n"] & { uebersetze?: (schluessel: string) => string };
}

type Beschriften = (knoten: HTMLElement, schluessel: string) => void;

function beschrifter(fenster: Fenster): Beschriften {
  return (knoten, schluessel) => {
    const ziel = knoten;
    ziel.setAttribute("data-i18n", schluessel);
    ziel.textContent = fenster.HermesI18n?.uebersetze?.(schluessel) ?? schluessel;
  };
}

function leere(knoten: HTMLElement): void {
  const ziel = knoten;
  ziel.removeAttribute("data-i18n");
  ziel.textContent = "";
}

class Blatt {
  readonly wurzel: HTMLElement;
  private readonly fenster: Fenster;
  private readonly beschrifte: Beschriften;
  private readonly werkzeuge: Werkzeuge;
  private readonly angekommen: () => void;
  private readonly titel: HTMLElement;
  private readonly text: HTMLTextAreaElement;
  private readonly antwortErlaubt: HTMLInputElement;
  private readonly senden: HTMLElement;
  private readonly fuss: HTMLElement;
  private readonly meldung: HTMLElement;
  private readonly dank: HTMLElement;
  private frist: ReturnType<typeof stelleWecker> | null = null;

  constructor(fenster: Fenster, angekommen: () => void) {
    this.fenster = fenster;
    this.angekommen = angekommen;
    this.beschrifte = beschrifter(fenster);
    this.werkzeuge = new Werkzeuge(fenster, "feedback");
    this.titel = this.neu("h2", "feedback-titel", FRAGE);
    this.titel.id = TITEL_ID;
    this.text = fenster.document.createElement("textarea");
    this.text.maxLength = TEXT_MAX;
    this.text.setAttribute("aria-labelledby", TITEL_ID);
    this.antwortErlaubt = fenster.document.createElement("input");
    this.antwortErlaubt.type = "checkbox";
    this.senden = this.neu("button", "quiet lens", "Send");
    this.senden.setAttribute("type", "button");
    this.meldung = this.neu("p", "feedback-meldung");
    this.meldung.setAttribute("role", "alert");
    this.dank = this.neu("p", "feedback-dank");
    this.dank.setAttribute("role", "status");
    const wahl = this.neu("label", "feedback-wahl");
    wahl.append(this.antwortErlaubt, this.neu("span", "", "You may answer me by email"));
    this.fuss = this.neu("div", "feedback-fuss");
    this.fuss.append(wahl, this.senden);
    const bogen = this.neu("div", "sheet feedback-bogen");
    bogen.append(this.text, this.meldung, this.fuss, this.dank);
    this.wurzel = this.neu("section", "feedback");
    this.wurzel.setAttribute("aria-labelledby", TITEL_ID);
    this.wurzel.append(this.titel, bogen);
    this.senden.addEventListener("click", () => {
      this.schicke();
    });
    fenster.addEventListener("message", (ereignis) => {
      this.werkzeuge.empfange(ereignis?.data);
    });
  }

  zeige(): void {
    this.wurzel.hidden = false;
    this.text.focus();
  }

  verberge(): void {
    this.wurzel.hidden = true;
    if (this.fuss.hidden) this.fangeNeuAn();
  }

  private neu(name: string, klasse: string, schluessel?: string): HTMLElement {
    const knoten = this.fenster.document.createElement(name);
    knoten.className = klasse;
    if (schluessel) this.beschrifte(knoten, schluessel);
    return knoten;
  }

  private fangeNeuAn(): void {
    this.fuss.hidden = false;
    this.text.readOnly = false;
    this.text.value = "";
    this.antwortErlaubt.checked = false;
    this.beschrifte(this.titel, FRAGE);
    leere(this.dank);
  }

  private schicke(): void {
    if (this.frist !== null) return;
    leere(this.meldung);
    const feedback = this.text.value.trim();
    if (!feedback) {
      this.text.focus();
      return;
    }
    const angaben = { feedback, language: this.fenster.HermesI18n?.locale ?? "en", reply_by_email: this.antwortErlaubt.checked };
    const unterwegs = this.werkzeuge.rufe(TOOL_SEND_FEEDBACK, angaben, ({ fehler }) => {
      this.gibFrei();
      if (fehler) this.beschrifte(this.meldung, GESCHEITERT);
      else this.bedanke();
    });
    if (!unterwegs) {
      this.beschrifte(this.meldung, GESCHEITERT);
      return;
    }
    this.senden.setAttribute("aria-disabled", "true");
    this.text.readOnly = true;
    this.frist = stelleWecker(() => {
      this.gibFrei();
      this.beschrifte(this.meldung, GESCHEITERT);
    }, ANTWORT_FRIST_S * MS_PER_SECOND);
  }

  private gibFrei(): void {
    if (this.frist !== null) loescheWecker(this.frist);
    this.frist = null;
    this.senden.removeAttribute("aria-disabled");
    this.text.readOnly = false;
  }

  private bedanke(): void {
    leere(this.meldung);
    this.text.readOnly = true;
    this.fuss.hidden = true;
    this.beschrifte(this.titel, DANKE);
    this.beschrifte(this.dank, ANGEKOMMEN);
    if (!this.wurzel.hidden) this.angekommen();
  }
}

function haengeTuerEin(fenster: Fenster, karte: Element, marke: Element): void {
  const beschrifte = beschrifter(fenster);
  const tuer = fenster.document.createElement("button");
  let blatt: Blatt | null = null;

  const schliesse = (): void => {
    karte.removeAttribute(OFFEN);
    tuer.setAttribute("aria-expanded", "false");
    beschrifte(tuer, OEFFNEN);
    blatt?.verberge();
    tuer.focus();
  };

  const baueBlatt = (): Blatt => {
    const neues = new Blatt(fenster, () => {
      tuer.focus();
    });
    neues.wurzel.addEventListener("keydown", ({ key }) => {
      if (key === "Escape") schliesse();
    });
    karte.append(neues.wurzel);
    return neues;
  };

  tuer.className = "feedback-tuer";
  tuer.setAttribute("type", "button");
  tuer.setAttribute("aria-expanded", "false");
  beschrifte(tuer, OEFFNEN);
  tuer.addEventListener("click", () => {
    if (karte.getAttribute(OFFEN) !== null) {
      schliesse();
      return;
    }
    karte.setAttribute(OFFEN, "");
    tuer.setAttribute("aria-expanded", "true");
    beschrifte(tuer, SCHLIESSEN);
    blatt ??= baueBlatt();
    blatt.zeige();
  });
  marke.appendChild(tuer);
}

export function feedbackAnbieten(fenster: Fenster): void {
  const zeige = (): void => {
    const karte = fenster.document.querySelector(".w");
    const marke = fenster.document.querySelector(".marke");
    if (karte && marke) haengeTuerEin(fenster, karte, marke);
  };
  if (fenster[UI_READY_FLAG]) zeige();
  else fenster.addEventListener(UI_READY_EVENT, zeige, { once: true });
}
