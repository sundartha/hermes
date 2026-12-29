let haelt = false;
let runde = 0;

export function vergissMasse() {
  runde += 1;
}

export function halteMasse(an) {
  if (haelt !== an) vergissMasse();
  haelt = an;
}

export function merkbar(miss) {
  let bekannt = [];
  let gemerktIn = -1;
  return (...wofuer) => {
    if (!haelt) return miss(...wofuer);
    if (gemerktIn !== runde) bekannt = [];
    gemerktIn = runde;
    const eintrag = bekannt.find((alter) => alter.wofuer.every((teil, nummer) => teil === wofuer[nummer]));
    if (eintrag) return eintrag.mass;
    const mass = miss(...wofuer);
    bekannt.push({ wofuer, mass });
    return mass;
  };
}

export function lageImDokument(element) {
  const { top, bottom } = element.getBoundingClientRect();
  const { top: anfang } = document.documentElement.getBoundingClientRect();
  return { "oben": top - anfang, "unten": bottom - anfang };
}

addEventListener("scroll", vergissMasse, { capture: true, passive: true });
addEventListener("resize", vergissMasse, { capture: true });
