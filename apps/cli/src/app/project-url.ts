export function projectUrl(path: string, prefix = ""): string {
  const clean = path.replace(/^\/+/, "");
  return `${prefix}/${clean}`;
}
