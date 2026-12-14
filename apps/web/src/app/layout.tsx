import "./globals.css";
import type { ReactNode } from "react";

export const metadata = {
  title: "PQ Confidential Balances — proposal",
  description: "Proposal · devnet demo · not audited",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
