const schneidetAn = ({ von, bis }) => ([links, rechts]) => (von < links && bis > links) || (von < rechts && bis > rechts);

export const istNieAngeschnitten = (umriss, ausschnitte) => !ausschnitte.some(schneidetAn(umriss));

export function zeigeNurGanze(orte, ausschnitte, bettRueckt) {
  orte.forEach((ort) => ort.querySelectorAll("[data-von]").forEach((element) => {
    const verschoben = element.closest(".f-mit-bett") ? bettRueckt : 0;
    const [von, bis] = [element.dataset.von, element.dataset.bis].map((wert) => Number(ort.dataset.x) + Number(wert) + verschoben);
    element.style.setProperty("visibility", istNieAngeschnitten({ von, bis }, ausschnitte) ? "" : "hidden");
  }));
}
