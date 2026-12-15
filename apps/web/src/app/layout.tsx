import "./globals.css";
import type { ReactNode } from "react";

export const metadata = {
  title: "Post-Quantum Confidential Balances · Proposal",
  description: "Post-Quantum Confidential Balances: a proposal for private token balances on Solana that stay private and sound after Q-day. Proposal · devnet demo · not audited.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
