import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  reactStrictMode: true,
  headers() {
    return [
      {
        // Security headers
        source: "/(.*)",
        headers: [
          {
            key: "Strict-Transport-Security",
            value: "max-age=63072000; includeSubDomains; preload",
          },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          {
            key: "Permissions-Policy",
            value: "camera=(), microphone=(), geolocation=()",
          },
          {
            key: "Content-Security-Policy",
            value:
              // Dev mode (NODE_ENV !== 'production') needs 'unsafe-eval' for
              // Next.js React Refresh runtime (HMR) which uses eval() to
              // reconstruct error callstacks. Production bundles don't
              // include this runtime, so the strict policy is safe to ship.
              process.env.NODE_ENV === "production"
                ? "default-src 'self'; script-src 'self' 'unsafe-inline' https://vercel.live; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self' https://*.supabase.co wss://*.supabase.co https://*.workers.dev https://api.simplesvg.com https://api.iconify.design https://api.unisvg.com; frame-src 'self' https://vercel.live; frame-ancestors 'none'"
                : "default-src 'self'; script-src 'self' 'unsafe-inline' 'unsafe-eval' https://vercel.live; style-src 'self' 'unsafe-inline'; img-src 'self' data: https:; connect-src 'self' ws: wss: https://*.supabase.co wss://*.supabase.co https://*.workers.dev https://api.simplesvg.com https://api.iconify.design https://api.unisvg.com; frame-src 'self' https://vercel.live; frame-ancestors 'none'",
          },
        ],
      },
      {
        // Cache headers for static assets
        source: "/_next/static/:path*",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=31536000, immutable",
          },
        ],
      },
      {
        // Cache headers for images
        source: "/:path*.(png|jpg|jpeg|gif|ico|svg|webp|avif)",
        headers: [{ key: "Cache-Control", value: "public, max-age=86400" }],
      },
      {
        // Cache headers for fonts
        source: "/:path*.(woff|woff2|ttf|eot)",
        headers: [
          {
            key: "Cache-Control",
            value: "public, max-age=31536000, immutable",
          },
        ],
      },
      // NOTE (SERVER_TIME_AUDIT B6): there is deliberately NO blanket
      // Cache-Control rule for `/api/:path*`. The previous
      // `s-maxage=60, stale-while-revalidate=30` rule let a shared CDN serve
      // market prices ~90 s stale and made per-user GETs (session/me,
      // profile, leaderboard, admin reads) cacheable across users. It also
      // could not be overridden per route: Next copies a route handler's
      // header only when next.config has not already set it. API caching
      // is therefore owned by each route — public static data
      // (game/config/definitions, game/state/initial) sets its own header,
      // time-sensitive/per-user routes send `Cache-Control: no-store`.
    ];
  },
  // Optimize font and image loading
  experimental: {
    optimizePackageImports: [
      "@radix-ui/react-icons",
      "lucide-react",
      "framer-motion",
    ],
    // NOTE: instrumentationHook is enabled by default in Next.js 16+.
    // See root-level instrumentation.ts (auto-discovered) which pre-warms
    // the game config cache at server startup.
  },
  images: {
    formats: ["image/avif", "image/webp"],
    remotePatterns: [
      { protocol: "https", hostname: "avatars.githubusercontent.com" },
      { protocol: "https", hostname: "lh3.googleusercontent.com" },
      { protocol: "https", hostname: "utfs.io" }, // UploadThing if used
    ],
    // Optimize image loading
    deviceSizes: [640, 768, 1024, 1280, 1600],
    imageSizes: [16, 32, 48, 64, 96],
    path: "/_next/image",
    loader: "default",
    dangerouslyAllowSVG: true,
    contentDispositionType: "attachment",
    contentSecurityPolicy: "default-src 'self'; script-src 'none'; sandbox;",
  },
  // Add empty turbopack config to avoid warning
  turbopack: {},
};

export default nextConfig;
