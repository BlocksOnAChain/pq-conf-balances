import { Page } from "@/components/Page";
import { loadPage } from "@/lib/content";
import { ALL_PAGES } from "@/lib/nav";

export const dynamicParams = false;

export function generateStaticParams() {
  return ALL_PAGES.map((p) => ({ slug: p.slug.split("/") }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string[] }> }) {
  const { slug } = await params;
  return { title: loadPage(slug.join("/")).title };
}

export default async function DocPage({ params }: { params: Promise<{ slug: string[] }> }) {
  const { slug } = await params;
  return <Page slug={slug.join("/")} />;
}
