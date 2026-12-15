import Link from "next/link";
import { Badge } from "@/components/Badge";
import { SiteFooter, SiteHeader } from "@/components/site";

export default function NotFound() {
  return (
    <>
      <SiteHeader />
      <main id="main" className="mx-auto max-w-6xl px-5 py-28">
        <Badge />
        <p className="mt-8 font-mono text-sm text-subtle">404</p>
        <h1 className="mt-2 text-3xl font-semibold tracking-tight">Page not found</h1>
        <p className="mt-4 text-muted">
          This page does not exist.{" "}
          <Link href="/" className="text-accent hover:underline">
            Back to the home page
          </Link>
          .
        </p>
      </main>
      <SiteFooter />
    </>
  );
}
