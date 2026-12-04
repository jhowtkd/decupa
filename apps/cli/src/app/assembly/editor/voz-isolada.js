export const VOICE_REFERENCE_REASONS = {
  "no-key": "a chave da ElevenLabs não está configurada",
  "not-authorized": "o envio do áudio à ElevenLabs não está autorizado nas Configurações",
  "too-long": "a mídia passa de 1 hora, o limite do Voice Isolator",
  "too-large": "o áudio passa de 500 MB, o limite do Voice Isolator",
  "local-failure": "não consegui preparar o áudio neste computador",
  "timeline": "a voz isolada não conferiu com a linha do tempo do original",
  "missing-speech": "a voz isolada não preservou a fala transcrita no original",
  "key-rejected": "a ElevenLabs recusou a chave",
  "quota": "a conta da ElevenLabs está sem créditos ou no limite de uso",
  "file-rejected": "a ElevenLabs recusou o arquivo",
  "timeout": "a ElevenLabs não respondeu a tempo",
  "provider-failure": "a ElevenLabs falhou ao isolar a voz",
};

export function voiceReferenceLabel(reference) {
  if (reference?.status === "used") {
    return "Cortes guiados pela voz isolada. A prévia e a exportação usam o áudio original.";
  }
  const reason = Object.hasOwn(VOICE_REFERENCE_REASONS, reference?.reason) ? VOICE_REFERENCE_REASONS[reference.reason] : "esta análise foi feita sem ela";
  return "Voz isolada não usada: " + reason + ". Os cortes vêm do áudio original.";
}
