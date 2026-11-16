import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // O spread preserva os defaults (node_modules etc.): exclude próprio
    // SUBSTITUI o da vitest, não soma. work/ guarda snapshots históricos.
    exclude: [...configDefaults.exclude, "work/**"],
    globalSetup: ["./tests/fixtures/global-setup.ts"],
    setupFiles: ["./tests/no-external-network.ts"],
    testTimeout: 60_000,
    hookTimeout: 180_000,
    // Nenhum teste alcança chave real: a mesma lista que o CI zera, mais o que
    // a configuração de empresa lê do ambiente. A máquina
    // de quem desenvolve exporta chaves; sem isto a suíte local pode pagar.
    env: {
      OPENAI_API_KEY: "",
      DECUPA_ASSEMBLY_TEXT_PROVIDER: "",
      TYPESAFE_API_KEY: "",
      DECUPA_COMPANY_OPENAI_API_KEY: "",
      DECUPA_COMPANY_TYPESAFE_API_KEY: "",
      DECUPA_TYPESAFE: "",
      DECUPA_R2_ACCOUNT_ID: "",
      DECUPA_R2_BUCKET: "",
      DECUPA_R2_ACCESS_KEY_ID: "",
      DECUPA_R2_SECRET_ACCESS_KEY: "",
      DECUPA_DRIVE_API_KEY: "",
      // Sem isto, quem desenvolve com o studio ligado veria os testes da legacy falharem.
      DECUPA_EDITOR_UI: "",
    },
  },
});
