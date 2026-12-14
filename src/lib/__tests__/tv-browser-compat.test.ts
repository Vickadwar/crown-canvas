import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  createTimeoutSignal,
  detectTvDeviceProfile,
  mapRemoteKeyToAction,
  resolveVideoObjectFit,
  safeLocalGet,
  safeLocalRemove,
  safeLocalSet,
  shouldUseVideoCrossOrigin,
} from "../player/tv-browser-compat";

describe("Smart TV browser compatibility helpers", () => {
  it("identifies Samsung Tizen, LG webOS, Hisense VIDAA, Android TV, Fire TV, and Mini PCs accurately", () => {
    const tizen = detectTvDeviceProfile(
      "Mozilla/5.0 (SMART-TV; LINUX; Tizen 6.5) AppleWebKit/537.36 (KHTML, like Gecko) 85.0.4183.93/6.5 TV Safari/537.36"
    );
    assert.equal(tizen.platform, "tizen");
    assert.equal(tizen.label, "Samsung Smart TV");
    assert.equal(tizen.apiHardwareType, "other");
    assert.equal(tizen.isTvBrowser, true);
    assert.equal(tizen.singleVideoDecoder, true);
    assert.equal(tizen.streamVideosDirect, true);
    assert.equal(tizen.maxCacheBytes, 96 * 1024 * 1024);

    const webos = detectTvDeviceProfile(
      "Mozilla/5.0 (Web0S; Linux/SmartTV) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/87.0.4280.88 Safari/537.36 WebAppManager"
    );
    assert.equal(webos.platform, "webos");
    assert.equal(webos.label, "LG webOS TV");
    assert.equal(webos.singleVideoDecoder, true);
    assert.equal(webos.streamVideosDirect, true);
    assert.equal(webos.maxCacheBytes, 96 * 1024 * 1024);

    const vidaa = detectTvDeviceProfile(
      "Mozilla/5.0 (Linux; VIDAA 6.0; Hisense) AppleWebKit/537.36 Chrome/94.0.4606.81 Safari/537.36"
    );
    assert.equal(vidaa.platform, "vidaa");
    assert.equal(vidaa.label, "Hisense VIDAA TV");
    assert.equal(vidaa.singleVideoDecoder, true);
    assert.equal(vidaa.streamVideosDirect, true);

    const androidTv = detectTvDeviceProfile(
      "Mozilla/5.0 (Linux; Android 11; BRAVIA 4K VH2) AppleWebKit/537.36 Chrome/110.0.0.0 Safari/537.36"
    );
    assert.equal(androidTv.platform, "android_tv");
    assert.equal(androidTv.apiHardwareType, "android_tv");
    assert.equal(androidTv.singleVideoDecoder, true);
    assert.equal(androidTv.streamVideosDirect, true);
    assert.equal(androidTv.maxCacheBytes, 256 * 1024 * 1024);

    const fireTv = detectTvDeviceProfile(
      "Mozilla/5.0 (Linux; Android 9; AFTMM Build/PS7292) AppleWebKit/537.36 Silk/100.1.0"
    );
    assert.equal(fireTv.platform, "fire_tv");
    assert.equal(fireTv.singleVideoDecoder, true);
    assert.equal(fireTv.streamVideosDirect, true);

    const miniPc = detectTvDeviceProfile(
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/124.0.0.0 Safari/537.36"
    );
    assert.equal(miniPc.platform, "mini_pc");
    assert.equal(miniPc.isTvBrowser, false);
    assert.equal(miniPc.singleVideoDecoder, false);
    assert.equal(miniPc.streamVideosDirect, false);
    assert.equal(miniPc.maxCacheBytes, 2048 * 1024 * 1024);
  });

  it("applies CORS attribute appropriately on desktops while omitting remote CORS on native TV browsers", () => {
    assert.equal(shouldUseVideoCrossOrigin("blob:https://app.example/123"), true);
    assert.equal(shouldUseVideoCrossOrigin("/videos/intro.mp4"), true);
    assert.equal(
      shouldUseVideoCrossOrigin(
        "https://abcxyz.supabase.co/storage/v1/object/public/media/clip.mp4",
        "https://digital-screen-three.vercel.app"
      ),
      true
    );
    assert.equal(
      shouldUseVideoCrossOrigin(
        "https://pub-3487573cd6b4470384d010b0b24aefbb.r2.dev/marketing/clip.mp4",
        "https://digital-screen-three.vercel.app"
      ),
      true
    );
    // Native Smart TV browsers omit crossOrigin on remote HTTPS URLs to prevent Tizen Range CORS failures
    assert.equal(
      shouldUseVideoCrossOrigin(
        "https://pub-3487573cd6b4470384d010b0b24aefbb.r2.dev/marketing/clip.mp4",
        "https://digital-screen-three.vercel.app",
        undefined,
        true
      ),
      false
    );
    assert.equal(
      shouldUseVideoCrossOrigin(
        "https://digital-screen-three.vercel.app/clip.mp4",
        "https://digital-screen-three.vercel.app",
        undefined,
        true
      ),
      true
    );
    assert.equal(
      shouldUseVideoCrossOrigin(
        "https://third-party-cdn.example.com/no-cors-video.mp4",
        "https://digital-screen-three.vercel.app"
      ),
      false
    );
  });

  it("resolves video fit with 0% logo cropping across all TV stage ratios while supporting explicit Edge-to-Edge Cover", () => {
    // Classic 81% split stage (~1.55:1 to 1.62:1) + 16:9 video -> `contain` guarantees 0% cropped logos on any TV size
    assert.equal(
      resolveVideoObjectFit({
        mediaFitMode: "smart_fill",
        stageAspect: 1.55,
        videoAspect: 16 / 9,
      }),
      "contain"
    );
    assert.equal(
      resolveVideoObjectFit({
        mediaFitMode: "smart_fill",
        stageAspect: 1.62,
        videoAspect: 16 / 9,
      }),
      "contain"
    );
    // Exact 16:9 stage + 16:9 video -> `contain` fills 100% natively with 0% cropped logos
    assert.equal(
      resolveVideoObjectFit({
        mediaFitMode: "smart_fill",
        stageAspect: 16 / 9,
        videoAspect: 16 / 9,
      }),
      "contain"
    );
    // Legacy default `ambient_fit` also keeps 0% logo cropping
    assert.equal(
      resolveVideoObjectFit({
        mediaFitMode: "ambient_fit",
        stageAspect: 1.6,
        videoAspect: 16 / 9,
      }),
      "contain"
    );
    // Portrait video in landscape stage stays uncropped (`contain`) in Smart Broadcast Fill
    assert.equal(
      resolveVideoObjectFit({
        mediaFitMode: "smart_fill",
        stageAspect: 16 / 9,
        videoAspect: 9 / 16,
      }),
      "contain"
    );
    // Explicit Uncropped Letterbox always returns `contain`
    assert.equal(
      resolveVideoObjectFit({
        mediaFitMode: "uncropped_fit",
        stageAspect: 16 / 9,
        videoAspect: 16 / 9,
      }),
      "contain"
    );
    // Explicit Edge-to-Edge Fill always returns `cover`
    assert.equal(
      resolveVideoObjectFit({
        mediaFitMode: "edge_cover",
        stageAspect: 16 / 9,
        videoAspect: 9 / 16,
      }),
      "cover"
    );
  });

  it("falls back to in-memory storage when localStorage is unavailable", () => {
    safeLocalSet("tv_test_token", "tok_12345");
    assert.equal(safeLocalGet("tv_test_token"), "tok_12345");
    safeLocalRemove("tv_test_token");
    assert.equal(safeLocalGet("tv_test_token"), null);
  });

  it("creates legacy-safe AbortController timeout signals without AbortSignal.timeout", async () => {
    const t = createTimeoutSignal(25);
    assert.equal(t.signal.aborted, false);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(t.signal.aborted, true);
    t.cleanup();
  });

  it("maps Samsung Tizen, LG webOS, Android TV, and keyboard remote keys accurately", () => {
    assert.equal(mapRemoteKeyToAction({ key: "Enter" }), "toggle_fullscreen");
    assert.equal(
      mapRemoteKeyToAction({ key: "Enter", targetTagName: "BUTTON" }),
      null
    );
    assert.equal(mapRemoteKeyToAction({ key: "ArrowRight" }), "next");
    assert.equal(mapRemoteKeyToAction({ keyCode: 417 }), "next");
    assert.equal(mapRemoteKeyToAction({ key: "ChannelDown" }), "prev");
    assert.equal(mapRemoteKeyToAction({ key: "ArrowUp" }), "toggle_hud");
    assert.equal(mapRemoteKeyToAction({ keyCode: 457 }), "toggle_hud");
    assert.equal(
      mapRemoteKeyToAction({ key: "AudioVolumeMute" }),
      "toggle_mute"
    );
    assert.equal(
      mapRemoteKeyToAction({ key: "MediaPlayPause" }),
      "toggle_play_pause"
    );
    assert.equal(mapRemoteKeyToAction({ keyCode: 10009 }), "exit");
  });
});
