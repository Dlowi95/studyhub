const test = require("node:test");
const assert = require("node:assert/strict");
const Document = require("../models/Document");
const {
  attachAdminDuplicateSignals,
  computeBufferHashes,
  findDuplicateSignals,
  normalizeComparableTitle,
  normalizeEtag,
  normalizeSha256,
  titlesStronglyMatch,
} = require("../utils/duplicateDetection");

const mockFindChain = (docs) => ({
  populate() { return this; },
  select() { return this; },
  sort() { return this; },
  limit() { return this; },
  lean: async () => docs,
});

test("hash normalizers and buffer hashing produce valid SHA-256 and MD5 fingerprints", () => {
  const buf = Buffer.from("%PDF-1.7 sample lecture content");
  const { fileHash, fileEtag } = computeBufferHashes(buf);

  assert.equal(normalizeSha256(fileHash.toUpperCase()), fileHash);
  assert.equal(normalizeSha256("not-a-hash"), "");
  assert.equal(normalizeEtag(`"${fileEtag.toUpperCase()}"`), fileEtag);
  assert.equal(normalizeEtag('"abc123-2"'), "");
});

test("titlesStronglyMatch ignores Vietnamese diacritics and punctuation differences", () => {
  assert.equal(
    normalizeComparableTitle("06 – Bài giảng về lực và chuyển động"),
    "06 bai giang ve luc va chuyen dong"
  );
  assert.equal(
    titlesStronglyMatch("06 – Bài giảng về lực và chuyển động", "06 - Bai giang ve luc va chuyen dong"),
    true
  );
  assert.equal(
    titlesStronglyMatch("01 – Định thức", "06 – Bài giảng về lực và chuyển động"),
    false
  );
});

test("findDuplicateSignals blocks exact match against an approved document even when renamed", async (t) => {
  const { fileHash } = computeBufferHashes(Buffer.from("exact-same-pptx-bytes"));
  t.mock.method(Document, "find", () => mockFindChain([
    {
      _id: "507f1f77bcf86cd799439011",
      title: "06 – Bài giảng về lực và chuyển động",
      subjectName: "Vật lý đại cương",
      fileType: "PPTX",
      status: "approved",
      uploaderId: { _id: "user-a", name: "VO HOANG DAI LOI" },
      fileHash,
    },
  ]));

  const result = await findDuplicateSignals({
    fileHash,
    title: "ten-file-da-doi-khac.pptx",
    subjectName: "Vật lý đại cương",
    uploaderId: "user-b",
  });

  assert.equal(result.blocked, true);
  assert.equal(result.status, "approved");
  assert.equal(result.code, "DUPLICATE_APPROVED_DOCUMENT");
  assert.equal(result.existingDocument.id, "507f1f77bcf86cd799439011");
  assert.equal(result.existingDocument.uploaderName, "VO HOANG DAI LOI");
});

test("findDuplicateSignals blocks own pending duplicate and warns privately for another user's pending duplicate", async (t) => {
  const { fileHash } = computeBufferHashes(Buffer.from("pending-lecture-bytes"));
  t.mock.method(Document, "find", () => mockFindChain([
    {
      _id: "507f1f77bcf86cd799439012",
      title: "Bài giảng bí mật chưa duyệt",
      subjectName: "Giải tích",
      fileType: "PDF",
      status: "pending",
      uploaderId: { _id: "user-a", name: "Sinh viên A" },
      fileHash,
    },
  ]));

  const ownResult = await findDuplicateSignals({ fileHash, uploaderId: "user-a" });
  assert.equal(ownResult.blocked, true);
  assert.equal(ownResult.status, "own_pending");

  const otherResult = await findDuplicateSignals({ fileHash, uploaderId: "user-b" });
  assert.equal(otherResult.blocked, false);
  assert.equal(otherResult.warning, true);
  assert.equal(otherResult.status, "other_pending");
  assert.equal(otherResult.existingDocument, null);
});

test("findDuplicateSignals suggests adding a format variant when same title exists in another format", async (t) => {
  const { fileHash } = computeBufferHashes(Buffer.from("pdf-version-of-lesson-6"));
  let callIndex = 0;
  t.mock.method(Document, "find", () => {
    callIndex += 1;
    if (callIndex === 1) return mockFindChain([]); // no exact hash match
    return mockFindChain([
      {
        _id: "507f1f77bcf86cd799439011",
        title: "06 – Bài giảng về lực và chuyển động",
        subjectName: "Vật lý đại cương",
        fileType: "PPTX",
        status: "approved",
        uploaderId: { _id: "user-a", name: "VO HOANG DAI LOI" },
      },
    ]);
  });

  const result = await findDuplicateSignals({
    fileHash,
    title: "06 - Bai giang ve luc va chuyen dong",
    subjectName: "Vật lý đại cương",
    fileType: "PDF",
    uploaderId: "user-b",
  });

  assert.equal(result.blocked, false);
  assert.ok(result.variantSuggestion);
  assert.equal(result.variantSuggestion.id, "507f1f77bcf86cd799439011");
  assert.deepEqual(result.variantSuggestion.availableFormats, ["PPTX"]);
  assert.equal(result.similarTitleWarning, null);
});

test("attachAdminDuplicateSignals tags pending docs matching approved or sibling pending files", async (t) => {
  const hashA = "a".repeat(64);
  const hashB = "b".repeat(64);

  t.mock.method(Document, "find", () => mockFindChain([
    {
      _id: "approved-1",
      title: "06 – Bài giảng về lực và chuyển động",
      subjectName: "Vật lý đại cương",
      fileType: "PPTX",
      fileHash: hashA,
    },
  ]));

  const annotated = await attachAdminDuplicateSignals([
    { _id: "p1", status: "pending", title: "Trùng bài 6", subjectName: "Vật lý đại cương", fileType: "PPTX", fileHash: hashA },
    { _id: "p2", status: "pending", title: "Cùng pending 1", subjectName: "Giải tích", fileType: "PDF", fileHash: hashB },
    { _id: "p3", status: "pending", title: "Cùng pending 2", subjectName: "Giải tích", fileType: "PDF", fileHash: hashB },
    { _id: "p4", status: "pending", title: "06 - Bai giang ve luc va chuyen dong", subjectName: "Vật lý đại cương", fileType: "PPTX" },
  ]);

  assert.equal(annotated[0].duplicateSignal.kind, "approved_exact");
  assert.equal(annotated[1].duplicateSignal.kind, "pending_exact");
  assert.equal(annotated[2].duplicateSignal.kind, "pending_exact");
  assert.equal(annotated[3].duplicateSignal.kind, "approved_similar_title");
});
