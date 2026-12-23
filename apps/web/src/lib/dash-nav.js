export const SCROLL_OFFSET_PX = 96;
const DRIFT_PX = 2;

function sectionAtReadingLine({ starts, scrollTop, view, max }) {
  const scrolledShare = max > 0 ? Math.min(Math.max(scrollTop / max, 0), 1) : 0;
  const readingLine = scrollTop + SCROLL_OFFSET_PX + scrolledShare * (view - SCROLL_OFFSET_PX);
  return Math.max(
    starts.findLastIndex((start) => start <= readingLine),
    0,
  );
}

export function markSection({ click, ...page }) {
  if (click) {
    const distance = Math.abs(click.landing - page.scrollTop);
    const stillApproaching = distance <= click.distance + DRIFT_PX;
    if (stillApproaching) {
      return {
        active: click.index,
        click: { ...click, distance: Math.min(distance, click.distance) },
      };
    }
  }
  return { active: sectionAtReadingLine(page), click: null };
}
