const path = require("path");
const mongoose = require("mongoose");
require("dotenv").config({ path: path.resolve(__dirname, "..", ".env") });

const Document = require("../models/Document");
const r2Storage = require("../config/r2Storage");
const { readDocumentSource } = require("../utils/documentStorage");
const { computeBufferHashes } = require("../utils/duplicateDetection");

const args = new Set(process.argv.slice(2));
const dryRun = args.has("--dry-run");

const run = async () => {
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
      { fileHash: { $exists: false } },
      { fileHash: null },
      { fileHash: "" },
      { fileEtag: { $exists: false } },
      { fileEtag: null },
      { fileEtag: "" },
    ],
  }).sort({ createdAt: 1 });

  console.log(`Tìm thấy ${candidates.length} tài liệu chưa đủ fileHash/fileEtag.${dryRun ? " [DRY RUN]" : ""}`);

  let updated = 0;
  let skipped = 0;
  let failed = 0;

  for (const doc of candidates) {
    if (dryRun) {
      console.log(`  [DRY] ${doc._id} | ${doc.status} | ${doc.storageProvider || "legacy"} | ${doc.title}`);
      updated += 1;
      continue;
    }

    try {
      const buffer = await readDocumentSource(doc, r2Storage.MAX_DIRECT_UPLOAD_SIZE);
      const { fileHash, fileEtag } = computeBufferHashes(buffer);
      if (!fileHash || !fileEtag) {
        skipped += 1;
        continue;
      }

      doc.fileHash = fileHash;
      doc.fileEtag = fileEtag;
      await doc.save();
      updated += 1;
      console.log(`  [OK] ${doc._id} (${doc.title}) -> sha256=${fileHash.slice(0, 12)}...`);
    } catch (error) {
      failed += 1;
      console.error(`  [ERR] ${doc._id} (${doc.title}): ${error.message}`);
    }
  }

  console.log(`Hoàn tất backfill: updated=${updated}, skipped=${skipped}, failed=${failed}`);
  await mongoose.disconnect();
};

run().catch(async (error) => {
  console.error("Backfill error:", error);
  await mongoose.disconnect().catch(() => {});
  process.exitCode = 1;
});
