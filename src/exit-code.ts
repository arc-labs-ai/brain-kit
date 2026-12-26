export const EXIT_CODE = {
  SUCCESS: 0,
  FAILURE: 1,
  OWNERSHIP_BUSY: 3,
} as const;

export type ExitCode = (typeof EXIT_CODE)[keyof typeof EXIT_CODE];
