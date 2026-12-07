import React, { useState } from "react";
import { motion } from "framer-motion";
import {
  QrCode,
  Scan,
  CheckCircle2,
  ShieldCheck,
  ArrowLeft,
  ArrowRight,
  Download,
  Camera,
} from "lucide-react";
import { useApp } from "../context/AppContext";

export default function QRScannerView() {
  const { user, activeBooking, bookings, processQRCheckIn, navigateTo } = useApp();
  const currentBooking =
    activeBooking ||
    bookings.find((b) => b.stage === "BOOKED") ||
    bookings[0] ||
    null;

  const [scanInput, setScanInput] = useState("");
  const [scanResult, setScanResult] = useState(null);
  const [scanning, setScanning] = useState(false);

  const handleSimulateScan = async (e) => {
    if (e && e.preventDefault) e.preventDefault();
    const targetPayload = scanInput.trim() || currentBooking?.qrData || currentBooking?.tokenDisplay;
    if (!targetPayload) return;
    setScanning(true);
    setScanResult(null);
    setTimeout(async () => {
      const res = await processQRCheckIn(targetPayload);
      setScanning(false);
      setScanResult(res);
    }, 500);
  };

  return (
    <div className="min-h-[88vh] bg-[#F4F8F2] py-8 px-4 sm:px-6 lg:px-8 max-w-4xl mx-auto space-y-6">
      {/* Top Navigation */}
      <div className="flex items-center justify-between">
        <button
          onClick={() => navigateTo("queue")}
          className="flex items-center gap-1.5 text-xs font-bold text-gray-600 hover:text-[#2E7D32] transition-colors cursor-pointer"
        >
          <ArrowLeft className="w-4 h-4" />
          <span>Back to Live Queue</span>
        </button>

        {user?.role === "officer" ? (
          <button
            onClick={() => navigateTo("audit")}
            className="px-3.5 py-1.5 rounded-xl bg-[#1B4318] text-white text-xs font-bold hover:bg-[#2E7D32] cursor-pointer"
          >
            View SHA-256 Chain →
          </button>
        ) : (
          <button
            onClick={() => navigateTo("worker-dash")}
            className="px-3.5 py-1.5 rounded-xl bg-[#1B4318] text-white text-xs font-bold hover:bg-[#2E7D32] cursor-pointer"
          >
            Worker Desk →
          </button>
        )}
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        {/* 1. Farmer Digital QR Mandi Pass */}
        <div className="bg-white rounded-3xl p-6 shadow-md border border-[#E0ECE0] space-y-5 text-center flex flex-col justify-between">
          <div>
            <div className="flex items-center justify-between border-b border-gray-100 pb-3">
              <span className="text-xs font-black text-[#2E7D32] bg-[#E8F5E9] px-2.5 py-1 rounded-lg">
                DIGITAL MANDI PASS
              </span>
              <span className="text-xs font-bold font-mono text-gray-700">
                {currentBooking?.id || "NO-ACTIVE-BOOKING"}
              </span>
            </div>

            {currentBooking ? (
              <>
                <div className="my-6 p-5 bg-[#FAF8F2] rounded-2xl border border-gray-200 inline-block mx-auto shadow-xs">
                  <QrCode className="w-36 h-36 text-[#1B4318] mx-auto" />
                  <p className="text-[10px] font-mono text-gray-500 mt-2 font-bold">
                    TOKEN #{currentBooking.tokenDisplay || "PS-001"}
                  </p>
                </div>

                <div className="text-left bg-[#FAF8F2] p-4 rounded-xl border border-gray-200 space-y-1.5 text-xs">
                  <div className="flex justify-between">
                    <span className="text-gray-500">Farmer:</span>
                    <span className="font-bold text-gray-900">
                      {currentBooking.farmerName || "Farmer"}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-gray-500">Crop:</span>
                    <span className="font-bold text-gray-900">
                      {currentBooking.crop || "—"}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-gray-500">Quantity:</span>
                    <span className="font-bold text-[#2E7D32]">
                      {currentBooking.quantity || 0} Quintals
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span className="text-gray-500">Current Stage:</span>
                    <span className="font-bold text-[#1B4318] uppercase">
                      {currentBooking.stage || "BOOKED"}
                    </span>
                  </div>
                </div>
              </>
            ) : (
              <div className="my-12 p-6 bg-[#FAF8F2] rounded-2xl border border-gray-200 text-xs text-gray-500 font-semibold">
                No active bookings loaded yet. Enter a Token ID or QR payload on the right to check in a farmer.
              </div>
            )}
          </div>

          <div className="flex items-center justify-center gap-1.5 text-xs text-gray-500 font-semibold pt-2">
            <ShieldCheck className="w-4 h-4 text-[#2E7D32]" />
            <span>Tamper-Proof Cryptographic QR Token</span>
          </div>
        </div>

        {/* 2. Gate Officer QR Scanner Simulator */}
        <div className="bg-white rounded-3xl p-6 shadow-md border border-[#E0ECE0] space-y-5 flex flex-col justify-between">
          <div className="space-y-4">
            <div className="flex items-center gap-3">
              <div className="w-10 h-10 rounded-xl bg-[#1B4318] text-white flex items-center justify-center">
                <Scan className="w-5 h-5 text-[#F9A825]" />
              </div>
              <div>
                <h3 className="text-base font-bold text-gray-900">
                  Mandi Gate QR Check-In
                </h3>
                <p className="text-xs text-gray-500">
                  Verify farmer pass or simulate physical entrance scanner
                </p>
              </div>
            </div>

            <p className="text-xs text-gray-600 leading-relaxed font-medium">
              Scanning the farmer&apos;s QR pass automatically verifies the token
              payload, confirms physical gate arrival, and triggers state
              transition to <strong>ARRIVED</strong> with a SHA-256 block hash.
            </p>

            {/* Scanner Viewport Simulation */}
            <div className="p-6 bg-[#1A2619] rounded-2xl text-center space-y-3 relative overflow-hidden border border-green-800">
              <div className="w-20 h-20 border-2 border-dashed border-[#F9A825] rounded-xl mx-auto flex items-center justify-center animate-pulse">
                <Camera className="w-8 h-8 text-white/80" />
              </div>
              <p className="text-xs font-bold text-[#A5D6A7]">
                {scanning
                  ? "Decoding QR Payload & Verifying Signature..."
                  : "Mandi Gate Scanner Ready"}
              </p>
            </div>

            <div>
              <label className="block text-[10px] font-bold text-gray-600 uppercase mb-1">
                Token / QR Payload Override (Optional)
              </label>
              <input
                type="text"
                value={scanInput}
                onChange={(e) => setScanInput(e.target.value)}
                placeholder={currentBooking?.tokenDisplay ? `e.g. ${currentBooking.tokenDisplay} or QR payload` : "e.g. PS-001"}
                className="w-full px-3.5 py-2 rounded-xl border border-gray-300 text-xs font-mono font-bold bg-[#FAF8F2] focus:outline-none focus:border-[#2E7D32]"
              />
            </div>

            {/* Scan Result */}
            {scanResult && (
              scanResult.success ? (
                <motion.div
                  initial={{ opacity: 0, y: 10 }}
                  animate={{ opacity: 1, y: 0 }}
                  className="p-4 bg-green-50 rounded-2xl border border-green-200 text-xs text-green-900 space-y-1"
                >
                  <div className="flex items-center gap-2 font-bold text-sm text-[#2E7D32]">
                    <CheckCircle2 className="w-5 h-5" />
                    <span>Gate Arrival Confirmed!</span>
                  </div>
                  <p className="text-[11px] text-gray-700">
                    Token #{scanResult.tokenDisplay || scanResult.booking?.tokenDisplay} is now marked as{" "}
                    <strong>ARRIVED</strong>. Direct to Weighbridge Counter #2.
                  </p>
                </motion.div>
              ) : (
                <div className="p-4 bg-red-50 rounded-2xl border border-red-200 text-xs text-red-800 font-bold">
                  {scanResult.error || "Invalid or unrecognized Mandi QR token."}
                </div>
              )
            )}
          </div>

          <div className="space-y-2 pt-2">
            <button
              onClick={handleSimulateScan}
              disabled={scanning || (!currentBooking && !scanInput.trim())}
              className="w-full py-3.5 bg-[#2E7D32] hover:bg-[#1B4318] disabled:opacity-50 text-white font-extrabold text-xs rounded-xl shadow-md transition-all active:scale-95 flex items-center justify-center gap-2 cursor-pointer"
            >
              <Scan className="w-4 h-4" />
              <span>
                {scanning ? "Scanning..." : scanInput.trim() ? "Check-In Entered Token" : "Simulate Mandi Gate Scan"}
              </span>
            </button>

            <button
              onClick={() => navigateTo("queue")}
              className="w-full py-2.5 bg-gray-100 hover:bg-gray-200 text-gray-800 font-bold text-xs rounded-xl cursor-pointer"
            >
              View Updated Workflow Progress →
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
