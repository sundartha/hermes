const NEBEN_DEM_TEXT = "screen and (min-width: 1000px) and (min-height: 720px), screen and (min-width: 1250px) and (min-height: 640px)";
const LESEZEILE = 0.25;
const RESTPIXEL = 4;
const BLAETTERN = 0.8;
const WEICHE_TRENNSTELLE = "\u00AD";

const inhalt = document.querySelector(".rt-inhalt");
const blatt = document.querySelector(".rt-blatt");
const text = blatt.querySelector(".rt-text");
const weiter = blatt.querySelector(".rt-weiter");
const nebenDemText = matchMedia(NEBEN_DEM_TEXT);
const imFenster = matchMedia(`screen and (min-width: 560px) and (min-height: 760px), ${NEBEN_DEM_TEXT}`);

const abstandOben = (abschnitt) => abschnitt.getBoundingClientRect().top - text.getBoundingClientRect().top;

function gelesenerAbschnitt(amEnde) {
  const abschnitte = [...text.querySelectorAll("section")].filter((abschnitt) => abschnitt.checkVisibility());
  if (!amEnde) return abschnitte.findLast((abschnitt) => abstandOben(abschnitt) <= LESEZEILE * text.clientHeight) ?? abschnitte[0];
  const gewaehlt = abschnitte.find(({ id }) => `#${id}` === location.hash);
  return gewaehlt && abstandOben(gewaehlt) >= 0 ? gewaehlt : abschnitte.at(-1);
}

function messe() {
  blatt.removeAttribute("data-mehr");
  const mehr = imFenster.matches && text.scrollHeight - text.clientHeight - text.scrollTop > RESTPIXEL;
  blatt.toggleAttribute("data-mehr", mehr);
  blatt.toggleAttribute("data-davor", imFenster.matches && text.scrollTop > RESTPIXEL);
  text.tabIndex = imFenster.matches && text.scrollHeight > text.clientHeight ? 0 : -1;
  if (!inhalt) return;
  const hier = imFenster.matches ? `#${gelesenerAbschnitt(!mehr).id}` : null;
  inhalt.querySelectorAll("a").forEach((eintrag) => eintrag.toggleAttribute("data-hier", eintrag.hash === hier));
}

function zeigeInhalt() {
  inhalt.open = nebenDemText.matches;
}

function geheZu(anker) {
  const abschnitt = anker && document.getElementById(anker.slice(1));
  if (!abschnitt || !imFenster.matches) return;
  scrollTo({ top: 0 });
  text.scrollBy({ top: abstandOben(abschnitt) - parseFloat(getComputedStyle(abschnitt).scrollMarginTop) });
}

function waehle(event) {
  const eintrag = event.target.closest(".rt-inhalt a");
  if (!nebenDemText.matches && (eintrag || !inhalt.contains(event.target))) inhalt.open = false;
  if (!eintrag || !imFenster.matches) return;
  event.preventDefault();
  history.replaceState(null, "", eintrag.hash);
  geheZu(eintrag.hash);
  text.focus({ preventScroll: true });
}

function kopiereWortlaut(event) {
  const auswahl = String(getSelection());
  if (!auswahl.includes(WEICHE_TRENNSTELLE)) return;
  event.clipboardData.setData("text/plain", auswahl.replaceAll(WEICHE_TRENNSTELLE, ""));
  event.preventDefault();
}

document.addEventListener("copy", kopiereWortlaut);

if (inhalt) {
  zeigeInhalt();
  nebenDemText.addEventListener("change", zeigeInhalt);
  document.addEventListener("click", waehle);
  for (const anlass of ["load", "hashchange"]) addEventListener(anlass, () => geheZu(location.hash));
}

weiter.hidden = false;
weiter.addEventListener("click", () => text.scrollBy({ top: BLAETTERN * text.clientHeight }));
text.addEventListener("scroll", messe, { passive: true });
const groessen = new ResizeObserver(messe);
[document.body, text, ...text.children].forEach((teil) => groessen.observe(teil));
