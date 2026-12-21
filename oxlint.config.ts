import tsLint, { defineConfig } from "ts-lint/config"

export default defineConfig({
  extends: [tsLint],
  // The Omarchy widget's script is plain QML JavaScript: its functions are called from QML, with no exports.
  ignorePatterns: ["plugin/**"],
  overrides: [
    {
      // The widget's script speaks null, as do the JSON files it reads.
      files: ["test/plugin.test.ts"],
      rules: { "ts-lint/no-null": "off" },
    },
  ],
})
