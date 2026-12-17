export const NUMBER_STATUS = Object.freeze({
  PROVISIONING: "provisioning",
  ACTIVE: "active",
  FAILED: "failed",
  RELEASED: "released",
});

export const NUMBER_TRANSITIONS = Object.freeze({
  [NUMBER_STATUS.PROVISIONING]: [NUMBER_STATUS.ACTIVE, NUMBER_STATUS.FAILED],
  [NUMBER_STATUS.ACTIVE]: [NUMBER_STATUS.RELEASED],
  [NUMBER_STATUS.FAILED]: [NUMBER_STATUS.RELEASED],
  [NUMBER_STATUS.RELEASED]: [],
});

export const NUMBER_DISPLAY_STATUS = Object.freeze({
  ACTIVE: "active",
  PROVISIONING: "provisioning",
  FAILED: "failed",
  BLOCKED: "blocked",
  NONE: "none",
});

export const PROVISIONING_JOB_STATUS = Object.freeze({
  QUEUED: "queued",
  DONE: "done",
  FAILED: "failed",
});
