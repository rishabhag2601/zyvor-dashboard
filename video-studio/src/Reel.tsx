import { Audio, Video } from "@remotion/media";
import { loadFont as loadCinzel } from "@remotion/google-fonts/Cinzel";
import { loadFont as loadInter } from "@remotion/google-fonts/Inter";
import { TransitionSeries, linearTiming } from "@remotion/transitions";
import { fade } from "@remotion/transitions/fade";
import { AbsoluteFill, Easing, Img, interpolate, staticFile, useCurrentFrame, useVideoConfig } from "remotion";
import type { Caption, ReelProps } from "./types";

const { fontFamily: serif } = loadCinzel("normal", { weights: ["500", "700"], subsets: ["latin"] });
const { fontFamily: sans } = loadInter("normal", { weights: ["500", "700"], subsets: ["latin"] });

export const TRANSITION_FRAMES = 12;
const SILVER = "#e9e9ec";
const BRASS = "#c4953f";
const EASE = Easing.bezier(0.16, 1, 0.3, 1);

const clamp = { extrapolateLeft: "clamp", extrapolateRight: "clamp" } as const;

const CaptionText: React.FC<{ caption: Caption; durationInFrames: number }> = ({ caption, durationInFrames }) => {
  const frame = useCurrentFrame();
  const { fps, width } = useVideoConfig();
  const top = caption.position === "top";
  return (
    <AbsoluteFill
      style={{
        justifyContent: top ? "flex-start" : "flex-end",
        alignItems: "center",
        padding: `${width * 0.16}px ${width * 0.08}px`,
        background: top
          ? "linear-gradient(180deg, rgba(0,0,0,0.55) 0%, rgba(0,0,0,0) 35%)"
          : "linear-gradient(0deg, rgba(0,0,0,0.6) 0%, rgba(0,0,0,0) 38%)",
      }}
    >
      <div
        style={{
          fontFamily: serif,
          fontWeight: 700,
          fontSize: width * 0.068,
          lineHeight: 1.2,
          letterSpacing: "0.06em",
          textTransform: "uppercase",
          color: SILVER,
          textAlign: "center",
          textShadow: "0 2px 18px rgba(0,0,0,0.6)",
          opacity:
            interpolate(frame, [0.2 * fps, 0.8 * fps], [0, 1], { ...clamp, easing: EASE }) *
            interpolate(frame, [durationInFrames - 0.5 * fps, durationInFrames - 0.1 * fps], [1, 0], clamp),
          translate: interpolate(frame, [0.2 * fps, 0.9 * fps], ["0px 30px", "0px 0px"], { ...clamp, easing: EASE }),
        }}
      >
        {caption.text}
        <div
          style={{
            height: 3,
            background: BRASS,
            margin: `${width * 0.025}px auto 0`,
            width: interpolate(frame, [0.5 * fps, 1.2 * fps], [0, width * 0.18], { ...clamp, easing: EASE }),
          }}
        />
      </div>
    </AbsoluteFill>
  );
};

const OfferBadge: React.FC<{ offer: NonNullable<ReelProps["offer"]> }> = ({ offer }) => {
  const frame = useCurrentFrame();
  const { fps, width } = useVideoConfig();
  return (
    <AbsoluteFill style={{ justifyContent: "center", alignItems: "center", paddingTop: width * 0.55 }}>
      <div
        style={{
          background: "rgba(10,10,12,0.78)",
          border: `2px solid ${BRASS}`,
          borderRadius: width * 0.02,
          padding: `${width * 0.03}px ${width * 0.06}px`,
          textAlign: "center",
          opacity: interpolate(frame, [0.3 * fps, 0.9 * fps], [0, 1], { ...clamp, easing: EASE }),
          scale: interpolate(frame, [0.3 * fps, 0.9 * fps], [0.85, 1], { ...clamp, easing: EASE }),
        }}
      >
        <div style={{ fontFamily: sans, fontWeight: 700, fontSize: width * 0.032, letterSpacing: "0.18em", textTransform: "uppercase", color: BRASS }}>
          {offer.headline}
        </div>
        {offer.price && (
          <div style={{ display: "flex", gap: width * 0.03, alignItems: "baseline", justifyContent: "center", marginTop: width * 0.012 }}>
            <span style={{ fontFamily: serif, fontWeight: 700, fontSize: width * 0.1, color: SILVER }}>{offer.price}</span>
            {offer.compareAt && (
              <span style={{ fontFamily: sans, fontSize: width * 0.045, color: "#9a9aa2", textDecoration: "line-through" }}>{offer.compareAt}</span>
            )}
          </div>
        )}
      </div>
    </AbsoluteFill>
  );
};

const EndCard: React.FC<{ endCard: ReelProps["endCard"] }> = ({ endCard }) => {
  const frame = useCurrentFrame();
  const { fps, width } = useVideoConfig();
  return (
    <AbsoluteFill style={{ background: "#000000", justifyContent: "center", alignItems: "center", gap: width * 0.04 }}>
      <Img
        src={staticFile("zyvor-logo.png")}
        style={{
          width: width * 0.62,
          opacity: interpolate(frame, [0, 0.6 * fps], [0, 1], { ...clamp, easing: EASE }),
          scale: interpolate(frame, [0, 1.5 * fps], [0.94, 1], { ...clamp, easing: EASE }),
        }}
      />
      <div
        style={{
          fontFamily: sans,
          fontWeight: 500,
          fontSize: width * 0.04,
          letterSpacing: "0.08em",
          color: SILVER,
          opacity: interpolate(frame, [0.5 * fps, 1.1 * fps], [0, 1], { ...clamp, easing: EASE }),
        }}
      >
        {endCard.cta}
      </div>
    </AbsoluteFill>
  );
};

export const Reel: React.FC<ReelProps> = ({ scenes, offer, endCard, music, keepClipAudio }) => {
  const { fps } = useVideoConfig();
  const last = scenes.length - 1;
  return (
    <AbsoluteFill style={{ background: "#000000" }}>
      <TransitionSeries>
        {scenes.flatMap((sc, i) => {
          const frames = Math.round(sc.durationSec * fps);
          return [
            <TransitionSeries.Sequence key={`s${i}`} name={`Scene ${i + 1}`} durationInFrames={frames} premountFor={fps}>
              <Video
                src={staticFile(sc.clip)}
                premountFor={fps}
                objectFit="cover"
                muted={!keepClipAudio}
                style={{ position: "absolute", width: "100%", height: "100%" }}
              />
              {sc.caption && <CaptionText caption={sc.caption} durationInFrames={frames} />}
              {i === last && offer && <OfferBadge offer={offer} />}
            </TransitionSeries.Sequence>,
            <TransitionSeries.Transition key={`t${i}`} presentation={fade()} timing={linearTiming({ durationInFrames: TRANSITION_FRAMES })} />,
          ];
        })}
        <TransitionSeries.Sequence name="End card" durationInFrames={Math.round(endCard.durationSec * fps)} premountFor={fps}>
          <EndCard endCard={endCard} />
        </TransitionSeries.Sequence>
      </TransitionSeries>
      {music && <Audio src={staticFile(music.file)} volume={music.volume} premountFor={fps} />}
    </AbsoluteFill>
  );
};
