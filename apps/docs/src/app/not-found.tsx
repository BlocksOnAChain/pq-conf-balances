import { Shell } from "@/components/Shell";

export default function NotFound() {
  return (
    <Shell slug="404">
      <article className="prose">
        <p className="eyebrow">404</p>
        <h1>Page not found</h1>
        <p>
          This page does not exist. Go to the <a href="/docs/">docs introduction</a>.
        </p>
      </article>
    </Shell>
  );
}
