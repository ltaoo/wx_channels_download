const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

test("video preview renders the task's resolved local cover as its poster", async (t) => {
  const root = path.join(__dirname, "..");
  const context = vm.createContext({
    console, URL, AbortController, setTimeout, clearTimeout, clearInterval, queueMicrotask,
    setInterval(fn, delay) { const timer = setInterval(fn, delay); timer.unref(); return timer; },
    window: { API_ORIGIN: "http://localhost", PLATFORM_NAMES: {}, PLATFORM_FAVICONS: {} },
    track_error: (source) => source,
  });
  vm.runInContext(fs.readFileSync(path.join(root, "public/timeless/0.34.2/timeless.umd.min.js"), "utf8"), context);
  Object.assign(context, context.Timeless);
  context.Timeless.getPlatform = () => ({ patchBodyStyle() {} });
  const client = { cancel() {}, get: async () => context.Timeless.Result.Ok({
    id: 1, name: "video", cover_url: "/api/file?path=cover.jpg",
    content: { cover_url: "https://example.com/remote.jpg" },
    files: [{ id: 2, name: "video.mp4", kind: "video/mp4", exists: true, file_type: "video", file_url: "/api/file?path=video.mp4" }],
  }) };
  const requests = fs.readFileSync(path.join(root, "src/biz/request.js"), "utf8");
  vm.runInContext(requests.split("/**")[0].replace("export const", "const") + `
    function fetchDownloadTaskDetail(params) { return request.get("/api/v1/download_task/detail", params); }
  `, context);
  context.fetchFile = async () => context.Timeless.Result.Ok({});
  vm.runInContext(fs.readFileSync(path.join(root, "src/pages/preview.model.js"), "utf8")
    .replace(/^import .*;\n/gm, "").replace(/^export \{[\s\S]*?\};/gm, "").replace(/^export /gm, ""), context);
  const hlsPlayer = { onStateChange: () => () => {}, unmount() {}, mount() {} };
  const deps = {
    resolveAsync: async (key) => {
      assert.equal(key, "hlsPlayer");
      return hlsPlayer;
    },
  };
  const model = context.PreviewViewModel({ client, deps, tip() {}, embedded: true });
  t.after(() => model.methods.destroy());
  await model.methods.loadTask(1);
  assert.equal(model.methods.videoPoster(), "/api/file?path=cover.jpg");
  const videos = [];
  context.Timeless.Video = (props) => { videos.push(props); return props; };
  context.View = (_props, children) => children;
  context.Show = () => null;
  const source = fs.readFileSync(path.join(root, "src/pages/preview.js"), "utf8");
  const player = source.slice(source.indexOf("function PreviewVideoPlayerView("), source.indexOf("function ", source.indexOf("function PreviewVideoPlayerView(")+10));
  vm.runInContext(player, context);
  context.PreviewVideoPlayerView({ store: model, file: model.state.task.value.files[0] });
  assert.equal(videos[0].poster, "/api/file?path=cover.jpg");
  assert.equal(videos[0].attributes.n, "preview-video-media");
  model.state.task.as({ content: { cover_url: "https://example.com/fallback.jpg" } });
  assert.equal(model.methods.videoPoster(), "https://example.com/fallback.jpg");
  model.state.task.as(null);
  assert.equal(model.methods.videoPoster(), "");
});
