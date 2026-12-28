import { ansichtFuer, RING_PRESET_DEFAULT, STATUS_VIEW, ueberschrift, WING_STATUS_IDLE, type Ansicht, type Lage } from "./ansichten.ts";
import type { Anzeige } from "./anzeige.ts";
import type { KartenFenster } from "./fenster.ts";

const RING_FADE_MS = 500;
const RING_FADE_EASE = "cubic-bezier(0.22,1,0.36,1)";
const RING_FADE_START = 0.25;
const WING_KLASSE = "wing--";

export function wingStatusFor(status: string): string {
  return ansichtFuer(status)?.wingStatus ?? WING_STATUS_IDLE;
}

function updateWing(anzeige: Anzeige, status: string): void {
  const wing = anzeige.element("[data-wing]");
  if (!wing) return;
  const alle = [WING_STATUS_IDLE, ...Object.values(STATUS_VIEW).map((ansicht) => ansicht.wingStatus)];
  const modifikatoren = new Set(alle.map((wert) => WING_KLASSE + wert));
  const bleiben = (wing.className || "").split(/\s+/).filter((klasse) => klasse && !modifikatoren.has(klasse));
  wing.className = [...bleiben, WING_KLASSE + wingStatusFor(status)].join(" ");
}

function updateCardPhase(anzeige: Anzeige, ansicht: Ansicht | undefined): void {
  const karte = anzeige.element(".w");
  if (karte && ansicht) karte.className = "w ph-" + ansicht.phase;
}

function updateStatusPill(anzeige: Anzeige, ansicht: Ansicht | undefined): void {
  const pille = anzeige.element("[data-status-pill]");
  const punkt = anzeige.element("[data-status-dot]");
  if (pille) pille.className = ansicht ? ansicht.pillClass : "pill pill--muted";
  if (punkt?.style) punkt.style.display = ansicht?.dot ? "" : "none";
  anzeige.feldVon(anzeige.element("[data-status-label]")).schreibe(ansicht?.pillLabel);
}

export function zeigeUeberschrift(anzeige: Anzeige, lage: Lage): void {
  const { satz, mitName, betont } = ueberschrift(lage);
  const phase = anzeige.element("[data-hud-phase]");
  if (satz && mitName) anzeige.feldVon(phase).schreibe(null, anzeige.uebersetze(satz).split("{name}").join(lage.name));
  else anzeige.feldVon(phase).schreibe(satz);
  const hervorgehoben = anzeige.element("[data-hud-em]");
  if (betont) anzeige.feldVon(hervorgehoben).schreibe(betont);
  else anzeige.feldVon(hervorgehoben).schreibe(null, "");
}

function ringFadeAllowed(fenster: KartenFenster): boolean {
  return !fenster.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
}

function updateRing(anzeige: Anzeige, fenster: KartenFenster, ansicht: Ansicht | undefined): void {
  const ring = ansicht ? ansicht.ringPreset : RING_PRESET_DEFAULT;
  const svg = anzeige.element("[data-ring]");
  const bogen = anzeige.element("[data-ring-arc]");
  if (typeof svg?.setAttribute === "function") svg.setAttribute("class", ring.cls);
  if (typeof bogen?.setAttribute === "function") bogen.setAttribute("stroke-dasharray", ring.dash);
  if (svg && typeof svg.animate === "function" && ringFadeAllowed(fenster)) {
    svg.animate([{ opacity: RING_FADE_START }, { opacity: 1 }], { duration: RING_FADE_MS, easing: RING_FADE_EASE });
  }
}

export function zeigeKopf(anzeige: Anzeige, fenster: KartenFenster, lage: Lage): void {
  const { status } = lage;
  const ansicht = ansichtFuer(status);
  updateWing(anzeige, status);
  updateCardPhase(anzeige, ansicht);
  updateStatusPill(anzeige, ansicht);
  zeigeUeberschrift(anzeige, lage);
  updateRing(anzeige, fenster, ansicht);
}
