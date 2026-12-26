import assert from "node:assert/strict";
import test from "node:test";
import { mediaDownloadError, mediaDownloadName } from "../src/toolbox/mediaDownload.mjs";

test("download names come from the source with safe media extensions", () => {
  assert.equal(mediaDownloadName("https://media.example/movie.mp4?token=secret", "video/mp4"), "movie.mp4");
  assert.equal(mediaDownloadName("https://media.example/clip", "video/webm; codecs=vp9"), "clip.webm");
  assert.equal(mediaDownloadName("https://media.example/%2e%2e/%3Cbad%3E", "video/mp4"), "_bad_.mp4");
  assert.equal(mediaDownloadName("javascript:alert(1)", "video/mp4"), "video.mp4");
  assert.equal(mediaDownloadName("https://media.example/audio", "audio/mp4", "audio"), "audio.m4a");
  assert.equal(mediaDownloadName(`https://media.example/${"a".repeat(200)}.mp4`, "video/mp4").length, 120);
});

test("download errors explain permission, session and picker outcomes", () => {
  assert.match(mediaDownloadError({ code: "PERMISSION_DENIED" }), /允许保存文件/);
  assert.match(mediaDownloadError({ code: "NOT_DECLARED" }), /未声明保存文件权限/);
  assert.equal(mediaDownloadError({ code: "BUSY" }), "系统文件窗口尚未结束，请稍后重试。");
  assert.equal(mediaDownloadError({ message: "media failed" }), "media failed");
  assert.equal(mediaDownloadError(null), "下载失败，请重试。");
});
