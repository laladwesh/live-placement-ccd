import Offer, { ApprovalStatus } from "../models/offer.model.js";
import Student from "../models/student.model.js";
import Company from "../models/company.model.js";
import Shortlist from "../models/shortlist.model.js";
import PlacementSeason from "../models/placement-season.model.js";
import { logger } from "../utils/logger.js";

/**
 * GET /api/viewers/companies
 * Returns current-season companies with basic stats for the viewer list.
 */
export const getCompaniesForViewer = async (req, res) => {
  try {
    const companies = await Company.find({ placementYear: null })
      .select("name venue description isProcessCompleted")
      .sort({ name: 1 })
      .lean();

    // Batch shortlist counts
    const companyIds = companies.map(c => c._id);
    const counts = await Shortlist.aggregate([
      { $match: { companyId: { $in: companyIds } } },
      { $group: { _id: "$companyId", total: { $sum: 1 } } }
    ]);
    const countMap = new Map(counts.map(c => [c._id.toString(), c.total]));

    return res.json({
      companies: companies.map(c => ({
        _id: c._id,
        name: c.name,
        venue: c.venue,
        description: c.description,
        isProcessCompleted: c.isProcessCompleted,
        total: countMap.get(c._id.toString()) || 0,
      }))
    });
  } catch (err) {
    logger.error("getCompaniesForViewer error", err);
    return res.status(500).json({ message: "Server error" });
  }
};

/**
 * GET /api/viewers/companies/:companyId/shortlist
 * Returns company info + enriched shortlist for viewer (read-only, no sockets).
 */
export const getCompanyShortlistForViewer = async (req, res) => {
  try {
    const { companyId } = req.params;

    const company = await Company.findById(companyId).select("name venue description isProcessCompleted").lean();
    if (!company) return res.status(404).json({ message: "Company not found" });

    const shortlists = await Shortlist.find({ companyId })
      .populate("studentId", "name emailId phoneNo")
      .sort({ createdAt: -1 })
      .lean();

    const studentIds = shortlists.map(s => s.studentId._id);
    const studentDocs = await Student.find({ userId: { $in: studentIds } }).select("userId rollNumber isPlaced").lean();
    const studentMap = new Map(studentDocs.map(s => [s.userId.toString(), s]));

    const enriched = shortlists.map(s => {
      const doc = studentMap.get(s.studentId._id.toString());
      let currentStage;
      if (s.isOffered) currentStage = "OFFERED";
      else if (s.stage) currentStage = s.stage;
      else currentStage = s.status.toUpperCase();

      return {
        _id: s._id,
        currentStage,
        student: {
          _id: s.studentId._id,
          name: s.studentId.name,
          email: s.studentId.emailId,
          rollNumber: doc?.rollNumber || null,
          isPlaced: doc?.isPlaced || false,
        },
      };
    });

    const stats = {
      total: enriched.length,
      shortlisted: enriched.filter(s => s.currentStage === "SHORTLISTED").length,
      waitlisted: enriched.filter(s => s.currentStage === "WAITLISTED").length,
      inProgress: enriched.filter(s => ["R1","R2","R3","R4"].includes(s.currentStage)).length,
      offered: enriched.filter(s => s.currentStage === "OFFERED").length,
      rejected: enriched.filter(s => s.currentStage === "REJECTED").length,
    };

    return res.json({ company, shortlists: enriched, stats });
  } catch (err) {
    logger.error("getCompanyShortlistForViewer error", err);
    return res.status(500).json({ message: "Server error" });
  }
};

export const getSeasonsForViewer = async (req, res) => {
  try {
    const seasons = await PlacementSeason.find({ isPrevActive: true }).sort({ year: -1 }).lean();
    return res.json({ seasons });
  } catch (err) {
    logger.error("getSeasonsForViewer error", err);
    return res.status(500).json({ message: "Server error" });
  }
};

/**
 * GET /api/viewers/confirmed
 * Returns all confirmed offers (approved + auto-rejected), no sockets, minimal processing.
 * Protected route: permit('viewer') on router side.
 */
export const getConfirmedForViewer = async (req, res) => {
  try {
    // ?year=current (default) → current season only
    // ?year=2025-26           → that archived season
    // ?year=all               → everything
    const { year } = req.query;
    let companyIds = null;
    let isCurrentSeason = false;
    if (!year || year === "current") {
      const cos = await Company.find({ placementYear: null }).select("_id").lean();
      companyIds = cos.map(c => c._id);
      isCurrentSeason = true;
    } else if (year !== "all") {
      const cos = await Company.find({ placementYear: year }).select("_id").lean();
      companyIds = cos.map(c => c._id);
    }

    const offerQuery = { approvalStatus: { $in: [ApprovalStatus.APPROVED, ApprovalStatus.REJECTED] } };
    if (companyIds && isCurrentSeason) {
      // Off-campus offers (synced from the placement portal) have no Company
      // doc / season to scope by — surface them under "current" (and "all",
      // which already has no companyId filter at all) but not a specific
      // archived year, since there's no way to attribute them to one.
      offerQuery.$or = [{ companyId: { $in: companyIds } }, { isOffCampus: true }];
    } else if (companyIds) {
      offerQuery.companyId = { $in: companyIds };
    }

    const confirmedOffers = await Offer.find(offerQuery)
      .populate('studentId', 'name emailId phoneNo programme department discipline cpi')
      .populate('companyId', 'name venue')
      .populate('approvedBy', 'name emailId')
      .sort({ approvedAt: -1, createdAt: -1 })
      .lean();

    // Filter out offers whose student was deleted (studentId is null after populate)
    const validOffers = confirmedOffers.filter(o => o.studentId != null);

    // Batch-load Student docs (one query instead of N) to get rollNumber
    const vUserIds = validOffers.map(o => o.studentId._id);
    const vStudentDocs = await Student.find({ userId: { $in: vUserIds } }).select('userId rollNumber').lean();
    const vRollMap = new Map(vStudentDocs.map(s => [s.userId.toString(), s.rollNumber]));

    const enrichedOffers = validOffers.map(offer => {
      offer.studentId.rollNumber = vRollMap.get(offer.studentId._id.toString()) || "";
      offer.studentId.programme = offer.studentId.programme || null;
      offer.studentId.department = offer.studentId.department || null;
      offer.studentId.discipline = offer.studentId.discipline || null;
      offer.studentId.cpi = (typeof offer.studentId.cpi === 'number') ? offer.studentId.cpi : null;
      // Off-campus offers have no companyId doc — shape a stand-in so every
      // existing "offer.companyId.name / .venue" read on the frontend keeps
      // working unmodified.
      if (offer.isOffCampus && !offer.companyId) {
        offer.companyId = { name: offer.offCampusCompanyName || "Off-Campus", venue: "Off-Campus" };
      }
      return offer;
    });

    return res.json({ success: true, count: enrichedOffers.length, offers: enrichedOffers });
  } catch (err) {
    logger.error("getConfirmedForViewer error", err);
    return res.status(500).json({ message: "Server error" });
  }
};

/**
 * GET /api/viewers/student/:studentId/details
 * Returns student contact + academic fields + cross-company shortlist details
 */
export const getStudentDetailsForViewer = async (req, res) => {
  try {
    const { studentId } = req.params;

    const user = await Student.findOne({ userId: studentId }).lean();
    // Also fetch the User doc for contact fields
    const UserModel = (await import('../models/user.model.js')).default;
    const studentUser = await UserModel.findById(studentId).select('name emailId phoneNo programme department discipline cpi').lean();
    if (!studentUser) return res.status(404).json({ message: 'Student not found' });

    // Get shortlists for this student
    const Shortlist = (await import('../models/shortlist.model.js')).default;
    const shortlists = await Shortlist.find({ studentId: studentId })
      .populate({ path: 'companyId', select: 'name description venue POCs', populate: { path: 'POCs', select: 'name phoneNo emailId' } })
      .sort({ 'companyId.name': 1 })
      .lean();

    const companyDetails = shortlists.map(s => {
      const comp = s.companyId || null;
      let currentStatus = s.status;
      if (s.isOffered) currentStatus = 'OFFERED';
      else if (s.stage) currentStatus = s.stage;

      return {
        companyName: comp?.name || s.companyName || 'Deleted Company',
        status: currentStatus,
        slot: comp?.description || s.companyName?.description || 'N/A',
        venue: comp?.venue || 'N/A',
        pocs: Array.isArray(comp?.POCs) ? comp.POCs.map(p => ({ name: p?.name || 'N/A', phone: p?.phoneNo || 'N/A', email: p?.emailId || 'N/A' })) : []
      };
    });

    return res.json({
      student: {
        name: studentUser.name,
        email: studentUser.emailId,
        phone: studentUser.phoneNo,
        programme: studentUser.programme || null,
        department: studentUser.department || null,
        discipline: studentUser.discipline || null,
        cpi: (typeof studentUser.cpi === 'number') ? studentUser.cpi : null,
        rollNumber: user?.rollNumber || null
      },
      companies: companyDetails
    });
  } catch (err) {
    logger.error('getStudentDetailsForViewer error', err);
    return res.status(500).json({ message: 'Server error' });
  }
};
