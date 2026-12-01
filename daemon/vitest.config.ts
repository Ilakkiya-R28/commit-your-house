import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    testTimeout: 60000,
    hookTimeout: 60000,
    // Git-backed tests contend for disk/git on Windows; run files one at a time.
    fileParallelism: false,
  },
});
