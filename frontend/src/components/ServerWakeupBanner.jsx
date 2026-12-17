import { API_URL } from "@/lib/api";
import { useEffect, useRef, useState } from "react";
import { CheckCircle2, Loader2, RefreshCw, WifiOff } from "lucide-react";

const SLOW_THRESHOLD_MS = 2500;
const RETRY_DELAY_MS = 3000;
const MAX_WAIT_MS = 90000;

export default function ServerWakeupBanner() {
  const [phase, setPhase] = useState("idle"); // "idle" | "waking" | "ready" | "offline"
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [retryNonce, setRetryNonce] = useState(0);
  const startedAtRef = useRef(0);

  useEffect(() => {
    let cancelled = false;
    let wakeConfirmed = false;
    let showedWakeBanner = false;
    let retryTimer = null;
    let hideTimer = null;
    let elapsedTimer = null;
    let activeController = null;

    startedAtRef.current = Date.now();

    const slowTimer = window.setTimeout(() => {
      if (cancelled || wakeConfirmed) return;
      showedWakeBanner = true;
      setPhase("waking");
      setElapsedSeconds(Math.max(1, Math.round((Date.now() - startedAtRef.current) / 1000)));
      elapsedTimer = window.setInterval(() => {
        if (cancelled || wakeConfirmed) return;
        setElapsedSeconds(Math.max(1, Math.round((Date.now() - startedAtRef.current) / 1000)));
      }, 1000);
    }, SLOW_THRESHOLD_MS);

    const probeHealth = async () => {
      if (cancelled || wakeConfirmed) return;
      activeController = new AbortController();
      const attemptTimeout = window.setTimeout(() => activeController?.abort(), 18000);

      try {
        const response = await fetch(`${API_URL}/health`, {
          cache: "no-store",
          signal: activeController.signal,
        });
        window.clearTimeout(attemptTimeout);

        if (response.ok) {
          wakeConfirmed = true;
          window.clearTimeout(slowTimer);
          if (elapsedTimer) window.clearInterval(elapsedTimer);

          if (!cancelled) {
            if (showedWakeBanner) {
              setPhase("ready");
              window.dispatchEvent(new Event("studyhubServerReady"));
              hideTimer = window.setTimeout(() => {
                if (!cancelled) setPhase("idle");
              }, 2200);
            } else {
              setPhase("idle");
            }
          }
          return;
        }
      } catch {
        window.clearTimeout(attemptTimeout);
      }

      if (cancelled || wakeConfirmed) return;

      const elapsed = Date.now() - startedAtRef.current;
      if (elapsed >= MAX_WAIT_MS) {
        window.clearTimeout(slowTimer);
        if (elapsedTimer) window.clearInterval(elapsedTimer);
        setPhase("offline");
        return;
      }

      if (!showedWakeBanner) {
        showedWakeBanner = true;
        setPhase("waking");
        setElapsedSeconds(Math.max(1, Math.round(elapsed / 1000)));
        elapsedTimer = window.setInterval(() => {
          if (cancelled || wakeConfirmed) return;
          setElapsedSeconds(Math.max(1, Math.round((Date.now() - startedAtRef.current) / 1000)));
        }, 1000);
      }

      retryTimer = window.setTimeout(() => {
        void probeHealth();
      }, RETRY_DELAY_MS);
    };

    void probeHealth();

    return () => {
      cancelled = true;
      activeController?.abort();
      window.clearTimeout(slowTimer);
      if (retryTimer) window.clearTimeout(retryTimer);
      if (hideTimer) window.clearTimeout(hideTimer);
      if (elapsedTimer) window.clearInterval(elapsedTimer);
    };
  }, [retryNonce]);

  if (phase === "idle") return null;

  if (phase === "ready") {
    return (
      <div
        role="status"
        className="mx-auto mt-3 flex w-[min(94%,1200px)] items-center gap-2.5 rounded-xl border border-primary/30 bg-primary/10 px-4 py-2.5 text-xs font-semibold text-primary"
      >
        <CheckCircle2 className="h-4 w-4 shrink-0" />
        <span>Máy chủ đã sẵn sàng! Đang đồng bộ dữ liệu thư viện...</span>
      </div>
    );
  }

  if (phase === "offline") {
    return (
      <div
        role="alert"
        className="mx-auto mt-3 flex w-[min(94%,1200px)] flex-wrap items-center justify-between gap-3 rounded-xl border border-destructive/30 bg-destructive/10 px-4 py-3 text-xs text-destructive"
      >
        <div className="flex items-center gap-2.5">
          <WifiOff className="h-4 w-4 shrink-0" />
          <span>Máy chủ phản hồi chậm hơn bình thường. Anh/bạn vui lòng thử kết nối lại nhé.</span>
        </div>
        <button
          type="button"
          onClick={() => {
            setPhase("waking");
            setElapsedSeconds(0);
            setRetryNonce((value) => value + 1);
          }}
          className="inline-flex items-center gap-1.5 rounded-lg border border-destructive/30 bg-card px-3 py-1.5 text-xs font-semibold text-foreground hover:bg-muted"
        >
          <RefreshCw className="h-3.5 w-3.5" />
          Thử kết nối lại
        </button>
      </div>
    );
  }

  return (
    <div
      role="status"
      className="mx-auto mt-3 flex w-[min(94%,1200px)] items-start gap-3 rounded-xl border border-warning/35 bg-warning/10 px-4 py-3 text-xs text-foreground"
    >
      <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-warning" />
      <div className="min-w-0 flex-1 space-y-0.5">
        <p className="font-bold text-foreground">
          Máy chủ đang khởi động lại...{" "}
          <span className="font-semibold tabular-nums text-warning">({elapsedSeconds}s)</span>
        </p>
        <p className="leading-relaxed text-muted-foreground">
          Lượt truy cập đầu tiên sau thời gian nghỉ trên máy chủ miễn phí thường mất khoảng 20–40 giây. Dữ liệu sẽ tự động tải ngay khi sẵn sàng.
        </p>
      </div>
    </div>
  );
}
