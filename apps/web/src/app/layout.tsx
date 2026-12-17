import "./globals.css";
import type { ReactNode } from "react";

export const metadata = {
  title: "Post-Quantum Confidential Balances · Proposal",
  description: "Post-Quantum Confidential Balances: a proposal for private token balances on Solana that stay private and sound once a cryptographically relevant quantum computer exists. Proposal · devnet demo · not audited.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
