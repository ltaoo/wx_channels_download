let hls_player_promise = null;

function load_hls_script() {
  if (window.Hls) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    const resource = new URL("public/hls.min.js", document.baseURI);
    const version = String(
      (window.__d_config && window.__d_config.version) || "",
    ).trim();
    if (version) {
      resource.searchParams.set("v", version);
    }
    script.src = resource.href;
    script.async = true;
    script.onload = () => resolve();
    script.onerror = () => {
      script.remove();
      reject(new Error("HLS 播放器加载失败"));
    };
    document.head.appendChild(script);
  });
}

export function load_hls_player() {
  if (!hls_player_promise) {
    hls_player_promise = load_hls_script()
      .then(() => {
        if (!window.Hls) {
          throw new Error("HLS 播放器初始化失败");
        }
        const player = new Timeless.kit.HLSPlayerCore();
        Timeless.web.provide_hls_player(player, { Hls: window.Hls });
        return player;
      })
      .catch((error) => {
        hls_player_promise = null;
        throw error;
      });
  }
  return hls_player_promise;
}
