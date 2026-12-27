import { spur } from "./rechnen.js";

const ORT_HOEHE = 100;
const QUER = 1;
const ZOOM = 2;
const TIEF = 3;

const schriftgroesse = (element) => parseFloat(getComputedStyle(element).fontSize);

export function neueKamera(rahmen, welt) {
  let weg = [];
  const mass = { "em": 1, "breite": ORT_HOEHE, "hoehe": ORT_HOEHE };
  let zeichnung = 1;
  const zoomBei = (stand) => spur(weg, stand, ZOOM);
  const querBei = (stand) => spur(weg, stand, QUER);
  const tiefBei = (stand) => spur(weg, stand, TIEF);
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
      weg = halte.map(([stand, ortX, anker, zoom, senkung]) => [stand, anteil(anker, ortX) * breite - ortX * zoom, zoom, senkung * zoom]);
    },
    linksBei: (stand) => -querBei(stand) / zoomBei(stand),
    imBild: (stand, ortX, ortY) => [querBei(stand) + ortX * zoomBei(stand), mass.hoehe + tiefBei(stand) - (ORT_HOEHE - ortY) * zoomBei(stand)],
    weltBei: (stand) => ({ "quer": querBei(stand) / zeichnung, "tief": tiefBei(stand) / zeichnung, "zoom": zoomBei(stand) / zeichnung }),
  };
}
