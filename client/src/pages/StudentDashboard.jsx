// src/pages/StudentDashboard.jsx
import React, { useState, useEffect } from "react";
import { useNavigate } from "react-router-dom";
import toast from "react-hot-toast";
import api from "../api/axios";
//import ShortlistCard from "../components/ShortlistCard";
import { getCachedUser, setCachedUser, clearCachedUser } from "../utils/userCache";

export default function StudentDashboard() {
  const navigate = useNavigate();
  const [user, setUser] = useState(() => getCachedUser());
  const [profile, setProfile] = useState(null);
  const [loading, setLoading] = useState(true);
  // const [stats, setStats] = useState({
  //   total: 0,
  //   shortlisted: 0,
  //   waitlisted: 0,
  //   inInterview: 0
  // });
  const [shortlists, setShortlists] = useState([]);
  const [searchTerm, setSearchTerm] = useState("");
  const [filterStage, setFilterStage] = useState("ALL");

  useEffect(() => {
    if (user) return; // Already have user from cache
    api.get("/users/me").then(res => {
      setCachedUser(res.data.user);
      setUser(res.data.user);
    }).catch(() => {
      clearCachedUser();
      localStorage.removeItem("jwt_token");
      navigate("/dday/login");
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    fetchProfile();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    // Only fetch shortlists if user is not placed
    if (profile && !profile.isPlaced) {
      fetchShortlists();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [profile]);

  const fetchProfile = async () => {
    try {
      const res = await api.get("/student/profile");
      setProfile(res.data.profile);
    } catch (err) {
      console.error("Error fetching profile:", err);
    } finally {
      setLoading(false);
    }
  };

  const fetchShortlists = async () => {
    try {
      const res = await api.get("/student/shortlists");
      //setStats(res.data.stats);
      setShortlists(res.data.shortlists);
    } catch (err) {
      console.error("Error fetching shortlists:", err);
    }
  };

  const filteredShortlists = shortlists.filter((shortlist) => {
    const matchesSearch = shortlist.companyId?.name
      ?.toLowerCase()
      .includes(searchTerm.toLowerCase());
    const matchesFilter = filterStage === "ALL" || shortlist.display_status === filterStage;
    return matchesSearch && matchesFilter;
  });

  // Maps display_status to a label + badge color. "OFFERED" only ever appears once an offer
  // is admin-approved (see student.controller.js:getMyShortlists) — a POC-created offer still
  // awaiting approval shows the student's underlying interview stage instead, as if no offer
  // exists yet.
  const STATUS_BADGES = {
    SHORTLISTED: { label: "Shortlisted", className: "bg-blue-100 text-blue-800" },
    WAITLISTED: { label: "Waitlisted", className: "bg-yellow-100 text-yellow-800" },
    R1: { label: "Round 1", className: "bg-indigo-100 text-indigo-800" },
    R2: { label: "Round 2", className: "bg-indigo-100 text-indigo-800" },
    R3: { label: "Round 3", className: "bg-indigo-100 text-indigo-800" },
    R4: { label: "Round 4", className: "bg-indigo-100 text-indigo-800" },
    REJECTED: { label: "Rejected", className: "bg-red-100 text-red-800" },
    OFFERED: { label: "Offered", className: "bg-green-100 text-green-800" },
  };
  const StatusBadge = ({ status }) => {
    const badge = STATUS_BADGES[status] || { label: status || "Pending", className: "bg-slate-100 text-slate-700" };
    return (
      <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${badge.className}`}>
        {badge.label}
      </span>
    );
  };

  // const StatCard = ({ title, value, icon, color }) => (
  //   <div className={`bg-white border-l-4 ${color} rounded-lg p-4 shadow-sm`}>
  //     <div className="flex items-center justify-between">
  //       <div>
  //         <p className="text-sm text-slate-600 font-medium">{title}</p>
  //         <p className="text-2xl font-bold text-slate-900 mt-1">{value}</p>
  //       </div>
  //       <div className="text-3xl">{icon}</div>
  //     </div>
  //   </div>
  // );

  // Loading state
  if (loading) {
    return <div className="p-6 text-slate-600">Loading...</div>;
  }

  // Placed Student View - Only show congratulations message
  if (profile?.isPlaced) {
    return (
      <div className="flex items-center justify-center min-h-[calc(100vh-80px)] p-6">
          <div className="max-w-2xl w-full">
            {/* Simple Header */}
            <div className="text-center mb-8">
              <div className="mb-4 flex justify-center">
                <svg className="w-16 h-16 text-green-600" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12l2 2 4-4m6 2a9 9 0 11-18 0 9 9 0 0118 0z" />
                </svg>
              </div>
              <h1 className="text-4xl font-bold text-slate-900 mb-2">
                Congratulations!
              </h1>
              <p className="text-lg text-slate-600">
                You've been placed
              </p>
            </div>

            {/* Company Card */}
            <div className="bg-white rounded-lg shadow-sm border border-slate-200 overflow-hidden mb-6">
              <div className="bg-slate-900 px-8 py-12 text-center text-white">
                <div className="mb-4 flex justify-center">
                  <svg className="w-12 h-12" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4" />
                  </svg>
                </div>
                <h2 className="text-3xl font-bold">
                  {profile.placedCompany?.name || profile.offCampusCompanyName || 'Company Name'}
                </h2>
              </div>

              {/* Student Info */}
              <div className="p-8 space-y-4">
                <div className="flex items-center gap-3 pb-4 border-b border-slate-200">
                  <svg className="w-5 h-5 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M16 7a4 4 0 11-8 0 4 4 0 018 0zM12 14a7 7 0 00-7 7h14a7 7 0 00-7-7z" />
                  </svg>
                  <div>
                    <p className="text-sm text-slate-500">Name</p>
                    <p className="text-lg font-semibold text-slate-900">{profile.name}</p>
                  </div>
                </div>
                
                <div className="flex items-center gap-3 pt-2">
                  <svg className="w-5 h-5 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 8l7.89 5.26a2 2 0 002.22 0L21 8M5 19h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v10a2 2 0 002 2z" />
                  </svg>
                  <div>
                    <p className="text-sm text-slate-500">Email</p>
                    <p className="text-lg font-semibold text-slate-900">{profile.emailId}</p>
                  </div>
                </div>
              </div>
            </div>

            {/* Footer Message */}
            <p className="text-center text-slate-500 text-sm">
              All the best for your new journey ahead
            </p>
          </div>
        </div>
    );
  }

  // Unplaced Student View - Show full dashboard
  return (
    <main className="px-6 py-6">

        {/* Statistics Grid 
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 mb-8">
          <StatCard title="Total Applications" value={stats.total} icon="📊" color="border-purple-500" />
          <StatCard title="Shortlisted" value={stats.shortlisted} icon="📋" color="border-blue-500" />
          <StatCard title="Waitlisted" value={stats.waitlisted} icon="⏳" color="border-yellow-500" />
          <StatCard title="In Interview" value={stats.inInterview} icon="🎯" color="border-indigo-500" />
        </div> */}

        {/* Search and Filter */}
        <div className="bg-white rounded-lg shadow-sm p-4 mb-6">
          <div className="flex flex-col md:flex-row gap-4">
            {/* Search */}
            <div className="flex-1">
              <input
                type="text"
                placeholder="Search companies..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="w-full px-4 py-2 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
              />
            </div>

            <div className="md:w-64">
              <select
                value={filterStage}
                onChange={(e) => setFilterStage(e.target.value)}
                className="w-full px-4 py-2 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-500"
              >
                <option value="ALL">All Stages</option>
                <option value="SHORTLISTED">Shortlisted</option>
                <option value="WAITLISTED">Waitlisted</option>
                <option value="R1">Round 1</option>
                <option value="R2">Round 2</option>
                <option value="R3">Round 3</option>
                <option value="R4">Round 4</option>
                <option value="OFFERED">Offered</option>
                <option value="REJECTED">Rejected</option>
              </select>
            </div>
          </div>
        </div>

        {/* Shortlists Table */}
{filteredShortlists.length === 0 ? (
  <div className="bg-white rounded-lg shadow-sm p-12 text-center">
    <div style={{ fontSize: 20, fontWeight: 600, color: '#14213D', marginBottom: 4 }}>dw, ccd believes in you buddie 👉👈🎀.</div>
    <div style={{ fontSize: 13, color: '#8D9096', marginBottom: 12 }}>regards, avinash and gaurav</div>
    <h3 className="text-xl font-semibold text-slate-900 mb-2">
      {searchTerm || filterStage !== "ALL" ? "No matching applications" : "No applications yet"}
    </h3>
    <p className="text-slate-600">
      {searchTerm || filterStage !== "ALL"
        ? "Try adjusting your search or filter criteria"
        : "You haven't been shortlisted for any company yet"}
    </p>
  </div>
) : (
  <>
    <div className="mb-4 text-sm text-slate-600">
      Showing {filteredShortlists.length} of {shortlists.length} applications
    </div>
    {/* Mobile: card list */}
    <div className="space-y-4 md:hidden">
      {filteredShortlists.map((shortlist) => (
        <div key={shortlist._id} className="bg-white rounded-lg shadow p-4">
          <div className="flex items-start justify-between">
            <div>
              <div className="text-sm text-slate-500">Company</div>
              <div className="text-lg font-medium text-slate-900">{shortlist.companyId?.name}</div>
              <div className="text-sm text-slate-500 mt-1">
                {shortlist.companyId?.venue}
                {shortlist.companyId?.description ? ` · ${shortlist.companyId.description}` : ''}
              </div>
            </div>
            <div className="text-right">
              <div className="text-sm text-slate-500">Status</div>
              <div className="mt-1">
                <StatusBadge status={shortlist.display_status} />
              </div>
            </div>
          </div>
        </div>
      ))}
    </div>

    <div className="hidden md:block overflow-x-auto bg-white rounded-lg shadow-sm">
      <table className="min-w-full divide-y divide-slate-200">
        <thead className="bg-slate-100">
          <tr>
            <th className="px-6 py-3 text-left text-xs font-semibold text-slate-800 uppercase tracking-wider">
              Company Name
            </th>
            <th className="px-6 py-3 text-left text-xs font-semibold text-slate-800 uppercase tracking-wider">
              Description
            </th>
            <th className="px-6 py-3 text-left text-xs font-semibold text-slate-800 uppercase tracking-wider">
              Venue
            </th>
            <th className="px-6 py-3 text-left text-xs font-semibold text-slate-800 uppercase tracking-wider">
              POCs
            </th>
            <th className="px-6 py-3 text-left text-xs font-semibold text-slate-800 uppercase tracking-wider">
              Status
            </th>
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-200">
          {filteredShortlists.map((shortlist) => (
            <tr key={shortlist._id} className="hover:bg-slate-50 transition-colors cursor-pointer">
              <td className="px-6 py-4 text-slate-900 font-medium">
                {shortlist.companyId?.name || "—"}
              </td>
              <td className="px-6 py-4 text-slate-700">
                {shortlist.companyId?.description || "—"}
              </td>
              <td className="px-6 py-4 text-slate-700">
                {shortlist.companyId?.venue || "—"}
              </td>

              <td className="px-6 py-4 text-slate-700">
                {shortlist.companyId?.POCs?.length > 0 ? (
                    shortlist.companyId.POCs.map((poc) => (
                      <span key={poc._id} className="block">
                        {poc.name} : {poc.phoneNo}
                      </span>
                      ))):("—")}
              </td>
              <td className="px-6 py-4">
                <StatusBadge status={shortlist.display_status} />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  </>
)}
    </main>
  );
}
