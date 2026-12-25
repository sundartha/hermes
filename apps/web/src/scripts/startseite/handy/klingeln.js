import { ASSISTENT_EVENT, lassAnrufen } from "../assistenten.js";

const fassung = document.querySelector('[data-fassung="handy"]');
const handy = fassung.querySelector(".hy");
let imBild = false;

function summeErneut() {
  handy.classList.add("wieder");
  handy.classList.remove("summt");
  handy.getBoundingClientRect();
  handy.classList.add("summt");
}

new IntersectionObserver((eintraege) => {
  imBild = eintraege.at(-1).isIntersecting;
}).observe(fassung.querySelector(".hs-sicht"));

fassung.addEventListener(ASSISTENT_EVENT, summeErneut);
lassAnrufen(fassung, { pausiert: () => !imBild });
