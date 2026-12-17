const crypto = require("crypto");
const path = require("path");
const jwt = require("jsonwebtoken");
const cloudinary = require("../config/cloudinary");
const r2Storage = require("../config/r2Storage");
const Document = require("../models/Document");
const DocumentDownload = require("../models/DocumentDownload");
const mongoose = require("mongoose");
const { buildPublicDocumentQuery, searchPattern } = require("../utils/documentQuery");
const { resolveSubject } = require("../utils/resolveSubject");
const { removeDocument } = require("../utils/removeDocument");
const { applyModerationNote } = require("../utils/moderationNote");
const { deleteDocumentPhysicalFile } = require("../utils/fileCleanup");
const {
  validateDocumentFile,
  validateDocumentHeaderSample,
  validateDocumentMetadata,
} = require("../utils/documentFileValidation");
const {
  computeBufferHashes,
  findDuplicateSignals,
  findExactApprovedDuplicate,
  normalizeEtag,
  normalizeSha256,
} = require("../utils/duplicateDetection");
const { checkDocumentSource, saveBufferToGridFs } = require("../utils/documentStorage");
const {
  sendDocumentPreviewError,
  sendSafeDocumentPreview,
} = require("../utils/safeDocumentPreview");
const {
  notifyDocumentStatus,
  notifyDocumentSubmitted,
  notifyFollowersOfNewDocument,
} = require("../utils/notificationService");
const { claimInteraction } = require("../utils/trackDocumentInteraction");

const getInteractionSession = (req) => {
  if (!req?.headers) return null;
  if (req.user?._id) return `user:${req.user._id}`;
  // For anonymous visitors, prefer the network/browser fingerprint so clearing
  // localStorage on every refresh does not create a fresh view identity.
  if (req.ip) return `${req.ip}:${req.headers["user-agent"] || ""}`;
  const explicit = req.headers["x-studyhub-session"];
  if (explicit) return explicit;
  return `${req.ip || "anonymous"}:${req.headers["user-agent"] || ""}`;
};

const isDocumentOwner = (document, user) => Boolean(
  document?.uploaderId && user?._id &&
  String(document.uploaderId?._id || document.uploaderId) === String(user._id)
);

const sanitizeFileName = (name = "") => {
  const extension = path.extname(name || "");
  const baseName = path.basename(name, extension).trim();
  const normalized = baseName
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9_-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "") || "document";

  return `${normalized}${extension}`;
};

const getRequestBaseUrl = (req) =>
  String(process.env.BASE_URL || process.env.RENDER_EXTERNAL_URL || `${req.protocol}://${req.get("host")}`).replace(/\/$/, "");

const saveToGridFs = async (file, req) => {
  const storedFile = await saveBufferToGridFs(file);
  return {
    fileUrl: `${getRequestBaseUrl(req)}/api/files/${storedFile.storageKey}`,
    storageProvider: "gridfs",
    storageKey: storedFile.storageKey,
  };
};

const buildR2StorageKey = (originalName = "document") =>
  `documents/${Date.now()}-${crypto.randomBytes(6).toString("hex")}-${sanitizeFileName(originalName)}`;

const buildR2DocumentFileUrl = (req, docId) =>
  `${getRequestBaseUrl(req)}/api/files/doc/${docId}`;

const validateSubmissionMetadata = async ({ body, fileType }) => {
  const { title: submittedTitle, description: submittedDescription, subjectId, subjectName, tags, variantOf } = body || {};

  let variantRoot = null;
  if (variantOf) {
    if (!mongoose.isObjectIdOrHexString(variantOf)) {
      const error = new Error("Tài liệu gốc không hợp lệ");
      error.status = 400;
      throw error;
    }
    const targetDocument = await Document.findOne({ _id: variantOf, status: "approved" });
    if (!targetDocument) {
      const error = new Error("Tài liệu gốc không còn công khai");
      error.status = 404;
      throw error;
    }
    const rootId = targetDocument.variantGroupId || targetDocument._id;
    variantRoot = targetDocument.variantGroupId
      ? await Document.findById(rootId)
      : targetDocument;
    if (!variantRoot) {
      const error = new Error("Nhóm tài liệu gốc không còn khả dụng");
      error.status = 409;
      throw error;
    }
  }

  const title = variantRoot?.title || submittedTitle;
  const description = variantRoot?.description || submittedDescription;
  const finalTags = variantRoot?.tags || tags;
  if (typeof title !== "string" || !title.trim() || title.trim().length > 200) {
    const error = new Error("Tiêu đề phải từ 1 đến 200 ký tự");
    error.status = 400;
    throw error;
  }
  if (description !== undefined && (typeof description !== "string" || description.length > 10000)) {
    const error = new Error("Mô tả tối đa 10.000 ký tự");
    error.status = 400;
    throw error;
  }
  const subject = variantRoot
    ? { subjectId: variantRoot.subjectId, subjectName: variantRoot.subjectName }
    : await resolveSubject(subjectId, subjectName);
  const parsedTags = Array.isArray(finalTags) ? finalTags : typeof finalTags === "string" ? finalTags.split(",") : [];
  if (parsedTags.length > 20 || parsedTags.some((tag) => typeof tag !== "string" || tag.length > 80)) {
    const error = new Error("Tối đa 20 từ khóa, mỗi từ khóa tối đa 80 ký tự");
    error.status = 400;
    throw error;
  }

  if (variantRoot && fileType) {
    const groupId = variantRoot.variantGroupId || variantRoot._id;
    const duplicateFormat = await Document.exists({
      $and: [
        { $or: [{ _id: groupId }, { variantGroupId: groupId }] },
        { fileType },
        { status: { $ne: "rejected" } },
      ],
    });
    if (duplicateFormat) {
      const error = new Error(`Tài liệu này đã có bản ${fileType}. Hãy chọn tài liệu mới nếu đây là nội dung khác.`);
      error.status = 409;
      error.code = "DOCUMENT_FORMAT_EXISTS";
      throw error;
    }
  }

  return {
    variantRoot,
    title: title.trim(),
    description: description?.trim() || "",
    subject,
    tags: [...new Set(parsedTags.map((tag) => tag.trim()).filter(Boolean))],
  };
};

exports.checkDuplicateDocument = async (req, res) => {
  try {
    const { fileHash, fileName, fileType, title, subjectId, subjectName, variantOf, excludeDocId } = req.body || {};
    const normalizedHash = normalizeSha256(fileHash);
    const derivedType = fileType
      ? String(fileType).trim().toUpperCase()
      : typeof fileName === "string" && fileName.includes(".")
        ? fileName.split(".").pop().trim().toUpperCase()
        : "";
    const safeExcludeId = mongoose.isObjectIdOrHexString(excludeDocId) ? excludeDocId : undefined;

    const signals = await findDuplicateSignals({
      fileHash: normalizedHash,
      title,
      subjectId,
      subjectName,
      fileType: derivedType,
      uploaderId: req.user?._id,
      excludeDocId: safeExcludeId,
      skipTitleCheck: Boolean(variantOf || safeExcludeId),
    });

    return res.json(signals);
  } catch (error) {
    return res.status(500).json({
      message: "Không thể kiểm tra trùng lặp tài liệu",
      error: error.message,
    });
  }
};

exports.presignDocumentUpload = async (req, res) => {
  try {
    const { fileName, contentType, fileSize, fileHash, excludeDocId } = req.body || {};
    const normalizedHash = normalizeSha256(fileHash);
    const safeExcludeId = mongoose.isObjectIdOrHexString(excludeDocId) ? excludeDocId : undefined;

    if (normalizedHash) {
      const duplicateCheck = await findDuplicateSignals({
        fileHash: normalizedHash,
        uploaderId: req.user?._id,
        excludeDocId: safeExcludeId,
        skipTitleCheck: true,
      });
      if (duplicateCheck.blocked) {
        return res.status(409).json({
          message: duplicateCheck.message,
          code: duplicateCheck.code,
          existingDocument: duplicateCheck.existingDocument,
        });
      }
    }

    if (!r2Storage.isConfigured) {
      return res.json({
        mode: "proxy",
        maxFileSize: 25 * 1024 * 1024,
      });
    }

    if (typeof fileName !== "string" || !fileName.trim()) {
      return res.status(400).json({ message: "Thiếu tên tệp tải lên" });
    }
    const numericSize = Number(fileSize);
    if (!Number.isFinite(numericSize) || numericSize <= 0) {
      return res.status(400).json({ message: "Tệp rỗng hoặc không đọc được" });
    }
    if (numericSize > r2Storage.MAX_DIRECT_UPLOAD_SIZE) {
      return res.status(413).json({ message: "Dung lượng tệp tối đa là 100MB" });
    }

    const fileMeta = validateDocumentMetadata(fileName.trim(), contentType);
    if (!fileMeta.valid) {
      return res.status(400).json({ message: fileMeta.message });
    }

    await validateSubmissionMetadata({ body: req.body, fileType: fileMeta.fileType });

    const storageKey = buildR2StorageKey(fileName.trim());
    const uploadUrl = await r2Storage.createPresignedUploadUrl({
      storageKey,
      contentType: fileMeta.contentType,
      expiresIn: 600,
    });

    const uploadToken = jwt.sign(
      {
        purpose: "r2-upload",
        uploaderId: String(req.user._id),
        storageKey,
        fileName: fileName.trim(),
        contentType: fileMeta.contentType,
        fileType: fileMeta.fileType,
        ...(normalizedHash ? { fileHash: normalizedHash } : {}),
      },
      process.env.JWT_SECRET,
      { expiresIn: "15m" }
    );

    return res.json({
      mode: "direct",
      uploadUrl,
      uploadToken,
      storageKey,
      contentType: fileMeta.contentType,
      maxFileSize: r2Storage.MAX_DIRECT_UPLOAD_SIZE,
    });
  } catch (error) {
    return res.status(error.status || 500).json({
      message: error.status ? error.message : "Không thể khởi tạo phiên tải lên đám mây",
      ...(error.code ? { code: error.code } : {}),
    });
  }
};

exports.completeDocumentUpload = async (req, res) => {
  let storedSource = null;
  let saved = false;
  try {
    if (!r2Storage.isConfigured) {
      return res.status(503).json({ message: "Kho lưu trữ Cloudflare R2 chưa được cấu hình" });
    }

    const { uploadToken } = req.body || {};
    if (typeof uploadToken !== "string" || !uploadToken.trim()) {
      return res.status(400).json({ message: "Thiếu mã xác nhận tải lên" });
    }

    let tokenPayload;
    try {
      tokenPayload = jwt.verify(uploadToken, process.env.JWT_SECRET);
    } catch {
      return res.status(400).json({ message: "Phiên tải lên đã hết hạn hoặc không hợp lệ. Vui lòng thử lại." });
    }

    if (
      tokenPayload?.purpose !== "r2-upload" ||
      String(tokenPayload.uploaderId) !== String(req.user?._id) ||
      !tokenPayload.storageKey
    ) {
      return res.status(403).json({ message: "Phiên tải lên không thuộc tài khoản hiện tại" });
    }

    const storageProvider = r2Storage.getStorageProviderName();
    storedSource = {
      storageProvider,
      storageKey: tokenPayload.storageKey,
    };

    const head = await r2Storage.headR2Object(tokenPayload.storageKey);
    if (!head.contentLength || head.contentLength <= 0) {
      return res.status(400).json({ message: "Tệp rỗng hoặc chưa tải lên hoàn tất" });
    }
    if (head.contentLength > r2Storage.MAX_DIRECT_UPLOAD_SIZE) {
      return res.status(413).json({ message: "Dung lượng tệp vượt quá giới hạn 100MB" });
    }

    const headerSample = await r2Storage.readR2ByteRange(
      tokenPayload.storageKey,
      0,
      Math.min(8191, head.contentLength - 1)
    );
    const signatureCheck = validateDocumentHeaderSample(
      tokenPayload.fileName,
      tokenPayload.contentType,
      headerSample
    );
    if (!signatureCheck.valid) {
      return res.status(400).json({ message: signatureCheck.message });
    }

    const fileHash = normalizeSha256(tokenPayload.fileHash);
    const fileEtag = normalizeEtag(head.etag);

    const duplicateCheck = await findDuplicateSignals({
      fileHash,
      fileEtag,
      uploaderId: req.user?._id,
      skipTitleCheck: true,
    });
    if (duplicateCheck.blocked) {
      await deleteDocumentPhysicalFile(storedSource);
      storedSource = null;
      return res.status(409).json({
        message: duplicateCheck.message,
        code: duplicateCheck.code,
        existingDocument: duplicateCheck.existingDocument,
      });
    }

    const submission = await validateSubmissionMetadata({
      body: req.body,
      fileType: signatureCheck.fileType,
    });

    if (submission.variantRoot && !submission.variantRoot.variantGroupId) {
      submission.variantRoot.variantGroupId = submission.variantRoot._id;
      submission.variantRoot.variantFormatKey = submission.variantRoot.fileType;
      await submission.variantRoot.save();
    }

    const docId = new mongoose.Types.ObjectId();
    const doc = new Document({
      _id: docId,
      title: submission.title,
      description: submission.description,
      fileUrl: buildR2DocumentFileUrl(req, docId),
      fileName: tokenPayload.fileName,
      fileType: signatureCheck.fileType,
      fileSize: head.contentLength,
      storageProvider,
      storageKey: tokenPayload.storageKey,
      ...(fileHash ? { fileHash } : {}),
      ...(fileEtag ? { fileEtag } : {}),
      ...submission.subject,
      variantGroupId: submission.variantRoot
        ? (submission.variantRoot.variantGroupId || submission.variantRoot._id)
        : null,
      variantFormatKey: submission.variantRoot ? signatureCheck.fileType : undefined,
      uploaderId: req.user?._id || null,
      tags: submission.tags,
      status: "pending",
    });

    await doc.save();
    saved = true;
    await notifyDocumentSubmitted(doc).catch((notificationError) => {
      console.error("Không thể tạo thông báo tài liệu mới:", notificationError.message);
    });

    return res.status(201).json({
      message: "Upload tài liệu thành công",
      document: doc,
    });
  } catch (error) {
    if (storedSource && !saved) await deleteDocumentPhysicalFile(storedSource);
    if (error.code === 11000) {
      return res.status(409).json({ message: "Định dạng này vừa được người khác thêm vào tài liệu." });
    }
    console.error(error);
    return res.status(error.status || 500).json({
      message: error.status ? error.message : "Lỗi hoàn tất tải lên tài liệu",
      ...(error.code ? { code: error.code } : {}),
    });
  }
};

exports.uploadDocument = async (req, res) => {
  let storedSource;
  let saved = false;
  try {
    const { title: submittedTitle, description: submittedDescription, subjectId, subjectName, tags, variantOf } = req.body;
    const uploaderId = req.user?._id;

    if (!req.file) {
      return res.status(400).json({ message: "Vui lòng chọn file để upload" });
    }

    let variantRoot = null;
    if (variantOf) {
      if (!mongoose.isObjectIdOrHexString(variantOf)) {
        return res.status(400).json({ message: "Tài liệu gốc không hợp lệ" });
      }
      const targetDocument = await Document.findOne({ _id: variantOf, status: "approved" });
      if (!targetDocument) {
        return res.status(404).json({ message: "Tài liệu gốc không còn công khai" });
      }
      const rootId = targetDocument.variantGroupId || targetDocument._id;
      variantRoot = targetDocument.variantGroupId
        ? await Document.findById(rootId)
        : targetDocument;
      if (!variantRoot) {
        return res.status(409).json({ message: "Nhóm tài liệu gốc không còn khả dụng" });
      }
    }

    const title = variantRoot?.title || submittedTitle;
    const description = variantRoot?.description || submittedDescription;
    const finalTags = variantRoot?.tags || tags;
    if (typeof title !== "string" || !title.trim() || title.trim().length > 200) {
      return res.status(400).json({
        message: "Tiêu đề phải từ 1 đến 200 ký tự",
      });
    }
    if (description !== undefined && (typeof description !== "string" || description.length > 10000)) {
      return res.status(400).json({ message: "Mô tả tối đa 10.000 ký tự" });
    }
    const subject = variantRoot
      ? { subjectId: variantRoot.subjectId, subjectName: variantRoot.subjectName }
      : await resolveSubject(subjectId, subjectName);
    const parsedTags = Array.isArray(finalTags) ? finalTags : typeof finalTags === "string" ? finalTags.split(",") : [];
    if (parsedTags.length > 20 || parsedTags.some((tag) => typeof tag !== "string" || tag.length > 80)) {
      return res.status(400).json({ message: "Tối đa 20 từ khóa, mỗi từ khóa tối đa 80 ký tự" });
    }

    const fileValidation = validateDocumentFile(req.file);
    if (!fileValidation.valid) {
      return res.status(400).json({ message: fileValidation.message });
    }

    if (variantRoot) {
      const groupId = variantRoot.variantGroupId || variantRoot._id;
      const duplicateFormat = await Document.exists({
        $and: [
          { $or: [{ _id: groupId }, { variantGroupId: groupId }] },
          { fileType: fileValidation.fileType },
          { status: { $ne: "rejected" } },
        ],
      });
      if (duplicateFormat) {
        return res.status(409).json({
          message: `Tài liệu này đã có bản ${fileValidation.fileType}. Hãy chọn tài liệu mới nếu đây là nội dung khác.`,
          code: "DOCUMENT_FORMAT_EXISTS",
        });
      }
    }

    const { fileHash: bufferFileHash, fileEtag: bufferFileEtag } = computeBufferHashes(req.file.buffer);
    const legacyDuplicateCheck = await findDuplicateSignals({
      fileHash: bufferFileHash,
      fileEtag: bufferFileEtag,
      uploaderId: uploaderId || null,
      skipTitleCheck: true,
    });
    if (legacyDuplicateCheck.blocked) {
      return res.status(409).json({
        message: legacyDuplicateCheck.message,
        code: legacyDuplicateCheck.code,
        existingDocument: legacyDuplicateCheck.existingDocument,
      });
    }

    let preallocatedDocId = null;
    if (r2Storage.isConfigured) {
      const storageKey = buildR2StorageKey(req.file.originalname);
      await r2Storage.uploadBufferToR2({
        storageKey,
        buffer: req.file.buffer,
        contentType: req.file.mimetype || "application/octet-stream",
        originalName: req.file.originalname,
      });
      preallocatedDocId = new mongoose.Types.ObjectId();
      storedSource = {
        fileUrl: buildR2DocumentFileUrl(req, preallocatedDocId),
        storageProvider: r2Storage.getStorageProviderName(),
        storageKey,
      };
    } else if (cloudinary.isConfigured) {
      try {
        const result = await new Promise((resolve, reject) => {
          const stream = cloudinary.uploader.upload_stream(
            {
              resource_type: "raw",
              folder: "studyhub/documents",
              public_id: `${Date.now()}-${sanitizeFileName(req.file.originalname).replace(/\.[^/.]+$/, "")}`,
            },
            (error, uploadResult) => {
              if (error) reject(error);
              else resolve(uploadResult);
            }
          );

          stream.end(req.file.buffer);
        });

        storedSource = {
          fileUrl: result.secure_url,
          storageProvider: "cloudinary",
          storageKey: result.public_id,
        };
      } catch (cloudError) {
        console.warn("Cloudinary upload failed, falling back to shared GridFS storage.", cloudError.message);
        storedSource = await saveToGridFs(req.file, req);
      }
    } else {
      storedSource = await saveToGridFs(req.file, req);
    }

    if (variantRoot && !variantRoot.variantGroupId) {
      variantRoot.variantGroupId = variantRoot._id;
      variantRoot.variantFormatKey = variantRoot.fileType;
      await variantRoot.save();
    }

    const doc = new Document({
      ...(preallocatedDocId ? { _id: preallocatedDocId } : {}),
      title: title.trim(),
      description: description?.trim() || "",
      fileUrl: storedSource.fileUrl,
      fileName: req.file.originalname,
      fileType: fileValidation.fileType,
      fileSize: req.file.size || 0,
      storageProvider: storedSource.storageProvider,
      storageKey: storedSource.storageKey,
      ...(bufferFileHash ? { fileHash: bufferFileHash } : {}),
      ...(bufferFileEtag ? { fileEtag: bufferFileEtag } : {}),
      ...subject,
      variantGroupId: variantRoot ? (variantRoot.variantGroupId || variantRoot._id) : null,
      variantFormatKey: variantRoot ? fileValidation.fileType : undefined,
      uploaderId: uploaderId || null,
      tags: [...new Set(parsedTags.map((tag) => tag.trim()).filter(Boolean))],
      status: "pending",
    });

    await doc.save();
    saved = true;
    await notifyDocumentSubmitted(doc).catch((notificationError) => {
      console.error("Không thể tạo thông báo tài liệu mới:", notificationError.message);
    });

    return res.status(201).json({
      message: "Upload tài liệu thành công",
      document: doc,
    });
  } catch (error) {
    if (storedSource && !saved) await deleteDocumentPhysicalFile(storedSource);
    if (error.code === 11000) {
      return res.status(409).json({ message: "Định dạng này vừa được người khác thêm vào tài liệu." });
    }
    console.error(error);
    return res.status(error.status || 500).json({
      message: error.status ? error.message : "Lỗi upload tài liệu",
      error: error.message,
    });
  }
};

exports.getDocuments = async (req, res) => {
  try {
    const { query, sort, page: pageNum, limit: perPage } = buildPublicDocumentQuery(req.query);
    const resourceSort = sort.downloadCount
      ? { resourceDownloads: -1, resourceUpdatedAt: -1, _id: 1 }
      : sort.avgRating
        ? { resourceRating: -1, resourceUpdatedAt: -1, _id: 1 }
        : { resourceUpdatedAt: -1, _id: 1 };
    const groupStages = [
      { $match: query },
      { $sort: sort },
      {
        $group: {
          _id: { $ifNull: ["$variantGroupId", "$_id"] },
          document: { $first: "$$ROOT" },
          resourceDownloads: { $sum: { $ifNull: ["$downloadCount", 0] } },
          resourceViews: { $sum: { $ifNull: ["$viewCount", 0] } },
          variantCount: { $sum: 1 },
          availableFormats: { $addToSet: "$fileType" },
          ratingTotal: { $sum: { $cond: [{ $gt: ["$avgRating", 0] }, "$avgRating", 0] } },
          ratedVariants: { $sum: { $cond: [{ $gt: ["$avgRating", 0] }, 1, 0] } },
          resourceUpdatedAt: { $max: "$createdAt" },
        },
      },
      {
        $project: {
          _id: 1,
          resourceDownloads: 1,
          resourceViews: 1,
          variantCount: 1,
          availableFormats: 1,
          resourceUpdatedAt: 1,
          resourceRating: { $cond: [{ $gt: ["$ratedVariants", 0] }, { $divide: ["$ratingTotal", "$ratedVariants"] }, 0] },
          document: {
            $mergeObjects: ["$document", {
              variantGroupId: "$_id",
              resourceGroupId: "$_id",
              variantCount: "$variantCount",
              availableFormats: "$availableFormats",
              downloadCount: "$resourceDownloads",
              viewCount: "$resourceViews",
              avgRating: { $cond: [{ $gt: ["$ratedVariants", 0] }, { $divide: ["$ratingTotal", "$ratedVariants"] }, 0] },
            }],
          },
        },
      },
      { $sort: resourceSort },
      { $skip: (pageNum - 1) * perPage },
      { $limit: perPage },
      { $replaceRoot: { newRoot: "$document" } },
      { $lookup: { from: "users", localField: "uploaderId", foreignField: "_id", as: "uploaderInfo" } },
      {
        $addFields: {
          uploaderInfo: {
            $map: {
              input: "$uploaderInfo",
              as: "uploader",
              in: { _id: "$$uploader._id", name: "$$uploader.name", avatarUrl: "$$uploader.avatarUrl" },
            },
          },
        },
      },
      { $addFields: { uploaderId: { $ifNull: [{ $arrayElemAt: ["$uploaderInfo", 0] }, "$uploaderId"] } } },
      { $project: { uploaderInfo: 0 } },
    ];
    const [docs, countResult] = await Promise.all([
      Document.aggregate(groupStages),
      Document.aggregate([{ $match: query }, { $group: { _id: { $ifNull: ["$variantGroupId", "$_id"] } } }, { $count: "total" }]),
    ]);
    const total = countResult[0]?.total || 0;

    const items = await Promise.all(
      docs.map(async (document) => {
        const sourceStatus = await checkDocumentSource(document);
        return {
          ...document,
          fileAvailable: sourceStatus.available,
          fileIssue: sourceStatus.issue,
          storageProvider: document.storageProvider || sourceStatus.storage,
        };
      })
    );

    return res.json({
      items,
      page: pageNum,
      limit: perPage,
      total,
      totalPages: Math.ceil(total / perPage),
    });
  } catch (error) {
    return res.status(error.status || 500).json({
      message: error.status ? error.message : "Lỗi lấy danh sách tài liệu",
      error: error.message,
    });
  }
};

exports.getDocumentVariants = async (req, res) => {
  try {
    if (!mongoose.isObjectIdOrHexString(req.params.id)) {
      return res.status(400).json({ message: "Mã tài liệu không hợp lệ" });
    }
    const selected = await Document.findOne({ _id: req.params.id, status: "approved" });
    if (!selected) return res.status(404).json({ message: "Không tìm thấy tài liệu" });
    const groupId = selected.variantGroupId || selected._id;
    const explicitGroupQuery = {
      $or: [{ _id: groupId }, { variantGroupId: groupId }],
      status: "approved",
    };
    const explicitVariants = await Document.find(explicitGroupQuery)
      .populate("uploaderId", "name")
      .sort({ fileType: 1, createdAt: 1 });

    // Older uploads may have been submitted as separate documents instead of
    // using the "add another format" flow. Treat an exact title + course match
    // as a format candidate, but only when it adds a file type the group lacks.
    const subjectMatch = selected.subjectId
      ? { subjectId: selected.subjectId }
      : { subjectName: selected.subjectName };
    const legacyCandidates = await Document.find({
      ...subjectMatch,
      title: selected.title,
      status: "approved",
      _id: { $ne: selected._id },
      $or: [{ variantGroupId: null }, { variantGroupId: { $exists: false } }],
    })
      .populate("uploaderId", "name")
      .sort({ fileType: 1, createdAt: 1 });
    const existingFormats = new Set(explicitVariants.map((variant) => variant.fileType));
    const legacyByNewFormat = new Map();
    for (const candidate of legacyCandidates) {
      if (!existingFormats.has(candidate.fileType) && !legacyByNewFormat.has(candidate.fileType)) {
        legacyByNewFormat.set(candidate.fileType, candidate);
      }
    }
    const variants = [...explicitVariants, ...legacyByNewFormat.values()]
      .sort((left, right) => String(left.fileType).localeCompare(String(right.fileType)));
    const items = await Promise.all(variants.map(async (variant) => {
      const sourceStatus = await checkDocumentSource(variant);
      return {
        ...variant.toObject(),
        fileAvailable: sourceStatus.available,
        fileIssue: sourceStatus.issue,
        storageProvider: variant.storageProvider || sourceStatus.storage,
      };
    }));
    return res.json({ variants: items, selectedId: selected._id });
  } catch (error) {
    console.error(error);
    return res.status(500).json({ message: "Không thể tải các định dạng của tài liệu" });
  }
};

exports.getSearchSuggestions = async (req, res) => {
  try {
    const q = typeof req.query.q === "string" ? req.query.q.trim().slice(0, 200) : "";
    if (q.length < 2) return res.json({ documents: [], subjects: [] });
    const { query } = buildPublicDocumentQuery(req.query);
    const titleMatch = { title: { $regex: searchPattern(q), $options: "i" } };
    const projection = "title subjectName fileType variantGroupId";
    const [titleDocuments, otherDocuments, subjects] = await Promise.all([
      Document.find({ $and: [query, titleMatch] }).sort({ downloadCount: -1, createdAt: -1, _id: -1 }).limit(6).select(projection).lean(),
      Document.find(query).sort({ downloadCount: -1, createdAt: -1, _id: -1 }).limit(6).select(projection).lean(),
      Document.aggregate([
        { $match: { $and: [query, { subjectName: { $regex: searchPattern(q), $options: "i" } }] } },
        { $group: { _id: { $ifNull: ["$variantGroupId", "$_id"] }, subjectName: { $first: "$subjectName" } } },
        { $group: { _id: "$subjectName", count: { $sum: 1 } } },
        { $sort: { count: -1, _id: 1 } }, { $limit: 3 },
        { $project: { _id: 0, name: "$_id", count: 1 } },
      ]),
    ]);
    const unique = new Map();
    for (const doc of [...titleDocuments, ...otherDocuments]) {
      const key = String(doc.variantGroupId || doc._id);
      const current = unique.get(key) || { ...doc, documentIds: new Set(), availableFormats: new Set() };
      current.documentIds.add(String(doc._id));
      if (doc.fileType) current.availableFormats.add(doc.fileType);
      unique.set(key, current);
    }
    const documents = [...unique.values()].slice(0, 6).map(({ documentIds, availableFormats, ...doc }) => ({
      ...doc,
      variantCount: documentIds.size,
      availableFormats: [...availableFormats],
    }));
    return res.json({ documents, subjects });
  } catch (error) {
    return res.status(error.status || 500).json({ message: error.status ? error.message : "Chưa tải được gợi ý tìm kiếm" });
  }
};

exports.getDocumentById = async (req, res) => {
  try {
    if (!mongoose.isObjectIdOrHexString(req.params.id)) {
      return res.status(400).json({ message: "Mã tài liệu không hợp lệ" });
    }
    const doc = await Document.findById(req.params.id)
      .populate("uploaderId", "name");

    if (!doc || (doc.status !== "approved" && !isDocumentOwner(doc, req.user))) {
      return res.status(404).json({ message: "Không tìm thấy tài liệu" });
    }

    const sourceStatus = await checkDocumentSource(doc, { verifyRemote: true });
    return res.json({
      ...doc.toObject(),
      fileAvailable: sourceStatus.available,
      fileIssue: sourceStatus.issue,
      storageProvider: doc.storageProvider || sourceStatus.storage,
    });
  } catch (error) {
    return res.status(500).json({
      message: "Lỗi lấy tài liệu",
      error: error.message,
    });
  }
};

exports.getDocumentDownloadUrl = async (req, res) => {
  try {
    if (!mongoose.isObjectIdOrHexString(req.params.id)) {
      return res.status(400).json({ message: "Mã tài liệu không hợp lệ" });
    }
    const document = await Document.findById(req.params.id).lean();
    const isStaff = ["admin", "moderator"].includes(req.user?.role);
    if (!document || (document.status !== "approved" && !isDocumentOwner(document, req.user) && !isStaff)) {
      return res.status(404).json({ message: "Tài liệu không tồn tại hoặc chưa được công khai" });
    }

    const requestedName = typeof req.query.filename === "string" && req.query.filename.trim()
      ? req.query.filename.trim().slice(0, 180)
      : document.fileName || `${document.title || "tai-lieu"}.${String(document.fileType || "pdf").toLowerCase()}`;

    if (["r2", "s3"].includes(document.storageProvider) && document.storageKey && r2Storage.isConfigured) {
      await r2Storage.headR2Object(document.storageKey);
      const url = await r2Storage.createPresignedGetUrl({
        storageKey: document.storageKey,
        fileName: requestedName,
        disposition: "attachment",
        expiresIn: 300,
      });
      res.setHeader("Cache-Control", "private, no-store");
      return res.json({
        direct: true,
        url,
        fileName: requestedName,
        expiresIn: 300,
      });
    }

    return res.json({
      direct: false,
      url: document.fileUrl,
      fileName: requestedName,
    });
  } catch (error) {
    return res.status(error.status || 500).json({
      message: error.status ? error.message : "Không thể tạo liên kết tải tài liệu",
      ...(error.code ? { code: error.code } : {}),
    });
  }
};

exports.previewDocument = async (req, res) => {
  try {
    const document = await Document.findById(req.params.id).lean();
    if (!document || (document.status !== "approved" && !isDocumentOwner(document, req.user))) {
      return res.status(404).json({ message: "Tài liệu không tồn tại hoặc chưa được công khai" });
    }
    return await sendSafeDocumentPreview(document, res, {
      allowDirectUrl: req.query?.mode === "url",
    });
  } catch (error) {
    return sendDocumentPreviewError(res, error);
  }
};

exports.resubmitMyDocument = async (req, res) => {
  let newlyUploadedSource = null;
  let saved = false;
  try {
    if (!mongoose.isObjectIdOrHexString(req.params.id)) {
      return res.status(400).json({ message: "Mã tài liệu không hợp lệ" });
    }

    const doc = await Document.findById(req.params.id);
    if (!doc) {
      return res.status(404).json({ message: "Không tìm thấy tài liệu" });
    }
    if (!isDocumentOwner(doc, req.user)) {
      return res.status(403).json({ message: "Bạn không có quyền chỉnh sửa tài liệu này" });
    }
    if (doc.status !== "rejected") {
      return res.status(409).json({
        message: "Chỉ có thể chỉnh sửa và gửi duyệt lại tài liệu đang bị từ chối hoặc đã bị gỡ.",
      });
    }

    const { title, description, subjectId, subjectName, tags, uploadToken } = req.body || {};
    const nextTitle = typeof title === "string" ? title.trim() : doc.title;
    if (!nextTitle || nextTitle.length > 200) {
      return res.status(400).json({ message: "Tiêu đề phải từ 1 đến 200 ký tự" });
    }
    if (description !== undefined && (typeof description !== "string" || description.length > 10000)) {
      return res.status(400).json({ message: "Mô tả tối đa 10.000 ký tự" });
    }

    const subject = subjectId || subjectName
      ? await resolveSubject(subjectId, subjectName)
      : { subjectId: doc.subjectId, subjectName: doc.subjectName };

    const rawTags = tags !== undefined ? tags : doc.tags;
    const parsedTags = Array.isArray(rawTags)
      ? rawTags
      : typeof rawTags === "string"
        ? rawTags.split(",")
        : [];
    if (parsedTags.length > 20 || parsedTags.some((tag) => typeof tag !== "string" || tag.length > 80)) {
      return res.status(400).json({ message: "Tối đa 20 từ khóa, mỗi từ khóa tối đa 80 ký tự" });
    }

    const previousSource = {
      fileUrl: doc.fileUrl,
      storageProvider: doc.storageProvider,
      storageKey: doc.storageKey,
    };
    let replacedFile = false;

    if (typeof uploadToken === "string" && uploadToken.trim()) {
      if (!r2Storage.isConfigured) {
        return res.status(503).json({ message: "Kho lưu trữ Cloudflare R2 chưa được cấu hình" });
      }
      let tokenPayload;
      try {
        tokenPayload = jwt.verify(uploadToken, process.env.JWT_SECRET);
      } catch {
        return res.status(400).json({ message: "Phiên tải lên đã hết hạn hoặc không hợp lệ. Vui lòng thử lại." });
      }
      if (
        tokenPayload?.purpose !== "r2-upload" ||
        String(tokenPayload.uploaderId) !== String(req.user?._id) ||
        !tokenPayload.storageKey
      ) {
        return res.status(403).json({ message: "Phiên tải lên không thuộc tài khoản hiện tại" });
      }

      const storageProvider = r2Storage.getStorageProviderName();
      newlyUploadedSource = { storageProvider, storageKey: tokenPayload.storageKey };

      const head = await r2Storage.headR2Object(tokenPayload.storageKey);
      if (!head.contentLength || head.contentLength <= 0) {
        return res.status(400).json({ message: "Tệp rỗng hoặc chưa tải lên hoàn tất" });
      }
      if (head.contentLength > r2Storage.MAX_DIRECT_UPLOAD_SIZE) {
        return res.status(413).json({ message: "Dung lượng tệp vượt quá giới hạn 100MB" });
      }

      const headerSample = await r2Storage.readR2ByteRange(
        tokenPayload.storageKey,
        0,
        Math.min(8191, head.contentLength - 1)
      );
      const signatureCheck = validateDocumentHeaderSample(
        tokenPayload.fileName,
        tokenPayload.contentType,
        headerSample
      );
      if (!signatureCheck.valid) {
        return res.status(400).json({ message: signatureCheck.message });
      }

      const nextHash = normalizeSha256(tokenPayload.fileHash);
      const nextEtag = normalizeEtag(head.etag);
      const duplicateCheck = await findDuplicateSignals({
        fileHash: nextHash,
        fileEtag: nextEtag,
        uploaderId: req.user._id,
        excludeDocId: doc._id,
        skipTitleCheck: true,
      });
      if (duplicateCheck.blocked) {
        await deleteDocumentPhysicalFile(newlyUploadedSource);
        newlyUploadedSource = null;
        return res.status(409).json({
          message: duplicateCheck.message,
          code: duplicateCheck.code,
          existingDocument: duplicateCheck.existingDocument,
        });
      }

      doc.fileUrl = buildR2DocumentFileUrl(req, doc._id);
      doc.fileName = tokenPayload.fileName;
      doc.fileType = signatureCheck.fileType;
      doc.fileSize = head.contentLength;
      doc.storageProvider = storageProvider;
      doc.storageKey = tokenPayload.storageKey;
      doc.fileHash = nextHash || undefined;
      doc.fileEtag = nextEtag || undefined;
      replacedFile = true;
    } else if (req.file) {
      const fileValidation = validateDocumentFile(req.file);
      if (!fileValidation.valid) {
        return res.status(400).json({ message: fileValidation.message });
      }

      const { fileHash: nextHash, fileEtag: nextEtag } = computeBufferHashes(req.file.buffer);
      const duplicateCheck = await findDuplicateSignals({
        fileHash: nextHash,
        fileEtag: nextEtag,
        uploaderId: req.user._id,
        excludeDocId: doc._id,
        skipTitleCheck: true,
      });
      if (duplicateCheck.blocked) {
        return res.status(409).json({
          message: duplicateCheck.message,
          code: duplicateCheck.code,
          existingDocument: duplicateCheck.existingDocument,
        });
      }

      if (r2Storage.isConfigured) {
        const storageKey = buildR2StorageKey(req.file.originalname);
        await r2Storage.uploadBufferToR2({
          storageKey,
          buffer: req.file.buffer,
          contentType: req.file.mimetype || "application/octet-stream",
          originalName: req.file.originalname,
        });
        newlyUploadedSource = {
          fileUrl: buildR2DocumentFileUrl(req, doc._id),
          storageProvider: r2Storage.getStorageProviderName(),
          storageKey,
        };
      } else {
        newlyUploadedSource = await saveToGridFs(req.file, req);
      }

      doc.fileUrl = newlyUploadedSource.fileUrl;
      doc.fileName = req.file.originalname;
      doc.fileType = fileValidation.fileType;
      doc.fileSize = req.file.size || req.file.buffer.length;
      doc.storageProvider = newlyUploadedSource.storageProvider;
      doc.storageKey = newlyUploadedSource.storageKey;
      doc.fileHash = nextHash || undefined;
      doc.fileEtag = nextEtag || undefined;
      replacedFile = true;
    } else {
      const sourceStatus = await checkDocumentSource(doc, { verifyRemote: true });
      if (sourceStatus.available === false) {
        return res.status(409).json({
          message: "Tệp cũ không còn trên hệ thống. Vui lòng chọn tệp mới để gửi duyệt lại.",
          code: "DOCUMENT_FILE_MISSING",
        });
      }
      const duplicateCheck = await findDuplicateSignals({
        fileHash: doc.fileHash,
        fileEtag: doc.fileEtag,
        uploaderId: req.user._id,
        excludeDocId: doc._id,
        skipTitleCheck: true,
      });
      if (duplicateCheck.blocked) {
        return res.status(409).json({
          message: duplicateCheck.message,
          code: duplicateCheck.code,
          existingDocument: duplicateCheck.existingDocument,
        });
      }
    }

    if (doc.variantGroupId) {
      const duplicateFormat = await Document.exists({
        _id: { $ne: doc._id },
        $and: [
          { $or: [{ _id: doc.variantGroupId }, { variantGroupId: doc.variantGroupId }] },
          { fileType: doc.fileType },
          { status: { $ne: "rejected" } },
        ],
      });
      if (duplicateFormat) {
        if (newlyUploadedSource) {
          await deleteDocumentPhysicalFile(newlyUploadedSource);
          newlyUploadedSource = null;
        }
        return res.status(409).json({
          message: `Tài liệu gốc đã có bản ${doc.fileType} đang hoạt động.`,
          code: "DOCUMENT_FORMAT_EXISTS",
        });
      }
      doc.variantFormatKey = doc.fileType;
    }

    doc.title = nextTitle;
    if (description !== undefined) doc.description = description.trim();
    doc.subjectId = subject.subjectId;
    doc.subjectName = subject.subjectName;
    doc.tags = [...new Set(parsedTags.map((tag) => tag.trim()).filter(Boolean))];
    doc.status = "pending";
    doc.moderationNote = "";
    doc.moderationSource = "review";

    await doc.save();
    saved = true;

    if (replacedFile && previousSource.storageKey !== doc.storageKey) {
      await deleteDocumentPhysicalFile(previousSource);
    }

    await notifyDocumentSubmitted(doc).catch((notificationError) => {
      console.error("Không thể tạo thông báo gửi duyệt lại tài liệu:", notificationError.message);
    });

    return res.json({
      message: "Đã cập nhật và gửi duyệt lại tài liệu thành công",
      document: doc,
    });
  } catch (error) {
    if (newlyUploadedSource && !saved) await deleteDocumentPhysicalFile(newlyUploadedSource);
    if (error.code === 11000) {
      return res.status(409).json({ message: "Định dạng này vừa được người khác thêm vào tài liệu." });
    }
    console.error(error);
    return res.status(error.status || 500).json({
      message: error.status ? error.message : "Lỗi cập nhật và gửi duyệt lại tài liệu",
      ...(error.code ? { code: error.code } : {}),
    });
  }
};

exports.updateDocumentStatus = async (req, res) => {
  try {
    const { status } = req.body;

    if (!["pending", "approved", "rejected"].includes(status)) {
      return res.status(400).json({ message: "Status không hợp lệ" });
    }

    const doc = await Document.findById(req.params.id);

    if (!doc) {
      return res.status(404).json({ message: "Tài liệu không tồn tại" });
    }

    if (status === "approved") {
      const sourceStatus = await checkDocumentSource(doc, { verifyRemote: true });
      if (sourceStatus.available === false) {
        return res.status(409).json({
          message: sourceStatus.issue || "Không thể duyệt vì tệp nguồn không còn khả dụng",
          code: "DOCUMENT_FILE_MISSING",
        });
      }
      const exactApproved = await findExactApprovedDuplicate({
        fileHash: doc.fileHash,
        fileEtag: doc.fileEtag,
        excludeDocId: doc._id,
      });
      if (exactApproved) {
        return res.status(409).json({
          message: `Không thể duyệt vì tệp này trùng nội dung tuyệt đối với tài liệu đã duyệt "${exactApproved.title}".`,
          code: "DUPLICATE_APPROVED_DOCUMENT",
        });
      }
    }

    const previousStatus = doc.status;
    applyModerationNote(doc, status, req.body.moderationNote);
    doc.status = status;
    doc.moderationSource = "review";
    if (doc.variantGroupId) {
      doc.variantFormatKey = status === "rejected" ? undefined : doc.fileType;
    }
    await doc.save();
    if (previousStatus !== status) {
      await notifyDocumentStatus(doc, status).catch((notificationError) => {
        console.error("Không thể tạo thông báo trạng thái tài liệu:", notificationError.message);
      });
      if (previousStatus !== "approved" && status === "approved") {
        await notifyFollowersOfNewDocument(doc).catch((notificationError) => {
          console.error("Không thể thông báo tài liệu mới cho người theo dõi:", notificationError.message);
        });
      }
    }

    return res.json({
      message: "Cập nhật trạng thái thành công",
      document: doc,
    });
  } catch (error) {
    return res.status(error.status || 500).json({
      message: error.status ? error.message : "Lỗi cập nhật trạng thái",
      error: error.message,
    });
  }
};

exports.getDocumentStats = async (req, res) => {
  try {
    const match = req.user?.role === "admin"
      ? {}
      : req.user?.role === "moderator"
        ? { status: "pending" }
        : { status: "approved" };
    const [stats, bySubject, monthlyUploads, approvedResourceCount] = await Promise.all([
      Document.aggregate([
        { $match: match },
        {
          $group: {
            _id: null,
            totalDocuments: { $sum: 1 },
            approved: {
              $sum: { $cond: [{ $eq: ["$status", "approved"] }, 1, 0] },
            },
            pending: {
              $sum: { $cond: [{ $eq: ["$status", "pending"] }, 1, 0] },
            },
            rejected: {
              $sum: { $cond: [{ $eq: ["$status", "rejected"] }, 1, 0] },
            },
            totalViews: { $sum: "$viewCount" },
            totalDownloads: { $sum: "$downloadCount" },
            subjectNames: { $addToSet: "$subjectName" },
          },
        },
        { $set: { totalSubjects: { $size: "$subjectNames" } } },
        { $unset: "subjectNames" },
      ]),
      Document.aggregate([
        { $match: match },
        { $group: { _id: "$subjectName", count: { $sum: 1 }, views: { $sum: "$viewCount" }, downloads: { $sum: "$downloadCount" } } },
        { $sort: { count: -1, views: -1 } },
        { $limit: 10 },
      ]),
      Document.aggregate([
        {
          $match: {
            ...match,
            createdAt: {
              $gte: new Date(new Date().getFullYear(), new Date().getMonth() - 7, 1),
            },
          },
        },
        {
          $group: {
            _id: {
              year: { $year: "$createdAt" },
              month: { $month: "$createdAt" },
            },
            uploads: { $sum: 1 },
          },
        },
        { $sort: { "_id.year": 1, "_id.month": 1 } },
      ]),
      Document.aggregate([
        { $match: { ...match, status: "approved" } },
        { $group: { _id: { $ifNull: ["$variantGroupId", "$_id"] } } },
        { $count: "total" },
      ]),
    ]);
    const summary = stats[0] || {
      totalDocuments: 0,
      approved: 0,
      pending: 0,
      rejected: 0,
      totalViews: 0,
      totalDownloads: 0,
      totalSubjects: 0,
    };
    summary.approvedResources = approvedResourceCount[0]?.total || 0;

    const monthlyUploadMap = new Map(
      monthlyUploads.map((item) => [
        `${item._id.year}-${String(item._id.month).padStart(2, "0")}`,
        item.uploads,
      ])
    );
    const currentMonth = new Date();
    const uploadsByMonth = Array.from({ length: 8 }, (_, index) => {
      const date = new Date(currentMonth.getFullYear(), currentMonth.getMonth() - 7 + index, 1);
      const key = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
      return { month: key, uploads: monthlyUploadMap.get(key) || 0 };
    });

    return res.json({
      summary,
      bySubject,
      monthlyUploads: uploadsByMonth,
    });
  } catch (error) {
    return res.status(500).json({
      message: "Lỗi thống kê tài liệu",
      error: error.message,
    });
  }
};

exports.incrementView = async (req, res) => {
  try {
    if (!mongoose.isObjectIdOrHexString(req.params.id)) return res.status(400).json({ message: "Mã tài liệu không hợp lệ" });
    const sessionId = getInteractionSession(req);
    if (sessionId && !(await claimInteraction({ documentId: req.params.id, type: "view", sessionId }))) {
      return res.json({ message: "Lượt xem đã được ghi nhận gần đây", counted: false });
    }
    const doc = await Document.findOneAndUpdate(
      { _id: req.params.id, status: "approved" },
      { $inc: { viewCount: 1 } },
      { new: true }
    );

    if (!doc) {
      return res.status(404).json({ message: "Tài liệu không tồn tại" });
    }

    return res.json({ message: "Đã tăng lượt xem", counted: true, document: doc });
  } catch (error) {
    return res.status(500).json({ message: "Lỗi tăng lượt xem", error: error.message });
  }
};

exports.incrementDownload = async (req, res) => {
  try {
    if (!mongoose.isObjectIdOrHexString(req.params.id)) return res.status(400).json({ message: "Mã tài liệu không hợp lệ" });
    const approvedDocument = await Document.findOne({ _id: req.params.id, status: "approved" });
    if (!approvedDocument) return res.status(404).json({ message: "Tài liệu không tồn tại" });

    if (req.user?._id) {
      try {
        await DocumentDownload.create({ documentId: approvedDocument._id, userId: req.user._id });
      } catch (error) {
        if (error?.code !== 11000) throw error;
        const currentDocument = await Document.findById(approvedDocument._id);
        return res.json({ message: "Tài khoản này đã tải tài liệu trước đó", counted: false, document: currentDocument });
      }
    } else {
      const sessionId = getInteractionSession(req);
      if (sessionId && !(await claimInteraction({ documentId: req.params.id, type: "download", sessionId }))) {
        const currentDocument = await Document.findById(approvedDocument._id);
        return res.json({ message: "Lượt tải đã được ghi nhận gần đây", counted: false, document: currentDocument });
      }
    }

    const doc = await Document.findOneAndUpdate(
      { _id: req.params.id, status: "approved" },
      { $inc: { downloadCount: 1 } },
      { new: true }
    );

    if (!doc) return res.status(404).json({ message: "Tài liệu không tồn tại" });

    return res.json({ message: "Đã tăng lượt tải", counted: true, document: doc });
  } catch (error) {
    return res.status(500).json({ message: "Lỗi tăng lượt tải", error: error.message });
  }
};

exports.getMyDocuments = async (req, res) => {
  try {
    const userId = req.user?._id;
    if (!userId) {
      return res.status(401).json({ message: "Chưa xác thực người dùng" });
    }

    const status = typeof req.query?.status === "string" ? req.query.status : "all";
    if (!["all", "approved", "pending", "rejected"].includes(status)) {
      return res.status(400).json({ message: "Trạng thái tài liệu không hợp lệ" });
    }

    const rawPage = req.query?.page === undefined ? 1 : Number(req.query.page);
    if (!Number.isInteger(rawPage) || rawPage < 1 || rawPage > 100000) {
      return res.status(400).json({ message: "Trang tài liệu không hợp lệ" });
    }
    const rawLimit = req.query?.limit === undefined ? 10 : Number(req.query.limit);
    if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > 50) {
      return res.status(400).json({ message: "Số tài liệu mỗi trang phải từ 1 đến 50" });
    }

    const query = { uploaderId: userId };
    if (status !== "all") query.status = status;
    const search = typeof req.query?.q === "string" ? req.query.q.trim().slice(0, 120) : "";
    if (search) {
      query.$and = search.split(/\s+/).filter(Boolean).map((term) => ({
        $or: ["title", "subjectName", "tags"].map((field) => ({
          [field]: { $regex: searchPattern(term), $options: "i" },
        })),
      }));
    }

    const [total, summaryRows] = await Promise.all([
      Document.countDocuments(query),
      Document.aggregate([
        { $match: { uploaderId: new mongoose.Types.ObjectId(userId) } },
        { $group: {
          _id: null,
          total: { $sum: 1 },
          approved: { $sum: { $cond: [{ $eq: ["$status", "approved"] }, 1, 0] } },
          pending: { $sum: { $cond: [{ $eq: ["$status", "pending"] }, 1, 0] } },
          rejected: { $sum: { $cond: [{ $eq: ["$status", "rejected"] }, 1, 0] } },
          totalViews: { $sum: "$viewCount" },
          totalDownloads: { $sum: "$downloadCount" },
        } },
      ]),
    ]);
    const totalPages = Math.ceil(total / rawLimit);
    const page = totalPages ? Math.min(rawPage, totalPages) : 1;
    const documents = await Document.find(query)
      .sort({ createdAt: -1, _id: -1 })
      .skip((page - 1) * rawLimit)
      .limit(rawLimit)
      .lean();

    return res.json({
      documents,
      count: total,
      page,
      limit: rawLimit,
      totalPages,
      summary: summaryRows[0] || { total: 0, approved: 0, pending: 0, rejected: 0, totalViews: 0, totalDownloads: 0 },
    });
  } catch (error) {
    return res.status(500).json({
      message: "Lỗi lấy danh sách tài liệu của bạn",
      error: error.message,
    });
  }
};

exports.deleteMyDocument = async (req, res) => {
  try {
    const userId = req.user?._id;
    const { id } = req.params;

    const doc = await Document.findById(id);
    if (!doc) {
      return res.status(404).json({ message: "Tài liệu không tồn tại" });
    }

    if (doc.uploaderId?.toString() !== userId?.toString() && req.user?.role !== "admin") {
      return res.status(403).json({ message: "Bạn không có quyền xoá tài liệu này" });
    }

    await removeDocument(doc);
    return res.json({ message: "Xoá tài liệu thành công" });
  } catch (error) {
    return res.status(500).json({
      message: "Lỗi xoá tài liệu",
      error: error.message,
    });
  }
};
