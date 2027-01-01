const AUCH_HOEHER_ALS_DAS_FENSTER = "1000%";
const BRUCHTEILE_EINES_PIXELS = "1px";
const SEITENENDE_IM_BILD = { rootMargin: `${AUCH_HOEHER_ALS_DAS_FENSTER} ${BRUCHTEILE_EINES_PIXELS} ${BRUCHTEILE_EINES_PIXELS}`, threshold: 1 };

export function faerbeUnterDemFuss(fuss) {
  new IntersectionObserver((eintraege) => {
    document.body.toggleAttribute("data-am-fuss", eintraege.at(-1).isIntersecting);
  }, SEITENENDE_IM_BILD).observe(fuss);
}
