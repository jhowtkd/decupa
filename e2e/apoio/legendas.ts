import { loadProject } from "../../apps/cli/src/app/assembly/store.ts";
import { subtitleRecord } from "../../apps/cli/src/app/assembly/subtitles.ts";

const dir = process.argv[2];
if (!dir) {
  console.error("uso: legendas.ts <pasta-do-projeto>");
  process.exit(2);
}
const project = await loadProject(dir);
const { legendas, subtitles } = subtitleRecord(project);
process.stdout.write(`${JSON.stringify({ revision: project.revision, legendas, vtt: subtitles?.vtt ?? null, srt: subtitles?.srt ?? null })}\n`);
