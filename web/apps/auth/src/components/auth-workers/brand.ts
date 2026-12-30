/**
 * Branding facts for this deployment.
 *
 * `onme` is the brand, the same role Ente plays for Ente Auth. `auth` is the
 * product name. This app is an independent, self-hosted client for Ente Auth
 * data; it is not operated by Ente.
 *
 * The version string is a build placeholder kept in one place so the release
 * step can bump it without touching components.
 */
export const appBrandName = "onme";

/** Product name. Shown in titles, the install name, and the sign-in form. */
export const appProductName = "auth";

export const appVersion = "0.1.0";

/** Source repository, linked from the sign-in screen. */
export const sourceRepoURL = "https://github.com/chuyiyue/auth";

export const upstreamProductURL = "https://ente.com/auth/";
