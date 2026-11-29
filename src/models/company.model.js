// backend/src/models/company.model.js
import mongoose from "mongoose";

const CompanySchema = new mongoose.Schema({
  name: { type: String, required: true, unique: true, trim: true },
  POCs: [{ type: mongoose.Schema.Types.ObjectId, ref: "User" }], // Array of POC user IDs
  venue: { type: String, trim: true },
  description: { type: String, trim: true },
  maxRounds: { type: Number, default: 4, min: 1, max: 4 },
  shortlistedStudents: [{ type: mongoose.Schema.Types.ObjectId, ref: "User" }], // Student user IDs
  waitlistedStudents: [{ type: mongoose.Schema.Types.ObjectId, ref: "User" }], // Student user IDs
  placedStudents: [{ type: mongoose.Schema.Types.ObjectId, ref: "User" }], // Student user IDs
  isProcessCompleted: { type: Boolean, default: false },
  placementPortalJobId: { type: String, default: null },
  // null = current/active season. Set to e.g. "2025-26" via Compass bulk-update when archiving.
  placementYear: { type: String, default: null },
}, {
  timestamps: true
});

CompanySchema.index({ name: 1 });
CompanySchema.index({ placementYear: 1 });
// Multikey index on the POCs array — getPOCDetailsByEmail (appIntegration.controller.js)
// filters companies by { POCs: pocUserId } directly, instead of scanning every company.
CompanySchema.index({ POCs: 1 });

export default mongoose.model("Company", CompanySchema);
