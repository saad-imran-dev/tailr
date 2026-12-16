import { fileURLToPath } from "node:url"
import type { NextConfig } from "next"

const nextConfig: NextConfig = {
  typedRoutes: false,
  // The dev server's /_next resources and hot-reload websocket answer only pages
  // on these names (Next adds localhost itself): a foreign Host or a plain
  // cross-site page does not open the websocket. Dev only; `npm run start` has no
  // such socket.
  allowedDevOrigins: ["localhost", "127.0.0.1", "[::1]"],
  // The repository, so Next does not guess the workspace root from a lockfile in
  // a parent folder.
  outputFileTracingRoot: fileURLToPath(new URL(".", import.meta.url)),
}

export default nextConfig
