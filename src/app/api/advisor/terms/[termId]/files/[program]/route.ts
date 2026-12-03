import { advisorFile } from "@/lib/advisor-store";
import { requireAdvisor, requireDownload, route } from "@/lib/firebaseAdmin";
import { attachmentHeader } from "@/lib/archive-naming";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** The latest filed advisor workbook of one granted program (a program code, never a student, is in the path). Only
 *  with "Allow download/export" on (round 5; a row written before has it on). Round 2 audit (2026-10-31): the copy the
 *  server generated for the run the advisor sees; `?older=1` asks for another run's copy when that one is not there
 *  yet, named OLDER-r{run}v{version}-… and said in `x-workbook-older`. Always an xlsx, whatever was filed. */
export const GET = route<{ termId: string; program: string }>(async (req, { termId, program }) => {
  const user = await requireAdvisor(req);
  requireDownload(user);
  const older = new URL(req.url).searchParams.get("older") === "1";
  const file = await advisorFile(user, termId, String(program).slice(0, 40), older);
  return new Response(new Uint8Array(file.bytes), {
    headers: {
      "content-type": file.contentType,
      "content-disposition": attachmentHeader(file.filename), // 2026-11-02 (SEC-002): any name fits the header
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      ...(file.older ? { "x-workbook-older": file.older } : {}),
    },
  });
});
