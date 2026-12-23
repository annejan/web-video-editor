/** Filled in by the build: see build/release-info.ts. */
declare const __RELEASE__: { version: string; commit: string; date: string };

export const RELEASE = __RELEASE__;

/** For people, e.g. in a bug report: "0.2.0 (d9c9c9d, 2026-12-24)". */
export const versionText = `${RELEASE.version}${RELEASE.commit ? ` (${RELEASE.commit}, ${RELEASE.date})` : ''}`;
