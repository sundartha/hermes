export function einmalSichtbar(element) {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  element.classList.add("wartet");
  const abbruch = new AbortController();
  let beobachter;
  let groesse;
  const starte = async (eintraege) => {
    if (!eintraege.some((eintrag) => eintrag.isIntersecting)) return;
    element.classList.add("da");
    beobachter.disconnect();
    groesse.disconnect();
    abbruch.abort();
    const ablauf = element.getAnimations({ subtree: true });
    await Promise.allSettled(ablauf.map((animation) => animation.finished));
    element.classList.remove("wartet", "da");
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
