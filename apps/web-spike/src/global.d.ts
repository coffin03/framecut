export {};

export interface FfmpegProbeResult {
  ok: boolean;
  path?: string;
  version?: string;
  encoders?: string[];
  error?: string;
}

export interface FfmpegRenderResult {
  ok: boolean;
  output?: string;
  elapsedMs?: number;
  size?: number;
  error?: string;
}

export interface FramecutBridge {
  isElectron: true;
  probeFfmpeg: () => Promise<FfmpegProbeResult>;
  renderTest: (options: {
    width: number;
    height: number;
    fps: number;
    duration: number;
  }) => Promise<FfmpegRenderResult>;
}

declare global {
  interface Window {
    framecut?: FramecutBridge;
  }
}