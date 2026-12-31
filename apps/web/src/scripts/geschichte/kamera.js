import { spur } from "./rechnen.js";

const ORT_HOEHE = 100;
const QUER = 1;
const ZOOM = 2;
const TIEF = 3;
const HALB = 2;

const schriftgroesse = (element) => parseFloat(getComputedStyle(element).fontSize);

export const hebung = (platzDerTasten, tischHoehe) => Math.max(0, platzDerTasten - tischHoehe);

export function neueKamera(rahmen, welt, fahrt) {
  let weg = [];
  const mass = { "em": 1, "breite": ORT_HOEHE, "hoehe": ORT_HOEHE };
  let zeichnung = 1;
  const wertBei = (stand, spalte) => fahrt.direkt(stand, (halt) => spur(weg, halt, spalte));
  const zoomBei = (stand) => wertBei(stand, ZOOM);
  const querBei = (stand) => wertBei(stand, QUER);
  const tiefBei = (stand) => spur(weg, stand, TIEF);
  return {
    zoomBei,
    querBei,
    tiefBei,
    mass,
    messe({ halte }, ankerBei, platzDerTasten) {
      const em = schriftgroesse(rahmen);
      const box = rahmen.getBoundingClientRect();
      const breite = box.width / em;
      Object.assign(mass, { em, breite, "hoehe": box.height / em });
      zeichnung = schriftgroesse(welt) / em;
      weg = halte.map(([stand, ort, anker, naehe, tisch]) => {
        const tasten = platzDerTasten(stand) / em;
        const hier = { ...mass, tasten };
        const wert = (angabe, name) => (typeof angabe === "string" ? ankerBei[angabe](hier)[name] : angabe);
        const ortX = wert(ort, "mitte");
        const zoom = wert(naehe, "zoom");
        const anteil = typeof anker === "string" ? ankerBei[anker](hier, ortX) : anker;
        return [stand, anteil * breite - ortX * zoom, zoom, -hebung(tasten, (ORT_HOEHE - tisch) * zoom)];
      });
    },
    ausschnitte(fensterBreite) {
      const ueberDenRahmen = (fensterBreite / mass.em - mass.breite) / HALB;
      return weg.map(([, quer, zoom]) => [-ueberDenRahmen - quer, mass.breite + ueberDenRahmen - quer].map((rand) => rand / zoom));
    },
    linksBei: (stand) => -querBei(stand) / zoomBei(stand),
    imBild: (stand, ortX, ortY) => [querBei(stand) + ortX * zoomBei(stand), mass.hoehe + tiefBei(stand) - (ORT_HOEHE - ortY) * zoomBei(stand)],
    weltBei: (stand) => ({ "quer": querBei(stand) / zeichnung, "tief": tiefBei(stand) / zeichnung, "zoom": zoomBei(stand) / zeichnung }),
  };
}
