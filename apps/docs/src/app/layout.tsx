import "./globals.css";
import type { ReactNode } from "react";

export const metadata = {
  title: { default: "Docs · Post-Quantum Confidential Balances", template: "%s · Post-Quantum Confidential Balances docs" },
  description: "Docs for Post-Quantum Confidential Balances: private token balances on Solana devnet built on hash functions and ML-KEM.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
