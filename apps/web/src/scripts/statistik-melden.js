export const COUNT_EVENT = "hermes:statistik";

export const reportEvent = (name, details = {}) => document.dispatchEvent(new CustomEvent(COUNT_EVENT, { detail: { name, details } }));
