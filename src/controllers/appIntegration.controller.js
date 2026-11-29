/**
 * App Integration controllers — read-only, no mutations, plain .lean() queries.
 * All routes are guarded by appAuth (shared-secret) and are intentionally
 * outside the existing JWT/session auth wall.
 */

import Company from "../models/company.model.js";
import User from "../models/user.model.js";
import Student from "../models/student.model.js";
import Shortlist, { Status, Stage } from "../models/shortlist.model.js";
import Offer, { ApprovalStatus } from "../models/offer.model.js";
import StudentPresence from "../models/studentPresence.model.js";
import { logger } from "../utils/logger.js";

// Shared by getStudent/getInterviewAreaAccess/getStudentSummary — roll number OR email lookup.
// Returns { userDoc, studentDoc } (both lean), either of which may be null if not found.
async function findUserAndStudent(rollNumberOrEmail) {
  const isEmail = rollNumberOrEmail.includes("@");
  let userDoc = null;
  let studentDoc = null;

  if (isEmail) {
    userDoc = await User.findOne({ emailId: rollNumberOrEmail.toLowerCase() }).lean();
    if (userDoc) {
      studentDoc = await Student.findOne({ userId: userDoc._id, placementYear: null })
        .populate("placedCompany", "name")
        .lean();
    }
  } else {
    studentDoc = await Student.findOne({ rollNumber: rollNumberOrEmail, placementYear: null })
      .populate("placedCompany", "name")
      .lean();
    if (studentDoc) {
      userDoc = await User.findById(studentDoc.userId).lean();
    }
  }

  return { userDoc, studentDoc };
}

// ── Helpers ──────────────────────────────────────────────────────────────────

function shapePOC(poc, company) {
  return {
    name:        poc.name,
    email:       poc.emailId,
    phone:       poc.phoneNo || null,
    companyId:   company._id,
    companyName: company.name,
  };
}

function shapeShortlist(sl) {
  return {
    companyId:           sl.companyId?._id  ?? sl.companyId,
    companyName:         sl.companyId?.name ?? sl.companyName ?? null,
    status:              sl.status,
    stage:               sl.stage || null,
    isOffered:           sl.isOffered,
    isStudentPlaced:     sl.isStudentPlaced,
    studentPlacedCompany: sl.studentPlacedCompany || null,
  };
}

function shapePresence(p) {
  if (!p || p.status !== "busy") return { status: "free" };
  return {
    status:    "busy",
    companyId: p.companyId?._id ?? p.companyId ?? null,
    companyName: p.companyId?.name ?? null,
    round:     p.round     || null,
    enteredAt: p.enteredAt || null,
  };
}

function shapeStudent(studentDoc, userDoc, shortlists, presence) {
  return {
    name:        userDoc.name,
    email:       userDoc.emailId,
    rollNumber:  studentDoc.rollNumber || null,
    isPlaced:    studentDoc.isPlaced,
    placedCompany: studentDoc.placedCompany?.name ?? null,
    presence:    shapePresence(presence),
    shortlists:  shortlists.map(shapeShortlist),
  };
}

// ── GET /app-integration/pocs ─────────────────────────────────────────────────
// All POCs for current-season companies, with the company they belong to.
export const listPOCs = async (req, res) => {
  try {
    const companies = await Company.find({ placementYear: null })
      .select("name POCs")
      .populate("POCs", "name emailId phoneNo")
      .lean();

    const pocs = companies.flatMap(c =>
      (c.POCs || []).map(p => shapePOC(p, c))
    );

    return res.json({ count: pocs.length, pocs });
  } catch (err) {
    logger.error("[appIntegration] listPOCs error:", err);
    return res.status(500).json({ status: "error", msg: "Server error" });
  }
};

// ── GET /app-integration/pocs/:companyId ──────────────────────────────────────
// POCs for a single current-season company.
export const listPOCsByCompany = async (req, res) => {
  try {
    const company = await Company.findOne({
      _id: req.params.companyId,
      placementYear: null,
    })
      .select("name POCs")
      .populate("POCs", "name emailId phoneNo")
      .lean();

    if (!company) {
      return res.status(404).json({ status: "error", msg: "Company not found" });
    }

    const pocs = (company.POCs || []).map(p => shapePOC(p, company));
    return res.json({ companyId: company._id, companyName: company.name, count: pocs.length, pocs });
  } catch (err) {
    logger.error("[appIntegration] listPOCsByCompany error:", err);
    return res.status(500).json({ status: "error", msg: "Server error" });
  }
};

function shapeCompanyStudent(sl) {
  return {
    name:                sl.studentId?.name ?? null,
    email:               sl.studentId?.emailId ?? null,
    rollNumber:          sl.rollNumber ?? null,
    status:              sl.status,
    stage:               sl.stage || null,
    isOffered:           sl.isOffered,
    isStudentPlaced:     sl.isStudentPlaced,
    studentPlacedCompany: sl.studentPlacedCompany || null,
  };
}

// Shared by getPOCDetails and getPOCDetailsByEmail — given a set of already-fetched
// companies (name + POCs populated), batch-fetches every shortlist for exactly those
// companies (one query, no per-company round-trip) plus a single batched rollNumber
// join, and returns companyId -> shaped companyRow. Only ever touches the companies
// it's handed, so the single-POC path below never pulls other POCs' data.
async function buildCompanyRowsMap(companies) {
  const companyIds = companies.map((c) => c._id);
  const shortlists = companyIds.length
    ? await Shortlist.find({ companyId: { $in: companyIds } })
        .select("companyId studentId status stage isOffered isStudentPlaced studentPlacedCompany")
        .populate("studentId", "name emailId")
        .lean()
    : [];

  // Batch-load rollNumber (Student sidecar, keyed by userId) so each student row carries it
  // without an extra query per shortlist entry.
  const studentUserIds = shortlists.map((s) => s.studentId?._id).filter(Boolean);
  const studentDocs = studentUserIds.length
    ? await Student.find({ userId: { $in: studentUserIds } }).select("userId rollNumber").lean()
    : [];
  const rollByUserId = new Map(studentDocs.map((s) => [s.userId.toString(), s.rollNumber]));

  const studentsByCompany = new Map();
  for (const sl of shortlists) {
    const cid = sl.companyId.toString();
    if (!studentsByCompany.has(cid)) studentsByCompany.set(cid, []);
    studentsByCompany.get(cid).push(
      shapeCompanyStudent({ ...sl, rollNumber: rollByUserId.get(sl.studentId?._id?.toString()) || null })
    );
  }

  const companyRows = new Map();
  for (const company of companies) {
    const companyStudents = studentsByCompany.get(company._id.toString()) || [];
    companyRows.set(company._id.toString(), {
      companyId: company._id,
      companyName: company.name,
      studentCount: companyStudents.length,
      students: companyStudents,
    });
  }
  return companyRows;
}

// ── GET /app-integration/poc-details ─────────────────────────────────────────
// POC-wise report: every POC (current-season companies only), the companies they're
// assigned to, and the shortlist status of every student on each of those companies.
// Two queries total regardless of company/POC count (companies, then their shortlists) —
// see buildCompanyRowsMap for the shortlist/rollNumber batching.
export const getPOCDetails = async (req, res) => {
  try {
    const companies = await Company.find({ placementYear: null })
      .select("name POCs")
      .populate("POCs", "name emailId phoneNo")
      .lean();

    const companyRows = await buildCompanyRowsMap(companies);

    // Group by POC — a company can have multiple POCs, and a POC can be assigned to
    // multiple companies, so build pocId -> { poc info, companies: [...] } as we go.
    const pocMap = new Map();
    for (const company of companies) {
      const companyRow = companyRows.get(company._id.toString());
      for (const poc of company.POCs || []) {
        const pid = poc._id.toString();
        if (!pocMap.has(pid)) {
          pocMap.set(pid, {
            pocId: poc._id,
            name: poc.name,
            email: poc.emailId,
            phone: poc.phoneNo || null,
            companies: [],
          });
        }
        pocMap.get(pid).companies.push(companyRow);
      }
    }

    const pocs = Array.from(pocMap.values());
    return res.json({ count: pocs.length, pocs });
  } catch (err) {
    logger.error("[appIntegration] getPOCDetails error:", err);
    return res.status(500).json({ status: "error", msg: "Server error" });
  }
};

// ── GET /app-integration/poc-details/:email ──────────────────────────────────
// Same report as above, filtered to a single POC by email — but scoped at the query
// level (POC looked up first, then only THEIR companies/shortlists are fetched), not
// by building the full all-POCs report and discarding the rest.
export const getPOCDetailsByEmail = async (req, res) => {
  try {
    const email = (req.params.email || "").trim().toLowerCase();
    if (!email) {
      return res.status(400).json({ status: "error", msg: "Provide a POC email" });
    }

    const pocUser = await User.findOne({ emailId: email, role: "poc" })
      .select("name emailId phoneNo")
      .lean();
    if (!pocUser) {
      return res.status(404).json({ status: "error", msg: "POC not found" });
    }

    // Indexed on Company.POCs (see company.model.js) — only this POC's companies come back.
    const companies = await Company.find({ placementYear: null, POCs: pocUser._id })
      .select("name")
      .lean();

    const companyRows = await buildCompanyRowsMap(companies);

    return res.json({
      poc: {
        pocId: pocUser._id,
        name: pocUser.name,
        email: pocUser.emailId,
        phone: pocUser.phoneNo || null,
        companies: companies.map((c) => companyRows.get(c._id.toString())),
      },
    });
  } catch (err) {
    logger.error("[appIntegration] getPOCDetailsByEmail error:", err);
    return res.status(500).json({ status: "error", msg: "Server error" });
  }
};

// ── GET /app-integration/students ────────────────────────────────────────────
// All current-season students with presence + shortlist + placement status.
// Supports optional ?limit=<n>&page=<n> (default: return all, max 1000 per page).
export const listStudents = async (req, res) => {
  try {
    const limit = Math.min(Math.max(parseInt(req.query.limit) || 0, 0), 1000);
    const page  = Math.max(parseInt(req.query.page)  || 1, 1);

    const baseQuery = Student.find({ placementYear: null })
      .select("userId rollNumber isPlaced placedCompany")
      .populate("userId",       "name emailId")
      .populate("placedCompany", "name")
      .lean();

    if (limit) baseQuery.skip((page - 1) * limit).limit(limit);

    const students = await baseQuery;
    const total    = limit
      ? await Student.countDocuments({ placementYear: null })
      : students.length;

    const userIds = students.map(s => s.userId?._id).filter(Boolean);

    const [shortlists, presences] = await Promise.all([
      Shortlist.find({ studentId: { $in: userIds } })
        .select("studentId companyId companyName status stage isOffered isStudentPlaced studentPlacedCompany")
        .populate("companyId", "name")
        .lean(),
      StudentPresence.find({ studentId: { $in: userIds }, status: "busy" })
        .select("studentId companyId status round enteredAt")
        .populate("companyId", "name")
        .lean(),
    ]);

    // Index by user _id string for O(1) lookup
    const shortlistMap = new Map();
    for (const sl of shortlists) {
      const uid = sl.studentId.toString();
      if (!shortlistMap.has(uid)) shortlistMap.set(uid, []);
      shortlistMap.get(uid).push(sl);
    }
    const presenceMap = new Map(
      presences.map(p => [p.studentId.toString(), p])
    );

    const result = students.map(s => {
      const uid = s.userId?._id?.toString();
      return shapeStudent(
        s,
        s.userId || {},
        shortlistMap.get(uid) || [],
        presenceMap.get(uid)  || null,
      );
    });

    return res.json({
      count: result.length,
      total,
      ...(limit ? { page, pages: Math.ceil(total / limit) } : {}),
      students: result,
    });
  } catch (err) {
    logger.error("[appIntegration] listStudents error:", err);
    return res.status(500).json({ status: "error", msg: "Server error" });
  }
};

// ── GET /app-integration/interview-area-access/:rollNumberOrEmail ───────────
// Gate-entry check, same contract as the placement portal's
// GET /app-satisfied/interview-area-access/:rollnumber: eligible = has at least
// one shortlist/waitlist entry (any company) AND is not already placed. Also
// returns the full list of companies the student is shortlisted/waitlisted on
// (one Shortlist query doubles as both the existence check and that detail list).
export const getInterviewAreaAccess = async (req, res) => {
  try {
    const { rollNumberOrEmail } = req.params;
    const isEmail = rollNumberOrEmail.includes("@");

    let studentDoc = null;
    let userDoc = null;

    if (isEmail) {
      userDoc = await User.findOne({ emailId: rollNumberOrEmail.toLowerCase() }).lean();
      if (userDoc) {
        studentDoc = await Student.findOne({ userId: userDoc._id, placementYear: null }).lean();
      }
    } else {
      studentDoc = await Student.findOne({ rollNumber: rollNumberOrEmail, placementYear: null }).lean();
      if (studentDoc) {
        userDoc = await User.findById(studentDoc.userId).lean();
      }
    }

    if (!studentDoc || !userDoc) {
      return res.status(404).json({ status: "error", msg: "Student not found" });
    }

    // Every row here is shortlisted or waitlisted — the schema's status enum only has
    // those two values — so this doubles as both the existence check and the detail list.
    const shortlists = await Shortlist.find({ studentId: userDoc._id })
      .select("companyId companyName status stage")
      .populate("companyId", "name description")
      .lean();
    const companies = shortlists.map((sl) => ({
      companyId: sl.companyId?._id ?? sl.companyId,
      companyName: sl.companyId?.name ?? sl.companyName ?? null,
      description: sl.companyId?.description || null,
      status: sl.status,
      stage: sl.stage || null,
    }));
    const hasShortlist = companies.length > 0;
    const isPlaced = !!studentDoc.isPlaced;
    const eligible = !isPlaced && hasShortlist;
    // Coordinators enter a slot code (e.g. "1.1", "1.2") in each company's Description field
    // (Edit Company modal) — this flattens every company the student is shortlisted/waitlisted
    // on into just that list of slot codes, for callers that only need "which slots is this
    // student in" without walking the full companies[] array themselves.
    const slotSummary = Array.from(new Set(companies.map((c) => c.description).filter(Boolean)));

    return res.json({
      status: "success",
      data: {
        student_id: userDoc._id,
        roll_number: studentDoc.rollNumber || "",
        name: userDoc.name || "",
        email: userDoc.emailId || "",
        eligible,
        has_shortlist: hasShortlist,
        is_placed: isPlaced,
        slot_summary: slotSummary,
        companies,
      },
    });
  } catch (err) {
    logger.error("[appIntegration] getInterviewAreaAccess error:", err);
    return res.status(500).json({ status: "error", msg: "Server error" });
  }
};

// ── GET /app-integration/student-summary/:rollNumberOrEmail ─────────────────
// Same summary a logged-in student sees on the DDay portal itself (GET /api/student/
// shortlists + /api/student/profile, student.controller.js), just looked up by roll
// number/email instead of the student's own JWT — so the app can show identical data.
// Same filtering rules as the portal: hides companies whose process is completed, where
// the student was POC-rejected (stage REJECTED), or where admin rejected the offer.
export const getStudentSummary = async (req, res) => {
  try {
    const { rollNumberOrEmail } = req.params;
    const { userDoc, studentDoc } = await findUserAndStudent(rollNumberOrEmail);

    if (!studentDoc || !userDoc) {
      return res.status(404).json({ status: "error", msg: "Student not found" });
    }

    const studentId = userDoc._id;

    const [shortlists, pendingOffers, rejectedOffers] = await Promise.all([
      Shortlist.find({ studentId })
        .populate({
          path: "companyId",
          select: "name venue isProcessCompleted POCs",
          populate: { path: "POCs", select: "name emailId phoneNo" },
        })
        .sort({ createdAt: -1 })
        .lean(),
      Offer.find({ studentId, approvalStatus: ApprovalStatus.PENDING }).select("companyId").lean(),
      Offer.find({ studentId, approvalStatus: ApprovalStatus.REJECTED }).select("companyId").lean(),
    ]);

    const pendingOfferCompanyIds = new Set(pendingOffers.map((o) => o.companyId.toString()));
    const rejectedOfferCompanyIds = new Set(rejectedOffers.map((o) => o.companyId.toString()));

    const activeShortlists = shortlists.filter((s) => {
      if (!s.companyId) return false; // deleted company ref
      if (s.companyId.isProcessCompleted) return false;
      if (s.stage === Stage.REJECTED) return false;
      if (rejectedOfferCompanyIds.has(s.companyId._id.toString())) return false;
      return true;
    });

    const companies = activeShortlists.map((s) => ({
      companyId: s.companyId._id,
      companyName: s.companyId.name,
      venue: s.companyId.venue || null,
      status: s.status,
      stage: s.stage || null,
      isOffered: s.isOffered,
      hasPendingOffer: pendingOfferCompanyIds.has(s.companyId._id.toString()),
      isStudentPlaced: s.isStudentPlaced,
      studentPlacedCompany: s.studentPlacedCompany || null,
      pocs: (s.companyId.POCs || []).map((p) => ({
        name: p.name,
        email: p.emailId,
        phone: p.phoneNo || null,
      })),
    }));

    const stats = {
      total: activeShortlists.length,
      shortlisted: activeShortlists.filter((s) => s.status === Status.SHORTLISTED).length,
      waitlisted: activeShortlists.filter((s) => s.status === Status.WAITLISTED).length,
      inInterview: activeShortlists.filter((s) => s.stage && [Stage.R1, Stage.R2, Stage.R3, Stage.R4].includes(s.stage)).length,
      offered: activeShortlists.filter((s) => s.isOffered).length,
    };

    return res.json({
      status: "success",
      data: {
        student_id: studentId,
        roll_number: studentDoc.rollNumber || "",
        name: userDoc.name || "",
        email: userDoc.emailId || "",
        is_placed: !!studentDoc.isPlaced,
        placed_company: studentDoc.placedCompany?.name || null,
        stats,
        companies,
      },
    });
  } catch (err) {
    logger.error("[appIntegration] getStudentSummary error:", err);
    return res.status(500).json({ status: "error", msg: "Server error" });
  }
};

// ── GET /app-integration/students/:rollNumberOrEmail ─────────────────────────
// Single student lookup by roll number OR email (tries roll number first).
export const getStudent = async (req, res) => {
  try {
    const { rollNumberOrEmail } = req.params;
    const isEmail = rollNumberOrEmail.includes("@");

    let studentDoc = null;
    let userDoc    = null;

    if (isEmail) {
      userDoc    = await User.findOne({ emailId: rollNumberOrEmail.toLowerCase() }).lean();
      if (userDoc) {
        studentDoc = await Student.findOne({ userId: userDoc._id, placementYear: null })
          .populate("placedCompany", "name")
          .lean();
      }
    } else {
      studentDoc = await Student.findOne({ rollNumber: rollNumberOrEmail, placementYear: null })
        .populate("placedCompany", "name")
        .lean();
      if (studentDoc) {
        userDoc = await User.findById(studentDoc.userId).lean();
      }
    }

    if (!studentDoc || !userDoc) {
      return res.status(404).json({ status: "error", msg: "Student not found" });
    }

    const uid = userDoc._id;
    const [shortlists, presence] = await Promise.all([
      Shortlist.find({ studentId: uid })
        .select("companyId companyName status stage isOffered isStudentPlaced studentPlacedCompany")
        .populate("companyId", "name")
        .lean(),
      StudentPresence.findOne({ studentId: uid })
        .populate("companyId", "name")
        .lean(),
    ]);

    return res.json({
      student: shapeStudent(studentDoc, userDoc, shortlists, presence),
    });
  } catch (err) {
    logger.error("[appIntegration] getStudent error:", err);
    return res.status(500).json({ status: "error", msg: "Server error" });
  }
};
