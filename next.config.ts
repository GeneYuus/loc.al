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
  ...(isDockerBuild ? { output: 'standalone' as const } : {}),
  productionBrowserSourceMaps: false,
  experimental: {
    optimizePackageImports: ['@aredotna/icons', 'lucide-react'],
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
  webpack: (config, { dev }) => {
    // HMR is disabled in AI Studio via DISABLE_HMR env var.
    // Do not modify—file watching is disabled to prevent flickering during agent edits.
    if (dev && process.env.DISABLE_HMR === 'true') {
      config.watchOptions = {
        ignored: /.*/,
      };
    }
    // Avoid retaining webpack pack caches in RAM during preview builds on memory-constrained containers.
    if (!dev && !isDockerBuild) {
      config.cache = false;
    }
    return config;
  },
};

export default nextConfig;
