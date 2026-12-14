/** Required on every page (SPEC): "Proposal · devnet demo · not audited". */
export function Badge({ className = "" }: { className?: string }) {
  return (
    <span className={`inline-block rounded-full border border-violet-400/40 px-3 py-1 text-xs text-violet-200 ${className}`} data-testid="badge">
      Proposal · devnet demo · not audited
    </span>
  );
}
