import type { NextConfig } from "next";

const isExport = process.env.NEXT_EXPORT === "1";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  productionBrowserSourceMaps: false,
  ...(isExport
    ? {
        output: "export" as const,
        images: { unoptimized: true },
      }
    : {}),
  experimental: {
    // Tree-shake `lucide-react` icon imports instead of bundling the barrel file.
    optimizePackageImports: ["lucide-react"],
  },
  devIndicators: false,
  ...(!isExport
    ? {
        async rewrites() {
          return [
            {
              source: "/api/:path*",
              destination: "http://127.0.0.1:8000/api/:path*",
            },
            {
              source: "/static/:path*",
              destination: "http://127.0.0.1:8000/static/:path*",
            },
          ];
        },
      }
    : {}),
};

export default nextConfig;
