const fuss = document.querySelector("footer");
const fassung = document.querySelector('[data-fassung="handy"]');

new ResizeObserver(() => fassung.style.setProperty("--fuss", `${fuss.offsetHeight}px`)).observe(fuss, {
  box: "border-box",
});

new IntersectionObserver((eintraege) =>
  document.body.toggleAttribute("data-seitenende", eintraege.at(-1).isIntersecting),
).observe(fuss);
