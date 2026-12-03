// Round 10 (O5): Vercel Web Analytics (src/lib/web-analytics.ts): the inline queue with beforeSend (no query, no hash)
// runs first, then Vercel's same-origin script. Rendered by the root layout only when NEXT_PUBLIC_WEB_ANALYTICS is "1"
// in a production build.
import Script from "next/script";
import { WEB_ANALYTICS_INIT, WEB_ANALYTICS_SCRIPT } from "@/lib/web-analytics";

export function WebAnalytics() {
  return (
    <>
      <Script id="web-analytics-init" strategy="afterInteractive">
        {WEB_ANALYTICS_INIT}
      </Script>
      <Script src={WEB_ANALYTICS_SCRIPT} strategy="afterInteractive" />
    </>
  );
}
