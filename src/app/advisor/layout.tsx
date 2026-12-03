import type { Metadata } from "next";
import { AdvisorProvider } from "./AdvisorProvider";
import { AdvisorShell } from "./AdvisorShell";

export const metadata: Metadata = { title: "Advisor view · Heinz Program Scheduler" };

export default function AdvisorLayout({ children }: { children: React.ReactNode }) {
  return (
    <AdvisorProvider>
      <AdvisorShell>{children}</AdvisorShell>
    </AdvisorProvider>
  );
}
