export function einmalSichtbar(element) {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  element.classList.add("wartet");
  const beobachter = new IntersectionObserver(
    (eintraege) => {
      if (!eintraege.some((eintrag) => eintrag.isIntersecting)) return;
      element.classList.add("da");
      beobachter.disconnect();
    },
    { threshold: Number(element.dataset.einmal) },
  );
  beobachter.observe(element);
}
