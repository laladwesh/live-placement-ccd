/**
 * App Integration router — read-only reporting layer for the CCD mobile app.
 * All routes are guarded by shared-secret (appAuth); no JWT/session required.
 * No writes. All queries use .lean().
 *
 * Routes:
 *   GET /app-integration/pocs                       — all POCs with linked company (current season)
 *   GET /app-integration/pocs/:companyId            — POCs for one company
 *   GET /app-integration/poc-details                — POC-wise: their companies +
 *                                                     shortlist status of every student
 *                                                     in each (current season only)
 *   GET /app-integration/poc-details/:email         — same report, filtered to one POC by email
 *   GET /app-integration/students                   — all students: name/roll/email + shortlist/presence/placement
 *                                                     optional ?limit=<n>&page=<n>
 *   GET /app-integration/students/:rollNumberOrEmail — single student by roll number OR email
 *   GET /app-integration/student-summary/:rollNumberOrEmail — same stats+shortlist summary a
 *                                                     student sees on their own DDay portal
 *                                                     dashboard (filtered the same way)
 *   GET /app-integration/interview-area-access/:rollNumberOrEmail — gate-entry check:
 *                                                     eligible = has a shortlist/waitlist
 *                                                     entry on any company AND is not placed;
 *                                                     also returns the full companies[] list
 *                                                     (companyId, companyName, description,
 *                                                     status, stage) and slot_summary — every
 *                                                     company's description field flattened
 *                                                     into a list of slot codes (e.g. "1.1",
 *                                                     "1.2", as entered in Edit Company)
 */

import express from "express";
import appAuth from "../middleware/appAuth.js";
import {
  listPOCs,
  listPOCsByCompany,
  getPOCDetails,
  getPOCDetailsByEmail,
  listStudents,
  getStudent,
  getStudentSummary,
  getInterviewAreaAccess,
} from "../controllers/appIntegration.controller.js";

const router = express.Router();

router.use(appAuth);

router.get("/pocs",                        listPOCs);
router.get("/poc-details",                 getPOCDetails);
router.get("/poc-details/:email",          getPOCDetailsByEmail);
router.get("/pocs/:companyId",             listPOCsByCompany);
router.get("/students",                    listStudents);
router.get("/interview-area-access/:rollNumberOrEmail", getInterviewAreaAccess);
router.get("/students/:rollNumberOrEmail", getStudent);
router.get("/student-summary/:rollNumberOrEmail", getStudentSummary);

export default router;
