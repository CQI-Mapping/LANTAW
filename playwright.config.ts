import { defineConfig, devices } from '@playwright/test'

// Security regression tests. They run the built app locally (no Docker, no LLM
// key) and assert the role/program boundaries that the UI alone cannot prove.
// The Supabase backend is still the linked project unless you change VITE_*
// values in .env — keep the first pass to reads and expected-denial probes.
export default defineConfig({
  testDir: './tests',
  testMatch: '**/*.spec.ts',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: 'list',
  timeout: 60_000,
  use: {
    baseURL: 'http://127.0.0.1:4173',
    trace: 'retain-on-failure',
    ...devices['Desktop Chrome'],
  },
  webServer: {
    command: 'npm run build && npm run preview -- --host 127.0.0.1 --port 4173 --strictPort',
    url: 'http://127.0.0.1:4173',
    reuseExistingServer: !process.env.CI,
    timeout: 180_000,
  },
})
