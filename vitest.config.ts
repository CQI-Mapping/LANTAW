import { configDefaults, defineConfig } from 'vitest/config'

// Playwright specs live in tests/ and use Playwright's own runner
// (`npm run test:e2e`). Keep Vitest focused on the unit tests in src/.
export default defineConfig({
  test: {
    exclude: [...configDefaults.exclude, 'tests/**'],
  },
})
