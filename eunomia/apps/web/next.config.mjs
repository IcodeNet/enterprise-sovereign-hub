import { assertNoLegacyEnv } from "../../scripts/legacy-env-guard.mjs";

assertNoLegacyEnv(process.env);

/** @type {import('next').NextConfig} */
const nextConfig = {
  allowedDevOrigins: ["127.0.0.1"],
  distDir: process.env.EUNOMIA_NEXT_DIST_DIR ?? ".next",
};
export default nextConfig;
