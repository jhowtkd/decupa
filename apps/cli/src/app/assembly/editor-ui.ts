export type EditorUi = "legacy" | "studio";

export function editorUiFromEnv(
  env: Record<string, string | undefined>,
  warn: (message: string) => void = (message) => console.error(message),
): EditorUi {
  const raw = (env.DECUPA_EDITOR_UI ?? "").trim();
  if (raw === "" || raw === "legacy") return "legacy";
  if (raw === "studio") return "studio";
  warn(`aviso: DECUPA_EDITOR_UI=${JSON.stringify(raw)} não é legacy nem studio; servindo a interface legacy`);
  return "legacy";
}

const STUDIO_META = '<meta name="decupa-editor-ui" content="studio">';

export function withStudioShell(html: string, cssHref: string): string {
  if (html.includes(STUDIO_META)) return html;
  const end = html.indexOf("</head>");
  if (end < 0) throw new Error("Shell do studio indisponível: falta </head> no HTML da tela.");
  if (end !== html.lastIndexOf("</head>")) throw new Error("Shell do studio indisponível: o HTML da tela tem mais de um </head>.");
  return `${html.slice(0, end)}${STUDIO_META}<link rel="stylesheet" href="${cssHref}">${html.slice(end)}`;
}
