import type { ScrapeJobConfig } from "./types";

export const DEFAULT_TCDB_FAMILY_HARD_PAGE_LIMIT = 500;
export const MAX_TCDB_FAMILY_HARD_PAGE_LIMIT = 10_000;

export interface TcdbFamilyExpansion {
  enabled: boolean;
  normalPageLimit: number;
  hardPageLimit: number;
  effectivePageLimit: number;
}

/** Resolves the displayed and enforced TCDB page target without silent expansion. */
export function resolveTcdbFamilyExpansion(
  config: Pick<ScrapeJobConfig, "maxPages" | "finishTcdbFamily" | "tcdbFamilyHardPageLimit">,
  isEligible: boolean
): TcdbFamilyExpansion {
  const normalPageLimit = Math.min(Math.max(1, Math.floor(config.maxPages)), MAX_TCDB_FAMILY_HARD_PAGE_LIMIT);
  const configuredHardLimit = Math.min(
    MAX_TCDB_FAMILY_HARD_PAGE_LIMIT,
    Math.max(1, Math.floor(config.tcdbFamilyHardPageLimit))
  );
  const hardPageLimit = Math.max(normalPageLimit, configuredHardLimit);
  const enabled = isEligible && config.finishTcdbFamily;
  return {
    enabled,
    normalPageLimit,
    hardPageLimit,
    effectivePageLimit: enabled ? hardPageLimit : normalPageLimit
  };
}
