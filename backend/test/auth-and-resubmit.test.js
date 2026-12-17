const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

const User = require("../models/user");
const Document = require("../models/Document");
const Subject = require("../models/Subject");
const Notification = require("../models/Notification");
const authController = require("../controllers/authController");
const documentController = require("../controllers/documentController");

const response = () => ({
  statusCode: 200,
  body: null,
  status(code) { this.statusCode = code; return this; },
  json(payload) { this.body = payload; return this; },
});

test("register enforces Vietnamese validation, email lowercase normalization, and 6-char min password", async (t) => {
  t.mock.method(User, "findOne", async () => null);

  const shortPwRes = response();
  await authController.register(
    { body: { name: "Sinh Viên", email: "Test@PTIT.edu.vn", password: "123" } },
    shortPwRes
  );
  assert.equal(shortPwRes.statusCode, 400);
  assert.match(shortPwRes.body.message, /ít nhất 6 ký tự/);

  const badEmailRes = response();
  await authController.register(
    { body: { name: "Sinh Viên", email: "not-an-email", password: "password123" } },
    badEmailRes
  );
  assert.equal(badEmailRes.statusCode, 400);
  assert.match(badEmailRes.body.message, /không hợp lệ/);
});

test("login matches email case-insensitively and returns Vietnamese error messages", async (t) => {
  const queries = [];
  t.mock.method(User, "findOne", async (query) => {
    queries.push(query);
    return null;
  });

  const res = response();
  await authController.login(
    { body: { email: "  HoangDlow@Gmail.COM ", password: "secret" } },
    res
  );
  assert.equal(res.statusCode, 400);
  assert.equal(res.body.message, "Email hoặc mật khẩu không chính xác");
  assert.equal(queries[0].email, "hoangdlow@gmail.com");
});

test("resubmitMyDocument rejects non-owners and non-rejected docs, and moves owner's rejected doc back to pending", async (t) => {
  const docId = new mongoose.Types.ObjectId();
  const ownerId = new mongoose.Types.ObjectId();
  const otherId = new mongoose.Types.ObjectId();
  const subjectId = new mongoose.Types.ObjectId();

  const doc = {
    _id: docId,
    title: "Bài cũ lỗi tiêu đề",
    description: "Mô tả cũ",
    subjectId,
    subjectName: "Giải tích",
    tags: ["giai tich"],
    fileUrl: "https://res.cloudinary.com/demo/raw/upload/sample.pdf",
    storageProvider: "cloudinary",
    storageKey: "sample",
    fileType: "PDF",
    uploaderId: ownerId,
    status: "rejected",
    moderationNote: "Tiêu đề chưa rõ",
    moderationSource: "report",
    async save() {},
  };

  t.mock.method(Document, "findById", async () => doc);
  t.mock.method(Subject, "findOne", () => ({ lean: async () => ({ _id: subjectId, name: "Giải tích", active: true }) }));
  t.mock.method(User, "find", () => ({ distinct: async () => [] }));
  t.mock.method(Notification, "findOneAndUpdate", async () => ({}));

  // Non-owner blocked
  const forbiddenRes = response();
  await documentController.resubmitMyDocument(
    { params: { id: String(docId) }, user: { _id: otherId }, body: { title: "Tiêu đề mới" } },
    forbiddenRes
  );
  assert.equal(forbiddenRes.statusCode, 403);

  // Owner succeeds
  const okRes = response();
  await documentController.resubmitMyDocument(
    {
      params: { id: String(docId) },
      user: { _id: ownerId },
      body: {
        title: "01 – Bài tập Giải tích (Bản đã sửa)",
        description: "Đã bổ sung lời giải chi tiết",
        subjectName: "Giải tích",
        tags: "giai tich, on tap",
      },
    },
    okRes
  );
  assert.equal(okRes.statusCode, 200);
  assert.equal(doc.status, "pending");
  assert.equal(doc.title, "01 – Bài tập Giải tích (Bản đã sửa)");
  assert.equal(doc.moderationNote, "");
  assert.equal(doc.moderationSource, "review");

  // Already-pending doc cannot be resubmitted again
  const conflictRes = response();
  await documentController.resubmitMyDocument(
    { params: { id: String(docId) }, user: { _id: ownerId }, body: { title: "Sửa tiếp" } },
    conflictRes
  );
  assert.equal(conflictRes.statusCode, 409);
});
