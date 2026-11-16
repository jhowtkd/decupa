import { describe, expect, it } from "vitest";

const CLEARED = [
  "OPENAI_API_KEY",
  "TYPESAFE_API_KEY",
  "DECUPA_ASSEMBLY_TEXT_PROVIDER",
  "DECUPA_COMPANY_OPENAI_API_KEY",
  "DECUPA_COMPANY_TYPESAFE_API_KEY",
  "DECUPA_TYPESAFE",
] as const;

describe("vitest env", () => {
  it.each(CLEARED)("%s fica vazio dentro do vitest", (key) => {
    expect(process.env[key]).toBe("");
  });
});
