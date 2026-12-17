import { API_URL } from "@/lib/api";
import { useCallback, useState, useEffect, useMemo } from "react";
import { useNavigate, useSearchParams, useLocation } from "react-router-dom";
import { Search, UploadCloud, ChevronDown, ArrowUpDown, FileText } from "lucide-react";
import DocumentCard from "@/components/DocumentCard";
import SubjectFilter from "@/components/SubjectFilter";
import ReportModal from "@/components/ReportModal";
import UploadModal from "@/components/UploadModal";
import "./Library.css";
import SearchAutocomplete from "@/components/SearchAutocomplete";
import AdvancedSearch from "@/components/AdvancedSearch";
import Pagination from "@/components/Pagination";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { readSearchParams, updateSearchParams, searchRequestParams, SEARCH_DEFAULTS } from "@/lib/library-search";
import { interactionHeaders } from "@/lib/interaction";


const normalizeDocument = (doc) => ({
  id: doc._id || doc.id,
  title: doc.title || "Tài liệu chưa có tiêu đề",
  subject: doc.subjectName || doc.subjectId?.name || "Khác",
  views: doc.viewCount || 0,
  downloads: doc.downloadCount || 0,
  rating: doc.avgRating || 0,
  type: (doc.fileType || "PDF").toString().toUpperCase(),
  uploader: doc.uploaderId?.name || "Thành viên StudyHub",
  isVerified: doc.status === "approved",
  size: doc.fileSize ? `${(doc.fileSize / 1024 / 1024).toFixed(1)} MB` : null,
  fileUrl: doc.fileUrl,
  createdAt: doc.createdAt,
  fileAvailable: doc.fileAvailable,
  fileIssue: doc.fileIssue || "",
  variantCount: doc.variantCount || 1,
  availableFormats: doc.availableFormats || [doc.fileType || "FILE"],
});

export default function Home({ onOpenAuth, user, uploadsEnabled = true }) {
  const navigate = useNavigate();
  const [urlParams] = useSearchParams();
  const location = useLocation();
  const filters = useMemo(() => readSearchParams(urlParams), [urlParams]);
  const searchQuery = filters.q;
  const selectedSubject = filters.subject;
  const sortBy = filters.sort;
  const updateSearch = useCallback((updates) => {
    const next = updateSearchParams(location.search, updates);
    navigate({ pathname: location.pathname, search: next.toString(), hash: location.hash }, { replace: true, preventScrollReset: true });
  }, [navigate, location]);
  const setSearchQuery = value => updateSearch({ q: value });
  const setSelectedSubject = value => updateSearch({ subject: value });
  const hasFilters = Object.entries(filters).some(([key, value]) =>
    !["sort", "match", "searchIn"].includes(key) && value !== SEARCH_DEFAULTS[key]
  );
  const clearFilters = () => updateSearch(SEARCH_DEFAULTS);
  const [openFaqIndex, setOpenFaqIndex] = useState(0);
  const [reportModalOpen, setReportModalOpen] = useState(false);
  const [uploadModalOpen, setUploadModalOpen] = useState(false);
  const [activeDocForReport, setActiveDocForReport] = useState(null);
  const [documents, setDocuments] = useState([]);
  const [loadingDocs, setLoadingDocs] = useState(true);
  const [documentError, setDocumentError] = useState("");
  const [catalog, setCatalog] = useState([]);
  const [pagination, setPagination] = useState({ total: 0, totalPages: 0 });

  const [reloadKey, setReloadKey] = useState(0);
  const [loadedRequestKey, setLoadedRequestKey] = useState('');
  const queryKey = JSON.stringify(filters);
  const page = Math.min(100000, Math.max(1, parseInt(urlParams.get('page'), 10) || 1));
  const requestKey = JSON.stringify([queryKey, page, reloadKey]);
  const isSearching = loadingDocs || loadedRequestKey !== requestKey;

  const fetchApprovedDocuments = useCallback(async (signal) => {
    setLoadingDocs(true);
    setDocumentError("");
    try {
      const params = searchRequestParams(JSON.parse(queryKey), page);
      const response = await fetch(`${API_URL}/documents?${params}`, { signal });
      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.message || "Không thể tải tài liệu");
      }

      if (signal.aborted) return;
      setDocuments(
        Array.isArray(data.items)
          ? data.items.map(normalizeDocument)
          : []
      );
      setPagination({ total: data.total || 0, totalPages: data.totalPages || 0 });
    } catch (error) {
      if (!signal.aborted) {
        setDocumentError(error.message || "Không thể kết nối đến thư viện");
        setDocuments([]);
      }
    } finally {
      if (!signal.aborted) { setLoadingDocs(false); setLoadedRequestKey(requestKey); }
    }
  }, [queryKey, page, requestKey]);

  useEffect(() => {
    const controller = new AbortController();
    const timerId = window.setTimeout(() => {
      void fetchApprovedDocuments(controller.signal);
    }, 300);
    return () => { window.clearTimeout(timerId); controller.abort(); };
  }, [fetchApprovedDocuments, reloadKey]);

  useEffect(() => {
    const handleServerReady = () => {
      setReloadKey((value) => value + 1);
    };
    window.addEventListener("studyhubServerReady", handleServerReady);
    return () => window.removeEventListener("studyhubServerReady", handleServerReady);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    const fetchOverview = async () => {
      try {
        const response = await fetch(API_URL + "/subjects", { signal: controller.signal });
        if (!response.ok) return;
        const data = await response.json();
        if (!controller.signal.aborted) setCatalog(data.subjects || []);
      } catch {
        // Document search stays available if the subject catalog fails.
      }
    };
    void fetchOverview();
    return () => controller.abort();
  }, [reloadKey]);

  const handleUploadClick = () => {
    if (!uploadsEnabled) return;
    if (!user) {
      onOpenAuth?.("login");
    } else {
      setUploadModalOpen(true);
    }
  };

  const handleReportClick = (doc) => {
    if (!user) {
      onOpenAuth?.("login");
    } else {
      setActiveDocForReport(doc);
      setReportModalOpen(true);
    }
  };

  const handleViewDoc = (doc) => {
    if (!doc?.id) return;

    void fetch(`${API_URL}/documents/${doc.id}/view`, { method: "POST", headers: interactionHeaders() }).catch(() => {});
    navigate(`/documents/${doc.id}`);
  };

  const handleNewUploadSuccess = (newDoc) => {
    if (newDoc?.status === "approved") {
      setReloadKey((key) => key + 1);
    }
  };

  const handleSelectSubjectShowcase = (filterKey) => {
    updateSearch({ q: "", subject: filterKey });
    const el = document.getElementById("library-results");
    if (el) {
      el.scrollIntoView({ behavior: "smooth" });
    }
  };

  // Keep the full catalog in advanced search and show only useful shortcuts here.
  const searchSuggestions = catalog.filter(item => item.count > 0 && item.name !== "Khác")
    .sort((a, b) => b.count - a.count).slice(0, 4).map(item => item.name);
  const subjects = ["Tất cả", ...searchSuggestions];
  if (selectedSubject && !subjects.includes(selectedSubject)) subjects.push(selectedSubject);

  // FAQ list
  const faqs = [
    {
      q: "Tải tài liệu trên StudyHub có mất phí không?",
      a: "Bạn có thể tải tài liệu miễn phí để học tập.",
    },
    {
      q: "Tài liệu sau khi tôi đăng tải mất bao lâu để được phê duyệt?",
      a: "Thời gian duyệt tùy vào số bài đang chờ. Bạn có thể theo dõi trạng thái trong hồ sơ và nhận thông báo khi có kết quả.",
    },
    {
      q: "StudyHub hỗ trợ những định dạng tệp tin nào?",
      a: "Nền tảng hỗ trợ PDF (.pdf), Word (.docx), PowerPoint (.pptx), Excel (.xlsx) và văn bản (.txt). Tệp được kiểm tra định dạng trước khi chuyển đến quản trị viên kiểm duyệt.",
    },
    {
      q: "Làm thế nào nếu tôi phát hiện tài liệu có nội dung sai lệch hoặc lỗi?",
      a: "Tại trang chi tiết của mỗi tài liệu, bạn chỉ cần bấm nút 'Báo cáo' ở góc tác vụ và chọn lý do. Đội ngũ kiểm duyệt sẽ tiếp nhận và xử lý phản hồi.",
    },
  ];

  return (
    <div className="home-page">
      <section className="home-library" id="featured" aria-labelledby="library-title">
        <div className="library-intro">
          <div>
            <h1 id="library-title">Thư viện học liệu</h1>
            <p>Tìm đề cương, bài giảng và đề thi theo học phần.</p>
            <SearchAutocomplete variant="hero" label="Tìm kiếm tài liệu" value={searchQuery} onChange={setSearchQuery} filters={filters} popularSubjects={searchSuggestions} onSelectSubject={handleSelectSubjectShowcase} onSelectDocument={id => handleViewDoc({ id })} onSubmit={() => document.getElementById('library-results')?.scrollIntoView({ behavior: 'smooth' })} />
          </div>
          <svg viewBox="0 0 290 164" aria-hidden="true" className="library-books" fill="none" stroke="var(--illustration-ink)" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 150H279" />
            <g transform="translate(38 6)">
              <rect y="26" width="33" height="117" rx="5" fill="var(--pastel-mint)" />
              <path d="M1 39h31M1 43h31M1 127h31M16 58v34" />
              <rect x="34" y="4" width="45" height="139" rx="5" fill="var(--pastel-lavender)" />
              <rect x="43" y="17" width="27" height="48" rx="2" fill="var(--illustration-paper)" />
              <path d="M52 25v32M60 25v18M35 124h43M35 132h43" />
              <rect x="80" y="36" width="24" height="107" rx="4" fill="var(--illustration-paper)" />
              <path d="M81 48h22M81 119h22M81 128h22" />
              <g transform="translate(105 132) rotate(20)">
                <rect y="-133" width="34" height="133" rx="4" fill="#efa4bb" />
                <path d="M1-117h32M1-111h32M17-96v42M1-16h32" />
                <circle cx="17" cy="-31" r="5" fill="white" />
              </g>
              <path d="M143 143h75q-9-11 0-24h-75q-17 11 0 24Z" fill="var(--illustration-paper)" />
              <path d="M218 119h-75q-17 11 0 24h75" strokeWidth="5" stroke="#468371"/>
              <path d="M152 130h51M162 135h40" strokeWidth="1.3"/>
              <path d="M186 39q0 18-14 18 14 0 14 17 0-17 14-17-14 0-14-18Z" fill="#fac661"/>
            </g>
          </svg>
        </div>
        <div className="library-tools">
          {subjects.length > 1 ? (
            <SubjectFilter subjects={subjects} selectedSubject={selectedSubject} onSelectSubject={setSelectedSubject} />
          ) : (
            <button type="button" className="text-link" onClick={() => navigate("/subjects")}>Xem các học phần</button>
          )}
          <AdvancedSearch key={JSON.stringify({ ...filters, q: '', sort: '' })} filters={filters} subjects={catalog.map(subject => subject.name)} onApply={updateSearch} />
        </div>
        <div className="library-search-sort" id="library-results">
          <span className="library-result-count" role="status" aria-live="polite">{isSearching ? "Đang tìm…" : documentError ? "Chưa tải được kết quả" : !hasFilters && !pagination.total ? "Thư viện trống" : `${pagination.total} tài liệu phù hợp`}</span>
          {pagination.total > 1 && <div className="library-sort"><span>Sắp xếp</span><div className="library-sort-control"><ArrowUpDown size={16} aria-hidden="true" /><Select value={sortBy} onValueChange={value => updateSearch({ sort: value })}><SelectTrigger aria-label="Sắp xếp tài liệu" className="library-sort-trigger"><SelectValue /></SelectTrigger><SelectContent className="library-sort-menu"><SelectItem value="latest">Mới nhất</SelectItem><SelectItem value="popular">Tải nhiều nhất</SelectItem><SelectItem value="rating">Đánh giá cao</SelectItem></SelectContent></Select></div></div>}
        </div>
        {isSearching ? (
          <div className="document-grid">
            {[1, 2, 3].map(item => <div className="document-skeleton" key={item}><div /><span /><span /></div>)}
          </div>
        ) : documentError ? (
          <div className="paper-empty" role="alert">
            <FileText size={35} /><h3>Thư viện chưa tải được</h3><p>{documentError}</p>
            <button type="button" className="paper-button" onClick={() => setReloadKey(key => key + 1)}>Thử lại</button>
          </div>
        ) : documents.length > 0 ? (
          <div className="document-grid">
            {documents.map(doc => <DocumentCard key={doc.id} doc={doc} onReport={handleReportClick} onView={handleViewDoc} />)}
          </div>
        ) : (
          <div className="paper-empty">
            {hasFilters ? <Search size={35} /> : <FileText size={35} />}
            <h3>{hasFilters ? "Không tìm thấy tài liệu phù hợp" : "Chưa có tài liệu được duyệt"}</h3>
            <p>{hasFilters ? "Thử từ khóa khác hoặc xóa bộ lọc." : "Tài liệu sẽ xuất hiện ở đây sau khi được kiểm duyệt."}</p>
            <div>
              {hasFilters && <button type="button" className="paper-button" onClick={clearFilters}>Xóa bộ lọc</button>}
              {uploadsEnabled && <button type="button" className="paper-button paper-button-primary" onClick={handleUploadClick}>Đăng tài liệu</button>}
            </div>
          </div>
        )}
        {!isSearching && !documentError && pagination.total > 0 && <Pagination label="Phân trang thư viện" itemLabel="tài liệu" page={page} total={pagination.total} totalPages={pagination.totalPages} pageSize={12} onPageChange={nextPage => { updateSearch({ page: nextPage }); document.getElementById("featured")?.scrollIntoView({ behavior: "smooth" }); }} />}
      </section>

      <section className="library-share" id="how-it-works">
        <div><h2>Chia sẻ tài liệu với lớp</h2><p>Chọn học phần và gửi tệp tối đa 100 MB. Bài sẽ xuất hiện trong thư viện sau khi được duyệt.</p></div>
        {uploadsEnabled && documents.length > 0 && (
          <button type="button" className="paper-button paper-button-primary" onClick={handleUploadClick}><UploadCloud size={19} />Đăng tài liệu</button>
        )}
      </section>

      <section className="home-faq" id="faq"><h2>Câu hỏi thường gặp</h2><div className="faq-list">{faqs.map((faq, index) => <article className={openFaqIndex === index ? "faq-item is-open" : "faq-item"} key={faq.q}><button type="button" aria-expanded={openFaqIndex === index} aria-controls={`faq-answer-${index}`} onClick={() => setOpenFaqIndex(openFaqIndex === index ? -1 : index)}><span>{faq.q}</span><ChevronDown size={19} /></button>{openFaqIndex === index && <p id={`faq-answer-${index}`}>{faq.a}</p>}</article>)}</div></section>

      <ReportModal isOpen={reportModalOpen} onClose={() => { setReportModalOpen(false); setActiveDocForReport(null); }} document={activeDocForReport} />
      <UploadModal isOpen={uploadModalOpen} onClose={() => setUploadModalOpen(false)} onUploadSuccess={handleNewUploadSuccess} />
    </div>
  );
}
