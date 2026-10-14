// The storyboard Claude writes and the dashboard renders. Shared with
// lib/videoStudio (server) by copy of shape, so keep the two in sync.
export type Caption = { text: string; position: "top" | "bottom" };

export type Scene = {
  clip: string; // file name under public/ for this render (staticFile path)
  durationSec: number; // how much of the clip to use
  caption?: Caption;
};

export type ReelProps = {
  width: number;
  height: number;
  scenes: Scene[];
  offer?: { headline: string; price?: string; compareAt?: string };
  endCard: { cta: string; durationSec: number }; // the logo already carries "Wear your power"
  music?: { file: string; volume: number };
  keepClipAudio: boolean;
};
