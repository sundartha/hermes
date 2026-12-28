import { WING_PNG } from "./wing-image-data.ts";

const WING_BASE_CSS = `.wing{display:inline-flex;align-items:center;justify-content:center;
        width:var(--wing-size);height:var(--wing-size);border-radius:50%;
        background:radial-gradient(120% 120% at 30% 0%,var(--color-card-2) 0%,var(--color-card) 72%);
        transform-origin:26% 86%;flex-shrink:0}
  .wing-inner{display:block;width:62%;height:62%;transform-origin:26% 86%}
  .wing-inner img{display:block;width:100%;height:100%;object-fit:contain;user-select:none}
  .wing--idle{animation:hermesWingDrift 6.8s ease-in-out infinite}
  .wing--idle .wing-inner{animation:hermesWingBob 3.9s ease-in-out infinite}`;

const WING_IDLE_KEYFRAMES = `
  @keyframes hermesWingDrift {
    0%   { transform: translate(0%, 0%) rotate(0deg); }
    22%  { transform: translate(-0.7%, -1.1%) rotate(-1deg); }
    48%  { transform: translate(0.5%, 0.5%) rotate(0.6deg); }
    74%  { transform: translate(0.8%, -0.7%) rotate(1.3deg); }
    100% { transform: translate(0%, 0%) rotate(0deg); }
  }
  @keyframes hermesWingBob {
    0%   { transform: translateY(0%); }
    50%  { transform: translateY(-5%); }
    100% { transform: translateY(0%); }
  }`;

const WING_REDUCED_MOTION_CSS = `
  @media (prefers-reduced-motion: reduce) {
    .wing, .wing * { animation: none !important; }
  }`;

const WING_DARK_OVERRIDE_CSS = `
  .wing--dark{background:none}`;

export const WING_CSS_DARK =
  WING_BASE_CSS + WING_DARK_OVERRIDE_CSS + WING_IDLE_KEYFRAMES + WING_REDUCED_MOTION_CSS;

function wingSpan(attr: string): string {
  return (
    `<span class="wing wing--dark wing--idle"${attr} aria-hidden="true">` +
    `<span class="wing-inner"><img src="${WING_PNG}" alt="" /></span></span>`
  );
}
export const WING_MARKUP_DARK_STATIC = wingSpan("");
export const WING_MARKUP_DARK_LIVE = wingSpan(" data-wing");
