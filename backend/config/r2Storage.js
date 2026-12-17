const {
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} = require("@aws-sdk/client-s3");
const { getSignedUrl } = require("@aws-sdk/s3-request-presigner");
require("dotenv").config();

const MAX_DIRECT_UPLOAD_SIZE = 100 * 1024 * 1024; // 100MB for direct R2 uploads

const isPlaceholderValue = (value) =>
  typeof value !== "string" ||
  value.trim() === "" ||
  /your_|example_|placeholder|changeme|<account_id>/i.test(value.trim());

const readR2Config = () => {
  const endpoint = String(process.env.S3_ENDPOINT || "").trim().replace(/\/+$/, "");
  const bucket = String(process.env.S3_BUCKET || "").trim();
  const accessKeyId = String(process.env.S3_ACCESS_KEY_ID || "").trim();
  const secretAccessKey = String(process.env.S3_SECRET_ACCESS_KEY || "").trim();
  const region = String(process.env.S3_REGION || "auto").trim() || "auto";

  const configured =
    !isPlaceholderValue(endpoint) &&
    !isPlaceholderValue(bucket) &&
    !isPlaceholderValue(accessKeyId) &&
    !isPlaceholderValue(secretAccessKey);

  return { endpoint, bucket, accessKeyId, secretAccessKey, region, configured };
};

let cachedClient = null;
let cachedKey = "";

const getS3Client = () => {
  const config = readR2Config();
  if (!config.configured) {
    const error = new Error("Cloudflare R2 / S3 storage chưa được cấu hình");
    error.code = "STORAGE_NOT_CONFIGURED";
    error.status = 503;
    throw error;
  }

  const cacheKey = `${config.endpoint}|${config.bucket}|${config.accessKeyId}|${config.region}`;
  if (!cachedClient || cachedKey !== cacheKey) {
    cachedClient = new S3Client({
      region: config.region,
      endpoint: config.endpoint,
      credentials: {
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
      },
      // Disable AWS SDK v3 automatic CRC32 headers on presigned URLs so browser
      // PUT uploads to Cloudflare R2 succeed without checksum signature errors.
      requestChecksumCalculation: "WHEN_REQUIRED",
      responseChecksumValidation: "WHEN_REQUIRED",
    });
    cachedKey = cacheKey;
  }

  return { client: cachedClient, bucket: config.bucket, endpoint: config.endpoint };
};

const isR2Configured = () => readR2Config().configured;

const getStorageProviderName = () => {
  const { endpoint } = readR2Config();
  return endpoint.includes(".r2.cloudflarestorage.com") ? "r2" : "s3";
};

const safeAsciiName = (value = "document") =>
  String(value).replace(/[^\x20-\x7E]/g, "_").replace(/["\\]/g, "_");

const buildContentDisposition = (disposition = "inline", fileName = "document") =>
  `${disposition}; filename="${safeAsciiName(fileName)}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;

const isNotFoundS3Error = (error) => {
  const status = error?.$metadata?.httpStatusCode;
  const name = String(error?.name || error?.Code || "");
  return status === 404 || name === "NotFound" || name === "NoSuchKey";
};

const createPresignedUploadUrl = async ({ storageKey, contentType, expiresIn = 600 }) => {
  const { client, bucket } = getS3Client();
  const command = new PutObjectCommand({
    Bucket: bucket,
    Key: storageKey,
    ContentType: contentType || "application/octet-stream",
  });
  return getSignedUrl(client, command, { expiresIn });
};

const createPresignedGetUrl = async ({
  storageKey,
  fileName = "document",
  contentType,
  disposition = "inline",
  expiresIn = 900,
}) => {
  const { client, bucket } = getS3Client();
  const command = new GetObjectCommand({
    Bucket: bucket,
    Key: storageKey,
    ResponseContentDisposition: buildContentDisposition(disposition, fileName),
    ...(contentType ? { ResponseContentType: contentType } : {}),
  });
  return getSignedUrl(client, command, { expiresIn });
};

const uploadBufferToR2 = async ({ storageKey, buffer, contentType, originalName }) => {
  const { client, bucket } = getS3Client();
  const command = new PutObjectCommand({
    Bucket: bucket,
    Key: storageKey,
    Body: buffer,
    ContentType: contentType || "application/octet-stream",
    Metadata: originalName ? { originalname: encodeURIComponent(originalName) } : undefined,
  });
  await client.send(command);
  return {
    storageKey,
    size: buffer.length,
    storageProvider: getStorageProviderName(),
  };
};

const headR2Object = async (storageKey) => {
  const { client, bucket } = getS3Client();
  try {
    const result = await client.send(
      new HeadObjectCommand({
        Bucket: bucket,
        Key: storageKey,
      })
    );
    return {
      contentLength: Number(result.ContentLength || 0),
      contentType: result.ContentType || "application/octet-stream",
      etag: result.ETag || "",
    };
  } catch (error) {
    if (isNotFoundS3Error(error)) {
      const missing = new Error("Tệp nguồn không còn trong kho lưu trữ.");
      missing.code = "DOCUMENT_FILE_MISSING";
      missing.status = 410;
      throw missing;
    }
    throw error;
  }
};

const streamToBuffer = async (body, maxSize) => {
  if (!body) return Buffer.alloc(0);
  if (typeof body.transformToByteArray === "function" && !maxSize) {
    return Buffer.from(await body.transformToByteArray());
  }

  const chunks = [];
  let totalSize = 0;
  for await (const chunk of body) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    totalSize += buf.length;
    if (maxSize && totalSize > maxSize) {
      if (typeof body.destroy === "function") body.destroy();
      const err = new Error("Tệp vượt quá giới hạn xem trước 25MB");
      err.code = "DOCUMENT_FILE_TOO_LARGE";
      err.status = 413;
      throw err;
    }
    chunks.push(buf);
  }
  return Buffer.concat(chunks);
};

const readR2ByteRange = async (storageKey, start = 0, end = 8191) => {
  const { client, bucket } = getS3Client();
  try {
    const result = await client.send(
      new GetObjectCommand({
        Bucket: bucket,
        Key: storageKey,
        Range: `bytes=${start}-${end}`,
      })
    );
    return streamToBuffer(result.Body, end - start + 1024);
  } catch (error) {
    if (isNotFoundS3Error(error)) {
      const missing = new Error("Tệp nguồn không còn trong kho lưu trữ.");
      missing.code = "DOCUMENT_FILE_MISSING";
      missing.status = 410;
      throw missing;
    }
    throw error;
  }
};

const readR2Buffer = async (storageKey, maxSize = 25 * 1024 * 1024) => {
  const meta = await headR2Object(storageKey);
  if (maxSize && meta.contentLength > maxSize) {
    const err = new Error("Tệp vượt quá giới hạn xem trước 25MB");
    err.code = "DOCUMENT_FILE_TOO_LARGE";
    err.status = 413;
    throw err;
  }

  const { client, bucket } = getS3Client();
  try {
    const result = await client.send(
      new GetObjectCommand({
        Bucket: bucket,
        Key: storageKey,
      })
    );
    return streamToBuffer(result.Body, maxSize);
  } catch (error) {
    if (isNotFoundS3Error(error)) {
      const missing = new Error("Tệp nguồn không còn trong kho lưu trữ.");
      missing.code = "DOCUMENT_FILE_MISSING";
      missing.status = 410;
      throw missing;
    }
    throw error;
  }
};

const deleteR2Object = async (storageKey) => {
  if (!storageKey || !isR2Configured()) return;
  const { client, bucket } = getS3Client();
  try {
    await client.send(
      new DeleteObjectCommand({
        Bucket: bucket,
        Key: storageKey,
      })
    );
  } catch (error) {
    if (!isNotFoundS3Error(error)) throw error;
  }
};

module.exports = {
  MAX_DIRECT_UPLOAD_SIZE,
  buildContentDisposition,
  createPresignedGetUrl,
  createPresignedUploadUrl,
  deleteR2Object,
  getS3Client,
  getStorageProviderName,
  headR2Object,
  isR2Configured,
  readR2Buffer,
  readR2ByteRange,
  uploadBufferToR2,
  get isConfigured() {
    return isR2Configured();
  },
};
