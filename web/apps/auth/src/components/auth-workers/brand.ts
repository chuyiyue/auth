/**
 * Branding facts for this deployment.
 *
 * `onme` is the brand, the same role Ente plays for Ente Auth. `auth` is the
 * product name. This app is an independent, self-hosted client for Ente Auth
 * data; it is not operated by Ente.
 *
 * The version is the date-based release identity (YY.MM.DD.x, Singapore
 * date) injected by the deploy workflow as NEXT_PUBLIC_APP_VERSION;
 * local/dev builds show "dev".
 */
export const appBrandName = "onme";

/** Product name. Shown in titles, the install name, and the sign-in form. */
export const appProductName = "auth";

export const appVersion = process.env.NEXT_PUBLIC_APP_VERSION || "dev";

/** Source repository, linked from the sign-in screen. */
export const sourceRepoURL = "https://github.com/chuyiyue/auth";

export const upstreamProductURL = "https://ente.com/auth/";
