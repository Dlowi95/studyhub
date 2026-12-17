const test = require("node:test");
const assert = require("node:assert/strict");
const mongoose = require("mongoose");

const AuditLog = require("../models/AuditLog");
const Document = require("../models/Document");
const DocumentDownload = require("../models/DocumentDownload");
const DocumentInteraction = require("../models/DocumentInteraction");
const Notification = require("../models/Notification");
const Report = require("../models/report");
const Review = require("../models/review");
const ReviewReply = require("../models/ReviewReply");
const reports = require("../controllers/reportController");

const response = () => ({
  statusCode: 200,
  body: null,
  status(code) { this.statusCode = code; return this; },
  json(payload) { this.body = payload; return this; },
});

test("resolve_reject hides approved doc, frees variantFormatKey, and sends distinct messages to uploader and reporter", async (t) => {
  const reportId = new mongoose.Types.ObjectId();
  const docId = new mongoose.Types.ObjectId();
  const uploaderId = new mongoose.Types.ObjectId();
  const reporterId = new mongoose.Types.ObjectId();
  const adminId = new mongoose.Types.ObjectId();

  const document = {
    _id: docId,
    title: "06 – Bài giảng về lực và chuyển động",
    uploaderId,
    status: "approved",
    variantGroupId: docId,
    variantFormatKey: "PPTX",
    async save() {},
  };
  const report = {
    _id: reportId,
    documentId: { _id: docId, title: document.title, status: "approved" },
    reporterId,
    reason: "Nội dung sai lệch, đề thi lỗi đáp án",
    status: "pending",
    async save() {},
  };

  const sentNotifications = [];
  t.mock.method(Report, "findById", () => ({ populate: async () => report }));
  t.mock.method(Document, "findById", async () => document);
  t.mock.method(AuditLog, "create", async () => ({}));
  t.mock.method(Notification, "findOneAndUpdate", async (filter, update) => {
    sentNotifications.push({ recipient: String(filter.recipient), ...update.$set });
  });

  const res = response();
  await reports.updateReportStatus(
    {
      params: { id: String(reportId) },
      body: {
        action: "resolve_reject",
        uploaderReason: "Nội dung bài giảng có sai sót ở phần đáp án",
        adminFeedback: "Cảm ơn bạn đã báo cáo. Ban quản trị đã gỡ tài liệu khỏi thư viện.",
      },
      user: { _id: adminId, role: "admin", name: "Admin" },
    },
    res
  );

  assert.equal(res.statusCode, 200);
  assert.equal(document.status, "rejected");
  assert.equal(document.moderationSource, "report");
  assert.equal(document.moderationNote, "Nội dung bài giảng có sai sót ở phần đáp án");
  assert.equal(document.variantFormatKey, undefined);

  const uploaderNotif = sentNotifications.find((n) => n.recipient === String(uploaderId));
  const reporterNotif = sentNotifications.find((n) => n.recipient === String(reporterId));

  assert.ok(uploaderNotif);
  assert.equal(uploaderNotif.title, "Tài liệu đã bị gỡ khỏi thư viện");
  assert.match(uploaderNotif.message, /đã bị gỡ hiển thị công khai/);
  assert.match(uploaderNotif.message, /Nội dung bài giảng có sai sót ở phần đáp án/);
  assert.doesNotMatch(uploaderNotif.message, /từ chối phê duyệt|chưa được phê duyệt/i);

  assert.ok(reporterNotif);
  assert.equal(reporterNotif.title, "Báo cáo vi phạm đã được xử lý");
  assert.match(reporterNotif.message, /Cảm ơn bạn đã báo cáo/);
});

test("resolve_delete notifies both the uploader and the reporter when permanently deleting a reported document", async (t) => {
  const reportId = new mongoose.Types.ObjectId();
  const docId = new mongoose.Types.ObjectId();
  const uploaderId = new mongoose.Types.ObjectId();
  const reporterId = new mongoose.Types.ObjectId();
  const adminId = new mongoose.Types.ObjectId();

  const report = {
    _id: reportId,
    documentId: { _id: docId, title: "Tài liệu vi phạm", status: "approved" },
    reporterId,
    reason: "Vi phạm bản quyền",
    status: "pending",
    async save() {},
  };

  const sentNotifications = [];
  t.mock.method(Report, "findById", () => ({ populate: async () => report }));
  t.mock.method(Document, "findById", async () => ({
    _id: docId,
    title: "Tài liệu vi phạm",
    uploaderId,
    fileUrl: "",
  }));
  t.mock.method(Report, "updateMany", async () => ({}));
  t.mock.method(Review, "deleteMany", async () => ({}));
  t.mock.method(Review, "find", () => ({ select: async () => [] }));
  t.mock.method(ReviewReply, "deleteMany", async () => ({}));
  t.mock.method(Notification, "deleteMany", async () => ({}));
  t.mock.method(Notification, "updateMany", async () => ({}));
  t.mock.method(DocumentDownload, "deleteMany", async () => ({}));
  t.mock.method(DocumentInteraction, "deleteMany", async () => ({}));
  t.mock.method(Document, "findByIdAndDelete", async () => ({}));
  t.mock.method(AuditLog, "create", async () => ({}));
  t.mock.method(Notification, "findOneAndUpdate", async (filter, update) => {
    sentNotifications.push({ recipient: String(filter.recipient), ...update.$set });
  });

  const res = response();
  await reports.updateReportStatus(
    {
      params: { id: String(reportId) },
      body: {
        action: "resolve_delete",
        uploaderReason: "Vi phạm bản quyền tài liệu",
        adminFeedback: "Đã xác minh và xóa vĩnh viễn tài liệu.",
      },
      user: { _id: adminId, role: "admin", name: "Admin" },
    },
    res
  );

  assert.equal(res.statusCode, 200);
  const uploaderNotif = sentNotifications.find((n) => n.recipient === String(uploaderId));
  const reporterNotif = sentNotifications.find((n) => n.recipient === String(reporterId));

  assert.ok(uploaderNotif);
  assert.equal(uploaderNotif.title, "Tài liệu đã bị xóa do vi phạm");
  assert.match(uploaderNotif.message, /xóa vĩnh viễn/);
  assert.match(uploaderNotif.message, /Vi phạm bản quyền tài liệu/);

  assert.ok(reporterNotif);
  assert.equal(reporterNotif.title, "Báo cáo vi phạm đã được xử lý");
  assert.match(reporterNotif.message, /xóa vĩnh viễn tài liệu/);
});
