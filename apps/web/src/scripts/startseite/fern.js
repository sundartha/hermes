export function lassFernesRuhen(abschnitte) {
  const beobachter = new IntersectionObserver((eintraege) => {
    for (const { target, isIntersecting } of eintraege) target.toggleAttribute("data-fern", !isIntersecting);
  });
  abschnitte.forEach((abschnitt) => beobachter.observe(abschnitt));
}
