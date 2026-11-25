export const PREPARE_CONFIRM = "Preparar de novo substitui as cenas atuais, inclusive o que você editou à mão. "
  + "Dá para voltar com Desfazer. Continuar?";

export function prepareNeedsConfirm(project) {
  return !!project && project.scenes.length > 0 && project.revision !== project.preparedRevision;
}
