// Round 10 (O5): Vercel Web Analytics, cookieless page views, only while NEXT_PUBLIC_WEB_ANALYTICS is "1" (a build-time
// setting) in a production build, and only once Web Analytics is turned on for the project in Vercel. No package: the
// documented plain-script set-up (the window.va queue, then Vercel's own script), so nothing new is installed.
//   - Same origin: the script is /_vercel/insights/script.js and its beacon goes to /_vercel/insights/*, both the app's
//     own origin, so the Content-Security-Policy's 'self' already covers them (csp.ts; a test pins it).
//   - beforeSend strips the query and the hash from every page view, so nothing after "?" or "#" ever leaves the
//     browser (the app's paths carry no ids; a query could).
// Pure (no browser globals at import), shared by the component and a node test: WEB_ANALYTICS_INIT is the same
// beforeSend as below, as the inline script the page runs (a test runs both and compares them).

export const WEB_ANALYTICS_SCRIPT = "/_vercel/insights/script.js";

/** On only with NEXT_PUBLIC_WEB_ANALYTICS=1 in a production build (next dev has no /_vercel routes). */
export const webAnalyticsOn = (env: Record<string, string | undefined>): boolean => env.NEXT_PUBLIC_WEB_ANALYTICS === "1" && env.NODE_ENV === "production";

/** A page view's address without its query and hash (a relative or odd value is dropped: null sends nothing). */
export function strippedUrl(url: unknown): string | null {
  if (typeof url !== "string") return null;
  try {
    const u = new URL(url);
    u.search = "";
    u.hash = "";
    return u.toString();
  } catch {
    return null;
  }
}

export interface AnalyticsEvent {
  type?: string;
  url: string;
  [key: string]: unknown;
}
/** The beforeSend hook: the event with its address stripped, or null (dropped) when the address can't be read. */
export function beforeSend(event: AnalyticsEvent): AnalyticsEvent | null {
  const url = strippedUrl(event?.url);
  return url ? { ...event, url } : null;
}

/** The inline script that runs before Vercel's: the window.va queue and the beforeSend above, in plain JavaScript. */
export const WEB_ANALYTICS_INIT =
  'window.va=window.va||function(){(window.vaq=window.vaq||[]).push(arguments)};' +
  'window.va("beforeSend",function(e){try{var u=new URL(e.url);u.search="";u.hash="";return Object.assign({},e,{url:u.toString()})}catch(x){return null}});';
