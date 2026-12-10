import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import { execSync } from 'child_process';

function computeBuildId(): string {
  const stamp = Date.now().toString(36);
  try {
    const sha = execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim();
    if (sha) return `${sha}-${stamp}`;
  } catch {
    // Non-git build environment
  }
  return `build-${stamp}`;
}

const APP_BUILD_ID = computeBuildId();

/** Emits dist/version.json on every production build so installed PWAs detect updates automatically */
function versionManifestPlugin(buildId: string): Plugin {
  return {
    name: 'tangent-version-manifest',
    apply: 'build',
    generateBundle() {
      this.emitFile({
        type: 'asset',
        fileName: 'version.json',
        source: JSON.stringify(
          {
            buildId,
            builtAt: new Date().toISOString(),
          },
          null,
          2
        ),
      });
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [react(), versionManifestPlugin(APP_BUILD_ID)],
  define: {
    __APP_BUILD_ID__: JSON.stringify(APP_BUILD_ID),
  },
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  server: {
    port: 5173,
  },
});
