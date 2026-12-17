const crypto = require("crypto");
const Document = require("../models/Document");

const SHA256_REGEX = /^[a-f0-9]{64}$/;
const MD5_REGEX = /^[a-f0-9]{32}$/;

const normalizeSha256 = (value) => {
  if (typeof value !== "string") return "";
  const cleaned = value.trim().toLowerCase();
  return SHA256_REGEX.test(cleaned) ? cleaned : "";
};

const normalizeEtag = (value) => {
  if (typeof value !== "string") return "";
  const cleaned = value.trim().replace(/^W\//i, "").replace(/^"+|"+$/g, "").toLowerCase();
  return MD5_REGEX.test(cleaned) ? cleaned : "";
};

const computeBufferHashes = (buffer) => {
  if (!Buffer.isBuffer(buffer) || buffer.length === 0) {
    return { fileHash: "", fileEtag: "" };
  }
  return {
    fileHash: crypto.createHash("sha256").update(buffer).digest("hex"),
    fileEtag: crypto.createHash("md5").update(buffer).digest("hex"),
  };
};

const normalizeComparableTitle = (value = "") =>
  String(value || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/đ/gi, "d")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

const titlesStronglyMatch = (left = "", right = "") => {
  const a = normalizeComparableTitle(left);
  const b = normalizeComparableTitle(right);
  if (!a || !b) return false;
  if (a === b) return true;
  if (a.length >= 10 && b.length >= 10 && (a.includes(b) || b.includes(a))) {
    const ratio = Math.min(a.length, b.length) / Math.max(a.length, b.length);
    return ratio >= 0.72;
  }
  return false;
};

const buildHashOrClauses = ({ fileHash, fileEtag }) => {
  const clauses = [];
  const cleanHash = normalizeSha256(fileHash);
  const cleanEtag = normalizeEtag(fileEtag);
  if (cleanHash) clauses.push({ fileHash: cleanHash });
  if (cleanEtag) clauses.push({ fileEtag: cleanEtag });
  return clauses;
};

const serializePublicDocumentSummary = (doc) => ({
  id: String(doc._id),
  _id: String(doc._id),
  title: doc.title || "Tài liệu StudyHub",
  subjectName: doc.subjectName || "Khác",
  fileType: String(doc.fileType || "").toUpperCase(),
  uploaderName: doc.uploaderId?.name || "Thành viên StudyHub",
  createdAt: doc.createdAt || null,
});

const findExactApprovedDuplicate = async ({ fileHash, fileEtag, excludeDocId } = {}) => {
  const clauses = buildHashOrClauses({ fileHash, fileEtag });
  if (!clauses.length) return null;

  const query = {
    status: "approved",
    $or: clauses,
    ...(excludeDocId ? { _id: { $ne: excludeDocId } } : {}),
  };

  return Document.findOne(query)
    .populate("uploaderId", "name")
    .select("title subjectName fileType uploaderId createdAt variantGroupId")
    .lean();
};

const findDuplicateSignals = async ({
  fileHash,
  fileEtag,
  title,
  subjectId,
  subjectName,
  fileType,
  uploaderId,
  excludeDocId,
  skipTitleCheck = false,
} = {}) => {
  const clauses = buildHashOrClauses({ fileHash, fileEtag });

  if (clauses.length > 0) {
    const hashQuery = {
      status: { $in: ["approved", "pending"] },
      $or: clauses,
      ...(excludeDocId ? { _id: { $ne: excludeDocId } } : {}),
    };

    const matches = await Document.find(hashQuery)
      .populate("uploaderId", "name")
      .select("title subjectName fileType status uploaderId createdAt fileHash fileEtag")
      .sort({ status: 1, createdAt: 1 })
      .lean();

    const approvedMatch = matches.find((doc) => doc.status === "approved");
    if (approvedMatch) {
      return {
        blocked: true,
        warning: false,
        status: "approved",
        code: "DUPLICATE_APPROVED_DOCUMENT",
        message: `Tài liệu có nội dung giống hệt này đã tồn tại trên StudyHub ("${approvedMatch.title}").`,
        existingDocument: serializePublicDocumentSummary(approvedMatch),
        variantSuggestion: null,
        similarTitleWarning: null,
      };
    }

    const ownPending = uploaderId
      ? matches.find(
          (doc) =>
            doc.status === "pending" &&
            String(doc.uploaderId?._id || doc.uploaderId || "") === String(uploaderId)
        )
      : null;

    if (ownPending) {
      return {
        blocked: true,
        warning: false,
        status: "own_pending",
        code: "DUPLICATE_OWN_PENDING_DOCUMENT",
        message: `Bạn đã gửi tệp này trước đó ("${ownPending.title}") và tài liệu đang chờ ban quản trị kiểm duyệt.`,
        existingDocument: serializePublicDocumentSummary(ownPending),
        variantSuggestion: null,
        similarTitleWarning: null,
      };
    }

    const otherPending = matches.find((doc) => doc.status === "pending");
    if (otherPending) {
      return {
        blocked: false,
        warning: true,
        status: "other_pending",
        code: "DUPLICATE_OTHER_PENDING_DOCUMENT",
        message:
          "Một tệp có nội dung giống hệt hiện đang chờ ban quản trị kiểm duyệt. Bạn vẫn có thể gửi nếu muốn bổ sung tiêu đề hoặc mô tả chi tiết hơn.",
        existingDocument: null,
        variantSuggestion: null,
        similarTitleWarning: null,
      };
    }
  }

  let variantSuggestion = null;
  let similarTitleWarning = null;

  const cleanTitle = typeof title === "string" ? title.trim() : "";
  const cleanSubjectName = typeof subjectName === "string" ? subjectName.trim() : "";
  const normalizedType = String(fileType || "").trim().toUpperCase();

  if (!skipTitleCheck && cleanTitle.length >= 3 && (subjectId || cleanSubjectName)) {
    const subjectQuery = subjectId
      ? { subjectId, status: "approved" }
      : { subjectName: cleanSubjectName, status: "approved" };

    const candidates = await Document.find(subjectQuery)
      .populate("uploaderId", "name")
      .select("title subjectName fileType variantGroupId uploaderId createdAt")
      .sort({ createdAt: -1 })
      .limit(200)
      .lean();

    const matchedDocs = candidates.filter((doc) => titlesStronglyMatch(doc.title, cleanTitle));
    if (matchedDocs.length > 0) {
      const primary = matchedDocs[0];
      const groupId = String(primary.variantGroupId || primary._id);
      const sameGroupDocs = candidates.filter(
        (doc) =>
          String(doc.variantGroupId || doc._id) === groupId ||
          titlesStronglyMatch(doc.title, primary.title)
      );
      const availableFormats = [...new Set(sameGroupDocs.map((doc) => String(doc.fileType || "").toUpperCase()).filter(Boolean))];
      const summary = {
        ...serializePublicDocumentSummary(primary),
        availableFormats,
      };

      if (normalizedType && !availableFormats.includes(normalizedType)) {
        variantSuggestion = {
          ...summary,
          message: `Học phần ${primary.subjectName} đã có bài "${primary.title}" (${availableFormats.join(", ")}). Bạn có muốn gắn tệp ${normalizedType} này làm định dạng bổ sung cho bài đó không?`,
        };
      } else {
        similarTitleWarning = {
          ...summary,
          message: `Học phần ${primary.subjectName} đã có bài cùng tên "${primary.title}" (${availableFormats.join(", ")}). Hãy kiểm tra trước để tránh đăng trùng nội dung.`,
        };
      }
    }
  }

  return {
    blocked: false,
    warning: Boolean(similarTitleWarning),
    status: "ok",
    code: null,
    message: "",
    existingDocument: null,
    variantSuggestion,
    similarTitleWarning,
  };
};

const attachAdminDuplicateSignals = async (documents = []) => {
  if (!Array.isArray(documents) || documents.length === 0) return documents;

  const pendingDocs = documents.filter((doc) => doc.status === "pending");
  if (pendingDocs.length === 0) return documents;

  const approvedDocs = await Document.find({ status: "approved" })
    .select("title subjectName fileType fileHash fileEtag")
    .lean();

  const approvedByHash = new Map();
  const approvedByEtag = new Map();
  const approvedBySubjectTitle = new Map();

  for (const doc of approvedDocs) {
    if (doc.fileHash && !approvedByHash.has(doc.fileHash)) {
      approvedByHash.set(doc.fileHash, doc);
    }
    if (doc.fileEtag && !approvedByEtag.has(doc.fileEtag)) {
      approvedByEtag.set(doc.fileEtag, doc);
    }
    const key = `${String(doc.subjectName || "").trim().toLowerCase()}::${normalizeComparableTitle(doc.title)}`;
    if (key && !approvedBySubjectTitle.has(key)) {
      approvedBySubjectTitle.set(key, doc);
    }
  }

  const pendingByHash = new Map();
  const pendingByEtag = new Map();
  for (const doc of pendingDocs) {
    const docId = String(doc._id || doc.id);
    if (doc.fileHash) {
      const list = pendingByHash.get(doc.fileHash) || [];
      list.push(docId);
      pendingByHash.set(doc.fileHash, list);
    }
    if (doc.fileEtag) {
      const list = pendingByEtag.get(doc.fileEtag) || [];
      list.push(docId);
      pendingByEtag.set(doc.fileEtag, list);
    }
  }

  return documents.map((doc) => {
    if (doc.status !== "pending") return doc;

    const docId = String(doc._id || doc.id);
    const exactApproved =
      (doc.fileHash && approvedByHash.get(doc.fileHash)) ||
      (doc.fileEtag && approvedByEtag.get(doc.fileEtag)) ||
      null;

    if (exactApproved) {
      return {
        ...doc,
        duplicateSignal: {
          kind: "approved_exact",
          severity: "high",
          label: "Trùng tệp đã duyệt",
          detail: `Nội dung giống hệt bài đã duyệt "${exactApproved.title}" (${exactApproved.fileType}).`,
          matchedId: String(exactApproved._id),
          matchedTitle: exactApproved.title,
        },
      };
    }

    const peerIds = new Set([
      ...(doc.fileHash ? pendingByHash.get(doc.fileHash) || [] : []),
      ...(doc.fileEtag ? pendingByEtag.get(doc.fileEtag) || [] : []),
    ]);
    peerIds.delete(docId);

    if (peerIds.size > 0) {
      return {
        ...doc,
        duplicateSignal: {
          kind: "pending_exact",
          severity: "medium",
          label: `Trùng ${peerIds.size} bài chờ duyệt`,
          detail: `Có ${peerIds.size} bài chờ duyệt khác mang đúng nội dung tệp này. Nên chọn duyệt 1 bản tiêu đề/mô tả tốt nhất.`,
          matchedIds: [...peerIds],
          count: peerIds.size,
        },
      };
    }

    const titleKey = `${String(doc.subjectName || "").trim().toLowerCase()}::${normalizeComparableTitle(doc.title)}`;
    const similarApproved = approvedBySubjectTitle.get(titleKey);
    if (similarApproved && String(similarApproved.fileType || "").toUpperCase() === String(doc.fileType || "").toUpperCase()) {
      return {
        ...doc,
        duplicateSignal: {
          kind: "approved_similar_title",
          severity: "low",
          label: "Trùng tên bài đã duyệt",
          detail: `Cùng học phần và tiêu đề với bài "${similarApproved.title}" (${similarApproved.fileType}) đã duyệt.`,
          matchedId: String(similarApproved._id),
          matchedTitle: similarApproved.title,
        },
      };
    }

    return doc;
  });
};

module.exports = {
  attachAdminDuplicateSignals,
  computeBufferHashes,
  findDuplicateSignals,
  findExactApprovedDuplicate,
  normalizeComparableTitle,
  normalizeEtag,
  normalizeSha256,
  titlesStronglyMatch,
};
