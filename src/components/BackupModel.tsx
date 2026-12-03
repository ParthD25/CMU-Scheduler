"use client";
// Ask's backup on this computer (issue #106; 2026-10-30, the owner's decisions): when Ask's own model is off or can't
// be reached, a model running in Chrome answers instead, behind the same chat. It is fetched automatically, once per
// computer, in the background on a staff page (BackupModelStatus, mounted in the app's top bar) only while Ask's own
// model is off or has failed lately (2026-10-31, the owner's final decision), kept by Chrome after the tab closes, and
// managed in Settings (BackupModelCard): turn the automatic download off (which removes it), download now, remove.
// Nothing here is a chat of its own; the answers appear in Ask like any other.
//
// Quiet UX (the owner's rule, 2026-11-05): the background fetch says NOTHING on screen. No "Downloading…", no percent,
// no model name, no size: a person landing on a page is never told what the app is fetching for itself (Apple's site
// does not narrate loading the next image). The only progress UI is in Settings, after the person presses Download
// now, because that wait is theirs. Technical reasons go to the console, never to the page.
import { useEffect, useRef, useState } from "react";
import { assistantAskStatus } from "@/lib/api";
import { Button, Panel } from "./ui";

const lm = () => import("@/lib/local-model");

/** The silent background fetch of the backup; renders nothing, ever. Runs only when the tab is visible and Ask is
 *  closed (loading the files once uses the GPU for a few seconds), and only where it can work. The Settings switch
 *  (any tab) stops it; leaving the page stops it, and the next visit picks up the missing files. */
export function BackupModelStatus({ askOpen }: { askOpen: boolean }) {
  const stop = useRef<AbortController | null>(null);
  const started = useRef(false);
  const [visible, setVisible] = useState(true);
  // an Ask request just found Ask's own model failing (local-model.ts noteApiTrouble): look again now
  const [trouble, setTrouble] = useState(0);
  useEffect(() => {
    const on = () => setVisible(document.visibilityState === "visible");
    on();
    document.addEventListener("visibilitychange", on);
    const again = () => setTrouble((n) => n + 1);
    window.addEventListener("ask-api-trouble", again);
    return () => {
      document.removeEventListener("visibilitychange", on);
      window.removeEventListener("ask-api-trouble", again);
    };
  }, []);
  useEffect(() => {
    if (started.current || askOpen || !visible) return;
    let live = true;
    const idle = (window as Window & { requestIdleCallback?: (cb: () => void) => number }).requestIdleCallback ?? ((cb: () => void) => window.setTimeout(cb, 2000));
    idle(() => {
      void (async () => {
        if (!live || started.current) return;
        const m = await lm();
        const [support, status, free, downloaded] = await Promise.all([m.localSupport(), assistantAskStatus().catch(() => null), m.freeBytes(), m.isDownloaded(m.LOCAL_MODELS[0].id)]);
        const saveData = !!(navigator as Navigator & { connection?: { saveData?: boolean } }).connection?.saveData;
        if (downloaded) {
          await navigator.storage?.persist?.().catch(() => false); // asked again on later visits
          return;
        }
        const go = m.shouldPrefetch({
          supported: support.ok,
          serverAllows: !!status?.local,
          // 2026-10-31 (owner's final decision): only while Ask's own model is off or failed lately
          apiTrouble: !!status && (!status.enabled || m.apiTroubleRecently()),
          autoOn: m.autoDownloadOn(),
          saveData,
          freeBytes: free,
          downloaded,
          visible: document.visibilityState === "visible",
          askOpen,
          lostRecently: m.lostRecentlyNow(),
        });
        if (!go || !live || started.current) return;
        started.current = true;
        const ctl = new AbortController();
        stop.current = ctl;
        try {
          // progress is not shown: the fetch is the app's own business, not the person's wait
          await m.prefetch(() => undefined, ctl.signal);
        } catch (err) {
          console.warn("Ask's backup model did not download:", err);
        } finally {
          stop.current = null;
        }
      })();
    });
    return () => {
      live = false;
    };
  }, [askOpen, visible, trouble]);
  // leaving the page stops the download; the next visit picks it up again (only the missing files are fetched). The
  // switch turned off in another tab (Settings) stops it here too.
  useEffect(() => {
    const off = (e: StorageEvent) => {
      if (e.key === "askLocalModelAuto" && e.newValue === "off") stop.current?.abort();
    };
    window.addEventListener("storage", off);
    return () => {
      window.removeEventListener("storage", off);
      stop.current?.abort();
    };
  }, []);
  return null;
}

type CardState = { kind: "checking" } | { kind: "unsupported"; why: string } | { kind: "off" } | { kind: "idle"; downloaded: boolean; persisted: boolean } | { kind: "loading"; percent: number } | { kind: "failed"; why: string };

/** The one plain sentence a failed Download now shows; the error itself goes to the console. */
const DOWNLOAD_FAILED = "The backup couldn't be set up on this computer. Try again later.";
const DOWNLOAD_ELSEWHERE = "It is already downloading in another tab of this browser.";

/** Settings › Ask backup on this computer: what it is, whether it is here, the automatic download switch. The only
 *  place a download is ever shown, and only after the person presses Download now (their wait, their progress bar). */
export function BackupModelCard() {
  const [state, setState] = useState<CardState>({ kind: "checking" });
  const [auto, setAuto] = useState(true);
  const stop = useRef<AbortController | null>(null);
  /** This computer's state, read (no state set here: the caller sets it, once the read is done). */
  const check = async (): Promise<{ state: CardState; auto: boolean }> => {
    const m = await lm();
    const [support, status] = await Promise.all([m.localSupport(), assistantAskStatus().catch(() => null)]);
    const auto = m.autoDownloadOn();
    if (!support.ok) {
      console.info("Ask's backup can't run here:", support.detail);
      return { state: { kind: "unsupported", why: support.why }, auto };
    }
    if (status && !status.local) return { state: { kind: "off" }, auto };
    return { state: { kind: "idle", downloaded: await m.isDownloaded(m.LOCAL_MODELS[0].id), persisted: await m.persisted() }, auto };
  };
  const refresh = async () => {
    const r = await check();
    setAuto(r.auto);
    setState(r.state);
  };
  useEffect(() => {
    let live = true;
    void check().then((r) => {
      if (!live) return;
      setAuto(r.auto);
      setState(r.state);
    });
    return () => {
      live = false;
      stop.current?.abort();
    };
  }, []);
  async function downloadNow() {
    const m = await lm();
    const ctl = new AbortController();
    stop.current = ctl;
    setState({ kind: "loading", percent: 0 });
    try {
      const ok = await m.prefetch((f) => setState({ kind: "loading", percent: Math.floor(f * 100) }), ctl.signal, { manual: true });
      if (ok) await refresh();
      // false is only another tab's download: this tab's own background fetch is joined (round 2, 2026-10-31)
      else setState({ kind: "failed", why: DOWNLOAD_ELSEWHERE });
    } catch (err) {
      if (ctl.signal.aborted) setState({ kind: "idle", downloaded: false, persisted: false });
      else {
        console.warn("Ask's backup model did not download:", err);
        setState({ kind: "failed", why: DOWNLOAD_FAILED });
      }
    } finally {
      stop.current = null;
    }
  }
  async function setAutoDownload(on: boolean) {
    const m = await lm();
    setAuto(on);
    if (!on) stop.current?.abort();
    // off means not kept on this computer: it also stops the top bar's background fetch in this tab (round 2, 2026-10-31)
    await m.setAutoDownload(on);
    if (!on) await refresh();
  }
  return (
    <Panel title="Ask backup on this computer" eyebrow="Ask">
      <p className="small">
        When Ask can&apos;t be reached, a backup running on this computer answers instead, in the same Ask chat. It is slower and less accurate than Ask
        itself; its plans are checked against the schedule like any other and change nothing until you press Apply. Its answers go only to this
        app&apos;s server. The browser fetches it once (about 2.3 GB) and keeps it after the tab closes.
      </p>
      {state.kind === "checking" ? (
        <p className="tiny muted">Checking this computer…</p>
      ) : state.kind === "unsupported" ? (
        <p className="tiny muted">{state.why}</p>
      ) : state.kind === "off" ? (
        <p className="tiny muted">Ask is switched off for this office, so the backup is off too.</p>
      ) : (
        <div className="stack">
          <label className="cluster small">
            <input type="checkbox" checked={auto} onChange={(e) => void setAutoDownload(e.target.checked)} />
            Download it automatically if Ask can&apos;t be reached, and keep it on this computer
          </label>
          {state.kind === "loading" ? (
            <div className="cluster" role="status">
              <progress max={100} value={state.percent} aria-label="Downloading the backup" />
              <span className="tiny muted">{state.percent}%</span>
              <Button type="button" onClick={() => stop.current?.abort()}>
                Pause
              </Button>
            </div>
          ) : state.kind === "failed" ? (
            <p className="tiny">{state.why}</p>
          ) : state.downloaded ? (
            <p className="tiny muted">On this computer{state.persisted ? "." : " (the browser may remove it if the disk runs low; it downloads again by itself)."}</p>
          ) : (
            <div className="cluster">
              <span className="tiny muted">Not on this computer yet.</span>
              <Button type="button" onClick={() => void downloadNow()}>
                Download now
              </Button>
            </div>
          )}
        </div>
      )}
    </Panel>
  );
}
