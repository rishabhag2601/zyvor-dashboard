// Runs once when the server starts. Resumes Veo video jobs and Video Studio
// reels that were in progress when the dashboard last stopped
// (lib/videoGen/jobs.ts, lib/videoStudio/reels.ts).
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  const { ensurePoller } = await import("./lib/videoGen/jobs");
  ensurePoller();
  const { ensureReelPoller } = await import("./lib/videoStudio/reels");
  ensureReelPoller();
}
