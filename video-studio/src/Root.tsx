import { Composition, type CalculateMetadataFunction } from "remotion";
import { Reel, TRANSITION_FRAMES } from "./Reel";
import type { ReelProps } from "./types";

const FPS = 30;

const calculateMetadata: CalculateMetadataFunction<ReelProps> = ({ props }) => {
  const sceneFrames = props.scenes.reduce((s, sc) => s + Math.round(sc.durationSec * FPS), 0);
  const end = Math.round(props.endCard.durationSec * FPS);
  // Each fade overlaps two neighbours, so it shortens the timeline.
  const overlaps = props.scenes.length * TRANSITION_FRAMES;
  return { durationInFrames: sceneFrames + end - overlaps, width: props.width, height: props.height, fps: FPS };
};

export const RemotionRoot: React.FC = () => {
  return (
    <Composition
      id="Reel"
      component={Reel}
      durationInFrames={300}
      fps={FPS}
      width={720}
      height={1280}
      calculateMetadata={calculateMetadata}
      defaultProps={{
        width: 720,
        height: 1280,
        scenes: [
          { clip: "sample.mp4", durationSec: 4, caption: { text: "Built to be worn", position: "top" } },
          { clip: "sample.mp4", durationSec: 4, caption: { text: "Steel that keeps its shine", position: "bottom" } },
        ],
        offer: { headline: "Festive offer", price: "₹999", compareAt: "₹1,999" },
        endCard: { cta: "Shop at zyvor.fashion", durationSec: 2.5 },
        keepClipAudio: false,
      } satisfies ReelProps}
    />
  );
};
