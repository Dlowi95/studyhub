const cloudinary = require("cloudinary").v2;
require("dotenv").config();

const isPlaceholderValue = (value) =>
  typeof value !== "string" ||
  value.trim() === "" ||
  /your_|example_|placeholder|changeme/i.test(value.trim());

const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
const apiKey = process.env.CLOUDINARY_API_KEY;
const apiSecret = process.env.CLOUDINARY_API_SECRET;

const isConfigured =
  Boolean(cloudName) &&
  Boolean(apiKey) &&
  Boolean(apiSecret) &&
  !isPlaceholderValue(cloudName) &&
  !isPlaceholderValue(apiKey) &&
  !isPlaceholderValue(apiSecret);

if (isConfigured) {
  cloudinary.config({
    cloud_name: cloudName,
    api_key: apiKey,
    api_secret: apiSecret,
  });
} else {
  const hasR2 = Boolean(process.env.S3_ENDPOINT && process.env.S3_BUCKET && process.env.S3_ACCESS_KEY_ID && process.env.S3_SECRET_ACCESS_KEY);
  if (!hasR2) {
    console.warn("Cloud object storage is not configured. Uploads will use MongoDB GridFS storage.");
  }
}

module.exports = Object.assign(cloudinary, { isConfigured });
