"use client";

import React from "react";
import { BarcodeScanner as ReactBarcodeScanner } from "react-barcode-scanner";

interface Props {
  /** Called with the decoded barcode string. */
  onDetected: (code: string) => void;
  /** Optional flag to disable rendering the camera scanner. */
  disabled?: boolean;
}

export const BarcodeScanner: React.FC<Props> = ({ onDetected, disabled }) => {
  if (disabled) return null;

  return (
    <div className="relative w-full overflow-hidden rounded-xl bg-slate-950 aspect-video">
      <ReactBarcodeScanner
        options={{
          delay: 600,
          formats: ["ean_13", "ean_8", "upc_a", "upc_e", "code_128", "code_39", "qr_code"],
        }}
        onCapture={(detected) => {
          const code = detected?.rawValue?.trim();
          if (code) onDetected(code);
        }}
      />
    </div>
  );
};
