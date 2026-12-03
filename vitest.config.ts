import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    exclude: [...configDefaults.exclude, "work/**"],
    globalSetup: ["./tests/fixtures/global-setup.ts"],
    setupFiles: ["./tests/no-external-network.ts"],
    testTimeout: 60_000,
    hookTimeout: 180_000,
    env: {
      OPENAI_API_KEY: "",
      DECUPA_ASSEMBLY_TEXT_PROVIDER: "",
      TYPESAFE_API_KEY: "",
      DECUPA_COMPANY_OPENAI_API_KEY: "",
      DECUPA_COMPANY_TYPESAFE_API_KEY: "",
      DECUPA_TYPESAFE: "",
      ELEVENLABS_API_KEY: "",
      DECUPA_VOICE_ISOLATION: "",
      DECUPA_R2_ACCOUNT_ID: "",
      DECUPA_R2_BUCKET: "",
      DECUPA_R2_ACCESS_KEY_ID: "",
      DECUPA_R2_SECRET_ACCESS_KEY: "",
      DECUPA_DRIVE_API_KEY: "",
      DECUPA_EDITOR_UI: "",
    },
  },
});
