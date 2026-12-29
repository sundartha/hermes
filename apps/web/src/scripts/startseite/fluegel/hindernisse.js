import daten from "../../../lib/startseite/fluegel.json";

const { umweg: MASS } = daten.bahn;
const NUR_SICHTBARE_IN = "[data-geschichte]";

const sichtbarIn = (abschnitt) => {
  const pruefe = { visibilityProperty: true, opacityProperty: abschnitt.closest(NUR_SICHTBARE_IN) !== null };
  return (element) => element.checkVisibility?.(pruefe) ?? element.getClientRects().length > 0;
};

function schriftenIn(abschnitt) {
  const istSichtbar = sichtbarIn(abschnitt);
  const zeilen = document.createTreeWalker(abschnitt, NodeFilter.SHOW_TEXT);
  const schriften = [];
  while (zeilen.nextNode()) {
    const { currentNode: text } = zeilen;
    if (!text.data.trim() || !istSichtbar(text.parentElement)) continue;
    const spanne = document.createRange();
    spanne.selectNodeContents(text);
    schriften.push(...spanne.getClientRects());
  }
  return schriften;
}

const flaechenIn = (abschnitt, welche) => [...abschnitt.querySelectorAll(welche)].filter(sichtbarIn(abschnitt)).map((element) => element.getBoundingClientRect());

const istImBild = ({ left, right, width }) => width > 0 && right > 0 && left < document.documentElement.clientWidth;

const nurDieFigur = ({ left, right, top, bottom, width, height }) => ({
  left: left + MASS.luftUmFigur.quer * width,
  right: right - MASS.luftUmFigur.quer * width,
  top: top + MASS.luftUmFigur.tief * height,
  bottom,
  width,
});

const alsHindernis = (rest, art) => (box) => ({ links: box.left, rechts: box.right, oben: box.top - rest, unten: box.bottom - rest, art });

export function hindernisseIn(abschnitt, rest) {
  const schriften = [...schriftenIn(abschnitt), ...flaechenIn(abschnitt, MASS.tasten)];
  const figuren = flaechenIn(abschnitt, MASS.figuren);
  return [
    ...schriften.filter(istImBild).map(alsHindernis(rest, "schrift")),
    ...figuren.map(nurDieFigur).filter(istImBild).map(alsHindernis(rest, "figur")),
  ];
}
