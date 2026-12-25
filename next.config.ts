import type { NextConfig } from 'next';

const isDockerBuild = process.env.LOCAL_DOCKER_BUILD === 'true';
const skipNextTypecheck = process.env.SKIP_NEXT_TYPECHECK === 'true';
const customDistDir = process.env.NEXT_DIST_DIR?.trim();

const nextConfig: NextConfig = {
  reactStrictMode: true,
  ...(customDistDir ? { distDir: customDistDir } : {}),
  eslint: {
    ignoreDuringBuilds: true,
  },
  typescript: {
    ignoreBuildErrors: skipNextTypecheck,
  },
  // Serve locally mirrored content-addressed media without external optimization proxies.
  images: {
    unoptimized: true,
  },
  // Keep full standalone output for Docker production builds; skip NFT standalone tracing
  // during memory-constrained preview builds to avoid tmpfs & RAM OOM spikes.
  ...(isDockerBuild
    ? { output: 'standalone' as const }
    : {
        onDemandEntries: {
          maxInactiveAge: 10_000,
          pagesBufferLength: 1,
        },
      }),
  productionBrowserSourceMaps: false,
  experimental: {
    optimizePackageImports: ['@aredotna/icons', 'lucide-react', 'motion'],
    webpackMemoryOptimizations: true,
    ...(isDockerBuild
      ? {}
      : {
          webpackBuildWorker: false,
          cpus: 1,
          staticGenerationMaxConcurrency: 1,
          staticGenerationMinPagesPerWorker: 100,
        }),
  },
  serverExternalPackages: ['bullmq', 'ioredis', '@valkey/valkey-glide', 'pg', 'sharp', 'yazl'],
  transpilePackages: ['@aredotna/tokens', '@aredotna/icons'],
  async headers() {
    const enforceFrameAncestors =
      isDockerBuild && process.env.ALLOW_IFRAME_EMBED !== 'true';
    const cspDirectives = [
      "default-src 'self'",
      "base-uri 'self'",
      "object-src 'none'",
      "img-src 'self' data: blob: https: http:",
      "media-src 'self' data: blob: https: http:",
      "font-src 'self' data: blob:",
      "style-src 'self' 'unsafe-inline'",
      isDockerBuild
        ? "script-src 'self' 'unsafe-inline'"
        : "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
      "connect-src 'self' blob: https: http: ws: wss:",
      "worker-src 'self' blob:",
      "frame-src 'self' blob: https:",
    ];
    if (enforceFrameAncestors) {
      cspDirectives.push("frame-ancestors 'self'");
    }

    return [
      {
        source: '/(.*)',
        headers: [
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          {
            key: 'Permissions-Policy',
            value: 'camera=(), microphone=(), geolocation=(), interest-cohort=()',
          },
          { key: 'X-DNS-Prefetch-Control', value: 'off' },
          { key: 'Content-Security-Policy', value: cspDirectives.join('; ') },
        ],
      },
      {
        source: '/api/:resource(channels|blocks|feed|search|sync|connections|users)',
        headers: [{ key: 'Cache-Control', value: 'no-store, max-age=0' }],
      },
      {
        source: '/api/:resource(channels|blocks|feed|search|sync|connections|users)/:path*',
        headers: [{ key: 'Cache-Control', value: 'no-store, max-age=0' }],
      },
    ];
  },
  webpack: (config, { dev }) => {
    // HMR is disabled in AI Studio via DISABLE_HMR env var.
    // Do not modify—file watching is disabled to prevent flickering during agent edits.
    if (dev && process.env.DISABLE_HMR === 'true') {
      config.watchOptions = {
        ignored: /.*/,
      };
    }
    // Always disable Webpack's persistent pack cache in non-Docker preview containers
    // (even when DISABLE_HMR is not exported in env) to save hundreds of MB of RAM & tmpfs.
    if (!isDockerBuild) {
      config.cache = false;
      config.parallelism = 1;
    }
    // For throwaway non-Docker preview builds (.next-build is deleted immediately after verification),
    // skip heavy JS minification and source-map retention while preserving full module resolution,
    // bundling, RSC/Client boundary validation, and route compilation.
    if (!dev && !isDockerBuild) {
      config.devtool = false;
      if (config.optimization) {
        config.optimization.minimize = false;
      }
    }
    return config;
  },
};

export default nextConfig;
