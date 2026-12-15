import type { Metadata } from "next";
import type { ReactNode } from "react";
import "./globals.css";

export const metadata: Metadata = {
  title: "AuditFlow Agent — Autonomous Vendor & Tax Compliance Auditor",
  description:
    "Autonomous AI agent for Indonesian B2B vendor invoice auditing: contract & duplicate checks, PPh 23 withholding compliance, and a Human-in-the-Loop disbursement gate.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className="h-full antialiased">
      <body className="min-h-full bg-[#f3f4f6] font-sans text-slate-900">{children}</body>
    </html>
  );
}
