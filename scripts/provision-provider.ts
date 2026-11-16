/**
 * Grava ~/.decupa/credentials a partir do ambiente da máquina.
 * Não imprime a chave. Luna da empresa só é gravado na primeira configuração.
 */
import { homedir } from "node:os";
import { installCompanyCredentials } from "../packages/triage/src/company-credentials.ts";

const result = await installCompanyCredentials(homedir(), process.env);
if (result.status === "installed") {
  console.log("Credencial da empresa gravada em ~/.decupa/credentials (só este usuário). Formulário da primeira abertura pulado.");
} else if (result.status === "skipped") {
  console.log("Credencial já existia; nenhuma chave foi sobrescrita.");
} else {
  console.log("Nenhuma chave de empresa no ambiente. Para pular o formulário da primeira abertura, defina antes do setup DECUPA_COMPANY_OPENAI_API_KEY (chave da OpenAI, gravada) e, para o Jev, TYPESAFE_API_KEY e DECUPA_TYPESAFE=1. OPENAI_API_KEY vale só em memória.");
}
