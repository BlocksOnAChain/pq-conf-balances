/** Docs navigation (SPEC §9). Each slug maps to content/<slug>.md. */
export const NAV: { section: string; pages: { slug: string; title: string }[] }[] = [
  {
    section: "Overview",
    pages: [
      { slug: "overview/what-is-pqcb", title: "What are Post-Quantum Confidential Balances?" },
      { slug: "overview/how-it-works", title: "How does it work?" },
      { slug: "overview/auditor-keys", title: "Auditor keys" },
      { slug: "overview/instructions", title: "Instruction table" },
      { slug: "overview/roadmap", title: "Status and roadmap" },
    ],
  },
  {
    section: "Guides",
    pages: [
      { slug: "guides/create-mint", title: "Create a mint" },
      { slug: "guides/create-account", title: "Create an account" },
      { slug: "guides/deposit", title: "Deposit" },
      { slug: "guides/apply-pending-balance", title: "Apply pending balance" },
      { slug: "guides/transfer", title: "Transfer" },
      { slug: "guides/withdraw", title: "Withdraw" },
      { slug: "guides/close-account", title: "Close an account" },
    ],
  },
  {
    section: "Integrate",
    pages: [
      { slug: "integrate/integration-guide", title: "Integration guide" },
      { slug: "integrate/issuer-guide", title: "Issuer guide" },
      { slug: "integrate/migrating", title: "Migrating from Token-2022 CT" },
    ],
  },
  {
    section: "Concepts",
    pages: [
      { slug: "concepts/threat-model", title: "Threat model" },
      { slug: "concepts/cryptography", title: "Cryptography" },
      { slug: "concepts/proof-system", title: "Proof system" },
      { slug: "concepts/plonky3-changes", title: "Plonky3 changes" },
      { slug: "concepts/costs-and-limits", title: "Costs and limits" },
      { slug: "concepts/defence-in-depth", title: "Defence in depth" },
    ],
  },
  {
    section: "Reference",
    pages: [
      { slug: "reference/program-instructions", title: "Program instructions" },
      { slug: "reference/accounts", title: "Accounts" },
      { slug: "reference/errors", title: "Errors" },
      { slug: "reference/events", title: "Events" },
      { slug: "reference/sdk", title: "SDK" },
      { slug: "reference/cli", title: "CLI" },
    ],
  },
  {
    section: "Security",
    pages: [
      { slug: "security/status", title: "Status" },
      { slug: "security/known-limitations", title: "Known limitations" },
      { slug: "security/disclosure", title: "Responsible disclosure" },
    ],
  },
  {
    section: "Background",
    pages: [
      { slug: "design/implementation-design", title: "Implementation design" },
      { slug: "design/research-paper", title: "Research paper" },
    ],
  },
];

export const ALL_PAGES = NAV.flatMap((s) => s.pages);
