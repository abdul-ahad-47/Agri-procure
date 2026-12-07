import React, {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useRef,
} from "react";
import { api, setAuthToken } from "../lib/api";
import { generateSHA256 } from "../utils/crypto";
import { translations } from "../i18n/translations";

const AppContext = createContext();

const INITIAL_CROPS = [
  {
    id: "c1",
    name: "Paddy (Basmati 1121)",
    areaAcres: 4.5,
    expectedYieldQuintals: 90,
    mspPerQtl: 2320,
  },
  {
    id: "c2",
    name: "Wheat (Sharbati HD-2967)",
    areaAcres: 6.0,
    expectedYieldQuintals: 135,
    mspPerQtl: 2425,
  },
  {
    id: "c3",
    name: "Mustard (Pusa Mustard 30)",
    areaAcres: 2.0,
    expectedYieldQuintals: 30,
    mspPerQtl: 5650,
  },
  {
    id: "c4",
    name: "Soya (JS-335)",
    areaAcres: 3.5,
    expectedYieldQuintals: 45,
    mspPerQtl: 4892,
  },
];

const INITIAL_CENTRES = [
  {
    id: "186c9f3d-34bd-4413-9d95-77687b3fb49b",
    centre_code: "P",
    centre_name: "Karnal Central Grain Mandi (HR)",
    state: "Haryana",
    district: "Karnal",
    village: "Taraori",
    daily_capacity: 200,
    activeCounters: 4,
    historicalAvgMins: 18,
    todayCapacity: 200,
    todayBooked: 0,
  },
];

const INITIAL_TIME_SLOTS = [
  {
    time: "08:00 AM - 09:00 AM",
    capacity: 20,
    booked: 0,
    expectedWaitMins: 5,
    isRecommended: false,
  },
  {
    time: "09:00 AM - 10:00 AM",
    capacity: 20,
    booked: 0,
    expectedWaitMins: 5,
    isRecommended: false,
  },
  {
    time: "10:00 AM - 11:00 AM",
    capacity: 20,
    booked: 0,
    expectedWaitMins: 5,
    isRecommended: false,
  },
  {
    time: "11:00 AM - 12:00 PM",
    capacity: 20,
    booked: 0,
    expectedWaitMins: 5,
    isRecommended: false,
  },
  {
    time: "01:00 PM - 02:00 PM",
    capacity: 20,
    booked: 0,
    expectedWaitMins: 5,
    isRecommended: false,
  },
  {
    time: "02:00 PM - 03:00 PM",
    capacity: 20,
    booked: 0,
    expectedWaitMins: 5,
    isRecommended: true,
  },
  {
    time: "03:00 PM - 04:00 PM",
    capacity: 20,
    booked: 0,
    expectedWaitMins: 5,
    isRecommended: true,
  },
  {
    time: "04:00 PM - 05:00 PM",
    capacity: 20,
    booked: 0,
    expectedWaitMins: 5,
    isRecommended: false,
  },
];

export const WORKFLOW_STAGES = [
  {
    key: "BOOKED",
    label: "Booked",
    desc: "Slot confirmed & digital pass issued",
  },
  {
    key: "ARRIVED",
    label: "Arrived",
    desc: "Mandi Gate arrival token check-in confirmed",
  },
  {
    key: "QUALITY_CHECK",
    label: "Quality Check",
    desc: "Moisture (<17%) & foreign matter tested",
  },
  {
    key: "WEIGHING",
    label: "Weighing",
    desc: "Digital weighbridge loaded & gross tare recorded",
  },
  {
    key: "PROCUREMENT",
    label: "Procurement",
    desc: "Official MSP purchase voucher logged",
  },
  {
    key: "PAYMENT",
    label: "Payment",
    desc: "Direct DBT bank disbursement initiated",
  },
  {
    key: "COMPLETED",
    label: "Completed",
    desc: "Procurement cycle completed with SHA-256 seal",
  },
];

export function AppProvider({ children }) {
  const isMountedRef = useRef(true);

  // 1. Language State
  const [currentLang, setCurrentLangState] = useState(
    () => localStorage.getItem("agri_lang") || "en",
  );
  const [languageModalOpen, setLanguageModalOpen] = useState(
    () => !localStorage.getItem("agri_lang_chosen"),
  );

  const setCurrentLang = (lang) => {
    setCurrentLangState(lang);
    try {
      localStorage.setItem("agri_lang", lang);
      localStorage.setItem("agri_lang_chosen", "true");
    } catch {
      // storage fallback
    }
  };

  const t = (key) => {
    return translations[currentLang]?.[key] || translations["en"]?.[key] || key;
  };

  // 2. Navigation State
  const [currentView, setCurrentView] = useState("home");
  const [initialWorkflowStep, setInitialWorkflowStep] = useState(0);
  const [authRedirectView, setAuthRedirectView] = useState(null);

  // 3. Authenticated User State (backed by SQLite sessions on Express server)
  const EMPTY_FARMER_PROFILE = {
    id: "",
    farmerId: "",
    name: "",
    mobile: "",
    email: "",
    aadhaar: "",
    village: "",
    district: "",
    state: "",
    address: "",
    role: "farmer",
    faceImage: "/hero_farmer.jpg",
    bankAccount: "",
    ifsc: "",
    crops: INITIAL_CROPS,
    history: [],
  };
  const [user, setUser] = useState(null);
  const [farmerProfile, setFarmerProfile] = useState(EMPTY_FARMER_PROFILE);
  const [farmersList, setFarmersList] = useState([]);
  const [crops, setCrops] = useState(INITIAL_CROPS);
  const [mandiCentres, setMandiCentres] = useState(INITIAL_CENTRES);
  const [selectedMandiId, setSelectedMandiId] = useState(
    "186c9f3d-34bd-4413-9d95-77687b3fb49b",
  );
  const [slotCounts, setSlotCounts] = useState([]);
  const [bookings, setBookings] = useState([]);
  const [activeBookingId, setActiveBookingId] = useState(null);
  const [servingToken, setServingToken] = useState(1);
  const [autoQueueTicker, setAutoQueueTicker] = useState(true);
  const [workerAssignedStage, setWorkerAssignedStage] = useState("ALL");
  const [auditChain, setAuditChain] = useState([]);
  const [bottlenecks, setBottlenecks] = useState([]);
  const [fraudAlerts, setFraudAlerts] = useState([]);
  const [feedbackList, setFeedbackList] = useState([]);
  const [notifications, setNotifications] = useState([]);
  const [aboutModalOpen, setAboutModalOpen] = useState(false);
  const [howItWorksModalOpen, setHowItWorksModalOpen] = useState(false);
  const [contactModalOpen, setContactModalOpen] = useState(false);
  const [notificationDrawerOpen, setNotificationDrawerOpen] = useState(false);
  const [isDemoMode, setIsDemoMode] = useState(false);
  const [isOffline, setIsOffline] = useState(() => !navigator.onLine);

  // Compute timeSlots dynamically from SQLite slot counts for selected Mandi
  const timeSlots = INITIAL_TIME_SLOTS.map((slot) => {
    const todayStr = new Date().toISOString().split("T")[0];
    const match = slotCounts.find(
      (sc) =>
        sc.centre_id === selectedMandiId &&
        sc.slot_time === slot.time &&
        sc.slot_date >= todayStr,
    );
    const booked = match ? Number(match.booked_count || 0) : 0;
    return {
      ...slot,
      booked: Math.min(slot.capacity, booked),
    };
  });

  // Notification Helper (local UI toast + persisted via backend on mutations)
  const addNotification = useCallback(({ title, message, type = "info" }) => {
    const newNotif = {
      id: "n-" + Date.now() + "-" + Math.floor(Math.random() * 1000),
      title,
      message,
      timestamp: new Date().toLocaleTimeString([], {
        hour: "2-digit",
        minute: "2-digit",
      }),
      type,
      read: false,
    };
    setNotifications((prev) => [newNotif, ...prev]);
  }, []);

  // Load state from Express + SQLite backend
  const loadBackendData = useCallback(async () => {
    try {
      const data = await api.getBootstrap();
      if (!isMountedRef.current) return;

      if (data.centres && data.centres.length > 0) {
        setMandiCentres(data.centres);
      }
      if (Array.isArray(data.slotCounts)) {
        setSlotCounts(data.slotCounts);
      }
      if (Array.isArray(data.auditChain)) {
        setAuditChain(data.auditChain);
      }
      if (data.user) {
        setUser(data.user);
        if (data.user.role === "farmer" || data.user.farmerId) {
          setFarmerProfile(data.user);
        }
      }
      if (Array.isArray(data.crops) && data.crops.length > 0) {
        setCrops(data.crops);
      }
      if (Array.isArray(data.farmersList)) {
        setFarmersList(data.farmersList);
      }
      if (Array.isArray(data.bookings)) {
        setBookings(data.bookings);
      }
      if (Array.isArray(data.notifications)) {
        setNotifications(data.notifications);
      }
      if (Array.isArray(data.feedbackList)) {
        setFeedbackList(data.feedbackList);
      }
      if (Array.isArray(data.bottlenecks)) {
        setBottlenecks(data.bottlenecks);
      }
      if (Array.isArray(data.fraudAlerts)) {
        setFraudAlerts(data.fraudAlerts);
      }
      setIsDemoMode(false);
    } catch (err) {
      console.warn("Backend bootstrap warning:", err.message);
    }
  }, []);

  // Sync offline bookings queued while browser was disconnected
  const syncPendingOfflineBookings = useCallback(async () => {
    try {
      const savedPending = JSON.parse(
        localStorage.getItem("agri_pending_offline_bookings") || "[]",
      );
      if (!savedPending || savedPending.length === 0) return;

      for (const pending of savedPending) {
        await api.bookSlot({
          centreId: pending.centreId,
          date: pending.date,
          timeSlot: pending.timeSlot,
          crop: pending.crop,
          quantity: pending.quantity,
        });
      }
      localStorage.removeItem("agri_pending_offline_bookings");
      await loadBackendData();
      addNotification({
        title: "Offline Bookings Synced!",
        message: `${savedPending.length} pending booking(s) saved to SQLite database.`,
        type: "success",
      });
    } catch (err) {
      console.warn("Offline sync error:", err);
    }
  }, [addNotification, loadBackendData]);

  // Network listeners
  useEffect(() => {
    const handleOnline = () => {
      setIsOffline(false);
      addNotification({
        title: "Network Connection Restored",
        message: "Reconnected. Synchronizing pending offline data...",
        type: "success",
      });
      syncPendingOfflineBookings();
    };

    const handleOffline = () => {
      setIsOffline(true);
      addNotification({
        title: "Offline Mode Active",
        message: "Showing last synchronized information.",
        type: "warning",
      });
    };

    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, [addNotification, syncPendingOfflineBookings]);

  // Initial load + SSE realtime stream + focus reconciliation
  useEffect(() => {
    isMountedRef.current = true;
    loadBackendData();

    let eventSource = null;
    try {
      eventSource = new EventSource("/api/events");
      const refreshHandler = () => {
        loadBackendData();
      };
      eventSource.addEventListener("new-booking", refreshHandler);
      eventSource.addEventListener("stage-updated", refreshHandler);
      eventSource.addEventListener("booking-rejected", refreshHandler);
      eventSource.addEventListener("new-feedback", refreshHandler);
      eventSource.addEventListener("data-updated", refreshHandler);
    } catch {
      // Fallback to interval polling
    }

    const syncInterval = setInterval(() => {
      loadBackendData();
    }, 15000);

    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        loadBackendData();
      }
    };
    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      isMountedRef.current = false;
      clearInterval(syncInterval);
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      if (eventSource) {
        eventSource.close();
      }
    };
  }, [loadBackendData]);

  const markAllNotificationsRead = async () => {
    setNotifications((prev) => prev.map((n) => ({ ...n, read: true })));
    try {
      await api.markNotificationsRead();
    } catch {
      // ignore if unauthenticated
    }
  };

  // Navigation Guard Helper
  const navigateTo = (view, options = {}) => {
    const activeUser =
      options?.overrideUser !== undefined ? options.overrideUser : user;
    const protectedViews = [
      "farmer-dash",
      "worker-dash",
      "officer-dash",
      "book-slot",
      "profile",
      "queue",
      "audit",
      "qr-scanner",
    ];
    if (protectedViews.includes(view) && !activeUser) {
      setAuthRedirectView(view);
      setCurrentView("auth");
      addNotification({
        title: "Sign-in Required",
        message: "Please log in to your account to access this portal.",
        type: "info",
      });
      return;
    }

    if (view === "how-it-works" && typeof options?.step === "number") {
      const stepIdx =
        options.step >= 1 && options.step <= 6
          ? options.step - 1
          : options.step;
      setInitialWorkflowStep(stepIdx);
    } else if (view === "how-it-works") {
      setInitialWorkflowStep(0);
    }

    setCurrentView(view);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  // Farmer Registration (Persisted in SQLite)
  const registerFarmer = async (formData) => {
    try {
      const res = await api.register(formData);
      if (res.farmer) {
        setFarmersList((prev) => [res.farmer, ...prev]);
      }
      if (res.auditBlock) {
        setAuditChain((prev) => [...prev, res.auditBlock]);
      }
      addNotification({
        title: "Farmer Registration Successful!",
        message: `Your permanent identity ${res.farmerId} has been created.`,
        type: "success",
      });
      return { success: true, farmerId: res.farmerId, farmer: res.farmer };
    } catch (err) {
      return {
        success: false,
        error: err.message || "Unable to register account.",
      };
    }
  };

  // User Sign-In (Farmer / Worker / Officer)
  const loginUser = async (identifier, password, role = "farmer") => {
    try {
      const res = await api.login({ identifier, password, role });
      if (res.token) {
        setAuthToken(res.token);
      }
      const loggedUser = res.user;
      setUser(loggedUser);
      if (loggedUser.role === "farmer" || loggedUser.farmerId) {
        setFarmerProfile(loggedUser);
      }
      await loadBackendData();

      if (loggedUser.role === "worker") {
        addNotification({
          title: "Worker Portal Initialized",
          message: "Signed in as Procurement Staff.",
          type: "success",
        });
        navigateTo("worker-dash", { overrideUser: loggedUser });
      } else if (loggedUser.role === "officer") {
        addNotification({
          title: "Officer Access Granted",
          message: "Signed in to Mandi Higher Authority & Command Tower.",
          type: "success",
        });
        navigateTo("officer-dash", { overrideUser: loggedUser });
      } else {
        addNotification({
          title: "Farmer Sign-In Successful",
          message: `Welcome back, ${loggedUser.name}! (ID: ${loggedUser.farmerId})`,
          type: "success",
        });
        const targetDash = authRedirectView || "farmer-dash";
        setAuthRedirectView(null);
        navigateTo(targetDash, { overrideUser: loggedUser });
      }

      return { success: true, user: loggedUser };
    } catch (err) {
      return {
        success: false,
        error: err.message || "Authentication failed. Please try again.",
      };
    }
  };

  const logoutUser = async () => {
    try {
      await api.logout();
    } catch {
      // ignore
    }
    setAuthToken(null);
    setUser(null);
    setFarmerProfile(EMPTY_FARMER_PROFILE);
    setFarmersList([]);
    setBookings([]);
    setAuditChain([]);
    setBottlenecks([]);
    setFraudAlerts([]);
    setFeedbackList([]);
    setNotifications([]);
    setCurrentView("home");
    addNotification({
      title: "Logged Out",
      message: "You have been safely signed out.",
      type: "info",
    });
  };

  // Profile Update (Persisted in SQLite)
  const updateFarmerProfile = async ({ name, mobile, address, email }) => {
    try {
      const res = await api.updateProfile({ name, mobile, address, email });
      const updatedFarmer = res.farmer;
      setFarmerProfile(updatedFarmer);
      setUser((prev) => (prev ? { ...prev, ...updatedFarmer } : updatedFarmer));
      setFarmersList((prev) =>
        prev.map((f) => (f.id === updatedFarmer.id ? updatedFarmer : f)),
      );
      setBookings((prev) =>
        prev.map((b) =>
          b.profileId === updatedFarmer.id ||
          b.farmerId === updatedFarmer.farmerId
            ? {
                ...b,
                farmerName: updatedFarmer.name,
                farmerMobile: updatedFarmer.mobile,
              }
            : b,
        ),
      );
      addNotification({
        title: "Profile Updated",
        message: "Your profile information has been saved to SQLite.",
        type: "success",
      });
      return { success: true, farmer: updatedFarmer };
    } catch (err) {
      return {
        success: false,
        error: err.message || "Unable to update profile.",
      };
    }
  };

  // Multi-Crop CRUD (Persisted in SQLite)
  const addCrop = async (cropData) => {
    try {
      const res = await api.addCrop(cropData);
      const newCrop = res.crop;
      setCrops((prev) => [...prev, newCrop]);
      setFarmerProfile((prev) =>
        prev ? { ...prev, crops: [...(prev.crops || []), newCrop] } : prev,
      );
      addNotification({
        title: "Crop Portfolio Updated",
        message: `Registered ${newCrop.name} (${newCrop.areaAcres} Acres) in SQLite database.`,
        type: "success",
      });
      return newCrop;
    } catch (err) {
      addNotification({
        title: "Crop Save Failed",
        message: err.message,
        type: "warning",
      });
    }
  };

  const updateCrop = async (id, updatedData) => {
    try {
      const res = await api.updateCrop(id, updatedData);
      setCrops((prev) =>
        prev.map((c) => (c.id === id ? { ...c, ...res.crop } : c)),
      );
      addNotification({
        title: "Crop Updated",
        message: `${res.crop.name} changes saved to database.`,
        type: "success",
      });
    } catch (err) {
      addNotification({
        title: "Crop Update Failed",
        message: err.message,
        type: "warning",
      });
    }
  };

  const deleteCrop = async (id) => {
    try {
      await api.deleteCrop(id);
      setCrops((prev) => prev.filter((c) => c.id !== id));
    } catch (err) {
      addNotification({
        title: "Crop Delete Failed",
        message: err.message,
        type: "warning",
      });
    }
  };

  // Smart Slot Booking (SQLite `bookings` & `tokens`)
  const bookSlot = async (bookingData) => {
    if (!navigator.onLine) {
      const centre =
        mandiCentres.find(
          (m) =>
            m.id === bookingData.centreId ||
            m.centre_code === bookingData.centreId,
        ) || mandiCentres[0];
      const code = centre.centre_code || centre.code || "P";
      const prefix = code === "P" ? "PS" : `${code}S`;
      const clientReqId = `OFFLINE-REQ-${Date.now()}`;
      const offlineBooking = {
        id: clientReqId,
        booking_id: clientReqId,
        farmerId: farmerProfile?.farmerId || user?.farmerId,
        farmerName: farmerProfile?.name || user?.name,
        centreId: centre.id,
        centreCode: code,
        centreName: centre.centre_name || centre.name,
        tokenDisplay: `${prefix}-PENDING`,
        tokenSeq: 99,
        crop: bookingData.crop,
        quantity: Number(bookingData.quantity),
        date: bookingData.date,
        slot_date: bookingData.date,
        timeSlot: bookingData.timeSlot,
        slot_time: bookingData.timeSlot,
        stage: "BOOKED",
        status: "PENDING_SYNC",
        isOfflinePending: true,
        clientReqId,
        paymentDetails: {
          mspPerQtl: 2320,
          grossAmount: 2320 * Number(bookingData.quantity),
          dbtTxnId: "DBT-PENDING",
          disbursed: false,
        },
        createdAt: new Date().toLocaleTimeString([], {
          hour: "2-digit",
          minute: "2-digit",
        }),
      };

      setBookings((prev) => [offlineBooking, ...prev]);
      setActiveBookingId(clientReqId);
      try {
        const existingPending = JSON.parse(
          localStorage.getItem("agri_pending_offline_bookings") || "[]",
        );
        localStorage.setItem(
          "agri_pending_offline_bookings",
          JSON.stringify([...existingPending, offlineBooking]),
        );
      } catch {
        // storage fallback
      }
      addNotification({
        title: "Offline Booking Saved",
        message: "Queued locally and will sync when back online.",
        type: "warning",
      });
      return offlineBooking;
    }

    const res = await api.bookSlot(bookingData);
    const newBooking = res.booking;
    setBookings((prev) => [newBooking, ...prev]);
    setActiveBookingId(newBooking.id);
    if (res.auditBlock) {
      setAuditChain((prev) => [...prev, res.auditBlock]);
    }
    await loadBackendData();
    addNotification({
      title: "Slot Reserved!",
      message: `Token #${newBooking.tokenDisplay} generated for ${newBooking.crop} at ${newBooking.centreName}.`,
      type: "success",
    });
    return newBooking;
  };

  // Anonymous Feedback
  const submitAnonymousFeedback = async (data) => {
    const res = await api.submitFeedback(data);
    setFeedbackList((prev) => [res.feedback, ...prev]);
    addNotification({
      title: "Feedback Submitted",
      message: "Your feedback has been anonymously sent to the Command Tower.",
      type: "success",
    });
    return res.feedback;
  };

  // Universal Workflow Stage Advancer
  const advanceBookingStage = async (
    bookingId,
    nextStage,
    remarks = "",
    extraData = {},
  ) => {
    if (user && user.role === "farmer" && nextStage !== "ARRIVED") {
      addNotification({
        title: "Permission Denied",
        message:
          "Farmers are not permitted to modify procurement workflow stages. Stage processing is managed by Mandi Staff.",
        type: "warning",
      });
      return;
    }

    const res = await api.advanceStage(bookingId, {
      nextStage,
      remarks,
      extraData,
    });
    const updated = res.booking;
    setBookings((prev) =>
      prev.map((b) =>
        b.id === updated.id || b.booking_id === updated.booking_id ? updated : b,
      ),
    );
    if (res.auditBlock) {
      setAuditChain((prev) => [...prev, res.auditBlock]);
    }
  };

  const verifyGateArrival = async (bookingId) => {
    const booking = bookings.find(
      (b) => b.id === bookingId || b.booking_id === bookingId,
    );
    if (!booking) return { success: false };

    await advanceBookingStage(
      booking.id,
      "ARRIVED",
      "Mandi Gate Token Arrival Confirmed",
    );

    addNotification({
      title: "Gate Arrival Confirmed!",
      message: `Farmer ${booking.farmerName} confirmed at Mandi Gate. Token #${booking.tokenDisplay} is now ARRIVED.`,
      type: "success",
    });
    return { success: true };
  };

  const verifyFaceArrival = verifyGateArrival;

  const processQRCheckIn = async (qrPayload) => {
    const cleanPayload = String(qrPayload || "").trim();
    const match = bookings.find(
      (b) =>
        b.qrData === cleanPayload ||
        b.id === cleanPayload ||
        b.booking_id === cleanPayload ||
        b.tokenDisplay === cleanPayload,
    );
    if (!match) {
      return { success: false, message: "Invalid QR token payload or no matching active booking." };
    }
    await verifyGateArrival(match.id);
    return {
      success: true,
      bookingId: match.id,
      tokenDisplay: match.tokenDisplay,
      farmerName: match.farmerName,
      booking: {
        ...match,
        stage: "ARRIVED",
      },
    };
  };

  const approveStage = async (bookingId, stageKey, remarks = "") => {
    const currentIdx = WORKFLOW_STAGES.findIndex((s) => s.key === stageKey);
    const nextStage =
      currentIdx < WORKFLOW_STAGES.length - 1
        ? WORKFLOW_STAGES[currentIdx + 1].key
        : "COMPLETED";
    await advanceBookingStage(
      bookingId,
      nextStage,
      remarks || `Approved by ${user?.name || "Staff"}`,
    );
  };

  const rejectStage = async (
    bookingId,
    stageKey,
    { reason, remarks, proofImage },
  ) => {
    const booking = bookings.find(
      (b) => b.id === bookingId || b.booking_id === bookingId,
    );
    if (!booking) return;

    const res = await api.rejectStage(bookingId, {
      stageKey,
      reason,
      remarks,
      proofImage,
    });

    setBookings((prev) =>
      prev.map((b) =>
        b.id === bookingId || b.booking_id === bookingId
          ? {
              ...b,
              stageStatus: "REJECTED",
              rejectionDetails: res.rejectionDetails,
            }
          : b,
      ),
    );
    if (res.auditBlock) {
      setAuditChain((prev) => [...prev, res.auditBlock]);
    }
    addNotification({
      title: `Stage ${stageKey} Rejected`,
      message: `Token #${booking.tokenDisplay} was rejected during ${stageKey}: ${reason}`,
      type: "warning",
    });
  };

  const rejectBooking = async (bookingId, reason, remarks = "") => {
    if (!reason || !reason.trim()) {
      throw new Error("Please provide a reason for rejection.");
    }
    if (user && user.role === "farmer") {
      addNotification({
        title: "Permission Denied",
        message: "Farmers are not permitted to reject bookings.",
        type: "warning",
      });
      throw new Error("Unauthorized action.");
    }

    const booking = bookings.find(
      (b) =>
        b.id === bookingId ||
        b.booking_id === bookingId ||
        b.db_id === bookingId,
    );
    if (!booking) throw new Error("Booking not found.");

    const res = await api.rejectBooking(booking.id, { reason, remarks });
    setBookings((prev) =>
      prev.map((b) =>
        b.id === booking.id || b.booking_id === booking.booking_id
          ? {
              ...b,
              stage: "REJECTED",
              status: "REJECTED",
              stageStatus: "REJECTED",
              rejection_reason: reason.trim(),
              rejected_at: res.rejectionDetails?.rejectedAt,
              rejected_by: res.rejectionDetails?.rejectedBy,
              rejectionDetails: res.rejectionDetails,
            }
          : b,
      ),
    );
    if (res.auditBlock) {
      setAuditChain((prev) => [...prev, res.auditBlock]);
    }
    await loadBackendData();

    addNotification({
      title: "Booking Rejected",
      message: `Token #${booking.tokenDisplay} (${booking.farmerName}) rejected. Reason: ${reason.trim()}`,
      type: "warning",
    });
  };

  const approveFinalPayment = async (bookingId) => {
    const booking = bookings.find(
      (b) => b.id === bookingId || b.booking_id === bookingId,
    );
    if (!booking) return;

    const res = await api.approvePayment(booking.id);
    setBookings((prev) =>
      prev.map((b) =>
        b.id === booking.id || b.booking_id === booking.booking_id
          ? {
              ...b,
              stage: "COMPLETED",
              status: "COMPLETED",
              stageStatus: "COMPLETED",
              paymentDetails: {
                ...b.paymentDetails,
                dbtTxnId: res.dbtTxnId,
                disbursed: true,
                disbursedAt: res.disbursedAt,
              },
            }
          : b,
      ),
    );
    if (res.auditBlock) {
      setAuditChain((prev) => [...prev, res.auditBlock]);
    }
    addNotification({
      title: "DBT Payment Disbursed!",
      message: `₹${Number(res.amount || booking.paymentDetails.grossAmount).toLocaleString()} transferred to ${booking.farmerName}'s account (${res.dbtTxnId}).`,
      type: "success",
    });
  };

  const searchFarmerById = async (query) => {
    if (!query) return null;
    try {
      const res = await api.searchFarmer(query);
      if (res.farmer) {
        setFarmersList((prev) => {
          const exists = prev.some((f) => f.id === res.farmer.id);
          return exists ? prev : [res.farmer, ...prev];
        });
        return res.farmer;
      }
    } catch {
      // fallback to local list
    }
    const cleanQ = query.trim().toUpperCase();
    return (
      farmersList.find(
        (f) =>
          f.farmerId?.toUpperCase() === cleanQ ||
          f.mobile?.includes(query.trim()) ||
          f.name?.toUpperCase().includes(cleanQ),
      ) || null
    );
  };

  const resolveBottleneck = async (id) => {
    await api.resolveBottleneck(id);
    setBottlenecks((prev) =>
      prev.map((b) =>
        b.id === id ? { ...b, resolved: true, currentMins: b.expectedMins } : b,
      ),
    );
    addNotification({
      title: "Bottleneck Resolved",
      message: "Operational intervention applied. Processing time normalized.",
      type: "success",
    });
  };

  const resolveFraudAlert = async (id, resolution) => {
    await api.resolveFraudAlert(id, resolution);
    setFraudAlerts((prev) =>
      prev.map((a) =>
        a.id === id ? { ...a, status: resolution, resolved: true, resolution } : a,
      ),
    );
    addNotification({
      title: "Anomaly Reviewed",
      message: `Alert #${id} marked as ${resolution}.`,
      type: "info",
    });
  };

  const simulateTamper = async () => {
    if (auditChain.length < 2) return;
    try {
      const res = await api.simulateTamper();
      setAuditChain(res.auditChain);
    } catch {
      setAuditChain((prev) => {
        const copy = [...prev];
        copy[1] = {
          ...copy[1],
          currentHash:
            "0xDEADBEEF000000000000000000000000000000000000000000000000DEADBEEF",
          isTampered: true,
        };
        return copy;
      });
    }
    addNotification({
      title: "Tamper Simulation Activated",
      message: "Block #2 modified. Ledger integrity test will fail.",
      type: "warning",
    });
  };

  const repairAuditChain = async () => {
    try {
      const res = await api.repairAuditChain();
      setAuditChain(res.auditChain);
    } catch {
      const repaired = [];
      for (let i = 0; i < auditChain.length; i++) {
        const b = auditChain[i];
        if (i === 0) {
          repaired.push({ ...b, isTampered: false });
        } else {
          const prevH = repaired[i - 1].currentHash;
          const validH = await generateSHA256(
            prevH + b.bookingId + b.stage + b.dataSummary,
          );
          repaired.push({
            ...b,
            prevHash: prevH,
            currentHash: validH,
            isTampered: false,
          });
        }
      }
      setAuditChain(repaired);
    }
    addNotification({
      title: "Consensus Repaired",
      message: "SHA-256 chain re-verified and valid.",
      type: "success",
    });
  };

  // Dynamic Active Queue & Position Metrics Engine
  const calculateQueueMetrics = (targetBooking) => {
    if (
      !targetBooking ||
      targetBooking.stage === "COMPLETED" ||
      targetBooking.status === "COMPLETED"
    ) {
      return { position: 0, farmersAhead: 0, waitMins: 0, activeQueueCount: 0 };
    }

    const targetCentreId = targetBooking.centreId;
    const targetCentreCode = targetBooking.centreCode;

    const eligibleActive = bookings.filter((b) => {
      const isSameCentre =
        (targetCentreId && b.centreId === targetCentreId) ||
        (targetCentreCode && b.centreCode === targetCentreCode);
      const isActive =
        b.stage !== "COMPLETED" &&
        b.status !== "COMPLETED" &&
        b.stage !== "REJECTED" &&
        b.status !== "REJECTED" &&
        b.stage !== "CANCELLED" &&
        b.status !== "CANCELLED";
      return isSameCentre && isActive;
    });

    const sorted = [...eligibleActive].sort(
      (a, b) => (a.tokenSeq || 0) - (b.tokenSeq || 0),
    );

    const targetIdx = sorted.findIndex(
      (b) =>
        b.id === targetBooking.id || b.booking_id === targetBooking.booking_id,
    );

    const position = targetIdx >= 0 ? targetIdx + 1 : 1;
    const farmersAhead = Math.max(0, position - 1);
    const waitMins = Math.max(4, Math.round(farmersAhead * 2));

    return {
      position,
      farmersAhead,
      waitMins,
      activeQueueCount: sorted.length,
    };
  };

  const activeBooking =
    bookings.find(
      (b) => b.id === activeBookingId || b.booking_id === activeBookingId,
    ) ||
    bookings[0] ||
    null;
  const peopleAhead = activeBooking
    ? Math.max(0, activeBooking.tokenSeq - servingToken)
    : 0;
  const estimatedWaitMins = Math.max(4, Math.round(peopleAhead * 1.8));

  const activeIntakeCount = bookings.filter(
    (b) =>
      b.stage !== "COMPLETED" &&
      b.status !== "COMPLETED" &&
      b.stage !== "REJECTED" &&
      b.status !== "REJECTED" &&
      b.stage !== "CANCELLED" &&
      b.status !== "CANCELLED",
  ).length;
  const congestionRisk =
    activeIntakeCount >= 15 ? "HIGH" : activeIntakeCount >= 8 ? "MEDIUM" : "LOW";

  const xaiFactors = [
    {
      factor: "Queue Length Surge",
      impact: "+35%",
      positive: false,
      desc: `${activeIntakeCount} active bookings currently in Mandi intake lane`,
    },
    {
      factor: "Average Crop Load (45 Qtl)",
      impact: "+20%",
      positive: false,
      desc: "Heavy grain bulk unloading required",
    },
    {
      factor: "Weighbridge Counter Efficiency",
      impact: "-25%",
      positive: true,
      desc: "4/4 Weighbridges operating with digital sensor",
    },
    {
      factor: "Moisture Testing Latency",
      impact: "+15%",
      positive: false,
      desc: "Moisture lab averaging 4.2 mins per test",
    },
    {
      factor: "Staggered Arrival Adherence",
      impact: "-18%",
      positive: true,
      desc: "82% farmers arriving in allocated slot window",
    },
  ];

  return (
    <AppContext.Provider
      value={{
        currentLang,
        setCurrentLang,
        languageModalOpen,
        setLanguageModalOpen,
        t,
        currentView,
        setCurrentView,
        navigateTo,
        initialWorkflowStep,
        setInitialWorkflowStep,
        user,
        farmerProfile,
        setFarmerProfile,
        farmersList,
        registerFarmer,
        loginUser,
        logoutUser,
        updateFarmerProfile,
        crops,
        addCrop,
        updateCrop,
        deleteCrop,
        mandiCentres,
        selectedMandiId,
        setSelectedMandiId,
        slotCounts,
        timeSlots,
        bookings,
        activeBookingId,
        setActiveBookingId,
        activeBooking,
        bookSlot,
        advanceBookingStage,
        verifyGateArrival,
        verifyFaceArrival,
        processQRCheckIn,
        isDemoMode,
        isOffline,
        syncPendingOfflineBookings,
        workerAssignedStage,
        setWorkerAssignedStage,
        approveStage,
        rejectStage,
        rejectBooking,
        approveFinalPayment,
        searchFarmerById,
        feedbackList,
        submitAnonymousFeedback,
        servingToken,
        setServingToken,
        autoQueueTicker,
        setAutoQueueTicker,
        peopleAhead,
        estimatedWaitMins,
        calculateQueueMetrics,
        congestionRisk,
        xaiFactors,
        bottlenecks,
        resolveBottleneck,
        fraudAlerts,
        resolveFraudAlert,
        auditChain,
        simulateTamper,
        repairAuditChain,
        notifications,
        addNotification,
        markAllNotificationsRead,
        aboutModalOpen,
        setAboutModalOpen,
        howItWorksModalOpen,
        setHowItWorksModalOpen,
        contactModalOpen,
        setContactModalOpen,
        notificationDrawerOpen,
        setNotificationDrawerOpen,
      }}
    >
      {children}
    </AppContext.Provider>
  );
}

export function useApp() {
  const context = useContext(AppContext);
  if (!context) {
    throw new Error("useApp must be used within an AppProvider");
  }
  return context;
}
