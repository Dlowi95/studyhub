import { API_URL } from "@/lib/api";
import { useEffect, useState } from "react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { AlertCircle, FileCheck, Loader2, RefreshCw, UploadCloud, X } from "lucide-react";
import DuplicateCheckBanner from "@/components/DuplicateCheckBanner";
import {
  checkDocumentDuplicate,
  computeFileSha256,
  fallbackSubjects,
  resubmitDocumentFile,
  validateUploadFile,
} from "@/lib/documentUpload";

export default function ResubmitDocumentModal({ document, isOpen, onClose, onResubmitted }) {
  const [title, setTitle] = useState("");
  const [subjectName, setSubjectName] = useState("");
  const [description, setDescription] = useState("");
  const [tags, setTags] = useState("");
  const [subjectOptions, setSubjectOptions] = useState(fallbackSubjects);
  const [replacementFile, setReplacementFile] = useState(null);
  const [fileHash, setFileHash] = useState("");
  const [duplicateChecking, setDuplicateChecking] = useState(false);
  const [duplicateResult, setDuplicateResult] = useState(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!isOpen || !document) return undefined;
    const syncTimer = window.setTimeout(() => {
      setTitle(document.title || "");
      setSubjectName(document.subjectName || document.subjectId?.name || "");
      setDescription(document.description || "");
      setTags(Array.isArray(document.tags) ? document.tags.join(", ") : "");
      setReplacementFile(null);
      setFileHash("");
      setDuplicateResult(null);
      setDuplicateChecking(false);
      setError("");
    }, 0);
    return () => window.clearTimeout(syncTimer);
  }, [isOpen, document]);

  useEffect(() => {
    if (!isOpen) return undefined;
    let cancelled = false;
    fetch(`${API_URL}/subjects`)
      .then((res) => (res.ok ? res.json() : Promise.reject()))
      .then((data) => {
        if (cancelled) return;
        const names = Array.isArray(data.subjects)
          ? data.subjects.map((item) => item.name).filter(Boolean)
          : [];
        if (names.length) setSubjectOptions([...new Set(names)]);
      })
      .catch(() => {
        if (!cancelled) setSubjectOptions(fallbackSubjects);
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen]);

  useEffect(() => {
    if (!isOpen || !replacementFile) {
      const clearTimer = window.setTimeout(() => {
        setFileHash("");
        setDuplicateResult(null);
        setDuplicateChecking(false);
      }, 0);
      return () => window.clearTimeout(clearTimer);
    }

    let cancelled = false;
    const hashFile = async () => {
      setDuplicateChecking(true);
      const nextHash = await computeFileSha256(replacementFile);
      if (!cancelled) setFileHash(nextHash);
    };
    void hashFile();
    return () => {
      cancelled = true;
    };
  }, [isOpen, replacementFile]);

  useEffect(() => {
    if (!isOpen || !replacementFile || !fileHash || !document?._id) return undefined;
    const token = localStorage.getItem("token");
    if (!token) return undefined;

    const controller = new AbortController();
    const run = async () => {
      setDuplicateChecking(true);
      try {
        const result = await checkDocumentDuplicate({
          fileHash,
          fileName: replacementFile.name,
          excludeDocId: document._id,
          apiUrl: API_URL,
          token,
          signal: controller.signal,
        });
        if (!controller.signal.aborted) setDuplicateResult(result);
      } catch (checkError) {
        if (checkError?.name !== "AbortError" && !controller.signal.aborted) {
          setDuplicateResult(null);
        }
      } finally {
        if (!controller.signal.aborted) setDuplicateChecking(false);
      }
    };
    void run();
    return () => controller.abort();
  }, [isOpen, replacementFile, fileHash, document]);

  const handleFileChange = (selectedFile) => {
    if (!selectedFile) return;
    const validationError = validateUploadFile(selectedFile);
    if (validationError) {
      setError(validationError);
      return;
    }
    setError("");
    setReplacementFile(selectedFile);
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (!document?._id || submitting) return;
    if (!title.trim()) {
      setError("Vui lòng nhập tiêu đề tài liệu.");
      return;
    }
    if (!subjectName.trim()) {
      setError("Vui lòng chọn học phần.");
      return;
    }
    if (duplicateResult?.blocked) {
      setError(duplicateResult.message || "Tệp mới trùng với tài liệu đã có trên StudyHub.");
      return;
    }

    const token = localStorage.getItem("token");
    if (!token) {
      setError("Phiên đăng nhập đã hết hạn. Vui lòng đăng nhập lại.");
      return;
    }

    setError("");
    setSubmitting(true);
    try {
      const updated = await resubmitDocumentFile({
        documentId: document._id,
        file: replacementFile,
        fileHash,
        title: title.trim(),
        description: description.trim(),
        subjectName: subjectName.trim(),
        tags: tags.trim(),
        apiUrl: API_URL,
        token,
      });
      onResubmitted?.(updated);
      onClose?.();
    } catch (submitError) {
      setError(submitError.message || "Không thể gửi duyệt lại tài liệu.");
    } finally {
      setSubmitting(false);
    }
  };

  const effectiveSubjects = subjectName && !subjectOptions.includes(subjectName)
    ? [subjectName, ...subjectOptions]
    : subjectOptions;

  return (
    <Dialog open={isOpen} onOpenChange={(open) => !open && !submitting && onClose?.()}>
      <DialogContent className="sm:max-w-[520px] p-6 rounded-2xl border-border bg-card text-foreground shadow-xl text-left">
        <DialogHeader className="space-y-1">
          <DialogTitle className="text-base font-bold text-foreground flex items-center gap-2">
            <RefreshCw className="w-4 h-4 text-primary" />
            <span>Chỉnh sửa &amp; Gửi duyệt lại</span>
          </DialogTitle>
          <DialogDescription className="text-xs text-muted-foreground">
            Cập nhật thông tin hoặc thay tệp mới rồi gửi lại cho ban quản trị phê duyệt mà không cần xóa bài cũ.
          </DialogDescription>
        </DialogHeader>

        {document?.moderationNote && (
          <div className="rounded-xl border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive">
            <p className="font-bold">
              {document.moderationSource === "report" ? "Lý do gỡ tài liệu:" : "Lý do chưa phê duyệt:"}
            </p>
            <p className="mt-1 leading-relaxed text-foreground/90">{document.moderationNote}</p>
          </div>
        )}

        {error && (
          <div role="alert" className="flex items-start gap-2 rounded-xl border border-destructive/30 bg-destructive/10 p-3 text-xs text-destructive">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-3.5">
          <div className="space-y-1">
            <Label htmlFor="resubmit-title" className="text-xs font-semibold text-foreground">
              Tiêu đề tài liệu *
            </Label>
            <Input
              id="resubmit-title"
              maxLength={200}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              required
              className="h-10 rounded-xl text-xs"
            />
          </div>

          <div className="space-y-1">
            <Label htmlFor="resubmit-subject" className="text-xs font-semibold text-foreground">
              Học phần / Môn học *
            </Label>
            <select
              id="resubmit-subject"
              value={subjectName}
              onChange={(e) => setSubjectName(e.target.value)}
              required
              className="w-full h-10 px-3 text-xs bg-card border border-border text-foreground rounded-xl focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
            >
              <option value="">-- Chọn học phần --</option>
              {effectiveSubjects.map((sub) => (
                <option key={sub} value={sub}>{sub}</option>
              ))}
            </select>
          </div>

          <div className="space-y-1">
            <Label htmlFor="resubmit-desc" className="text-xs font-semibold text-foreground">
              Mô tả nội dung
            </Label>
            <textarea
              id="resubmit-desc"
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Mô tả ngắn gọn nội dung hoặc phần bạn đã chỉnh sửa..."
              className="w-full p-2.5 text-xs bg-card text-foreground rounded-xl border border-border focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
            />
          </div>

          <div className="space-y-1">
            <Label htmlFor="resubmit-tags" className="text-xs font-semibold text-foreground">
              Từ khóa (phân cách bằng dấu phẩy)
            </Label>
            <Input
              id="resubmit-tags"
              value={tags}
              onChange={(e) => setTags(e.target.value)}
              placeholder="VD: giai tich, de cuong, on tap"
              className="h-10 rounded-xl text-xs"
            />
          </div>

          <div className="space-y-2">
            <Label className="text-xs font-semibold text-foreground">
              Tệp tài liệu (tùy chọn thay tệp mới)
            </Label>
            <div className="rounded-xl border border-border bg-muted/40 p-3 space-y-2">
              {replacementFile ? (
                <div className="flex items-center justify-between gap-2 text-xs">
                  <div className="flex items-center gap-2 min-w-0">
                    <FileCheck className="h-4 w-4 shrink-0 text-primary" />
                    <span className="truncate font-semibold text-primary">
                      Tệp mới: {replacementFile.name} ({(replacementFile.size / 1024 / 1024).toFixed(2)} MB)
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setReplacementFile(null);
                      setDuplicateResult(null);
                    }}
                    className="text-muted-foreground hover:text-destructive shrink-0"
                    aria-label="Giữ lại tệp cũ"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="truncate text-muted-foreground">
                    Đang dùng tệp hiện tại: <strong className="text-foreground">{document?.fileName || `${document?.title}.${String(document?.fileType || "pdf").toLowerCase()}`}</strong>
                  </span>
                  <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-border bg-card px-2.5 py-1.5 text-[11px] font-semibold text-primary hover:bg-muted">
                    <UploadCloud className="h-3.5 w-3.5" />
                    <span>Chọn tệp mới</span>
                    <input
                      type="file"
                      accept=".pdf,.docx,.pptx,.xlsx,.txt"
                      className="hidden"
                      onChange={(e) => {
                        handleFileChange(e.target.files?.[0]);
                        e.target.value = "";
                      }}
                    />
                  </label>
                </div>
              )}
              {replacementFile && (
                <DuplicateCheckBanner checking={duplicateChecking} result={duplicateResult} />
              )}
            </div>
          </div>

          <DialogFooter className="gap-2 pt-2 border-t border-border">
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={submitting}
              onClick={() => onClose?.()}
            >
              Hủy
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={submitting || duplicateChecking || Boolean(duplicateResult?.blocked)}
              className="font-semibold"
            >
              {submitting ? (
                <>
                  <Loader2 className="mr-1.5 h-3.5 w-3.5 animate-spin" />
                  Đang gửi duyệt lại...
                </>
              ) : (
                "Lưu & Gửi duyệt lại"
              )}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
