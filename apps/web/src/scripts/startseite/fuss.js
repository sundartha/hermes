export function faerbeUnterDemFuss(fuss) {
  new IntersectionObserver((eintraege) => {
    document.body.toggleAttribute("data-am-fuss", eintraege.at(-1).isIntersecting);
  }).observe(fuss);
}
