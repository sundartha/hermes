export const MINUTENPAKETE = Object.freeze([
  Object.freeze({ slug: "small", minutes: 10, amountCents: 599, currency: "eur", featured: false }),
  Object.freeze({ slug: "medium", minutes: 30, amountCents: 1299, currency: "eur", featured: true }),
  Object.freeze({ slug: "large", minutes: 60, amountCents: 2299, currency: "eur", featured: false }),
] as const);

export const MINUTENPAKET_SLUGS = ["small", "medium", "large"] as const;

export type Minutenpaket = (typeof MINUTENPAKETE)[number];
