import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

/** Static export under /docs; merged into the web app's output by `pnpm build:site` (D-019). */
/** @type {import('next').NextConfig} */
const nextConfig = {
  output: "export",
  basePath: "/docs",
  trailingSlash: true,
  images: { unoptimized: true },
  reactStrictMode: true,
  turbopack: { root },
  outputFileTracingRoot: root,
};
export default nextConfig;
