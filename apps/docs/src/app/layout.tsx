import "./globals.css";
import type { ReactNode } from "react";

export const metadata = {
  title: { default: "Docs · Post-Quantum Confidential Balances", template: "%s · Post-Quantum Confidential Balances docs" },
  description: "Docs for Post-Quantum Confidential Balances, a proposal. Devnet demo, not audited. Not official Solana documentation.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
