// src/pages/AuthCallback.jsx
import React, { useEffect } from "react";
import { useNavigate } from "react-router-dom";
import api from "../api/axios";
import { JWT_TOKEN_UPDATED_EVENT } from "../context/SocketContext";

export default function AuthCallback() {
  const navigate = useNavigate();

  useEffect(() => {
    const handleCallback = async () => {
      try {
        // token is placed in URL fragment: /auth/callback#token=...&provider=...
        const hash = window.location.hash || "";
        const params = new URLSearchParams(hash.replace(/^#/, ""));
        const token = params.get("token");

        if (!token) {
          // nothing to do — redirect to login
          navigate("/login");
          return;
        }

        // store token in localStorage (as you requested earlier)
        localStorage.setItem("jwt_token", token);
        // SocketProvider's connection effect only runs once at app mount, before this token
        // existed — this tells it to connect now instead of waiting for a page refresh.
        window.dispatchEvent(new Event(JWT_TOKEN_UPDATED_EVENT));

        // Get user info to redirect to appropriate dashboard
        const userRes = await api.get("/users/me");
        const user = userRes.data.user;

        // optionally store provider for UI, e.g. localStorage.setItem("auth_provider", provider);
        // then remove fragment to clean URL
        window.history.replaceState({}, document.title, "/");

        // navigate to role-based dashboard
        if (user.role === "admin") {
          navigate("/admin");
        } else if (user.role === "poc") {
          navigate("/poc");
        } else if (user.role === "student") {
          navigate("/student");
        } else if (user.role === "viewer") {
          navigate("/viewers/confirmed");
        } else {
          navigate("/dashboard");
        }
      } catch (err) {
        console.error("Auth callback error:", err);
        localStorage.removeItem("jwt_token");
        navigate("/login");
      }
    };

    handleCallback();
  }, [navigate]);

  return (
    <div className="min-h-screen flex items-center justify-center">
      <div className="text-center">
        <p className="text-lg text-slate-600">Signing you in…</p>
      </div>
    </div>
  );
}

