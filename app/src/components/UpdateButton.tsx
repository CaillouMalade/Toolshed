import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";

let launchCheck: Promise<string | null> | undefined;

export function UpdateButton({ idle }: { idle: boolean }) {
  const [version, setVersion] = useState<string | null>(null);
  const [status, setStatus] = useState<"ready" | "installing" | "failed">("ready");
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    // React StrictMode can mount twice. Offline launches stay quiet.
    launchCheck ??= invoke<string | null>("check_update").catch(() => null);
    void launchCheck.then(setVersion);
  }, []);

  if (!version || !idle) return null;
  async function install() {
    if (status === "installing") return;
    setStatus("installing");
    dialog.current?.showModal();
    try {
      await invoke("install_update", { version });
    } catch {
      dialog.current?.close();
      setStatus("failed");
    }
  }
  return <>
    <button type="button" className="btn btn-sm btn-ghost" onClick={install}
      disabled={status === "installing"} title={`Install Toolshed ${version} and restart`}>
      {status === "failed" ? "Update failed · Retry" : "Update available"}
    </button>
    <dialog ref={dialog} onCancel={event => event.preventDefault()} aria-label="Updating Toolshed">
      <p role="status">Installing Toolshed {version}. The app will restart automatically.</p>
    </dialog>
  </>;
}
