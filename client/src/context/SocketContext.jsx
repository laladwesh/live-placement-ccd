// src/context/SocketContext.jsx
import React, { createContext, useContext, useEffect, useState } from "react";
import io from "socket.io-client";

const SocketContext = createContext(null);

export const useSocket = () => {
  const context = useContext(SocketContext);
  if (!context) {
    throw new Error("useSocket must be used within a SocketProvider");
  }
  return context;
};

// Dispatched right after every `localStorage.setItem("jwt_token", ...)` (see Login.jsx,
// AuthCallback.jsx, OAuthCallback.jsx) — localStorage writes don't trigger a "storage" event
// in the SAME tab that wrote them (only other tabs get that), and all three login flows
// navigate via React Router (no page reload), so without this SocketProvider's one-time mount
// effect would never see the token and the socket would simply never connect for that whole
// session — only a manual refresh (full remount) would pick it up.
export const JWT_TOKEN_UPDATED_EVENT = "jwt-token-updated";

export const SocketProvider = ({ children }) => {
  const [socket, setSocket] = useState(null);
  const [connected, setConnected] = useState(false);

  useEffect(() => {
    let activeSocket = null;

    const connectIfTokenPresent = () => {
      const token = localStorage.getItem("jwt_token");
      if (!token || activeSocket) return; // no token yet, or already connected this session

      // In development, connect to localhost:4000
      // In production, use same origin
      const isDev = process.env.NODE_ENV !== 'production';
      const socketBase = process.env.REACT_APP_BACKEND_URL || (isDev ? "http://localhost:4000" : window.location.origin);
      const socketPath = process.env.REACT_APP_SOCKET_PATH || "/dday/api/socket.io";

      const newSocket = io(socketBase, {
        path: socketPath,
        auth: { token },
        transports: ["polling", "websocket"], // Match server: try polling first, then upgrade
        reconnection: true,
        reconnectionDelay: 1000,
        reconnectionAttempts: 5,
        timeout: 20000,
        // forceNew removed: default manager reuse prevents duplicate sockets on React remounts
      });

      newSocket.on("connect", () => { setConnected(true); });
      newSocket.on("disconnect", () => { setConnected(false); });
      newSocket.on("connect_error", () => { setConnected(false); });

      activeSocket = newSocket;
      setSocket(newSocket);
    };

    // Covers: token already present on a fresh full page load (normal case).
    connectIfTokenPresent();
    // Covers: token appears LATER in this same tab, via SPA navigation after login — the
    // actual bug this fixes.
    window.addEventListener(JWT_TOKEN_UPDATED_EVENT, connectIfTokenPresent);
    // Bonus: logging in from another tab connects this tab's socket too, instead of leaving
    // it disconnected until its own next refresh.
    window.addEventListener("storage", connectIfTokenPresent);

    return () => {
      window.removeEventListener(JWT_TOKEN_UPDATED_EVENT, connectIfTokenPresent);
      window.removeEventListener("storage", connectIfTokenPresent);
      if (activeSocket) activeSocket.disconnect();
    };
  }, []);

  const value = {
    socket,
    connected
  };

  return (
    <SocketContext.Provider value={value}>
      {children}
    </SocketContext.Provider>
  );
};
