import type { Metadata } from "next";
import "./globals.css";
import "@/components/components.css";
import { WebAnalytics } from "@/components/WebAnalytics";
import { webAnalyticsOn } from "@/lib/web-analytics";

export const metadata: Metadata = {
  title: "Heinz Program Scheduler",
  description: "Conflict-free, balanced first-semester schedules for Heinz College programs.",
  robots: { index: false, follow: false },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>
        {children}
        {/* round 10 (O5): cookieless page views, only with NEXT_PUBLIC_WEB_ANALYTICS=1 in a production build */}
        {webAnalyticsOn(process.env) && <WebAnalytics />}
      </body>
    </html>
  );
}
