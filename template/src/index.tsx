import React from "react";
import { Composition, registerRoot } from "remotion";
import { VideoComposition, TOTAL_FRAMES } from "./VideoComposition";

const RemotionRoot: React.FC = () => {
  return (
    <Composition
      id="VideoComposition"
      component={VideoComposition}
      durationInFrames={TOTAL_FRAMES}
      fps={30}
      width={1080}
      height={1920}
    />
  );
};

registerRoot(RemotionRoot);
