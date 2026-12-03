import { NextResponse } from "next/server";

export const dynamic = "force-static";

/** Public Firebase web config. The JS SDK requests `/__/firebase/init.json` on the app origin;
 *  Firebase Hosting does not serve that file for this project, so we answer it here. */
export function GET() {
  return NextResponse.json({
    apiKey: process.env.NEXT_PUBLIC_FIREBASE_API_KEY ?? "",
    authDomain: process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN ?? "",
    projectId: process.env.NEXT_PUBLIC_FIREBASE_PROJECT_ID ?? "",
    appId: process.env.NEXT_PUBLIC_FIREBASE_APP_ID ?? "",
  });
}
