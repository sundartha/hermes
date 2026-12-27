import { eintrag } from "../gemeinsam/ist-objekt.ts";
import { RING_PRESET_DEFAULT, STATUS_VIEW, WING_STATUS_IDLE, type Ansicht } from "./ansichten.ts";
import type { Anzeige } from "./anzeige.ts";
import type { KartenFenster } from "./fenster.ts";
import { I18N_ATTR } from "./konstanten.ts";

const RING_FADE_MS = 500;
const RING_FADE_EASE = "cubic-bezier(0.22,1,0.36,1)";
const RING_FADE_START = 0.25;
const WING_KLASSE = "wing--";

export function ansichtFuer(status: string): Ansicht | undefined {
  return eintrag(STATUS_VIEW, status);
}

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

export function updateHudPhase(anzeige: Anzeige, status: string, name: string): void {
  const ansicht = ansichtFuer(status);
  const phase = anzeige.element("[data-hud-phase]");
  if (phase && ansicht?.hudNamed && name) {
    if (typeof phase.removeAttribute === "function") phase.removeAttribute(I18N_ATTR);
    phase.textContent = anzeige.uebersetze(ansicht.hudNamed).split("{name}").join(name);
  } else anzeige.feldVon(phase).schreibe(ansicht?.hudPhase);
  updateHudBetonung(anzeige, ansicht);
}

function updateHudBetonung(anzeige: Anzeige, ansicht: Ansicht | undefined): void {
  const betont = anzeige.element("[data-hud-em]");
  anzeige.feldVon(betont).schreibe(ansicht?.hudEm);
  if (betont && !ansicht?.hudEm) betont.textContent = "";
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

export function zeigeKopf(anzeige: Anzeige, fenster: KartenFenster, { status, name }: { status: string; name: string }): void {
  const ansicht = ansichtFuer(status);
  updateWing(anzeige, status);
  updateCardPhase(anzeige, ansicht);
  updateStatusPill(anzeige, ansicht);
  updateHudPhase(anzeige, status, name);
  updateRing(anzeige, fenster, ansicht);
}
