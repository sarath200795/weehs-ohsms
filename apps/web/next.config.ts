import type { NextConfig } from 'next'

const config: NextConfig = {
  reactStrictMode: true,
  // Workspace packages ship TypeScript source rather than a build step, so Next
  // compiles them in place. One less build artefact to keep in sync, and a change
  // in packages/domain is picked up by the dev server immediately.
  transpilePackages: ['@weehs/domain', '@weehs/ports', '@weehs/adapters-firebase', '@weehs/crypto'],
  typedRoutes: true,
  experimental: {
    typedEnv: true,
  },
}

export default config
