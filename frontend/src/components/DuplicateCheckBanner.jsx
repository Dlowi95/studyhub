import { AlertCircle, AlertTriangle, ExternalLink, Layers3, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";

export default function DuplicateCheckBanner({
  checking = false,
  result = null,
  onSwitchToVariant,
}) {
  if (checking) {
    return (
      <div className="flex items-center gap-2 rounded-xl border border-border bg-muted/70 px-3.5 py-2.5 text-xs text-muted-foreground">
        <Loader2 className="h-3.5 w-3.5 shrink-0 animate-spin text-primary" />
        <span>Đang kiểm tra trùng lặp nội dung tệp...</span>
      </div>
    );
  }

  if (!result) return null;

  if (result.blocked) {
    const doc = result.existingDocument;
    const isOwnPending = result.status === "own_pending";
    return (
      <div
        role="alert"
        className="space-y-2.5 rounded-xl border border-destructive/30 bg-destructive/10 p-3.5 text-xs text-destructive"
      >
        <div className="flex items-start gap-2">
          <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
          <div className="min-w-0 space-y-1">
            <p className="font-bold">
              {isOwnPending
                ? "Bạn đã gửi tệp này trước đó"
                : "Tài liệu này đã có trên StudyHub"}
            </p>
            <p className="leading-relaxed text-foreground/90">{result.message}</p>
            {doc && (
              <p className="text-[11px] text-muted-foreground">
                {doc.subjectName} · {doc.fileType}
                {!isOwnPending && doc.uploaderName ? ` · Đăng bởi ${doc.uploaderName}` : ""}
              </p>
            )}
          </div>
        </div>

        {doc && !isOwnPending && (
          <div className="pl-6">
            <Button
              type="button"
              size="sm"
              variant="outline"
              asChild
              className="h-8 gap-1.5 rounded-lg border-destructive/30 bg-card text-xs font-semibold text-foreground hover:bg-muted"
            >
              <a href={`/documents/${doc.id}`} target="_blank" rel="noopener noreferrer">
                <ExternalLink className="h-3.5 w-3.5" />
                Xem tài liệu hiện có
              </a>
            </Button>
          </div>
        )}
      </div>
    );
  }

  if (result.status === "other_pending") {
    return (
      <div
        role="status"
        className="flex items-start gap-2 rounded-xl border border-warning/40 bg-warning/10 p-3.5 text-xs text-foreground"
      >
        <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
        <div className="space-y-0.5">
          <p className="font-bold text-warning">Phát hiện tệp giống hệt đang chờ duyệt</p>
          <p className="leading-relaxed text-muted-foreground">{result.message}</p>
        </div>
      </div>
    );
  }

  if (result.variantSuggestion) {
    const target = result.variantSuggestion;
    return (
      <div
        role="status"
        className="space-y-2.5 rounded-xl border border-primary/35 bg-primary/10 p-3.5 text-xs text-foreground"
      >
        <div className="flex items-start gap-2">
          <Layers3 className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
          <div className="min-w-0 space-y-1">
            <p className="font-bold text-primary">Gợi ý bổ sung định dạng cho bài đã có</p>
            <p className="leading-relaxed text-foreground/90">{target.message}</p>
          </div>
        </div>
        <div className="flex flex-wrap gap-2 pl-6">
          {onSwitchToVariant && (
            <Button
              type="button"
              size="sm"
              onClick={() => onSwitchToVariant(target)}
              className="h-8 gap-1.5 rounded-lg text-xs font-semibold"
            >
              <Layers3 className="h-3.5 w-3.5" />
              Bổ sung định dạng cho bài này
            </Button>
          )}
          <Button
            type="button"
            size="sm"
            variant="outline"
            asChild
            className="h-8 gap-1.5 rounded-lg bg-card text-xs font-semibold"
          >
            <a href={`/documents/${target.id}`} target="_blank" rel="noopener noreferrer">
              <ExternalLink className="h-3.5 w-3.5" />
              Xem bài gốc
            </a>
          </Button>
        </div>
      </div>
    );
  }

  if (result.similarTitleWarning) {
    const target = result.similarTitleWarning;
    return (
      <div
        role="status"
        className="space-y-2 rounded-xl border border-warning/40 bg-warning/10 p-3.5 text-xs text-foreground"
      >
        <div className="flex items-start gap-2">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
          <div className="min-w-0 space-y-1">
            <p className="font-bold text-warning">Phát hiện tài liệu cùng tên trong học phần này</p>
            <p className="leading-relaxed text-muted-foreground">{target.message}</p>
          </div>
        </div>
        <div className="pl-6">
          <Button
            type="button"
            size="sm"
            variant="outline"
            asChild
            className="h-8 gap-1.5 rounded-lg bg-card text-xs font-semibold"
          >
            <a href={`/documents/${target.id}`} target="_blank" rel="noopener noreferrer">
              <ExternalLink className="h-3.5 w-3.5" />
              Kiểm tra bài đã có
            </a>
          </Button>
        </div>
      </div>
    );
  }

  return null;
}
