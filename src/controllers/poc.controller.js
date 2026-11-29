// backend/src/controllers/poc.controller.js
import crypto from "crypto";
import axios from "axios";
import Company from "../models/company.model.js";
import Shortlist, { Status, Stage, InterviewStatus } from "../models/shortlist.model.js";
import Offer, { OfferStatus } from "../models/offer.model.js";
import User from "../models/user.model.js";
import Student from "../models/student.model.js";
import StudentPresence from "../models/studentPresence.model.js";
import { logger } from "../utils/logger.js";
import { emitShortlistUpdate, emitOfferCreated, emitStudentAdded, emitOfferStatusUpdate, emitOfferReverted } from "../config/socket.js";
import { emitCompanyProcessChanged } from "../config/socket.js";
import { autoReleasePresenceIfAtCompany } from "./presence.controller.js";

const PLACEMENT_API = process.env.PLACEMENT_PORTAL_API ;
const SYNC_KEY = process.env.DDAY_SYNC_KEY || "";
function makeSyncHmacForGet() {
  return SYNC_KEY ? crypto.createHmac("sha256", SYNC_KEY).update("{}").digest("hex") : "";
}
function makeSyncHeaders(body) {
  const sig = SYNC_KEY
    ? crypto.createHmac("sha256", SYNC_KEY).update(JSON.stringify(body)).digest("hex")
    : "";
  return { "x-sync-signature": sig, "Content-Type": "application/json" };
}

/**
 * Get POC's assigned companies
 * GET /api/poc/companies
 */
export const getPOCCompanies = async (req, res) => {
  try {
    const pocId = req.user._id;
    const userRole = req.user.role;

    // Build query based on role
    let query = { POCs: pocId };
    
    // If user is a POC (not admin), exclude completed processes
    if (userRole !== 'admin') {
      query.isProcessCompleted = false;
    }
    // Admins can see all companies even if process is completed

    // Find companies where this POC is assigned
    const companies = await Company.find(query)
      .populate('POCs', 'name emailId phoneNo')
      .sort({ name: 1 })
      .lean();

    return res.json({ companies });
  } catch (err) {
    logger.error("getPOCCompanies error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

/**
 * Get shortlisted students for a company (POC view)
 * GET /api/poc/companies/:companyId/students
 */
export const getPOCCompanyStudents = async (req, res) => {
  try {
    const { companyId } = req.params;
    const userId = req.user._id;
    const userRole = req.user.role;

    // Admins can access any company
    // POCs can only access companies they're assigned to
    let company;
    
    if (userRole === 'admin') {
      // Admin can access any company (even completed processes)
      company = await Company.findById(companyId)
        .populate('POCs', 'name emailId phoneNo')
        .lean();
    } else {
      // POC must be assigned to this company AND process must not be completed
      company = await Company.findOne({
        _id: companyId,
        POCs: userId,
        isProcessCompleted: false  // POCs cannot access completed processes
      }).populate('POCs', 'name emailId phoneNo').lean();
    }

    if (!company) {
      return res.status(403).json({ 
        message: userRole === 'admin' 
          ? "Company not found" 
          : "You are not assigned to this company or the process is completed" 
      });
    }

    // Get all shortlisted students
    const shortlists = await Shortlist.find({ companyId: companyId })
      .populate('studentId', 'name emailId phoneNo')
      .lean();

    // Honor the scheduler's manual drag-and-drop order (sortOrder) instead of ignoring it and
    // always showing newest-added-first — same ordering rule as scheduler.controller.js's
    // getSchedulerShortlist: null sortOrder (never reordered) sorts after numbered ones.
    shortlists.sort((a, b) => {
      const aOrd = a.sortOrder ?? Infinity;
      const bOrd = b.sortOrder ?? Infinity;
      if (aOrd !== bOrd) return aOrd - bOrd;
      return new Date(b.createdAt) - new Date(a.createdAt);
    });

    // Get Student documents for placement status
    const studentIds = shortlists.map(s => s.studentId._id);
    const students = await Student.find({ userId: { $in: studentIds } }).lean();
    const studentMap = new Map(students.map(s => [s.userId.toString(), s]));

    // Get all offers for these students to check for rejected offers
    const offers = await Offer.find({
      companyId: companyId,
      studentId: { $in: studentIds }
    }).lean();
    const offerMap = new Map(offers.map(o => [o.studentId.toString(), o]));

    // Batch-resolve placed-company names in one query instead of one findById per
    // placed student below — this loop runs on every POC dashboard refresh, and as more
    // students get placed through the day this N+1 got proportionally slower each time.
    const placedCompanyIds = [...new Set(
      students.filter(s => s.isPlaced && s.placedCompany).map(s => s.placedCompany.toString())
    )];
    const placedCompanies = placedCompanyIds.length
      ? await Company.find({ _id: { $in: placedCompanyIds } }).select('name').lean()
      : [];
    const placedCompanyNameMap = new Map(placedCompanies.map(c => [c._id.toString(), c.name]));

    // Enrich shortlists with placement status and format for frontend
    const enrichedShortlists = shortlists.map((s) => {
      const studentDoc = studentMap.get(s.studentId._id.toString());
      const offer = offerMap.get(s.studentId._id.toString());

      // Determine currentStage based on isOffered, stage, or status
      let currentStage;
      if (s.isOffered) {
        currentStage = "OFFERED";
      } else if (s.stage) {
        currentStage = s.stage; // R1, R2, R3, R4, or REJECTED
      } else {
        currentStage = s.status.toUpperCase(); // SHORTLISTED or WAITLISTED
      }

      // Check if student is placed at THIS specific company (matching ObjectId)
      const isPlacedAtThisCompany = studentDoc?.isPlaced &&
        studentDoc?.placedCompany &&
        studentDoc.placedCompany.toString() === companyId.toString();

      // Compute whether student is placed anywhere (from Student doc) OR tracked on the Shortlist
      const studentPlacedCompanyNameFromDoc = (studentDoc && studentDoc.isPlaced && studentDoc.placedCompany)
        ? (placedCompanyNameMap.get(studentDoc.placedCompany.toString()) || "")
        : "";

      const isStudentPlacedFlag = !!(studentDoc?.isPlaced) || !!s.isStudentPlaced;
      const studentPlacedCompanyFinal = studentPlacedCompanyNameFromDoc || s.studentPlacedCompany || "";

      return {
        _id: s._id,
        companyId: s.companyId,
        companyName: s.companyName,
        status: s.status,
        stage: s.stage,
        currentStage: currentStage,
        interviewStatus: s.interviewStatus,
        isOffered: s.isOffered,
        hasRejectedOffer: offer?.approvalStatus === "REJECTED", // Check if admin rejected the offer
        createdAt: s.createdAt,
        updatedAt: s.updatedAt,
        // Propagate placed-anywhere flag so POC UI immediately reflects placement even if shortlist wasn't updated
        isStudentPlaced: isStudentPlacedFlag,
        studentPlacedCompany: studentPlacedCompanyFinal,
        student: {
          _id: s.studentId._id,
          name: s.studentId.name,
          email: s.studentId.emailId,
          phoneNumber: s.studentId.phoneNo,
          rollNumber: studentDoc?.rollNumber,
          // Keep this flag TRUE only when placed at THIS company
          isPlaced: isPlacedAtThisCompany,
          isBlocked: studentDoc?.isBlocked || false
        }
      };
    });

    // Calculate stats based on company's maxRounds
    const maxRounds = company.maxRounds || 4;
    const stats = {
      total: shortlists.length,
      shortlisted: enrichedShortlists.filter(s => s.currentStage === "SHORTLISTED").length,
      waitlisted: enrichedShortlists.filter(s => s.currentStage === "WAITLISTED").length,
      offered: enrichedShortlists.filter(s => s.isOffered).length,
      placed: students.filter(s => s.isPlaced).length,
      rejected: enrichedShortlists.filter(s => s.stage === "REJECTED").length
    };

    // Add round stats dynamically based on maxRounds
    for (let i = 1; i <= maxRounds; i++) {
      stats[`r${i}`] = enrichedShortlists.filter(s => s.stage === `R${i}`).length;
    }

    return res.json({
      company,
      shortlists: enrichedShortlists,
      stats
    });
  } catch (err) {
    logger.error("getPOCCompanyStudents error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

/**
 * Update student interview stage
 * PATCH /api/poc/shortlist/:shortlistId/stage
 * Body: { stage: "R1" | "R2" | "R3" | "R4" | "REJECTED" }
 */
export const updateInterviewStage = async (req, res) => {
  try {
    const { shortlistId } = req.params;
    const { stage } = req.body;
    const userId = req.user._id;
    const userRole = req.user.role;

    const shortlist = await Shortlist.findById(shortlistId)
      .populate('studentId', 'name emailId')
      .populate('companyId', 'name POCs maxRounds');

    if (!shortlist) {
      return res.status(404).json({ message: "Shortlist entry not found" });
    }

    // Get company's maxRounds
    const maxRounds = shortlist.companyId.maxRounds || 4;
    
    // Build valid stages based on company's maxRounds
    const validStages = [Stage.REJECTED];
    for (let i = 1; i <= maxRounds; i++) {
      validStages.push(`R${i}`);
    }

    // Validate stage
    if (!validStages.includes(stage)) {
      return res.status(400).json({ 
        message: `Invalid stage. Must be R1-R${maxRounds} or REJECTED for this company` 
      });
    }

    // Admins can update any company, POCs only their assigned companies
    if (userRole !== 'admin') {
      // Verify POC is assigned to this company
      if (!shortlist.companyId.POCs.some(poc => poc.toString() === userId.toString())) {
        return res.status(403).json({ 
          message: "You are not assigned to this company" 
        });
      }
      
      // POCs cannot update completed processes
      if (shortlist.companyId.isProcessCompleted) {
        return res.status(403).json({ 
          message: "Cannot update interview stage - process is completed" 
        });
      }
    }

    // Check if student is already placed
    const student = await Student.findOne({ userId: shortlist.studentId._id });
    if (student && student.isPlaced) {
      return res.status(400).json({ 
        message: "Student is already placed and cannot be modified" 
      });
    }

    // Save previous stage before updating (for undo functionality)
    if (shortlist.stage !== stage) {
      shortlist.previousStage = shortlist.stage;
    }

    // Update stage
    shortlist.stage = stage;
    await shortlist.save();

    logger.info(`POC ${req.user.emailId} updated ${shortlist.studentId.emailId} to stage ${stage}`);

    // Auto-release presence when student is rejected — avoids stale "busy" state
    if (stage === Stage.REJECTED) {
      autoReleasePresenceIfAtCompany(shortlist.studentId._id, shortlist.companyId._id);
    }

    // Emit socket event for real-time update
    emitShortlistUpdate(shortlist.companyId._id.toString(), shortlist.studentId._id.toString(), {
      shortlistId: shortlist._id,
      companyId: shortlist.companyId._id,
      studentId: shortlist.studentId._id,
      stage: shortlist.stage,
      updatedAt: shortlist.updatedAt
    });

    return res.json({
      message: "Interview stage updated successfully",
      shortlist
    });
  } catch (err) {
    logger.error("updateInterviewStage error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

/**
 * Update student status (shortlisted/waitlisted) and optionally clear stage
 * PATCH /api/poc/shortlist/:shortlistId/status
 * Body: { status: "shortlisted" | "waitlisted", clearStage?: boolean }
 */
export const updateShortlistStatus = async (req, res) => {
  try {
    const { shortlistId } = req.params;
    const { status, clearStage } = req.body;
    const userId = req.user._id;
    const userRole = req.user.role;

    const shortlist = await Shortlist.findById(shortlistId)
      .populate('studentId', 'name emailId')
      .populate('companyId', 'name POCs isProcessCompleted placementPortalJobId');

    if (!shortlist) {
      return res.status(404).json({ message: "Shortlist entry not found" });
    }

    // Validate status
    if (!Object.values(Status).includes(status)) {
      return res.status(400).json({ 
        message: "Invalid status. Must be 'shortlisted' or 'waitlisted'" 
      });
    }

    // Admins can update any company, POCs only their assigned companies
    if (userRole !== 'admin') {
      // Verify POC is assigned to this company
      if (!shortlist.companyId.POCs.some(poc => poc.toString() === userId.toString())) {
        return res.status(403).json({ 
          message: "You are not assigned to this company" 
        });
      }
      
      // POCs cannot update completed processes
      if (shortlist.companyId.isProcessCompleted) {
        return res.status(403).json({ 
          message: "Cannot update status - process is completed" 
        });
      }
    }

    // Check if student is already placed
    const student = await Student.findOne({ userId: shortlist.studentId._id });
    if (student && student.isPlaced) {
      return res.status(400).json({ 
        message: "Student is already placed and cannot be modified" 
      });
    }

    // Update status
    shortlist.status = status;
    shortlist.manualStatusOverride = true;

    // Clear stage if requested (when moving back from rounds to shortlisted)
    if (clearStage) {
      shortlist.stage = null;
      shortlist.interviewStatus = null;
    }

    await shortlist.save();

    logger.info(`POC ${req.user.emailId} updated ${shortlist.studentId.emailId} status to ${status}${clearStage ? ' (cleared stage)' : ''}`);

    // Fire-and-forget write-back to the placement portal so a later shortlist pull
    // (pullShortlistForCompany) doesn't stomp this manual change — see
    // manualStatusOverride on the model for the fallback if this call fails.
    if (shortlist.companyId.placementPortalJobId) {
      const webhookBody = { studentEmail: shortlist.studentId.emailId, status };
      axios
        .post(
          `${PLACEMENT_API}/sync/shortlist/${shortlist.companyId.placementPortalJobId}/status`,
          webhookBody,
          { headers: makeSyncHeaders(webhookBody), timeout: 8000 }
        )
        .then((r) =>
          logger.info(
            `[sync] Placement portal shortlist status updated for ${shortlist.studentId.emailId} ` +
              `(HTTP ${r.status}: ${JSON.stringify(r.data)})`
          )
        )
        .catch((err) =>
          logger.error(
            `[sync] Placement portal shortlist-status webhook failed for ${shortlist.studentId.emailId} ` +
              `→ ${PLACEMENT_API}/sync/shortlist/${shortlist.companyId.placementPortalJobId}/status : ` +
              (err.response
                ? `HTTP ${err.response.status} ${JSON.stringify(err.response.data)}`
                : `${err.code || ""} ${err.message}`)
          )
        );
    }

    // Emit socket event for real-time update
    emitShortlistUpdate(shortlist.companyId._id.toString(), shortlist.studentId._id.toString(), {
      shortlistId: shortlist._id,
      companyId: shortlist.companyId._id,
      studentId: shortlist.studentId._id,
      status: shortlist.status,
      stage: shortlist.stage,
      updatedAt: shortlist.updatedAt
    });

    return res.json({
      message: "Status updated successfully",
      shortlist
    });
  } catch (err) {
    logger.error("updateShortlistStatus error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

/**
 * Create offer for a student
 * POST /api/poc/shortlist/:shortlistId/offer
 */
export const createOffer = async (req, res) => {
  try {
    const { shortlistId } = req.params;
    const userId = req.user._id;
    const userRole = req.user.role;

    const shortlist = await Shortlist.findById(shortlistId)
      .populate('studentId', 'name emailId')
      .populate('companyId', 'name POCs');

    if (!shortlist) {
      return res.status(404).json({ message: "Shortlist entry not found" });
    }

    // Admins can create offers for any company, POCs only their assigned companies
    if (userRole !== 'admin') {
      // Verify POC is assigned to this company
      if (!shortlist.companyId.POCs.some(poc => poc.toString() === userId.toString())) {
        return res.status(403).json({ 
          message: "You are not assigned to this company" 
        });
      }
      
      // POCs cannot create offers for completed processes
      if (shortlist.companyId.isProcessCompleted) {
        return res.status(403).json({ 
          message: "Cannot create offer - process is completed" 
        });
      }
    }

    // Check if student is already placed
    const student = await Student.findOne({ userId: shortlist.studentId._id });
    if (student && student.isPlaced) {
      return res.status(400).json({ 
        message: "Student is already placed and cannot receive another offer" 
      });
    }

    // Check if offer already exists (including rejected offers - POC cannot create new offer)
    const existingOffer = await Offer.findOne({
      studentId: shortlist.studentId._id,
      companyId: shortlist.companyId._id
    });

    if (existingOffer) {
      const offerStatusMsg = existingOffer.approvalStatus === "REJECTED" 
        ? "Offer was rejected by admin. Cannot create new offer for this student."
        : "Offer already exists for this student";
      return res.status(400).json({ 
        message: offerStatusMsg
      });
    }

    // Create offer with PENDING approval status (requires admin approval)
    const offer = new Offer({
      studentId: shortlist.studentId._id,
      companyId: shortlist.companyId._id,
      approvalStatus: "PENDING",  // Waiting for admin approval
      offerStatus: "PENDING",      // Will be sent to student after admin approves
      venue: shortlist.companyId.venue,
      remarks: `Offer created by ${req.user.name} (POC)`
    });

    await offer.save();

    // Update shortlist to mark as offered
    shortlist.isOffered = true;
    await shortlist.save();

    // Auto-release presence — the interview is effectively concluded with an offer
    autoReleasePresenceIfAtCompany(shortlist.studentId._id, shortlist.companyId._id);

    await offer.populate('studentId', 'name emailId phoneNo');
    await offer.populate('companyId', 'name venue');

    logger.info(`POC ${req.user.emailId} created offer for ${shortlist.studentId.emailId} at ${shortlist.companyId.name} - PENDING admin approval`);

    // Emit socket events for real-time update
    emitOfferCreated(shortlist.companyId._id.toString(), shortlist.studentId._id.toString(), {
      offerId: offer._id,
      companyId: offer.companyId._id,
      studentId: offer.studentId._id,
      companyName: offer.companyId.name,
      approvalStatus: "PENDING"
    });

    // Emit status update for admin dashboard
    emitOfferStatusUpdate({
      offerId: offer._id,
      studentId: offer.studentId._id.toString(),
      companyId: offer.companyId._id.toString(),
      studentName: offer.studentId.name,
      companyName: offer.companyId.name,
      approvalStatus: "PENDING",
      action: 'created'
    });

    emitShortlistUpdate(shortlist.companyId._id.toString(), shortlist.studentId._id.toString(), {
      shortlistId: shortlist._id,
      companyId: shortlist.companyId._id,
      studentId: shortlist.studentId._id,
      stage: shortlist.stage,
      updatedAt: shortlist.updatedAt
    });

    return res.status(201).json({
      message: "Offer created successfully and sent for admin approval",
      offer,
      shortlist,
      note: "Offer will be sent to student once admin approves it"
    });
  } catch (err) {
    logger.error("createOffer error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

/**
 * Revert offer (undo offer creation)
 * DELETE /api/poc/shortlist/:shortlistId/offer
 */
export const revertOffer = async (req, res) => {
  try {
    const { shortlistId } = req.params;
    const userId = req.user._id;
    const userRole = req.user.role;

    const shortlist = await Shortlist.findById(shortlistId)
      .populate('studentId', 'name emailId')
      .populate('companyId', 'name POCs');

    if (!shortlist) {
      return res.status(404).json({ message: "Shortlist entry not found" });
    }

    // Admins can revert offers for any company, POCs only their assigned companies
    if (userRole !== 'admin') {
      if (!shortlist.companyId.POCs.some(poc => poc.toString() === userId.toString())) {
        return res.status(403).json({ 
          message: "You are not assigned to this company" 
        });
      }
      
      if (shortlist.companyId.isProcessCompleted) {
        return res.status(403).json({ 
          message: "Cannot revert offer - process is completed" 
        });
      }
    }

    // Check if offer exists
    const offer = await Offer.findOne({
      studentId: shortlist.studentId._id,
      companyId: shortlist.companyId._id
    });

    if (!offer) {
      return res.status(404).json({ 
        message: "No offer found for this student" 
      });
    }

    // Don't allow reverting admin-approved offers or student-responded offers
    if (offer.approvalStatus === "APPROVED") {
      return res.status(400).json({
        message: "Cannot revert an offer that has already been approved by admin"
      });
    }
    if (offer.offerStatus === "ACCEPTED" || offer.offerStatus === "REJECTED") {
      return res.status(400).json({
        message: `Cannot revert offer - student has already ${offer.offerStatus.toLowerCase()} it`
      });
    }

    // Delete the offer
    await Offer.deleteOne({ _id: offer._id });

    // Revert shortlist back to previous stage
    shortlist.isOffered = false;
    if (shortlist.previousStage) {
      shortlist.stage = shortlist.previousStage;
      shortlist.previousStage = null;
    }
    await shortlist.save();

    logger.info(`POC ${req.user.emailId} reverted offer for ${shortlist.studentId.emailId} at ${shortlist.companyId.name}`);

    // Emit socket events for real-time update
    emitShortlistUpdate(shortlist.companyId._id.toString(), shortlist.studentId._id.toString(), {
      shortlistId: shortlist._id,
      companyId: shortlist.companyId._id,
      studentId: shortlist.studentId._id,
      stage: shortlist.stage,
      isOffered: false,
      updatedAt: shortlist.updatedAt
    });

    // Emit offer reverted event to admin and all relevant rooms
    emitOfferReverted(shortlist.studentId._id.toString(), shortlist.companyId._id.toString(), {
      offerId: offer._id,
      shortlistId: shortlist._id,
      companyId: shortlist.companyId._id,
      studentId: shortlist.studentId._id,
      studentName: shortlist.studentId.name,
      companyName: shortlist.companyId.name,
      revertedBy: req.user.name,
      previousStage: shortlist.stage
    });

    return res.json({
      message: "Offer reverted successfully",
      shortlist
    });
  } catch (err) {
    logger.error("revertOffer error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

/**
 * Undo rejection (move student back from REJECTED to previous stage)
 * PATCH /api/poc/shortlist/:shortlistId/undo-rejection
 */
export const undoRejection = async (req, res) => {
  try {
    const { shortlistId } = req.params;
    const userId = req.user._id;
    const userRole = req.user.role;

    const shortlist = await Shortlist.findById(shortlistId)
      .populate('studentId', 'name emailId')
      .populate('companyId', 'name POCs');

    if (!shortlist) {
      return res.status(404).json({ message: "Shortlist entry not found" });
    }

    // Check if student is actually rejected
    if (shortlist.stage !== Stage.REJECTED) {
      return res.status(400).json({ 
        message: "Student is not in rejected state" 
      });
    }

    // Admins can undo for any company, POCs only their assigned companies
    if (userRole !== 'admin') {
      if (!shortlist.companyId.POCs.some(poc => poc.toString() === userId.toString())) {
        return res.status(403).json({ 
          message: "You are not assigned to this company" 
        });
      }
      
      if (shortlist.companyId.isProcessCompleted) {
        return res.status(403).json({ 
          message: "Cannot undo rejection - process is completed" 
        });
      }
    }

    // Check if student is already placed
    const student = await Student.findOne({ userId: shortlist.studentId._id });
    if (student && student.isPlaced) {
      return res.status(400).json({ 
        message: "Student is already placed and cannot be modified" 
      });
    }

    // Revert to previous stage or default to SHORTLISTED
    const previousStage = shortlist.previousStage || null;
    shortlist.stage = previousStage;
    shortlist.previousStage = null;

    await shortlist.save();

    logger.info(`POC ${req.user.emailId} undid rejection for ${shortlist.studentId.emailId} - reverted to ${previousStage || 'SHORTLISTED'}`);

    // Emit socket event for real-time update
    emitShortlistUpdate(shortlist.companyId._id.toString(), shortlist.studentId._id.toString(), {
      shortlistId: shortlist._id,
      companyId: shortlist.companyId._id,
      studentId: shortlist.studentId._id,
      stage: shortlist.stage,
      updatedAt: shortlist.updatedAt
    });

    return res.json({
      message: "Rejection undone successfully",
      shortlist
    });
  } catch (err) {
    logger.error("undoRejection error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

/**
 * Add walk-in student to company
 * POST /api/poc/companies/:companyId/walkin
 * Body: { email, name, phoneNo }
 */
export const addWalkInStudent = async (req, res) => {
  try {
    const { companyId } = req.params;
    const { email, name, phoneNo } = req.body;
    const userId = req.user._id;
    const userRole = req.user.role;

    if (!email || !email.trim()) {
      return res.status(400).json({ message: "Email is required" });
    }

    // Admins can add students to any company, POCs only their assigned companies
    let company;
    
    if (userRole === 'admin') {
      company = await Company.findById(companyId);
    } else {
      // Verify POC is assigned to this company AND process is not completed
      company = await Company.findOne({ 
        _id: companyId, 
        POCs: userId,
        isProcessCompleted: false  // POCs cannot add students to completed processes
      });
    }

    if (!company) {
      return res.status(403).json({ 
        message: userRole === 'admin' 
          ? "Company not found" 
          : "You are not assigned to this company or the process is completed" 
      });
    }

    const emailLower = email.trim().toLowerCase();

    // Find or create user by email
    let user = await User.findOne({ emailId: emailLower });
    
    if (!user) {
      user = new User({
        emailId: emailLower,
        name: name?.trim() || emailLower.split('@')[0],
        phoneNo: phoneNo?.trim() || "",
        role: "student",
        isAllowed: true
      });
      await user.save();

      // Create Student document
      const student = new Student({
        userId: user._id,
        isPlaced: false,
        shortlistedCompanies: [],
        waitlistedCompanies: [],
        placedCompany: null
      });
      await student.save();
    } else {
      // Ensure Student document exists
      let student = await Student.findOne({ userId: user._id });
      if (!student) {
        student = new Student({
          userId: user._id,
          isPlaced: false,
          shortlistedCompanies: [],
          waitlistedCompanies: [],
          placedCompany: null
        });
        await student.save();
      }
    }

    // OA eligibility check — only when company is linked to placement portal
    if (company.placementPortalJobId) {
      try {
        const { data: oaData } = await axios.get(`${PLACEMENT_API}/sync/oa-check`, {
          params: { email: emailLower, jobId: company.placementPortalJobId },
          headers: { "x-sync-signature": makeSyncHmacForGet() },
          timeout: 5000,
        });
        if (oaData.oaRequired && !oaData.oaPresent) {
          return res.status(403).json({
            message: "Student did not appear for the OA and is not eligible to walk in",
          });
        }
      } catch (oaErr) {
        // Log but do not block walk-in if placement portal is unreachable
        logger.warn(`OA eligibility check failed for ${emailLower}: ${oaErr.message}`);
      }
    }

    // Check if already shortlisted
    const existing = await Shortlist.findOne({
      studentId: user._id,
      companyId: companyId
    });

    if (existing) {
      return res.status(400).json({ 
        message: "Student is already in the shortlist for this company" 
      });
    }

    // Create shortlist entry as walk-in
    const walkInSortOrder = await Shortlist.countDocuments({ companyId });
    const shortlist = new Shortlist({
      studentId: user._id,
      companyId: companyId,
      studentEmail: user.emailId,
      companyName: company.name,
      status: Status.SHORTLISTED,
      stage: null,
      interviewStatus: null,
      isOffered: false,
      sortOrder: walkInSortOrder,
    });

    await shortlist.save();
    await shortlist.populate('studentId', 'name emailId phoneNo');

    // Update Student document
    const student = await Student.findOne({ userId: user._id });
    if (!student.shortlistedCompanies.includes(company._id)) {
      student.shortlistedCompanies.push(company._id);
      await student.save();
    }

    // Update Company document
    if (!company.shortlistedStudents.includes(user._id)) {
      company.shortlistedStudents.push(user._id);
      await company.save();
    }

    logger.info(`POC ${req.user.emailId} added walk-in ${user.emailId} to ${company.name}`);

    // Emit socket event for real-time update
    emitStudentAdded(companyId, {
      shortlistId: shortlist._id,
      companyId: companyId,
      student: shortlist.studentId._id,
      status: shortlist.status
    });

    return res.status(201).json({
      message: "Walk-in student added successfully",
      shortlist
    });
  } catch (err) {
    logger.error("addWalkInStudent error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

/**
 * Mark company interview process as completed
 * POST /api/poc/companies/:companyId/complete
 */
export const markProcessCompleted = async (req, res) => {
  try {
    const { companyId } = req.params;
    const userId = req.user._id;
    const userRole = req.user.role;

    // Admins can mark any company as completed, POCs only their assigned companies
    let company;
    
    if (userRole === 'admin') {
      company = await Company.findById(companyId);
    } else {
      // Verify POC is assigned to this company
      company = await Company.findOne({ 
        _id: companyId, 
        POCs: userId 
      });
    }

    if (!company) {
      return res.status(403).json({ 
        message: "You are not assigned to this company" 
      });
    }

    // Mark company as completed
    company.isProcessCompleted = true;
    await company.save();

    // Get all shortlisted students for this company
    const shortlists = await Shortlist.find({ companyId: companyId })
      .populate('studentId', '_id');

    // Remove company from each student's shortlistedCompanies array
    const studentIds = shortlists.map(s => s.studentId._id);
    
    // This will be handled on the frontend by filtering out completed companies
    // We're just marking the company as completed here

    logger.info(`POC ${req.user.emailId} marked ${company.name} as process completed`);

  // Emit company process changed so other POCs remove/hide it in realtime
  emitCompanyProcessChanged(companyId, true);

    return res.json({
      message: "Company interview process marked as completed",
      company
    });
  } catch (err) {
    logger.error("markProcessCompleted error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};

/**
 * Get detailed cross-company status for a student
 * GET /api/poc/student/:studentId/details
 */
export const getStudentCrossCompanyDetails = async (req, res) => {
  try {
    const { studentId } = req.params;

    const [studentUser, pocCompany, presence] = await Promise.all([
      User.findById(studentId).lean(),
      // Find the company this POC belongs to (for slot/description filtering)
      Company.findOne({ POCs: req.user._id, placementYear: null }).select("description").lean(),
      // Current presence, for the "busy here now" highlight below — compared against each
      // listed POC's companyId SERVER-SIDE only; the company identity itself (name or id)
      // never leaves this function, same rule as presence.controller.js:getPresenceForCompany.
      StudentPresence.findOne({ studentId }).lean(),
    ]);

    if (!studentUser) return res.status(404).json({ message: "Student not found" });

    const slotDescription = pocCompany?.description || null;

    // Fetch shortlists — filter to same-slot companies if POC has a description
    const shortlists = await Shortlist.find({ studentId })
      .populate({
        path: 'companyId',
        select: 'POCs description',
        populate: { path: 'POCs', select: 'name phoneNo' },
      })
      .lean();

    // Keep only companies in the same slot (same description); if no description, show all
    const slotShortlists = slotDescription
      ? shortlists.filter(s => s.companyId?.description === slotDescription)
      : shortlists;

    // A POC's company counts as "busy here now" only when the student is actually mid-interview
    // there right now (status "busy"), not just shortlisted/placed — matches the same "busy"
    // check used everywhere else presence is surfaced.
    const busyCompanyId = presence?.status === "busy" ? presence.companyId?.toString() : null;

    // Flatten POC contacts, deduplicate by phone. isBusyHere highlights which listed contact's
    // company the student is actually with right now — the company's identity (name, id) is
    // never sent to the client, only this boolean.
    const seen = new Set();
    const pocs = slotShortlists
      .flatMap(s => Array.isArray(s.companyId?.POCs)
        ? s.companyId.POCs.map(p => ({ ...p, _companyId: s.companyId._id?.toString() }))
        : [])
      .filter(p => {
        const phone = p?.phoneNo;
        if (!p?.name || !phone || phone === "N/A" || seen.has(phone)) return false;
        seen.add(phone);
        return true;
      })
      .map(p => ({ name: p.name, phone: p.phoneNo, isBusyHere: busyCompanyId != null && p._companyId === busyCompanyId }));

    return res.json({
      student: { name: studentUser.name, email: studentUser.emailId, phone: studentUser.phoneNo },
      pocs,
    });

  } catch (err) {
    logger.error("getStudentCrossCompanyDetails error:", err);
    return res.status(500).json({ message: "Server error" });
  }
};
