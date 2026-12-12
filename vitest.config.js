import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    // Records with an address must not reach the public address lookups from
    // the test suite; geo tests switch this back on against a stubbed fetch.
    // Drive times are asked fresh in every test; the cache has its own test.
    // No Google address lookups unless a test sets its own key.
    env: { GEO_LOOKUP: "off", DRIVE_CACHE: "off", GOOGLE_PLACES_API_KEY: "" },
    globals: true,
    hookTimeout: 120000,
    testTimeout: 30000,
    fileParallelism: false
  }
});
