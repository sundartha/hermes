const FIRST_DAY = 1;
const DAY_BEFORE_FIRST = 0;
const ONE_MONTH = 1;
const MONTH_KEY_DIGITS = 2;

export function yearMonthKey(at: Date): string {
  const month = String(at.getUTCMonth() + ONE_MONTH).padStart(MONTH_KEY_DIGITS, "0");
  return `${String(at.getUTCFullYear())}-${month}`;
}

export function monthStart(at: Date): Date {
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), FIRST_DAY));
}

export function previousMonthStart(at: Date): Date {
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() - ONE_MONTH, FIRST_DAY));
}

export function lastDayOfMonth(at: Date): Date {
  return new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + ONE_MONTH, DAY_BEFORE_FIRST));
}

export function oneMonthBack(at: Date): Date {
  const previous = previousMonthStart(at);
  const day = Math.min(at.getUTCDate(), lastDayOfMonth(previous).getUTCDate());
  const back = new Date(at.getTime());
  back.setUTCFullYear(previous.getUTCFullYear(), previous.getUTCMonth(), day);
  return back;
}

export function monthsForward(at: Date, months: number): Date {
  const target = new Date(Date.UTC(at.getUTCFullYear(), at.getUTCMonth() + months, FIRST_DAY));
  const day = Math.min(at.getUTCDate(), lastDayOfMonth(target).getUTCDate());
  const forward = new Date(at.getTime());
  forward.setUTCFullYear(target.getUTCFullYear(), target.getUTCMonth(), day);
  return forward;
}
