import { assertOwner, HttpError, json, readBody, requireRole, route, verifyUser } from "@/lib/firebaseAdmin";
import { bootstrapEnvStillSet, cancelTransfer, eligibleRecipients, initiateTransfer, recordRefusedCancel, tooLateMessage, transferFor, transferView } from "@/lib/owner";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Settings › Ownership (round 6 §2.6): for the owner, the latest transfer (any status) and the eligible recipients
 *  for the dialog's select; for a pending recipient, the pending transfer only; for everyone else 403. */
export const GET = route(async (req) => {
  const user = await requireRole(req, "viewer"); // staff only (an advisor is told so in plain words, like everywhere)
  const transfer = await transferFor(user);
  if (!user.owner) {
    if (!transfer) throw new HttpError(403, "Only the App owner can see this.");
    return json({ transfer, candidates: [], owner: false });
  }
  return json({ transfer, candidates: await eligibleRecipients(user.email), owner: true, bootstrapEnvStillSet: bootstrapEnvStillSet() });
});

/** `{action: "initiate", toEmail, toEmailConfirm, alsoRemove?}` (owner, fresh sign-in ≤ 5 min: 401 reauth_required
 *  otherwise) starts the 48-hour window (round 9; was 24); `{action: "cancel", id}` (the initiating owner only) ends it before the
 *  effective time. At or after it the cancel is refused with 409 "Too late" and the transfer completes instead:
 *  verifyUser has already run the completion by then (§2.3: every request at or after the mark does), so the former
 *  owner's cancel is answered here, before the owner check that would otherwise say they're not the owner any more. */
export const POST = route(async (req) => {
  const verified = await verifyUser(req);
  const body = await readBody(req);
  if (body.action === "cancel" && verified.transferredTo) {
    await recordRefusedCancel(verified, typeof body.id === "string" ? body.id : null, verified.transferredTo.effectiveAt);
    throw new HttpError(409, tooLateMessage(verified.transferredTo.effectiveAt));
  }
  const user = assertOwner(verified);
  if (body.action === "initiate") {
    const t = await initiateTransfer(user, { toEmail: body.toEmail, toEmailConfirm: body.toEmailConfirm, alsoRemove: body.alsoRemove });
    return json({ transfer: transferView(t) }, 201);
  }
  if (body.action === "cancel") return json({ transfer: transferView(await cancelTransfer(user, { id: body.id })) });
  throw new HttpError(400, 'action must be "initiate" or "cancel".');
});
