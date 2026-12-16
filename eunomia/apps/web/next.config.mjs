import { assertNoLegacyEnv } from "../../scripts/legacy-env-guard.mjs";

assertNoLegacyEnv(process.env);

/** @type {import('next').NextConfig} */
const nextConfig = {
  allowedDevOrigins: ["127.0.0.1"],
  distDir: process.env.EUNOMIA_NEXT_DIST_DIR ?? ".next",
  /*
   * Next.js 16 turns on two helpers for AI coding agents by default: `next dev`
   * writes an AGENTS.md file into this folder, and `next dev` and `next build`
   * check for newer Next.js releases and can stop to offer an upgrade. Both are
   * off here. The repository keeps its own AGENTS.md, and upgrades come as
   * reviewed Dependabot pull requests checked by the dependency audit in CI.
   */
  agentRules: false,
  experimental: { agentUpgrade: false },
};
export default nextConfig;
