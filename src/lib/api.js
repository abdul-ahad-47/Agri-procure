let memoryAuthToken = null;

export function setAuthToken(token) {
  memoryAuthToken = token || null;
}

export async function apiRequest(path, options = {}) {
  const method = (options.method || "GET").toUpperCase();
  const headers = {
    "Content-Type": "application/json",
    ...(method !== "GET" ? { "X-Requested-With": "XMLHttpRequest" } : {}),
    ...(memoryAuthToken ? { Authorization: `Bearer ${memoryAuthToken}` } : {}),
    ...(options.headers || {}),
  };

  const response = await fetch(path, {
    ...options,
    method,
    headers,
    credentials: "include",
    body:
      options.body !== undefined && typeof options.body !== "string"
        ? JSON.stringify(options.body)
        : options.body,
  });

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const err = new Error(data.error || `Request failed (${response.status})`);
    err.status = response.status;
    err.data = data;
    throw err;
  }
  return data;
}

export const api = {
  getBootstrap: () => apiRequest("/api/bootstrap"),
  getMe: () => apiRequest("/api/auth/me"),
  register: (payload) =>
    apiRequest("/api/auth/register", { method: "POST", body: payload }),
  login: (payload) =>
    apiRequest("/api/auth/login", { method: "POST", body: payload }),
  logout: () => apiRequest("/api/auth/logout", { method: "POST" }),
  updateProfile: (payload) =>
    apiRequest("/api/profile", { method: "PATCH", body: payload }),
  addCrop: (payload) =>
    apiRequest("/api/crops", { method: "POST", body: payload }),
  updateCrop: (id, payload) =>
    apiRequest(`/api/crops/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: payload,
    }),
  deleteCrop: (id) =>
    apiRequest(`/api/crops/${encodeURIComponent(id)}`, { method: "DELETE" }),
  bookSlot: (payload) =>
    apiRequest("/api/bookings", { method: "POST", body: payload }),
  advanceStage: (id, payload) =>
    apiRequest(`/api/bookings/${encodeURIComponent(id)}/stage`, {
      method: "POST",
      body: payload,
    }),
  rejectStage: (id, payload) =>
    apiRequest(`/api/bookings/${encodeURIComponent(id)}/reject-stage`, {
      method: "POST",
      body: payload,
    }),
  rejectBooking: (id, payload) =>
    apiRequest(`/api/bookings/${encodeURIComponent(id)}/reject`, {
      method: "POST",
      body: payload,
    }),
  approvePayment: (id) =>
    apiRequest(`/api/bookings/${encodeURIComponent(id)}/payment`, {
      method: "POST",
    }),
  searchFarmer: (q) =>
    apiRequest(`/api/farmers/search?q=${encodeURIComponent(q)}`),
  submitFeedback: (payload) =>
    apiRequest("/api/feedback", { method: "POST", body: payload }),
  markNotificationsRead: () =>
    apiRequest("/api/notifications/read-all", { method: "POST" }),
  resolveBottleneck: (id) =>
    apiRequest(`/api/bottlenecks/${encodeURIComponent(id)}/resolve`, {
      method: "POST",
    }),
  resolveFraudAlert: (id, resolution) =>
    apiRequest(`/api/fraud-alerts/${encodeURIComponent(id)}/resolve`, {
      method: "POST",
      body: { resolution },
    }),
  simulateTamper: () => apiRequest("/api/audit/tamper", { method: "POST" }),
  repairAuditChain: () => apiRequest("/api/audit/repair", { method: "POST" }),
  submitContact: (payload) =>
    apiRequest("/api/contact", { method: "POST", body: payload }),
};
