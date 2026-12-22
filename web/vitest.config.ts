import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    include: ["src/**/__tests__/**/*.test.ts"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.{ts,tsx}"],
      exclude: [
        "src/**/__tests__/**",
        "src/**/*.d.ts",
        "src/main.tsx",
        "src/vite-env.d.ts",
        "src/**/index.ts",
        "src/**/types.ts",
        "src/api.ts",
        "src/components/preferences.ts",
        // These draw with WebGL, which the test environment does not have.
        // Their logic lives in meshView, meshModel and meshStills, which are tested.
        "src/canvas/mesh/meshStage.ts",
        "src/canvas/mesh/meshEngine.ts",
      ],
      reporter: ["text", "json-summary"],
      // Separate minimums, so well-tested logic cannot hide untested components.
      thresholds: {
        "src/**/*.ts": { statements: 79, branches: 70, functions: 74, lines: 81 },
        "src/**/*.tsx": { statements: 21, branches: 22, functions: 22, lines: 22 },
      },
    }
  }
});
