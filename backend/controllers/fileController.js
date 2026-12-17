const mongoose = require("mongoose");
const Document = require("../models/Document");
const r2Storage = require("../config/r2Storage");
const {
  getGridFsFileInfo,
  openGridFsDownloadStream,
} = require("../utils/documentStorage");

const safeDownloadName = (value = "document") =>
  String(value).replace(/[^\x20-\x7E]/g, "_").replace(/["\\]/g, "_");

const AVATAR_FILENAME_REGEX = /^[a-zA-Z0-9._-]+$/;

exports.serveAvatar = async (req, res) => {
  try {
    const fileName = String(req.params.fileName || "");
    if (!AVATAR_FILENAME_REGEX.test(fileName)) {
      return res.status(400).json({ message: "Tên ảnh đại diện không hợp lệ" });
    }
    if (!r2Storage.isConfigured) {
      return res.status(404).json({ message: "Không tìm thấy ảnh đại diện" });
    }

    const storageKey = `avatars/${fileName}`;
    await r2Storage.headR2Object(storageKey);
    const signedUrl = await r2Storage.createPresignedGetUrl({
      storageKey,
      fileName,
      disposition: "inline",
      expiresIn: 3600,
    });
    res.setHeader("Cache-Control", "public, max-age=1800");
    return res.redirect(302, signedUrl);
  } catch (error) {
    const status = Number(error?.status) === 410 ? 404 : Number(error?.status) || 500;
    return res.status(status).json({ message: "Không tìm thấy ảnh đại diện" });
  }
};

exports.downloadDocumentById = async (req, res) => {
  try {
    const docId = String(req.params.id || "");
    if (!mongoose.isObjectIdOrHexString(docId)) {
      return res.status(400).json({ message: "Mã tài liệu không hợp lệ" });
    }

    const document = await Document.findById(docId).lean();
    const isOwner = document && req.user?._id && String(document.uploaderId) === String(req.user._id);
    const isStaff = ["admin", "moderator"].includes(req.user?.role);
    if (!document || (document.status !== "approved" && !isOwner && !isStaff)) {
      return res.status(404).json({ message: "Tệp không tồn tại hoặc chưa được công khai" });
    }

    if (["r2", "s3"].includes(document.storageProvider) && document.storageKey && r2Storage.isConfigured) {
      await r2Storage.headR2Object(document.storageKey);
      const requestedName = typeof req.query.filename === "string" && req.query.filename.trim()
        ? req.query.filename.trim().slice(0, 180)
        : document.fileName || `${document.title || "tai-lieu"}.${String(document.fileType || "pdf").toLowerCase()}`;
      const signedUrl = await r2Storage.createPresignedGetUrl({
        storageKey: document.storageKey,
        fileName: requestedName,
        disposition: "attachment",
        expiresIn: 300,
      });
      res.setHeader("Cache-Control", "private, no-store");
      return res.redirect(302, signedUrl);
    }

    return res.status(404).json({ message: "Tệp không có sẵn trên kho lưu trữ đám mây" });
  } catch (error) {
    const status = Number(error?.status) || 500;
    return res.status(status).json({ message: error.message || "Không thể tải tài liệu" });
  }
};

exports.downloadStoredFile = async (req, res) => {
  try {
    const storageKey = String(req.params.id || "");
    const document = await Document.findOne({
      storageProvider: "gridfs",
      storageKey,
    }).lean();

    const isOwner = document && req.user?._id && String(document.uploaderId) === String(req.user._id);
    if (!document || (document.status !== "approved" && !isOwner)) {
      return res.status(404).json({ message: "Tệp không tồn tại hoặc chưa được công khai" });
    }

    const storedFile = await getGridFsFileInfo(storageKey);
    const originalName = document.fileName || storedFile.metadata?.originalName || storedFile.filename;
    const contentType = storedFile.metadata?.contentType || "application/octet-stream";
    res.setHeader("Content-Type", contentType);
    res.setHeader("Content-Length", storedFile.length);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader(
      "Content-Disposition",
      `attachment; filename="${safeDownloadName(originalName)}"; filename*=UTF-8''${encodeURIComponent(originalName)}`
    );

    const stream = openGridFsDownloadStream(storageKey);
    stream.once("error", (error) => {
      if (!res.headersSent) {
        res.status(410).json({ message: "Tệp nguồn không còn trong kho lưu trữ" });
      } else {
        res.destroy(error);
      }
    });
    return stream.pipe(res);
  } catch (error) {
    const status = Number(error?.status) || 500;
    return res.status(status).json({ message: error.message || "Không thể tải tài liệu" });
  }
};
