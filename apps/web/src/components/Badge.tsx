/** Required on every page (SPEC): "Proposal · devnet demo · not audited". */
export function Badge({ className = "" }: { className?: string }) {
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full border border-warn/40 bg-warn/[0.06] px-2.5 py-0.5 text-xs font-medium text-warn ${className}`} data-testid="badge">
      <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-warn" />
      Proposal · devnet demo · not audited
    </span>
  );
}
