const RUHIG = "(prefers-reduced-motion: reduce)";
const laeufe = new WeakMap();

export async function spieleAb(element) {
  if (matchMedia(RUHIG).matches) return;
  const lauf = Symbol("lauf");
  laeufe.set(element, lauf);
  element.classList.remove("da");
  element.classList.add("wartet");
  element.getBoundingClientRect();
  element.classList.add("da");
  const ablauf = element.getAnimations({ subtree: true });
  await Promise.allSettled(ablauf.map((animation) => animation.finished));
  if (laeufe.get(element) === lauf) element.classList.remove("wartet", "da");
}

export function einmalSichtbar(element) {
  if (matchMedia(RUHIG).matches) return;
  element.classList.add("wartet");
  const abbruch = new AbortController();
  let beobachter;
  let groesse;
  const starte = (eintraege) => {
    if (!eintraege.some((eintrag) => eintrag.isIntersecting)) return;
    beobachter.disconnect();
    groesse.disconnect();
    abbruch.abort();
    if (!laeufe.has(element)) spieleAb(element);
  };
  const beobachteHoechstensFensterhoch = () => {
    beobachter?.disconnect();
    const { height } = element.getBoundingClientRect();
    if (!height) return;
    const threshold = (Number(element.dataset.einmal) * Math.min(height, innerHeight)) / height;
    beobachter = new IntersectionObserver(starte, { threshold });
    beobachter.observe(element);
  };
  groesse = new ResizeObserver(beobachteHoechstensFensterhoch);
  groesse.observe(element);
  addEventListener("resize", beobachteHoechstensFensterhoch, { signal: abbruch.signal });
}
