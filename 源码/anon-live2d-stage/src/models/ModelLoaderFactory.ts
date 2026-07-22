import { PixiLive2DPlayer } from "../player/PixiLive2DPlayer";
import type { RuntimeFamily, StagePlayer } from "../protocol/types";

export interface ModelPlayerFactory {
  create(container: HTMLElement, runtimeFamily: RuntimeFamily): StagePlayer;
}

export class ModelLoaderFactory implements ModelPlayerFactory {
  create(container: HTMLElement, runtimeFamily: RuntimeFamily): StagePlayer {
    if (runtimeFamily !== "cubism2" && runtimeFamily !== "cubism3-or-later") {
      throw new Error(`不支持的 Cubism 运行家族：${String(runtimeFamily)}`);
    }
    return new PixiLive2DPlayer(container);
  }
}
