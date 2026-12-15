/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'export',
  // The folder the site is served from, e.g. /jane or /jane/<slug>. Without it the pages
  // ask for their stylesheets, scripts and fonts at the root of the server, where they
  // are not. generate.js sets it for each site; it is empty for the preview server.
  basePath: process.env.SITE_BASE_PATH || '',
  images: {
    unoptimized: true,
  },
  trailingSlash: true,
  eslint: {
    ignoreDuringBuilds: false,
  },
  typescript: {
    ignoreBuildErrors: false,
  },
}

module.exports = nextConfig
