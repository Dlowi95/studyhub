const Report = require('../models/report');
const Document = require('../models/Document');
const Notification = require('../models/Notification');
const mongoose = require('mongoose');
const { removeDocument } = require('../utils/removeDocument');
const {
  notifyDocumentRemovedFromReport,
  notifyDocumentStatus,
  notifyReportStatus,
  notifyReportSubmitted,
} = require('../utils/notificationService');
const { recordAuditEvent } = require('../utils/auditLog');

// POST /api/reports
exports.createReport = async (req, res) => {
  try {
    const { documentId, reason } = req.body;
    const reporterId = req.user._id;

    if (!mongoose.isObjectIdOrHexString(documentId) || typeof reason !== 'string' || !reason.trim() || reason.trim().length > 2000) {
      return res.status(400).json({ message: 'Cần mã tài liệu hợp lệ và lý do từ 1 đến 2.000 ký tự' });
    }

    const document = await Document.findById(documentId);
    if (!document || document.status !== 'approved') {
      return res.status(404).json({ message: 'Không tìm thấy tài liệu' });
    }

    // Yêu cầu 5: Chặn báo cáo trùng lặp cùng 1 tài liệu
    const existingReport = await Report.findOne({
      documentId,
      reporterId,
    });

    if (existingReport) {
      if (existingReport.status === 'pending') {
        return res.status(400).json({
          message: 'Bạn đã gửi báo cáo cho tài liệu này rồi và đang chờ quản trị viên xử lý.',
          report: existingReport,
        });
      } else {
        return res.status(400).json({
          message: 'Bạn đã báo cáo tài liệu này trước đó.',
          report: existingReport,
        });
      }
    }

    const report = await Report.create({
      documentId,
      reporterId,
      reason: reason.trim(),
      documentTitle: document.title,
    });

    await notifyReportSubmitted(report, document).catch((notificationError) => {
      console.error('Không thể tạo thông báo báo cáo mới:', notificationError.message);
    });

    res.status(201).json({ report });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Lỗi server khi gửi báo cáo' });
  }
};

// GET /api/reports/check/:documentId (Kiểm tra xem người dùng hiện tại đã báo cáo tài liệu chưa)
exports.checkReportStatus = async (req, res) => {
  try {
    const { documentId } = req.params;
    if (!mongoose.isObjectIdOrHexString(documentId)) return res.status(400).json({ message: 'Mã tài liệu không hợp lệ' });
    const reporterId = req.user._id;

    const existingReport = await Report.findOne({
      documentId,
      reporterId,
    }).sort({ createdAt: -1 });

    if (existingReport) {
      return res.json({
        hasReported: true,
        status: existingReport.status,
        reportId: existingReport._id,
        createdAt: existingReport.createdAt,
      });
    }

    res.json({
      hasReported: false,
      status: null,
      reportId: null,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Lỗi server khi kiểm tra trạng thái báo cáo' });
  }
};

// GET /api/reports/my  (người dùng xem báo cáo của chính mình)
exports.getMyReports = async (req, res) => {
  try {
    const reports = await Report.find({ reporterId: req.user._id })
      .populate('documentId', 'title status uploaderId moderationNote moderationSource')
      .sort({ createdAt: -1 });

    const safeReports = reports.map((report) => {
      const result = report.toObject();
      const document = result.documentId;
      if (!document) {
        result.canViewDocument = false;
        return result;
      }

      result.canViewDocument = document.status === 'approved' ||
        String(document.uploaderId?._id || document.uploaderId) === String(req.user._id);
      result.documentId = {
        _id: document._id,
        title: document.title,
        status: document.status,
        moderationNote: result.canViewDocument ? document.moderationNote : '',
        moderationSource: result.canViewDocument ? document.moderationSource : '',
      };
      return result;
    });

    res.json({ reports: safeReports });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Lỗi server khi lấy báo cáo của bạn' });
  }
};

// GET /api/reports  (chỉ admin — dùng middleware authorizeRoles('admin'))
exports.getAllReports = async (req, res) => {
  try {
    const { status } = req.query;
    const filter = req.user?.role === 'moderator' ? { status: 'pending' } : (status ? { status } : {});

    const reports = await Report.find(filter)
      .populate('documentId', 'title fileUrl status')
      .populate('reporterId', req.user?.role === 'moderator' ? 'name' : 'name email')
      .populate('handledBy', 'name')
      .sort({ createdAt: -1 });

    res.json({ reports });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Lỗi server khi lấy danh sách báo cáo' });
  }
};

// PUT /api/reports/:id/status  (chỉ admin)
exports.updateReportStatus = async (req, res) => {
  try {
    const { id } = req.params;
    const { action, adminFeedback, uploaderReason } = req.body;
    const actions = { resolve_reject: 'resolved', resolve_delete: 'resolved', dismiss: 'dismissed' };
    if (!mongoose.isObjectIdOrHexString(id)) return res.status(400).json({ message: 'Mã báo cáo không hợp lệ' });
    if (action !== undefined && !Object.hasOwn(actions, action)) {
      return res.status(400).json({ message: 'Thao tác xử lý không hợp lệ' });
    }
    if (action === 'resolve_delete' && req.user.role !== 'admin') {
      return res.status(403).json({ message: 'Chỉ quản trị viên được xóa tài liệu' });
    }
    if (req.user.role === 'moderator' && !['resolve_reject', 'dismiss'].includes(action)) {
      return res.status(403).json({ message: 'Kiểm duyệt viên chỉ được xử lý hoặc bỏ qua báo cáo đang chờ' });
    }
    if (adminFeedback !== undefined && (typeof adminFeedback !== 'string' || adminFeedback.length > 2000)) {
      return res.status(400).json({ message: 'Phản hồi tối đa 2.000 ký tự' });
    }
    if (uploaderReason !== undefined && (typeof uploaderReason !== 'string' || uploaderReason.length > 2000)) {
      return res.status(400).json({ message: 'Lý do gửi người đăng tối đa 2.000 ký tự' });
    }
    const status = action ? actions[action] : req.body.status;

    if (!['pending', 'resolved', 'dismissed'].includes(status)) {
      return res.status(400).json({ message: 'Trạng thái không hợp lệ' });
    }

    const report = await Report.findById(id).populate('documentId', 'title status');
    if (!report) {
      return res.status(404).json({ message: 'Không tìm thấy báo cáo' });
    }
    if (req.user.role === 'moderator' && report.status !== 'pending') {
      return res.status(403).json({ message: 'Kiểm duyệt viên chỉ được xử lý báo cáo đang chờ' });
    }

    const previousStatus = report.status;
    const documentId = report.documentId?._id;
    const resolvedUploaderReason =
      typeof uploaderReason === 'string' && uploaderReason.trim()
        ? uploaderReason.trim()
        : typeof adminFeedback === 'string' && adminFeedback.trim()
          ? adminFeedback.trim()
          : report.reason;

    if (documentId && (action === 'resolve_reject' || action === 'resolve_delete')) {
      const document = await Document.findById(documentId);
      if (!document) return res.status(409).json({ message: 'Tài liệu đã thay đổi, vui lòng tải lại báo cáo' });
      report.documentTitle = document.title;
      if (action === 'resolve_delete') {
        const deletedSnapshot = {
          _id: document._id,
          title: document.title,
          uploaderId: document.uploaderId,
        };
        await removeDocument(document);
        report.documentId = null;
        if (deletedSnapshot.uploaderId) {
          await notifyDocumentRemovedFromReport({
            document: deletedSnapshot,
            reason: resolvedUploaderReason,
            reportId: report._id,
          }).catch((error) => {
            console.error('Không thể tạo thông báo xóa tài liệu:', error.message);
          });
        }
      } else {
        const previousDocumentStatus = document.status;
        document.status = 'rejected';
        document.moderationSource = 'report';
        document.moderationNote = resolvedUploaderReason;
        if (document.variantGroupId) {
          document.variantFormatKey = undefined;
        }
        await document.save();
        if (previousDocumentStatus !== 'rejected') await notifyDocumentStatus(document, 'rejected').catch((error) => {
          console.error('Không thể tạo thông báo gỡ tài liệu:', error.message);
        });
      }
    }
    report.status = status;
    report.handledBy = status === 'pending' ? null : req.user._id;
    report.resolvedAt = status === 'pending' ? null : new Date();
    if (typeof adminFeedback === 'string') {
      report.adminFeedback = adminFeedback.trim();
    }
    await report.save();

    if (previousStatus !== status || action) {
      await recordAuditEvent({
        actor: req.user,
        action: 'report_status_changed',
        entityType: 'Report',
        entityId: report._id,
        reportId: report._id,
        documentId: documentId || null,
        previousStatus,
        nextStatus: status,
        reason: typeof adminFeedback === 'string' ? adminFeedback : '',
        metadata: { action: action || 'status_update', documentTitle: report.documentTitle },
      });
    }

    if (previousStatus !== status && (status === 'resolved' || status === 'dismissed')) {
      await notifyReportStatus(report).catch((notificationError) => {
        console.error('Không thể tạo thông báo trạng thái báo cáo:', notificationError.message);
      });
    }

    res.json({ report });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Lỗi server khi cập nhật báo cáo' });
  }
};

// DELETE /api/reports/:id  (chỉ admin)
exports.deleteReport = async (req, res) => {
  try {
    const report = await Report.findByIdAndDelete(req.params.id);
    if (!report) {
      return res.status(404).json({ message: 'Không tìm thấy báo cáo' });
    }

    await Notification.deleteMany({ relatedReportId: report._id });

    res.json({ message: 'Đã xóa báo cáo' });
  } catch (err) {
    console.error(err);
    res.status(500).json({ message: 'Lỗi server khi xóa báo cáo' });
  }
};
