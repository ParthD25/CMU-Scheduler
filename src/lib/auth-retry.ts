// One silent token refresh on a 401. Pure (no Firebase): the caller passes the fetch and the token getter, so the
// behaviour is testable without a browser. A second 401 is returned as is (the sign-in really is gone).
export async function fetchWithTokenRetry<R extends { status: number }>(
  send: (token: string) => Promise<R>,
  getToken: (forceRefresh: boolean) => Promise<string>,
): Promise<R> {
  const first = await send(await getToken(false));
  if (first.status !== 401) return first;
  let fresh: string;
  try {
    fresh = await getToken(true);
  } catch {
    return first; // the refresh itself failed (offline, account disabled): keep the 401
  }
  return send(fresh);
}
