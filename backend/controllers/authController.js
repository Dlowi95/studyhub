const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const User = require("../models/user");
const cloudinary = require("../config/cloudinary");
const r2Storage = require("../config/r2Storage");

const avatarDir = path.join(__dirname, "..", "uploads", "avatars");
const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MIN_PASSWORD_LENGTH = 6;
const MAX_PASSWORD_LENGTH = 128;

const escapeRegex = (value = "") => String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const normalizeEmail = (value = "") => String(value || "").trim().toLowerCase();

const findUserByEmailInsensitive = async (normalizedEmail) => {
  const exact = await User.findOne({ email: normalizedEmail });
  if (exact) return exact;
  return User.findOne({ email: { $regex: new RegExp(`^${escapeRegex(normalizedEmail)}$`, "i") } });
};

const getSafeAvatarExtension = (file) => {
  const mimeMap = {
    "image/jpeg": ".jpg",
    "image/jpg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "image/gif": ".gif",
  };
  if (mimeMap[file?.mimetype]) return mimeMap[file.mimetype];
  const ext = path.extname(file?.originalname || "").toLowerCase();
  return [".jpg", ".jpeg", ".png", ".webp", ".gif"].includes(ext) ? ext : ".png";
};

const extractR2AvatarKeyFromUrl = (avatarUrl = "") => {
  if (typeof avatarUrl !== "string" || !avatarUrl) return "";
  try {
    const parsed = new URL(avatarUrl, "http://studyhub.local");
    const match = parsed.pathname.match(/^\/api\/files\/avatar\/([a-zA-Z0-9._-]+)$/);
    return match ? `avatars/${match[1]}` : "";
  } catch {
    return "";
  }
};

const saveLocalAvatar = async (file, req) => {
  await fs.promises.mkdir(avatarDir, { recursive: true });
  const ext = getSafeAvatarExtension(file);
  const safeName = `${Date.now()}-${crypto.randomBytes(4).toString("hex")}${ext}`;
  const filePath = path.join(avatarDir, safeName);
  await fs.promises.writeFile(filePath, file.buffer);
  const baseUrl = process.env.BASE_URL || process.env.RENDER_EXTERNAL_URL || (req ? `${req.protocol}://${req.get("host")}` : `http://localhost:${process.env.PORT || 5000}`);
  return `${baseUrl}/uploads/avatars/${encodeURIComponent(safeName)}`;
};

exports.register = async (req, res) => {
  try {
    const { name, email, password } = req.body || {};
    const trimmedName = typeof name === "string" ? name.trim() : "";
    const normalizedEmail = normalizeEmail(email);

    if (!trimmedName || !normalizedEmail || typeof password !== "string" || !password) {
      return res.status(400).json({ message: "Vui lòng nhập đầy đủ họ tên, email và mật khẩu" });
    }
    if (trimmedName.length < 2 || trimmedName.length > 80) {
      return res.status(400).json({ message: "Họ và tên phải từ 2 đến 80 ký tự" });
    }
    if (!EMAIL_REGEX.test(normalizedEmail)) {
      return res.status(400).json({ message: "Địa chỉ email không hợp lệ" });
    }
    if (password.length < MIN_PASSWORD_LENGTH) {
      return res.status(400).json({ message: `Mật khẩu phải có ít nhất ${MIN_PASSWORD_LENGTH} ký tự` });
    }
    if (password.length > MAX_PASSWORD_LENGTH) {
      return res.status(400).json({ message: `Mật khẩu tối đa ${MAX_PASSWORD_LENGTH} ký tự` });
    }

    const existingUser = await findUserByEmailInsensitive(normalizedEmail);
    if (existingUser) {
      return res.status(400).json({ message: "Email này đã được đăng ký tài khoản" });
    }

    const salt = await bcrypt.genSalt(10);
    const passwordHash = await bcrypt.hash(password, salt);

    const newUser = new User({
      name: trimmedName,
      email: normalizedEmail,
      passwordHash,
      role: "student",
      status: "active",
      avatarUrl: "",
    });

    await newUser.save();

    // Generate token
    const token = jwt.sign(
      { id: newUser._id, role: newUser.role },
      process.env.JWT_SECRET,
      { expiresIn: "7d" }
    );

    res.status(201).json({
      message: "Đăng ký tài khoản thành công",
      token,
      user: {
        id: newUser._id,
        name: newUser.name,
        email: newUser.email,
        role: newUser.role,
        status: newUser.status,
        avatarUrl: newUser.avatarUrl || "",
      },
    });
  } catch (error) {
    res.status(500).json({ message: "Lỗi máy chủ khi đăng ký tài khoản", error: error.message });
  }
};

exports.login = async (req, res) => {
  try {
    const { email, password } = req.body || {};
    const normalizedEmail = normalizeEmail(email);

    if (!normalizedEmail || typeof password !== "string" || !password) {
      return res.status(400).json({ message: "Vui lòng nhập đầy đủ email và mật khẩu" });
    }

    const user = await findUserByEmailInsensitive(normalizedEmail);
    if (!user) {
      return res.status(400).json({ message: "Email hoặc mật khẩu không chính xác" });
    }

    if (user.status === "blocked") {
      return res.status(403).json({ message: "Tài khoản của bạn đã bị khóa. Vui lòng liên hệ quản trị viên." });
    }

    const isMatch = await bcrypt.compare(password, user.passwordHash);
    if (!isMatch) {
      return res.status(400).json({ message: "Email hoặc mật khẩu không chính xác" });
    }

    const token = jwt.sign(
      { id: user._id, role: user.role },
      process.env.JWT_SECRET,
      { expiresIn: "7d" }
    );

    res.json({
      message: "Đăng nhập thành công",
      token,
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        role: user.role,
        status: user.status,
        avatarUrl: user.avatarUrl || "",
      },
    });
  } catch (error) {
    res.status(500).json({ message: "Lỗi máy chủ khi đăng nhập", error: error.message });
  }
};

exports.getProfile = async (req, res) => {
  try {
    // req.user is populated by authenticateToken middleware
    const user = req.user;
    res.json({
      id: user._id,
      name: user.name,
      email: user.email,
      role: user.role,
      status: user.status,
      avatarUrl: user.avatarUrl || "",
      createdAt: user.createdAt,
    });
  } catch (error) {
    res.status(500).json({ message: "Server error fetching profile", error: error.message });
  }
};

exports.updateProfile = async (req, res) => {
  try {
    const user = req.user;
    if (!user) {
      return res.status(401).json({ message: "Chưa xác thực người dùng" });
    }

    const { name } = req.body;
    if (name && name.trim()) {
      user.name = name.trim();
    }

    const previousAvatarKey = extractR2AvatarKeyFromUrl(user.avatarUrl);

    if (req.file) {
      let avatarUrl = "";
      if (r2Storage.isConfigured) {
        const ext = getSafeAvatarExtension(req.file);
        const fileName = `${user._id}-${Date.now()}-${crypto.randomBytes(4).toString("hex")}${ext}`;
        const storageKey = `avatars/${fileName}`;
        await r2Storage.uploadBufferToR2({
          storageKey,
          buffer: req.file.buffer,
          contentType: req.file.mimetype || "image/png",
          originalName: req.file.originalname || fileName,
        });
        const baseUrl = String(
          process.env.BASE_URL ||
            process.env.RENDER_EXTERNAL_URL ||
            (req ? `${req.protocol}://${req.get("host")}` : `http://localhost:${process.env.PORT || 5000}`)
        ).replace(/\/$/, "");
        avatarUrl = `${baseUrl}/api/files/avatar/${encodeURIComponent(fileName)}`;
      } else if (cloudinary.isConfigured) {
        try {
          const result = await new Promise((resolve, reject) => {
            const stream = cloudinary.uploader.upload_stream(
              {
                folder: "studyhub/avatars",
                resource_type: "image",
              },
              (error, uploadResult) => {
                if (error) reject(error);
                else resolve(uploadResult);
              }
            );
            stream.end(req.file.buffer);
          });
          avatarUrl = result.secure_url;
        } catch {
          avatarUrl = await saveLocalAvatar(req.file, req);
        }
      } else {
        avatarUrl = await saveLocalAvatar(req.file, req);
      }
      user.avatarUrl = avatarUrl;
    } else if (req.body.avatarUrl) {
      user.avatarUrl = req.body.avatarUrl;
    }

    await user.save();

    if (req.file && previousAvatarKey && previousAvatarKey !== extractR2AvatarKeyFromUrl(user.avatarUrl)) {
      void r2Storage.deleteR2Object(previousAvatarKey).catch((cleanupError) => {
        console.warn("Không thể xóa ảnh đại diện cũ trên R2:", cleanupError.message);
      });
    }

    return res.json({
      message: "Cập nhật hồ sơ thành công",
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        role: user.role,
        status: user.status,
        avatarUrl: user.avatarUrl || "",
        createdAt: user.createdAt,
      },
    });
  } catch (error) {
    return res.status(500).json({
      message: "Lỗi cập nhật hồ sơ",
      error: error.message,
    });
  }
};

exports.googleLogin = async (req, res) => {
  try {
    const { token, accessToken, credential, idToken } = req.body;
    const googleAuthToken = accessToken || token || credential || idToken;

    if (!googleAuthToken) {
      return res.status(400).json({ message: "Thiếu token xác thực Google" });
    }

    let verifiedEmail = "";
    let verifiedName = "";
    let verifiedPicture = "";

    // 1. Xác thực Google OAuth2 Access Token hoặc ID Token với Google APIs
    try {
      if (credential || idToken) {
        // Xác thực Google ID Token
        const verifyRes = await fetch(
          `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential || idToken)}`
        );
        if (!verifyRes.ok) {
          throw new Error("ID Token Google không hợp lệ");
        }
        const payload = await verifyRes.json();
        verifiedEmail = payload.email;
        verifiedName = payload.name;
        verifiedPicture = payload.picture;
      } else {
        // Xác thực Google Access Token qua UserInfo endpoint
        const verifyRes = await fetch("https://www.googleapis.com/oauth2/v3/userinfo", {
          headers: { Authorization: `Bearer ${googleAuthToken}` },
        });
        if (!verifyRes.ok) {
          throw new Error("Access Token Google không hợp lệ hoặc đã hết hạn");
        }
        const profile = await verifyRes.json();
        verifiedEmail = profile.email;
        verifiedName = profile.name || profile.given_name;
        verifiedPicture = profile.picture;
      }
    } catch (verifyErr) {
      return res.status(401).json({
        message: "Xác thực tài khoản Google thất bại: " + verifyErr.message,
      });
    }

    if (!verifiedEmail) {
      return res.status(400).json({ message: "Không tìm thấy email từ tài khoản Google được xác thực" });
    }

    const email = verifiedEmail.toLowerCase().trim();
    const name = (verifiedName || req.body.name || email.split("@")[0]).trim();
    const avatarUrl = verifiedPicture || req.body.avatarUrl || "";

    // Check if user exists
    let user = await User.findOne({ email });

    if (!user) {
      const userCount = await User.countDocuments();
      const assignedRole = userCount === 0 ? "admin" : "student";

      const dummyHash = await bcrypt.hash(Math.random().toString(36), 10);

      user = new User({
        name,
        email,
        passwordHash: dummyHash,
        role: assignedRole,
        avatarUrl,
        status: "active",
      });

      await user.save();
    } else {
      // Keep a previously uploaded avatar instead of replacing it on Google login.
      if (avatarUrl && !user.avatarUrl) {
        user.avatarUrl = avatarUrl;
        await user.save();
      }
    }

    if (user.status === "blocked") {
      return res.status(403).json({ message: "Tài khoản của bạn đã bị khoá" });
    }

    const appToken = jwt.sign(
      { id: user._id, role: user.role },
      process.env.JWT_SECRET,
      { expiresIn: "7d" }
    );

    return res.json({
      message: "Đăng nhập Google thành công",
      token: appToken,
      user: {
        id: user._id,
        name: user.name,
        email: user.email,
        role: user.role,
        status: user.status,
        avatarUrl: user.avatarUrl || "",
      },
    });
  } catch (error) {
    return res.status(500).json({ message: "Lỗi xử lý đăng nhập Google", error: error.message });
  }
};

