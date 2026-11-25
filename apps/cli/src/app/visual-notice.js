function stackToast(banner) {
  document.documentElement.style.setProperty("--visual-notice-height", `${banner.hidden ? 0 : banner.getBoundingClientRect().height}px`);
}
export async function refreshVisualNotice() {
  const banner = document.getElementById("visual-provider-notice");
  if (!banner) return;
  try {
    const response = await fetch("/settings/state", { headers: { accept: "application/json" } });
    if (!response.ok) return;
    const state = await response.json();
    banner.querySelector("a").href = `/settings#${state.notice?.includes("OpenAI") ? "openai" : "jev"}`;
    banner.querySelector("a").textContent = state.notice ?? "";
    banner.hidden = !state.notice;
    stackToast(banner);
  } catch {}
}
void refreshVisualNotice();
window.addEventListener("focus", refreshVisualNotice);
const banner = document.getElementById("visual-provider-notice");
if (banner && typeof ResizeObserver !== "undefined") new ResizeObserver(() => stackToast(banner)).observe(banner);
