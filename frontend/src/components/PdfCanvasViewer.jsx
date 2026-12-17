import { useCallback, useEffect, useRef, useState } from "react";
import * as pdfjsLib from "pdfjs-dist/legacy/build/pdf.mjs";
import pdfWorkerUrl from "pdfjs-dist/legacy/build/pdf.worker.min.mjs?url";
import {
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  Loader2,
  RotateCcw,
  ZoomIn,
  ZoomOut,
} from "lucide-react";
import { Button } from "@/components/ui/button";

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

const MIN_ZOOM = 0.5;
const MAX_ZOOM = 2.5;
const ZOOM_STEP = 0.25;
const MAX_CANVAS_PIXELS = 8_000_000;
const DESKTOP_FIT_MAX_WIDTH = 860;

function PdfPageItem({
  pdfDoc,
  pageNumber,
  containerWidth,
  zoom,
  defaultAspectRatio,
  scrollRootRef,
  registerPageElement,
}) {
  const wrapperRef = useRef(null);
  const canvasRef = useRef(null);
  const [isNearViewport, setIsNearViewport] = useState(pageNumber <= 2);
  const [rendered, setRendered] = useState(false);
  const [pageRatio, setPageRatio] = useState(defaultAspectRatio);

  const fitWidth = Math.max(
    220,
    Math.min(containerWidth, DESKTOP_FIT_MAX_WIDTH)
  );
  const displayWidth = Math.max(180, Math.floor(fitWidth * zoom));
  const displayHeight = Math.max(200, Math.floor(displayWidth * pageRatio));

  useEffect(() => {
    const node = wrapperRef.current;
    registerPageElement(pageNumber, node);
    return () => registerPageElement(pageNumber, null);
  }, [pageNumber, registerPageElement]);

  useEffect(() => {
    const node = wrapperRef.current;
    const root = scrollRootRef.current;
    if (!node || !root) return undefined;

    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (!entry) return;
        const visible = entry.isIntersecting;
        setIsNearViewport(visible);
        if (!visible) setRendered(false);
      },
      {
        root,
        rootMargin: "650px 0px",
        threshold: 0,
      }
    );

    observer.observe(node);
    return () => observer.disconnect();
  }, [scrollRootRef]);

  useEffect(() => {
    if (!pdfDoc || !isNearViewport) {
      const canvas = canvasRef.current;
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
      return undefined;
    }

    let cancelled = false;
    let renderTask = null;

    const renderPage = async () => {
      try {
        const page = await pdfDoc.getPage(pageNumber);
        if (cancelled) return;

        const baseViewport = page.getViewport({ scale: 1 });
        const nextRatio = baseViewport.height / Math.max(1, baseViewport.width);
        setPageRatio((prev) => (Math.abs(prev - nextRatio) > 0.01 ? nextRatio : prev));

        const scale = displayWidth / Math.max(1, baseViewport.width);
        const viewport = page.getViewport({ scale });
        const canvas = canvasRef.current;
        if (!canvas || cancelled) return;

        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const pixelScale = Math.min(
          dpr,
          Math.sqrt(MAX_CANVAS_PIXELS / Math.max(1, viewport.width * viewport.height))
        );

        canvas.width = Math.max(1, Math.floor(viewport.width * pixelScale));
        canvas.height = Math.max(1, Math.floor(viewport.height * pixelScale));
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;

        const transform =
          pixelScale !== 1 ? [pixelScale, 0, 0, pixelScale, 0, 0] : undefined;

        renderTask = page.render({
          canvas,
          viewport,
          transform,
        });

        await renderTask.promise;
        if (!cancelled) setRendered(true);
      } catch (error) {
        if (error?.name === "RenderingCancelledException" || cancelled) return;
      }
    };

    void renderPage();

    return () => {
      cancelled = true;
      if (renderTask) {
        try {
          renderTask.cancel();
        } catch {
          // Ignore cancellation cleanup errors
        }
      }
    };
  }, [pdfDoc, pageNumber, isNearViewport, displayWidth]);

  return (
    <div
      ref={wrapperRef}
      data-page-number={pageNumber}
      style={{ width: `${displayWidth}px`, minHeight: `${displayHeight}px` }}
      className="relative shrink-0 overflow-hidden rounded-md bg-white shadow-sm ring-1 ring-border/70"
    >
      {isNearViewport ? (
        <canvas
          ref={canvasRef}
          aria-label={`Trang ${pageNumber}`}
          className="block h-auto w-full"
        />
      ) : null}

      {(!isNearViewport || !rendered) && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 flex items-center justify-center bg-card/85 text-xs text-muted-foreground"
        >
          <span>Trang {pageNumber}</span>
        </div>
      )}
    </div>
  );
}

export default function PdfCanvasViewer({
  data,
  url,
  title = "Tài liệu PDF",
  className = "h-[72dvh] min-h-[460px] sm:h-[680px]",
  onDownload,
}) {
  const scrollContainerRef = useRef(null);
  const pageElementsRef = useRef(new Map());
  const [pdfDoc, setPdfDoc] = useState(null);
  const [numPages, setNumPages] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [defaultAspectRatio, setDefaultAspectRatio] = useState(1.414);
  const [containerWidth, setContainerWidth] = useState(0);
  const [zoom, setZoom] = useState(1);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [reloadKey, setReloadKey] = useState(0);

  const registerPageElement = useCallback((pageNumber, element) => {
    if (element) {
      pageElementsRef.current.set(pageNumber, element);
    } else {
      pageElementsRef.current.delete(pageNumber);
    }
  }, []);

  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container) return undefined;

    const updateWidth = () => {
      const horizontalPadding = window.innerWidth < 640 ? 16 : 40;
      const nextWidth = Math.max(240, Math.floor(container.clientWidth - horizontalPadding));
      setContainerWidth((prev) => (Math.abs(prev - nextWidth) > 2 ? nextWidth : prev));
    };

    const observer = new ResizeObserver(updateWidth);
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const hasUrl = typeof url === "string" && url.length > 0;
    const hasData = Boolean(data && data.byteLength > 0);
    if (!hasUrl && !hasData) return undefined;

    let cancelled = false;
    let loadedDocument = null;

    const loadingTask = pdfjsLib.getDocument(
      hasUrl
        ? {
            url,
            cMapUrl: "/pdfjs/cmaps/",
            cMapPacked: true,
            standardFontDataUrl: "/pdfjs/standard_fonts/",
            wasmUrl: "/pdfjs/wasm/",
            useSystemFonts: true,
            disableAutoFetch: true,
            disableStream: false,
            rangeChunkSize: 65536,
          }
        : {
            data: data.slice(),
            cMapUrl: "/pdfjs/cmaps/",
            cMapPacked: true,
            standardFontDataUrl: "/pdfjs/standard_fonts/",
            wasmUrl: "/pdfjs/wasm/",
            useSystemFonts: true,
          }
    );

    const load = async () => {
      await Promise.resolve();
      if (cancelled) return;

      setLoading(true);
      setError("");
      setPdfDoc(null);
      setNumPages(0);
      setCurrentPage(1);
      setZoom(1);

      try {
        loadedDocument = await loadingTask.promise;
        if (cancelled) {
          await loadedDocument.destroy();
          return;
        }

        try {
          const firstPage = await loadedDocument.getPage(1);
          if (!cancelled) {
            const viewport = firstPage.getViewport({ scale: 1 });
            setDefaultAspectRatio(viewport.height / Math.max(1, viewport.width));
          }
        } catch {
          // Keep A4 default aspect ratio if page 1 metadata fails
        }

        if (!cancelled) {
          setPdfDoc(loadedDocument);
          setNumPages(loadedDocument.numPages);
        }
      } catch (loadError) {
        if (cancelled) return;
        setError(loadError?.message || "Không thể hiển thị tệp PDF này.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void load();

    return () => {
      cancelled = true;
      void loadingTask.destroy();
      if (loadedDocument) {
        void loadedDocument.destroy();
      }
    };
  }, [data, url, reloadKey]);

  const handleScroll = useCallback(() => {
    const container = scrollContainerRef.current;
    if (!container || numPages <= 1) return;

    const containerRect = container.getBoundingClientRect();
    const anchorY = containerRect.top + containerRect.height * 0.28;
    let closestPage = 1;
    let smallestDistance = Number.POSITIVE_INFINITY;

    pageElementsRef.current.forEach((element, pageNumber) => {
      const rect = element.getBoundingClientRect();
      const pageMid = rect.top + rect.height / 2;
      const distance = Math.abs(pageMid - anchorY);
      if (distance < smallestDistance) {
        smallestDistance = distance;
        closestPage = pageNumber;
      }
    });

    setCurrentPage((prev) => (prev === closestPage ? prev : closestPage));
  }, [numPages]);

  const scrollToPage = useCallback(
    (targetPage) => {
      const clamped = Math.max(1, Math.min(numPages, targetPage));
      const element = pageElementsRef.current.get(clamped);
      const container = scrollContainerRef.current;
      if (element && container) {
        const delta = element.getBoundingClientRect().top - container.getBoundingClientRect().top;
        container.scrollTo({
          top: Math.max(0, container.scrollTop + delta - 12),
          behavior: "smooth",
        });
      }
      setCurrentPage(clamped);
    },
    [numPages]
  );

  const handleZoomOut = () => {
    setZoom((value) => Math.max(MIN_ZOOM, Number((value - ZOOM_STEP).toFixed(2))));
  };

  const handleZoomIn = () => {
    setZoom((value) => Math.min(MAX_ZOOM, Number((value + ZOOM_STEP).toFixed(2))));
  };

  const handleResetZoom = () => {
    setZoom(1);
  };

  return (
    <div
      role="region"
      aria-label={`Bản xem trước PDF: ${title}`}
      className={`flex w-full flex-col overflow-hidden rounded-2xl border border-border bg-muted ${className}`}
    >
      {/* Toolbar */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-card/95 px-2.5 py-2 backdrop-blur-sm sm:px-4">
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="outline"
            size="icon"
            onClick={() => scrollToPage(currentPage - 1)}
            disabled={loading || currentPage <= 1}
            aria-label="Trang trước"
            className="h-8 w-8 rounded-lg"
          >
            <ChevronLeft className="h-4 w-4" />
          </Button>
          <span className="min-w-[68px] text-center text-xs font-semibold tabular-nums text-foreground">
            {numPages > 0 ? `${currentPage} / ${numPages}` : "—"}
          </span>
          <Button
            type="button"
            variant="outline"
            size="icon"
            onClick={() => scrollToPage(currentPage + 1)}
            disabled={loading || numPages === 0 || currentPage >= numPages}
            aria-label="Trang sau"
            className="h-8 w-8 rounded-lg"
          >
            <ChevronRight className="h-4 w-4" />
          </Button>
        </div>

        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="outline"
            size="icon"
            onClick={handleZoomOut}
            disabled={loading || zoom <= MIN_ZOOM}
            aria-label="Thu nhỏ"
            className="h-8 w-8 rounded-lg"
          >
            <ZoomOut className="h-4 w-4" />
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={handleResetZoom}
            disabled={loading || zoom === 1}
            title="Đặt lại vừa khung"
            className="h-8 min-w-[52px] rounded-lg px-2 text-xs font-semibold tabular-nums"
          >
            {Math.round(zoom * 100)}%
          </Button>
          <Button
            type="button"
            variant="outline"
            size="icon"
            onClick={handleZoomIn}
            disabled={loading || zoom >= MAX_ZOOM}
            aria-label="Phóng to"
            className="h-8 w-8 rounded-lg"
          >
            <ZoomIn className="h-4 w-4" />
          </Button>
        </div>
      </div>

      {/* Scrollable PDF canvas pages */}
      <div
        ref={scrollContainerRef}
        onScroll={handleScroll}
        className="relative flex-1 overflow-auto overscroll-contain px-2 py-3 sm:px-5 sm:py-5"
      >
        {loading && (
          <div className="flex h-full min-h-[320px] flex-col items-center justify-center gap-3 text-muted-foreground">
            <Loader2 className="h-7 w-7 animate-spin text-primary" />
            <span className="text-xs font-semibold">Đang hiển thị các trang PDF...</span>
          </div>
        )}

        {!loading && error && (
          <div className="flex h-full min-h-[320px] flex-col items-center justify-center gap-3 px-4 text-center">
            <AlertCircle className="h-9 w-9 text-warning" />
            <div className="max-w-sm space-y-1">
              <p className="text-sm font-bold text-foreground">Không thể hiển thị PDF trực tiếp</p>
              <p className="text-xs leading-5 text-muted-foreground">{error}</p>
            </div>
            <div className="flex flex-wrap justify-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setReloadKey((value) => value + 1)}
              >
                <RotateCcw className="h-4 w-4" />
                Thử lại
              </Button>
              {onDownload && (
                <Button type="button" size="sm" onClick={onDownload}>
                  Tải tài liệu
                </Button>
              )}
            </div>
          </div>
        )}

        {!loading && !error && pdfDoc && containerWidth > 0 && (
          <div className="flex w-max min-w-full flex-col items-center gap-3 sm:gap-4">
            {Array.from({ length: numPages }, (_, index) => (
              <PdfPageItem
                key={index + 1}
                pdfDoc={pdfDoc}
                pageNumber={index + 1}
                containerWidth={containerWidth}
                zoom={zoom}
                defaultAspectRatio={defaultAspectRatio}
                scrollRootRef={scrollContainerRef}
                registerPageElement={registerPageElement}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
