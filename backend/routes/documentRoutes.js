const express = require("express");
const router = express.Router();
const upload = require("../middleware/uploadDocument");
const {
  checkDuplicateDocument,
  presignDocumentUpload,
  completeDocumentUpload,
  uploadDocument,
  getDocuments,
  getDocumentById,
  getDocumentDownloadUrl,
  getDocumentVariants,
  getDocumentStats,
  getMyDocuments,
  resubmitMyDocument,
  deleteMyDocument,
  updateDocumentStatus,
  incrementView,
  incrementDownload,
  previewDocument,
  getSearchSuggestions,
} = require("../controllers/documentController");
const { authenticateToken, optionalAuthenticateToken, authorizeRoles } = require("../middleware/auth");
const { uploadsAvailability } = require("../middleware/systemAvailability");

router.post(
  "/check-duplicate",
  authenticateToken,
  uploadsAvailability,
  checkDuplicateDocument
);

router.post(
  "/upload/presign",
  authenticateToken,
  uploadsAvailability,
  presignDocumentUpload
);

router.post(
  "/upload/complete",
  authenticateToken,
  uploadsAvailability,
  completeDocumentUpload
);

router.post(
  "/upload",
  authenticateToken,
  uploadsAvailability,
  (req, res, next) => {
    upload.single("file")(req, res, (error) => {
      if (!error) return next();
      const status = error.code === "LIMIT_FILE_SIZE" ? 413 : 400;
      const message = error.code === "LIMIT_FILE_SIZE"
        ? "Dung lượng tệp tối đa là 25MB"
        : error.message || "Không thể đọc tệp tải lên";
      return res.status(status).json({ message });
    });
  },
  uploadDocument
);

router.get("/stats", getDocumentStats);
router.get("/my", authenticateToken, getMyDocuments);
router.get("/suggestions", getSearchSuggestions);
router.get("/", getDocuments);
router.get("/:id/variants", getDocumentVariants);
router.get("/:id/download-url", optionalAuthenticateToken, getDocumentDownloadUrl);
router.get("/:id/preview", optionalAuthenticateToken, previewDocument);
router.get("/:id", optionalAuthenticateToken, getDocumentById);

// public endpoints to increment counters
router.post("/:id/view", optionalAuthenticateToken, incrementView);
router.post("/:id/download", optionalAuthenticateToken, incrementDownload);

router.put(
  "/:id/resubmit",
  authenticateToken,
  uploadsAvailability,
  (req, res, next) => {
    const contentType = String(req.headers["content-type"] || "").toLowerCase();
    if (!contentType.includes("multipart/form-data")) return next();
    upload.single("file")(req, res, (error) => {
      if (!error) return next();
      const status = error.code === "LIMIT_FILE_SIZE" ? 413 : 400;
      const message = error.code === "LIMIT_FILE_SIZE"
        ? "Dung lượng tệp tối đa là 25MB"
        : error.message || "Không thể đọc tệp tải lên";
      return res.status(status).json({ message });
    });
  },
  resubmitMyDocument
);

router.delete("/:id", authenticateToken, deleteMyDocument);

router.put(
  "/:id/status",
  authenticateToken,
  authorizeRoles("admin"),
  updateDocumentStatus
);

module.exports = router;
