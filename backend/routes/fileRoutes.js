const express = require("express");
const { downloadDocumentById, downloadStoredFile, serveAvatar } = require("../controllers/fileController");
const { optionalAuthenticateToken } = require("../middleware/auth");

const router = express.Router();

router.get("/avatar/:fileName", serveAvatar);
router.get("/doc/:id", optionalAuthenticateToken, downloadDocumentById);
router.get("/:id", optionalAuthenticateToken, downloadStoredFile);

module.exports = router;
