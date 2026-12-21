module.exports = {
  transform: {
    "^.+[.]ts$": [
      "ts-jest",
      { tsconfig: { module: "CommonJS", moduleResolution: "node" } },
    ],
  },
  testMatch: ["**/test/*.spec.ts", "**/specs/*.spec.ts"],
  collectCoverageFrom: ["src/**/*.ts"],
  coverageThreshold: {
    global: { branches: 100, statements: 100, lines: 100, functions: 100 },
  },
};
