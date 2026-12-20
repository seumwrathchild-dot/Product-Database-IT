import { useEffect, useState } from "react";
import { Download, WifiOff } from "lucide-react";
import { usePWAInstall } from "@/src/hooks/usePWAInstall";

export function PWAInstallButton() {
  const { isInstallable, canPromptNatively, isInstalled, isIOS, promptInstall } = usePWAInstall();
  const [showIosGuide, setShowIosGuide] = useState(false);

  if (isInstalled || !isInstallable) return null;

  const handleClick = async () => {
    if (canPromptNatively) {
      await promptInstall();
    } else if (isIOS) {
      setShowIosGuide(true);
    }
  };

  return (
    <>
      <button
        type="button"
        className="header-btn install-btn"
        onClick={() => void handleClick()}
        title="Install Product Database (IT) as an app"
      >
        <Download size={15} aria-hidden="true" />
        <span>Install App</span>
      </button>

      {showIosGuide ? (
        <div
          className="modal-backdrop"
          role="presentation"
          onClick={() => setShowIosGuide(false)}
        >
          <div
            className="modal-card"
            role="dialog"
            aria-modal="true"
            aria-labelledby="ios-install-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="modal-head">
              <h3 id="ios-install-title">Install Product Database (IT) on iPhone / iPad</h3>
              <button
                type="button"
                className="icon-btn"
                onClick={() => setShowIosGuide(false)}
                aria-label="Close install instructions"
              >
                ×
              </button>
            </div>
            <ol className="ios-steps">
              <li>
                Tap the <strong>Share</strong> button in Safari&apos;s toolbar.
              </li>
              <li>
                Scroll down and select <strong>Add to Home Screen</strong>.
              </li>
              <li>
                Tap <strong>Add</strong> in the top-right corner to launch Product Database (IT) in
                standalone mode.
              </li>
            </ol>
            <div className="modal-actions">
              <button type="button" onClick={() => setShowIosGuide(false)}>
                Got it
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}

export function OfflineIndicator() {
  const [offline, setOffline] = useState<boolean>(() =>
    typeof navigator !== "undefined" ? !navigator.onLine : false,
  );

  useEffect(() => {
    const goOffline = () => setOffline(true);
    const goOnline = () => setOffline(false);
    window.addEventListener("offline", goOffline);
    window.addEventListener("online", goOnline);
    return () => {
      window.removeEventListener("offline", goOffline);
      window.removeEventListener("online", goOnline);
    };
  }, []);

  if (!offline) return null;

  return (
    <div className="offline-banner" role="status" aria-live="polite">
      <WifiOff size={15} aria-hidden="true" />
      <span>
        You are offline. Local workbook data and cached reports remain available; Firestore and
        Google Drive sync will resume once reconnected.
      </span>
    </div>
  );
}
