'use client';

// Wrapped in dynamic({ ssr: false }) — only loads after hydration.
// Vercel Analytics and Speed Insights SDK scripts never block LCP.
//
// Production on Vercel serves both scripts same-origin (/_vercel/...), which
// the CSP allows. In development the SDKs fetch debug builds from
// https://va.vercel-scripts.com, which the CSP blocks, and they never send
// data from dev anyway — so they are not rendered outside production.
import { Analytics } from '@vercel/analytics/next';
import { SpeedInsights } from '@vercel/speed-insights/next';

export default function AnalyticsWrapper() {
  if (process.env.NODE_ENV !== 'production') return null;
  return (
    <>
      <Analytics />
      <SpeedInsights />
    </>
  );
}
