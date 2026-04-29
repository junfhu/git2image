import React, { useMemo } from "react";
import {
  AbsoluteFill,
  Audio,
  interpolate,
  spring,
  useCurrentFrame,
  useVideoConfig,
  Sequence,
  staticFile,
  Video,
} from "remotion";
import {
  GREEN,
  GREEN_10,
  GREEN_20,
  GREEN_40,
  GREEN_60,
  BG_COLOR,
  WHITE,
  FPS,
  PADDING,
} from "./constants";

// ── Frame calculations ───────────────────────────────────────────────
const introDur = Math.round(10.08 * FPS);
const step1Dur = Math.round(8.00 * FPS);
const step2Dur = Math.round(7.20 * FPS);
const step3Dur = Math.round(4.16 * FPS);
const outroDur = Math.round(4.00 * FPS);

const introStart = 0;
const step1Start = introStart + introDur + PADDING;
const step2Start = step1Start + step1Dur + PADDING;
const step3Start = step2Start + step2Dur + PADDING;
const outroStart = step3Start + step3Dur + PADDING;

const TOTAL_FRAMES = outroStart + outroDur;

// ── Original Video Background ───────────────────────────────────────
const OriginalVideoBG: React.FC = () => {
  return (
    <AbsoluteFill style={{ zIndex: 0, backgroundColor: BG_COLOR }}>
      <Video
        src={staticFile("original.mp4")}
        style={{
          width: "100%",
          height: "100%",
          objectFit: "cover",
          opacity: 0.85,
        }}
      />
      {/* Green tint overlay to unify aesthetic */}
      <div
        style={{
          position: "absolute",
          inset: 0,
          background: `linear-gradient(180deg, ${BG_COLOR}aa 0%, transparent 30%, transparent 70%, ${BG_COLOR}aa 100%)`,
          mixBlendMode: "multiply",
        }}
      />
      {/* Edge vignette */}
      <div
        style={{
          position: "absolute",
          inset: 0,
          background: `radial-gradient(ellipse at center, transparent 50%, ${BG_COLOR} 95%)`,
          pointerEvents: "none",
        }}
      />
    </AbsoluteFill>
  );
};

// ── Animated Grid Overlay ───────────────────────────────────────────
const GridOverlay: React.FC = () => {
  const frame = useCurrentFrame();
  const { width, height } = useVideoConfig();
  const gridOffset = (frame * 0.5) % 60;

  return (
    <div style={{ position: "absolute", inset: 0, zIndex: 1, opacity: 0.12, pointerEvents: "none" }}>
      <svg width={width} height={height}>
        <defs>
          <pattern id="grid" width="60" height="60" patternUnits="userSpaceOnUse">
            <path d="M 60 0 L 0 0 0 60" fill="none" stroke={GREEN_10} strokeWidth="1" />
          </pattern>
        </defs>
        <rect width={width} height={height} fill="url(#grid)" style={{ transform: `translateY(${gridOffset}px)` }} />
      </svg>
    </div>
  );
};

// ── Matrix Rain ───────────────────────────────────────────────────────
const MatrixRain: React.FC = () => {
  const frame = useCurrentFrame();
  const { width, height } = useVideoConfig();
  const columns = 20;
  const charSize = 40;
  const chars = "ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789".split("");

  const drops = useMemo(() => {
    return Array.from({ length: columns }).map((_, i) => ({
      x: (width / columns) * i + (width / columns) / 2,
      speed: 2 + Math.random() * 4,
      offset: Math.random() * 100,
      length: 5 + Math.floor(Math.random() * 10),
    }));
  }, [width]);

  return (
    <div
      style={{
        position: "absolute",
        inset: 0,
        zIndex: 2,
        opacity: 0.1,
        pointerEvents: "none",
        fontFamily: "monospace",
        fontSize: charSize,
        color: GREEN,
        overflow: "hidden",
      }}
    >
      {drops.map((drop, i) => {
        const y = ((frame * drop.speed + drop.offset) % (height + 200)) - 100;
        return (
          <div key={i}>
            {Array.from({ length: drop.length }).map((_, j) => {
              const cy = y - j * charSize;
              const opacity = 1 - j / drop.length;
              if (cy < -charSize || cy > height) return null;
              const char = chars[(i * 7 + j * 13 + Math.floor(frame / 3)) % chars.length];
              return (
                <div
                  key={j}
                  style={{
                    position: "absolute",
                    left: drop.x,
                    top: cy,
                    opacity,
                    textShadow: `0 0 8px ${GREEN}`,
                  }}
                >
                  {char}
                </div>
              );
            })}
          </div>
        );
      })}
    </div>
  );
};

// ── Laser Sweep ─────────────────────────────────────────────────────
const LaserSweep: React.FC = () => {
  const frame = useCurrentFrame();
  const { height } = useVideoConfig();
  const cycle = frame % 180;
  const y = interpolate(cycle, [0, 90, 180], [-20, height + 20, -20]);
  const opacity = interpolate(cycle, [0, 45, 90, 135, 180], [0, 0.25, 0, 0.25, 0]);

  return (
    <div
      style={{
        position: "absolute",
        left: 0,
        right: 0,
        top: y,
        height: 4,
        background: `linear-gradient(90deg, transparent, ${GREEN}, transparent)`,
        boxShadow: `0 0 20px ${GREEN}, 0 0 40px ${GREEN_40}`,
        opacity,
        zIndex: 4,
        pointerEvents: "none",
      }}
    />
  );
};

// ── Glitch Title ────────────────────────────────────────────────────
const GlitchTitle: React.FC<{
  text: string;
  subtext?: string;
  startFrame: number;
}> = ({ text, subtext, startFrame }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const rel = frame - startFrame;

  const s = spring({
    frame: rel,
    fps,
    config: { damping: 10, stiffness: 120, mass: 1.2 },
  });

  const rotateX = interpolate(s, [0, 0.4, 1], [90, -10, 0]);
  const scale = interpolate(s, [0, 0.5, 1], [0.8, 1.05, 1]);
  const opacity = interpolate(s, [0, 0.3, 1], [0, 1, 1]);

  const gCycle = rel % 55;
  const isGlitch = gCycle > 42 && gCycle < 50;
  const gIntensity = interpolate(rel, [0, 30], [1, 0], {
    extrapolateLeft: "clamp",
    extrapolateRight: "clamp",
  });
  const rgbShift = isGlitch ? 6 * gIntensity : 0;

  return (
    <div
      style={{
        position: "absolute",
        top: "22%",
        width: "100%",
        textAlign: "center",
        zIndex: 15,
        perspective: "800px",
        opacity,
      }}
    >
      <div
        style={{
          transform: `rotateX(${rotateX}deg) scale(${scale})`,
          transformStyle: "preserve-3d",
        }}
      >
        <div
          style={{
            position: "absolute",
            color: "#ff0000",
            left: rgbShift,
            width: "100%",
            fontSize: 72,
            fontWeight: 900,
            letterSpacing: "4px",
            textShadow: `0 0 20px ${GREEN_40}`,
            fontFamily: "'Inter', sans-serif",
          }}
        >
          {text}
        </div>
        <div
          style={{
            position: "absolute",
            color: "#00ffff",
            left: -rgbShift,
            width: "100%",
            fontSize: 72,
            fontWeight: 900,
            letterSpacing: "4px",
            textShadow: `0 0 20px ${GREEN_40}`,
            fontFamily: "'Inter', sans-serif",
          }}
        >
          {text}
        </div>
        <div
          style={{
            position: "relative",
            color: WHITE,
            fontSize: 72,
            fontWeight: 900,
            letterSpacing: "4px",
            textShadow: `0 0 30px ${GREEN_60}, 0 0 60px ${GREEN_20}`,
            fontFamily: "'Inter', sans-serif",
          }}
        >
          {text}
        </div>
        {subtext && (
          <div
            style={{
              marginTop: 24,
              color: GREEN,
              fontSize: 32,
              fontWeight: 600,
              letterSpacing: "2px",
              opacity: interpolate(s, [0.2, 0.8], [0, 1]),
            }}
          >
            {subtext}
          </div>
        )}
      </div>
    </div>
  );
};

// ── Step Indicator ──────────────────────────────────────────────────
const StepIndicator: React.FC<{
  steps: number;
  activeIndex: number;
}> = ({ steps, activeIndex }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();

  return (
    <div
      style={{
        position: "absolute",
        top: 80,
        width: "100%",
        display: "flex",
        justifyContent: "center",
        gap: 16,
        zIndex: 20,
      }}
    >
      {Array.from({ length: steps }).map((_, i) => {
        const isActive = i === activeIndex;
        const pulse = isActive
          ? spring({ frame, fps, config: { damping: 8, stiffness: 100 } })
          : 0;
        const ringScale = interpolate(pulse, [0, 1], [1, 1.6]);
        const ringOpacity = interpolate(pulse, [0, 1], [0.6, 0]);

        return (
          <div key={i} style={{ position: "relative", width: 16, height: 16 }}>
            {isActive && (
              <div
                style={{
                  position: "absolute",
                  inset: -4,
                  borderRadius: "50%",
                  border: `2px solid ${GREEN}`,
                  transform: `scale(${ringScale})`,
                  opacity: ringOpacity,
                }}
              />
            )}
            <div
              style={{
                width: 16,
                height: 16,
                borderRadius: "50%",
                backgroundColor: isActive ? GREEN : GREEN_20,
                boxShadow: isActive
                  ? `0 0 12px ${GREEN}, 0 0 24px ${GREEN_40}`
                  : "none",
              }}
            />
          </div>
        );
      })}
    </div>
  );
};

// ── Content Card ────────────────────────────────────────────────────
const ContentCard: React.FC<{
  title: string;
  lines: string[];
  startFrame: number;
}> = ({ title, lines, startFrame }) => {
  const frame = useCurrentFrame();
  const { fps } = useVideoConfig();
  const rel = frame - startFrame;

  const s = spring({
    frame: rel,
    fps,
    config: { damping: 12, stiffness: 100, mass: 0.8 },
  });

  const translateY = interpolate(s, [0, 1], [60, 0]);
  const opacity = interpolate(s, [0, 0.5], [0, 1]);

  return (
    <div
      style={{
        position: "absolute",
        top: "35%",
        left: "8%",
        right: "8%",
        zIndex: 15,
        transform: `translateY(${translateY}px)`,
        opacity,
      }}
    >
      <div
        style={{
          background: "rgba(0, 0, 0, 0.55)",
          backdropFilter: "blur(12px)",
          borderRadius: 16,
          border: `1px solid ${GREEN_20}`,
          padding: "28px 36px",
          boxShadow: `0 0 40px ${GREEN_10}, inset 0 0 40px ${GREEN_10}`,
        }}
      >
        <div
          style={{
            color: GREEN,
            fontSize: 34,
            fontWeight: 700,
            marginBottom: 16,
            textShadow: `0 0 10px ${GREEN_40}`,
            fontFamily: "'Inter', sans-serif",
          }}
        >
          {title}
        </div>
        {lines.map((line, i) => {
          const lineDelay = i * 8;
          const lineOp = interpolate(
            rel - 20 - lineDelay,
            [0, 10],
            [0, 1],
            { extrapolateLeft: "clamp", extrapolateRight: "clamp" }
          );
          return (
            <div
              key={i}
              style={{
                color: WHITE,
                fontSize: 26,
                lineHeight: 1.6,
                marginBottom: 10,
                opacity: lineOp,
                fontFamily: "'Inter', 'Noto Sans SC', sans-serif",
              }}
            >
              {line}
            </div>
          );
        })}
      </div>
    </div>
  );
};

// ── Subtitle ────────────────────────────────────────────────────────
const Subtitle: React.FC<{
  text: string;
  startFrame: number;
  endFrame: number;
}> = ({ text, startFrame, endFrame }) => {
  const frame = useCurrentFrame();
  const relStart = frame - startFrame;
  const relEnd = endFrame - frame;

  const opacity = Math.min(
    interpolate(relStart, [0, 12], [0, 1], { extrapolateLeft: "clamp" }),
    interpolate(relEnd, [0, 12], [0, 1], { extrapolateLeft: "clamp" })
  );

  return (
    <div
      style={{
        position: "absolute",
        bottom: 100,
        left: "5%",
        right: "5%",
        zIndex: 50,
        textAlign: "center",
        opacity,
      }}
    >
      <div
        style={{
          display: "inline-block",
          background: "rgba(0, 0, 0, 0.6)",
          backdropFilter: "blur(12px)",
          borderRadius: 12,
          padding: "12px 24px",
          color: WHITE,
          fontSize: 30,
          fontWeight: 500,
          lineHeight: 1.5,
          textShadow: "0 2px 8px rgba(0,0,0,0.8)",
          fontFamily: "'Inter', 'Noto Sans SC', sans-serif",
          border: `1px solid ${GREEN_20}`,
        }}
      >
        {text}
      </div>
    </div>
  );
};

// ── Shockwave Ring ──────────────────────────────────────────────────
const ShockwaveRing: React.FC<{ startFrame: number }> = ({ startFrame }) => {
  const frame = useCurrentFrame();
  const rel = frame - startFrame;

  if (rel < 0 || rel > 60) return null;

  const progress = interpolate(rel, [0, 60], [0, 1]);
  const scale = 1 + progress * 4;
  const opacity = 1 - progress;

  return (
    <div
      style={{
        position: "absolute",
        top: "50%",
        left: "50%",
        width: 200,
        height: 200,
        marginLeft: -100,
        marginTop: -100,
        borderRadius: "50%",
        border: `3px solid ${GREEN}`,
        transform: `scale(${scale})`,
        opacity,
        zIndex: 5,
        pointerEvents: "none",
      }}
    />
  );
};

// ── Main Composition ───────────────────────────────────────────────
export const VideoComposition: React.FC = () => {
  return (
    <AbsoluteFill>
      {/* Base layer: original video */}
      <OriginalVideoBG />

      {/* Effect overlays */}
      <GridOverlay />
      <MatrixRain />
      <LaserSweep />

      {/* Intro */}
      <Sequence from={introStart} durationInFrames={introDur + PADDING}>
        <ShockwaveRing startFrame={introStart} />
        <GlitchTitle
          text="GPT IMAGE"
          subtext="无限免费生成图像的AI神器"
          startFrame={introStart}
        />
        <Subtitle
          text="这是一个无限免费生成图像的AI图像生成器"
          startFrame={introStart + 15}
          endFrame={introStart + introDur - 15}
        />
      </Sequence>

      {/* Step 1 */}
      <Sequence from={step1Start} durationInFrames={step1Dur + PADDING}>
        <StepIndicator steps={4} activeIndex={0} />
        <ShockwaveRing startFrame={step1Start} />
        <ContentCard
          title="接入最新GPT图像模型"
          startFrame={step1Start}
          lines={[
            "支持文生图片、图生图片",
            "甚至图生视频、生成数字人",
            "通通一键搞定",
          ]}
        />
        <Subtitle
          text="这个网站接入了最新的GPT图像模型，不管是文生图片、图生图片，甚至是图生视频、生成数字人的，通通一键搞定。"
          startFrame={step1Start + 15}
          endFrame={step1Start + step1Dur - 15}
        />
      </Sequence>

      {/* Step 2 */}
      <Sequence from={step2Start} durationInFrames={step2Dur + PADDING}>
        <StepIndicator steps={4} activeIndex={1} />
        <ShockwaveRing startFrame={step2Start} />
        <ContentCard
          title="电商详情图一键生成"
          startFrame={step2Start}
          lines={[
            "上传一张产品图",
            "选择图像模型并输入一句话",
            "自动生成电商详情图",
          ]}
        />
        <Subtitle
          text="你只要上传一张产品图，选择图像模型并输入一句话，它就能自动生成电商详情图。"
          startFrame={step2Start + 15}
          endFrame={step2Start + step2Dur - 15}
        />
      </Sequence>

      {/* Step 3 */}
      <Sequence from={step3Start} durationInFrames={step3Dur + PADDING}>
        <StepIndicator steps={4} activeIndex={2} />
        <ShockwaveRing startFrame={step3Start} />
        <ContentCard
          title="完全免费 没有广告"
          startFrame={step3Start}
          lines={["更强大的是网站承诺", "完全免费，没有广告"]}
        />
        <Subtitle
          text="更强大的是网站承诺完全免费，没有广告。"
          startFrame={step3Start + 15}
          endFrame={step3Start + step3Dur - 15}
        />
      </Sequence>

      {/* Outro */}
      <Sequence from={outroStart} durationInFrames={outroDur}>
        <StepIndicator steps={4} activeIndex={3} />
        <ShockwaveRing startFrame={outroStart} />
        <GlitchTitle
          text="设计师失业了"
          subtext="建议直接焊死"
          startFrame={outroStart}
        />
        <Subtitle
          text="这下设计师彻底失业了，建议直接焊死。"
          startFrame={outroStart + 15}
          endFrame={outroStart + outroDur - 15}
        />
      </Sequence>

      {/* Audio tracks */}
      <Sequence from={introStart} durationInFrames={introDur}>
        <Audio src={staticFile("voice_intro.wav")} />
      </Sequence>
      <Sequence from={step1Start} durationInFrames={step1Dur}>
        <Audio src={staticFile("voice_step1.wav")} />
      </Sequence>
      <Sequence from={step2Start} durationInFrames={step2Dur}>
        <Audio src={staticFile("voice_step2.wav")} />
      </Sequence>
      <Sequence from={step3Start} durationInFrames={step3Dur}>
        <Audio src={staticFile("voice_step3.wav")} />
      </Sequence>
      <Sequence from={outroStart} durationInFrames={outroDur}>
        <Audio src={staticFile("voice_outro.wav")} />
      </Sequence>
    </AbsoluteFill>
  );
};

export { TOTAL_FRAMES };
