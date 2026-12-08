import { PHASE_DEVELOPMENT_SERVER } from "next/constants.js";

export default function nextConfig(phase) {
  const config = { trailingSlash: true, devIndicators: false };
  if (phase === PHASE_DEVELOPMENT_SERVER) {
    return {
      ...config,
      skipTrailingSlashRedirect: true,
      async rewrites() {
        return [
          {
            source: "/api/:path*",
            destination: "http://127.0.0.1:3000/api/:path*",
          },
        ];
      },
    };
  }
  return { ...config, output: "export" };
}
