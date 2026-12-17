const path = require("path");
const mongoose = require("mongoose");
require("dotenv").config({ path: path.resolve(__dirname, "..", ".env") });

const Document = require("../models/Document");
const r2Storage = require("../config/r2Storage");
const { computeBufferHashes } = require("../utils/duplicateDetection");
const {
  deleteGridFsFile,
  parseDocumentSource,
  readGridFsBuffer,
} = require("../utils/documentStorage");

const args = new Set(process.argv.slice(2));
const dryRun = args.has("--dry-run");
const deleteGridFs = args.has("--delete-gridfs");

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

const mimeByType = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  txt: "text/plain",
};

const run = async () => {
  if (!r2Storage.isConfigured) {
    console.error("Thiếu cấu hình S3_ENDPOINT / S3_BUCKET / S3_ACCESS_KEY_ID / S3_SECRET_ACCESS_KEY trong backend/.env");
    process.exitCode = 1;
    return;
  }

  const mongoUri = process.env.MONGO_URI;
  if (!mongoUri) {
    console.error("Thiếu MONGO_URI trong backend/.env");
    process.exitCode = 1;
    return;
  }

  if (process.env.NODE_ENV !== "production") {
    require("dns").setServers(["8.8.8.8", "8.8.4.4", "1.1.1.1"]);
  }

  await mongoose.connect(mongoUri, {
    serverSelectionTimeoutMS: 30000,
    ...(mongoUri.startsWith("mongodb+srv://") ? { tls: true } : {}),
  });

  const candidates = await Document.find({
    $or: [
      { storageProvider: "gridfs" },
      { fileUrl: /\/api\/files\/[a-f0-9]{24}\/?$/i },
    ],
  }).sort({ createdAt: 1 });

  console.log(`Tìm thấy ${candidates.length} tài liệu đang lưu trên GridFS.${dryRun ? " [DRY RUN]" : ""}`);

  let migrated = 0;
  let skipped = 0;
  let failed = 0;

  for (const doc of candidates) {
    const parsed = parseDocumentSource(doc.fileUrl);
    const gridKey = doc.storageProvider === "gridfs" && doc.storageKey
      ? doc.storageKey
      : parsed.kind === "gridfs"
        ? parsed.storageKey
        : "";

    if (!gridKey) {
      skipped += 1;
      continue;
    }

    const ext = String(doc.fileType || path.extname(doc.fileName || "").slice(1) || "pdf").toLowerCase();
    const safeName = sanitizeFileName(doc.fileName || `${doc.title || "document"}.${ext}`);
    const storageKey = `documents/migrated-${doc._id}-${safeName}`;
    const contentType = mimeByType[ext] || "application/octet-stream";

    if (dryRun) {
      console.log(`  [DRY] ${doc._id} (${doc.title}) -> ${storageKey}`);
      migrated += 1;
      continue;
    }

    try {
      const buffer = await readGridFsBuffer(gridKey, r2Storage.MAX_DIRECT_UPLOAD_SIZE);
      await r2Storage.uploadBufferToR2({
        storageKey,
        buffer,
        contentType,
        originalName: doc.fileName || safeName,
      });

      const verified = await r2Storage.headR2Object(storageKey);
      if (verified.contentLength !== buffer.length) {
        throw new Error(`Kích thước sau khi tải lên không khớp (${verified.contentLength} !== ${buffer.length})`);
      }

      const oldUrl = String(doc.fileUrl || "");
      const originMatch = oldUrl.match(/^(https?:\/\/[^/]+)/i);
      const isLocalOrigin = originMatch && /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/i.test(originMatch[1]);
      const baseOrigin = String(
        process.env.BASE_URL ||
          process.env.RENDER_EXTERNAL_URL ||
          (originMatch && !isLocalOrigin ? originMatch[1] : "")
      ).replace(/\/$/, "");
      const nextFileUrl = baseOrigin ? `${baseOrigin}/api/files/doc/${doc._id}` : `/api/files/doc/${doc._id}`;

      const { fileHash, fileEtag } = computeBufferHashes(buffer);
      doc.storageProvider = r2Storage.getStorageProviderName();
      doc.storageKey = storageKey;
      doc.fileUrl = nextFileUrl;
      doc.fileSize = buffer.length;
      if (fileHash) doc.fileHash = fileHash;
      if (fileEtag) doc.fileEtag = fileEtag;
      await doc.save();

      if (deleteGridFs) {
        await deleteGridFsFile(gridKey);
      }

      migrated += 1;
      console.log(`  [OK] ${doc._id} (${(buffer.length / 1024 / 1024).toFixed(2)} MB) -> ${storageKey}${deleteGridFs ? " (đã xóa GridFS cũ)" : ""}`);
    } catch (error) {
      failed += 1;
      console.error(`  [ERR] ${doc._id} (${doc.title}): ${error.message}`);
    }
  }

  console.log(`Hoàn tất: migrated=${migrated}, skipped=${skipped}, failed=${failed}`);
  await mongoose.disconnect();
};

run().catch(async (error) => {
  console.error("Migration error:", error);
  await mongoose.disconnect().catch(() => {});
  process.exitCode = 1;
});
