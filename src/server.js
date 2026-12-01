
require("dotenv").config();

const express = require("express");
const path = require("path");
const leadController = require("./controllers/lead.controller");
const { verifyToken } = require("./middlewares/auth.middleware");

const app = require("./app");

// Add CSV export route BEFORE any other routes (to ensure it's registered first)
app.get("/api/export-leads-csv", verifyToken, leadController.exportCSV);

app.use(
  "/uploads",
  require("express").static(path.join(__dirname, "../uploads"))
);

app.use("/api/items", require("./routes/item.routes"));

const PORT = process.env.PORT || 5000;

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});