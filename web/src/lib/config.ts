const raw = process.env.TWIGGY_API_URL ?? "http://localhost:3000";
/** Render's private network gives "host:port" with no scheme, so add one when it is missing. */
export const TWIGGY_API_URL = (/^https?:\/\//.test(raw) ? raw : `http://${raw}`).replace(/\/+$/, "");
