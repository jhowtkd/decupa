/** Rejeita erro de colagem antes de gravar; nunca verifica a conta nem ecoa a chave. */
export function optionalProviderKey(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") throw new Error("Configuração inválida.");
  const key = value.trim();
  if (!key) return undefined;
  if (key.length < 20 || key.length > 400 || /[\s\p{Cc}]/u.test(key)) throw new Error("Configuração inválida.");
  return key;
}
