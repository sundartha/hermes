import daten from "../../../lib/startseite/fluegel.json";

const { umweg: MASS } = daten.bahn;
const NUR_SICHTBARE_IN = "[data-geschichte]";

function schriftenIn(abschnitt) {
  const pruefe = { visibilityProperty: true, opacityProperty: abschnitt.closest(NUR_SICHTBARE_IN) !== null };
  const zeilen = document.createTreeWalker(abschnitt, NodeFilter.SHOW_TEXT);
  const schriften = [];
  while (zeilen.nextNode()) {
    const { currentNode: text } = zeilen;
    if (!text.data.trim() || !text.parentElement.checkVisibility(pruefe)) continue;
    const spanne = document.createRange();
    spanne.selectNodeContents(text);
    schriften.push(...spanne.getClientRects());
  }
  return schriften;
}

const flaechenIn = (abschnitt, welche) => [...abschnitt.querySelectorAll(welche)].filter((element) => element.checkVisibility()).map((element) => element.getBoundingClientRect());

const istImBild = ({ left, right, width }) => width > 0 && right > 0 && left < document.documentElement.clientWidth;

const alsHindernis = (rest, gewicht) => (box) => ({ links: box.left, rechts: box.right, oben: box.top - rest, unten: box.bottom - rest, gewicht });

export function hindernisseIn(abschnitt, rest) {
  const schriften = [...schriftenIn(abschnitt), ...flaechenIn(abschnitt, MASS.tasten)];
  const figuren = flaechenIn(abschnitt, MASS.figuren);
  return [
    ...schriften.filter(istImBild).map(alsHindernis(rest, MASS.gewicht.schrift)),
    ...figuren.filter(istImBild).map(alsHindernis(rest, MASS.gewicht.figur)),
  ];
}
