const AUCH_HOEHER_ALS_DAS_FENSTER = "1000%";
const KURZ_VOR_DEM_ANSCHLAG = "40px";
const SEITENENDE_IM_BILD = { rootMargin: `${AUCH_HOEHER_ALS_DAS_FENSTER} ${KURZ_VOR_DEM_ANSCHLAG} ${KURZ_VOR_DEM_ANSCHLAG}`, threshold: 1 };

export function faerbeUnterDemFuss(fuss) {
  new IntersectionObserver((eintraege) => {
    document.body.toggleAttribute("data-am-fuss", eintraege.at(-1).isIntersecting);
  }, SEITENENDE_IM_BILD).observe(fuss);
}
