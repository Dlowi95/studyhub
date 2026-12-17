const test = require("node:test");
const assert = require("node:assert/strict");

const { validateDocumentHeaderSample, validateDocumentMetadata } = require("../utils/documentFileValidation");
const { parseDocumentSource } = require("../utils/documentStorage");
const { buildContentDisposition } = require("../config/r2Storage");

test("validateDocumentMetadata validates extensions and MIME types for direct upload", () => {
  const validPdf = validateDocumentMetadata("01 - Định thức.pdf", "application/pdf");
  assert.equal(validPdf.valid, true);
  assert.equal(validPdf.fileType, "PDF");
  assert.equal(validPdf.contentType, "application/pdf");

  const emptyMimeDocx = validateDocumentMetadata("de-cuong.docx", "");
  assert.equal(emptyMimeDocx.valid, true);
  assert.equal(emptyMimeDocx.fileType, "DOCX");

  const badExt = validateDocumentMetadata("virus.exe", "application/octet-stream");
  assert.equal(badExt.valid, false);

  const mismatchedMime = validateDocumentMetadata("fake.pdf", "image/png");
  assert.equal(mismatchedMime.valid, false);
});

test("validateDocumentHeaderSample accepts valid magic bytes and rejects spoofed files", () => {
  const pdfHeader = Buffer.from("%PDF-1.7\n1 0 obj\n");
  assert.equal(validateDocumentHeaderSample("slides.pdf", "application/pdf", pdfHeader).valid, true);

  const spoofedPdf = Buffer.from("<html><script>alert(1)</script></html>");
  assert.equal(validateDocumentHeaderSample("slides.pdf", "application/pdf", spoofedPdf).valid, false);

  const zipHeader = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00]);
  assert.equal(
    validateDocumentHeaderSample(
      "notes.docx",
      "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
      zipHeader
    ).valid,
    true
  );

  const textHeader = Buffer.from("Ôn tập Đại số tuyến tính\nChương 1: Định thức\n");
  assert.equal(validateDocumentHeaderSample("notes.txt", "text/plain", textHeader).valid, true);

  const binaryTxt = Buffer.from([0x00, 0x01, 0x02, 0x03]);
  assert.equal(validateDocumentHeaderSample("notes.txt", "text/plain", binaryTxt).valid, false);
});

test("parseDocumentSource recognizes R2 document objects and /api/files/doc URLs", () => {
  const r2Source = parseDocumentSource({
    storageProvider: "r2",
    storageKey: "documents/123-demo.pdf",
    fileUrl: "https://studyhub-api.onrender.com/api/files/doc/507f1f77bcf86cd799439011",
  });
  assert.deepEqual(r2Source, {
    kind: "r2",
    storageProvider: "r2",
    storageKey: "documents/123-demo.pdf",
  });

  const urlOnly = parseDocumentSource("https://studyhub-api.onrender.com/api/files/doc/507f1f77bcf86cd799439011");
  assert.deepEqual(urlOnly, {
    kind: "r2-doc",
    documentId: "507f1f77bcf86cd799439011",
  });
});

test("buildContentDisposition preserves UTF-8 Vietnamese filenames alongside ASCII fallback", () => {
  const header = buildContentDisposition("attachment", "01 - Định thức.pdf");
  assert.match(header, /^attachment; filename="01 - __nh th_c\.pdf"; filename\*=UTF-8''01%20-%20/);
});
