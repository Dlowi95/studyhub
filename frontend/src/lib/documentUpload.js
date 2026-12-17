export const fallbackSubjects = [
  "Giải tích", "Đại số tuyến tính", "Triết học Mác-Lênin",
  "Cấu trúc dữ liệu & Giải thuật", "Lập trình C/C++", "Vật lý đại cương",
  "Kinh tế vĩ mô", "Mạng máy tính", "Công nghệ phần mềm", "Cơ sở dữ liệu",
  "Lập trình Web", "An toàn thông tin", "Khác",
];

export const MAX_UPLOAD_FILE_SIZE = 100 * 1024 * 1024; // 100MB via direct R2 upload

const EXTENSION_MIME_MAP = {
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  txt: "text/plain",
};

function inferContentType(file) {
  if (file?.type) return file.type;
  const ext = String(file?.name || "").split(".").pop()?.toLowerCase() || "";
  return EXTENSION_MIME_MAP[ext] || "application/octet-stream";
}

export function validateUploadFile(file) {
  if (!file || !file.size) return "Vui lòng chọn tệp có nội dung.";
  if (file.size > MAX_UPLOAD_FILE_SIZE) return "Dung lượng file tối đa là 100MB.";
  if (!["pdf", "docx", "pptx", "xlsx", "txt"].includes(file.name.split(".").pop().toLowerCase())) {
    return "Chỉ chấp nhận file PDF, DOCX, PPTX, XLSX hoặc TXT.";
  }
  return "";
}

function putFileToPresignedUrl(uploadUrl, file, contentType, onUploadProgress) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", uploadUrl, true);
    xhr.setRequestHeader("Content-Type", contentType || "application/octet-stream");

    if (onUploadProgress) {
      xhr.upload.onprogress = (event) => {
        if (event.lengthComputable && event.total > 0) {
          onUploadProgress(Math.round((event.loaded / event.total) * 100));
        }
      };
    }

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        onUploadProgress?.(100);
        resolve();
      } else {
        reject(new Error(`Không thể tải tệp lên kho lưu trữ (HTTP ${xhr.status}).`));
      }
    };

    xhr.onerror = () => {
      reject(new Error("Kết nối tải lên kho lưu trữ bị gián đoạn. Vui lòng kiểm tra mạng hoặc cấu hình CORS R2."));
    };

    xhr.onabort = () => {
      reject(new Error("Tải tệp lên đã bị hủy."));
    };

    xhr.send(file);
  });
}

export async function uploadDocumentFile({
  file,
  title,
  description,
  subjectName,
  tags,
  variantOf,
  apiUrl,
  token,
  onUploadProgress,
}) {
  const contentType = inferContentType(file);
  const metadataPayload = variantOf
    ? { variantOf }
    : {
        title: title?.trim(),
        description: description?.trim() || "",
        subjectName,
        tags,
      };

  // 1. Ask backend for a direct Cloudflare R2 presigned PUT URL (falls back to proxy if R2 is unset)
  const presignRes = await fetch(`${apiUrl}/documents/upload/presign`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({
      ...metadataPayload,
      fileName: file.name,
      contentType,
      fileSize: file.size,
    }),
  });

  const presignData = await presignRes.json().catch(() => ({}));
  if (!presignRes.ok) {
    throw new Error(presignData.message || "Không thể khởi tạo phiên tải lên tài liệu.");
  }

  if (presignData.mode === "direct" && presignData.uploadUrl && presignData.uploadToken) {
    // 2. Upload file bytes straight from browser to Cloudflare R2
    await putFileToPresignedUrl(
      presignData.uploadUrl,
      file,
      presignData.contentType || contentType,
      onUploadProgress
    );

    // 3. Confirm upload with backend to verify file signature and save metadata
    const completeRes = await fetch(`${apiUrl}/documents/upload/complete`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        ...metadataPayload,
        uploadToken: presignData.uploadToken,
      }),
    });

    const completeData = await completeRes.json().catch(() => ({}));
    if (!completeRes.ok) {
      throw new Error(completeData.message || "Không thể hoàn tất lưu tài liệu.");
    }
    return completeData.document;
  }

  // Fallback: legacy multipart upload through backend server (e.g. local dev without R2)
  const formData = new FormData();
  if (variantOf) {
    formData.append("variantOf", variantOf);
  } else {
    formData.append("title", title.trim());
    formData.append("description", description?.trim() || "");
    formData.append("subjectName", subjectName);
    if (tags !== undefined) formData.append("tags", tags);
  }
  formData.append("file", file);

  const response = await fetch(`${apiUrl}/documents/upload`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${token}`,
    },
    body: formData,
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.message || "Upload thất bại.");
  }
  return data.document;
}

export async function uploadDocumentsIndividually({ files, subjectName, docType, description, tags, apiUrl, token, onProgress }) {
  const uploaded = [];
  const failed = [];

  for (let index = 0; index < files.length; index += 1) {
    const item = files[index];
    try {
      const document = await uploadDocumentFile({
        file: item.file,
        title: item.title.trim(),
        description: description?.trim() || `${docType} - ${subjectName}`,
        subjectName,
        tags: tags?.trim() || subjectName,
        apiUrl,
        token,
      });
      uploaded.push(document);
    } catch (error) {
      failed.push({ title: item.title, fileName: item.file.name, message: error.message || "Lỗi kết nối máy chủ." });
    } finally {
      onProgress?.(index + 1, files.length);
    }
  }

  return { uploaded, failed };
}
