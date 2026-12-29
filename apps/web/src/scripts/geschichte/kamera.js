import { spur } from "./rechnen.js";

const ORT_HOEHE = 100;
const QUER = 1;
const ZOOM = 2;
const TIEF = 3;
const HALB = 2;

const schriftgroesse = (element) => parseFloat(getComputedStyle(element).fontSize);

export function neueKamera(rahmen, welt, fahrt) {
  let weg = [];
  const mass = { "em": 1, "breite": ORT_HOEHE, "hoehe": ORT_HOEHE };
  let zeichnung = 1;
  const wertBei = (stand, spalte) => fahrt.direkt(stand, (halt) => spur(weg, halt, spalte));
  const zoomBei = (stand) => wertBei(stand, ZOOM);
  const querBei = (stand) => wertBei(stand, QUER);
  const tiefBei = (stand) => wertBei(stand, TIEF);
  return {
    zoomBei,
    querBei,
    mass,
    messe({ halte }, ankerBei) {
      const em = schriftgroesse(rahmen);
      const box = rahmen.getBoundingClientRect();
      const breite = box.width / em;
      Object.assign(mass, { em, breite, "hoehe": box.height / em });
      zeichnung = schriftgroesse(welt) / em;
      const anteil = (anker, ortX) => (typeof anker === "string" ? ankerBei[anker](mass, ortX) : anker);
      const wert = (angabe, name) => (typeof angabe === "string" ? ankerBei[angabe](mass)[name] : angabe);
      weg = halte.map(([stand, ort, anker, naehe, senkung]) => {
        const ortX = wert(ort, "mitte");
        const zoom = wert(naehe, "zoom");
        return [stand, anteil(anker, ortX) * breite - ortX * zoom, zoom, senkung * zoom];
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
