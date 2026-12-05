import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  typescript: {
    ignoreBuildErrors: true,
  },
  // iyzipay loads its resource files with a runtime fs.readdirSync() +
  // require() instead of static imports. Turbopack can't trace that at
  // build time ("server relative imports are not implemented yet") and
  // fails the whole build. Marking it external tells Next to leave it as a
  // plain Node require() at runtime instead of bundling it — which is fine,
  // since it's only ever used from server-side API routes (lib/iyzico.ts).
  serverExternalPackages: ["iyzipay"],
  // Browser-side protections on every page. No strict script CSP yet (Paddle
  // and Stripe redirects would need allow-listing); these are the safe ones.
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "Strict-Transport-Security", value: "max-age=63072000; includeSubDomains" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), geolocation=(), microphone=(self), payment=()" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'; object-src 'none'; base-uri 'self'" },
        ],
      },
    ];
  },
};

export default nextConfig;

