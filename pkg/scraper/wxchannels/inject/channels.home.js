/**
 * @file 首页推荐
 */

function __wx_update_home_download_btn($btn) {
  var disabled = !__wx_channels_store__.feed;
  $btn.setAttribute("aria-disabled", String(disabled));
  $btn.style.opacity = disabled ? "0.4" : "";
  $btn.style.cursor = disabled ? "not-allowed" : "";
  $btn.style.pointerEvents = disabled ? "none" : "";
  if (disabled && $btn.__attacheddropdown) {
    $btn.__attacheddropdown.hide({ reason: "feed unavailable" });
  }
}

function __wx_init_home_download_btn($btn) {
  $btn.classList.add("wx-home-download-btn");
  $btn.onclick = function (event) {
    if (!__wx_channels_store__.feed) {
      return;
    }
    return WXU.downloadBtnHandler.call(this, event);
  };
  __wx_update_home_download_btn($btn);
  WXU.attach_download_dropdown_menu($btn);
}

WXU.onFeed(function () {
  document.querySelectorAll(".wx-home-download-btn").forEach(function ($btn) {
    __wx_update_home_download_btn($btn);
  });
});

/**
 * 创建下载按钮并插入到指定父节点
 * @param {HTMLElement} $parent
 */
function __wx_insert_download_btn($parent) {
  $parent = $parent.closest(".feed-interact") || $parent;
  if ($parent.querySelector(".wx-home-download-btn")) {
    return;
  }
  var $btn = Icons.download_btn2();
  __wx_init_home_download_btn($btn);
  $parent.appendChild($btn);
}

/**
 * 在首页右侧添加悬浮下载按钮
 */
function __wx_render_sider_tools() {
  if (document.querySelector(".wx-sider")) {
    return;
  }
  const $fixed_sider = document.createElement("div");
  $fixed_sider.className = "wx-sider";
  const $sider_bg = document.createElement("div");
  $sider_bg.className = "wx-sider-bg";
  const $tools = document.createElement("div");
  $tools.className = "wx-sider-tools";
  const $btn = document.createElement("div");
  $btn.className = "wx-sider-tools-btn";
  $btn.innerHTML = Icons.download_icon1;
  __wx_init_home_download_btn($btn);
  document.body.appendChild($fixed_sider);
  $fixed_sider.appendChild($sider_bg);
  $fixed_sider.appendChild($tools);
  $tools.appendChild($btn);
}

async function __wx_insert_download_btn_to_home_page() {
  var $operations_parents = [];
  var $op_items = Array.from(
    document.querySelectorAll(".slides-item .op-item"),
  );
  for (let i = 0; i < $op_items.length; i += 1) {
    var $op_item = $op_items[i];
    var $parent = $op_item.parentElement;
    if (!$operations_parents.includes($parent)) {
      $operations_parents.push($parent);
    }
  }
  for (let i = 0; i < $operations_parents.length; i += 1) {
    __wx_insert_download_btn($operations_parents[i]);
  }
}

/**
 * 读取微信 4.2.1 新版首页（Vite + Pinia）的 home store。
 * 新版首页不再调用旧的 finderPcFlow 事件链路，需要直接从 store 同步当前视频。
 * @returns {any}
 */
function __wx_get_home_store() {
  try {
    var $app = document.querySelector("#app");
    var app = $app && $app.__vue_app__;
    var pinia =
      app && app.config && app.config.globalProperties
        ? app.config.globalProperties.$pinia
        : null;
    if (!pinia || !pinia._s || typeof pinia._s.get !== "function") {
      return null;
    }
    return pinia._s.get("home") || null;
  } catch (error) {
    return null;
  }
}

function __wx_unwrap_ref(value) {
  return value && typeof value === "object" && value.__v_isRef
    ? value.value
    : value;
}

var __wx_home_feed_ready = false;

function __wx_mark_home_feed_ready() {
  __wx_home_feed_ready = true;
}

/**
 * 将 Vue 响应式对象转换为普通对象，避免后续接口序列化时读到代理/循环引用。
 */
function __wx_plain_feed(feed) {
  try {
    return JSON.parse(JSON.stringify(feed));
  } catch (error) {
    return feed;
  }
}

/**
 * 同步新版首页当前打开的视频，保证下载按钮可用。
 */
function __wx_sync_home_feed() {
  var store = __wx_get_home_store();
  if (!store) {
    return;
  }
  var feed = __wx_unwrap_ref(store.flowCurrentFeed);
  if (feed && !feed.objectDesc && Array.isArray(feed.feeds)) {
    // flowCurrentFeed 可能是 FlowFeedList 本身，需要取当前索引对应的视频。
    var list = feed;
    var index = Number(list.currentFeedIndex);
    if (!isFinite(index) || index < 0 || index >= list.feeds.length) {
      index = 0;
    }
    feed = __wx_unwrap_ref(list.feeds[index]);
  }
  if (!feed || !feed.id || feed.id === "0") {
    // 只有在详情播放器已经挂载时才回退到播放列表的第一条，
    // 避免在首页卡片列表误把第一条当作当前视频。
    var flow_view = document.querySelector("#flow-slides-scroll .slides-item");
    if (flow_view) {
      var tab = __wx_unwrap_ref(store.flowTab);
      var feeds = tab ? __wx_unwrap_ref(tab.feeds) : null;
      if (feeds && feeds.length > 0) {
        feed = __wx_unwrap_ref(feeds[0]);
      }
    }
  }
  if (!feed || !feed.id || feed.id === "0" || !feed.objectDesc) {
    return;
  }
  var current = __wx_channels_store__ && __wx_channels_store__.feed;
  if (current && current.id === feed.id) {
    return;
  }
  feed = __wx_plain_feed(feed);
  WXU.log
    .Info()
    .Str("file", "channels.home.js")
    .Str("feedId", feed.id)
    .Msg("sync home store feed");
  WXU.set_cur_video();
  WXU.set_feed(feed);
  WXU.emit(WXE.Events.Feed, feed);
  __wx_mark_home_feed_ready();
}

/**
 * 是否存在可见的下载按钮。新版首页的 .slides-item 可能只是隐藏的预加载节点，
 * 此时仍需渲染兜底的悬浮按钮。
 */
function __wx_has_visible_download_btn() {
  var list = document.querySelectorAll(
    ".wx-home-download-btn, .wx-feed-download-btn",
  );
  for (var i = 0; i < list.length; i += 1) {
    var rect = list[i].getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      return true;
    }
  }
  return false;
}

function __wx_render_sider_if_needed() {
  if (__wx_has_visible_download_btn() || document.querySelector(".wx-sider")) {
    return;
  }
  __wx_render_sider_tools();
}

WXU.observe_node({
  selector: ".slides-item",
  container: "#app",
  onOk: function () {
    __wx_insert_download_btn_to_home_page();
    setTimeout(__wx_render_sider_if_needed, 1500);
  },
  onError: function () {
    __wx_render_sider_tools();
  },
});

WXU.observe_node({
  selector: ".slides-scroll",
  container: "#app",
  onOk: function ($scroll_view) {
    // console.log("[feed.js].slides-scroll found, setting up MutationObserver");
    var observer = new MutationObserver(function (mutations) {
      mutations.forEach(function (mutation) {
        if (mutation.type !== "childList") return;
        mutation.addedNodes.forEach(function (node) {
          if (node.nodeType !== 1 || !node.matches) return;
          // .slides-item is reused DOM and won't be added; listen for new .op-item children instead
          if (node.matches(".op-item")) {
            // console.log("[feed.js]matched .op-item node");
            handleOpItem(node);
            return;
          }
          if (node.querySelectorAll) {
            var $opItems = node.querySelectorAll(".op-item");
            if ($opItems.length > 0) {
              // console.log(
              //   "[feed.js]found",
              //   $opItems.length,
              //   ".op-item inside added node",
              // );
              $opItems.forEach(function ($opItem) {
                handleOpItem($opItem);
              });
            }
          }
        });
      });
      function handleOpItem($opItem) {
        // Confirm inside .slides-item
        var $slide = $opItem.closest(".slides-item");
        if (!$slide) {
          console.log("[feed.js]op-item not inside .slides-item, skip");
          return;
        }
        if ($slide.querySelector(".download-icon")) {
          return;
        }
        var $parent = $opItem.parentElement;
        if ($parent) {
          __wx_insert_download_btn($parent);
        }
      }
    });
    observer.observe($scroll_view, { childList: true, subtree: true });
  },
});

// 新版首页可能只渲染卡片列表，没有可见操作栏，超时后展示兜底悬浮按钮。
setTimeout(__wx_render_sider_if_needed, 5000);
// 新版首页不再触发旧的 finderPcFlow 事件，持续从 Pinia home store 同步当前视频。
setInterval(__wx_sync_home_feed, 1000);

WXU.onDOMContentLoaded(function () {
  var error_tip_timer = setTimeout(() => {
    if (__wx_home_feed_ready) {
      return;
    }
    WXU.error({
      msg: "没有获取到视频详情",
      alert: 0,
      source: "channels.home.js:114",
    });
  }, 5000);
  function clear_tip_timer() {
    clearTimeout(error_tip_timer);
    error_tip_timer = null;
  }
  var home_page_mounted = false;
  var last_feed_id = "";
  WXU.onFetchFeedProfile((feed) => {
    WXU.log
      .Info()
      .Str("file", "channels.home.js")
      .Bool("mounted", home_page_mounted)
      .Msg("onFetchFeedProfile callback");
    if (!feed) {
      return;
    }
    var feed_id = feed.id || "";
    if (feed_id && feed_id === last_feed_id) {
      return;
    }
    last_feed_id = feed_id;
    home_page_mounted = true;
    WXU.set_cur_video();
    WXU.set_feed(feed);
    WXU.emit(WXE.Events.Feed, feed);
    clear_tip_timer();
  });
  WXU.on("channels:PreloadFeeds", (feeds) => {
    WXU.log
      .Info()
      .Str("file", "channels.home.js:147")
      .JSON("feeds", feeds)
      .Msg("PreloadFeeds callback");
    if (home_page_mounted || !feeds || !feeds[0]) {
      return;
    }
    home_page_mounted = true;
    WXU.set_cur_video();
    WXU.set_feed(feeds[0]);
    WXU.emit(WXE.Events.Feed, feeds[0]);
    clear_tip_timer();
  });
  WXU.onPCFlowLoaded((feeds) => {
    if (!feeds || !feeds[0]) {
      return;
    }
    WXU.log
      .Info()
      .Str("file", "channels.home.js:157")
      .Str("feed", feeds[0])
      .Str("title", feeds[0] ? feeds[0].objectDesc.description : null)
      .Str("nickname", feeds[0] ? feeds[0].nickname : null)
      .Bool("mounted", home_page_mounted)
      .Msg("onPCFlowLoaded callback");
    if (home_page_mounted) {
      return;
    }
    home_page_mounted = true;
    WXU.set_cur_video();
    WXU.set_feed(feeds[0]);
    WXU.emit(WXE.Events.Feed, feeds[0]);
    clear_tip_timer();
  });
  WXU.onGotoNextFeed((feed) => {
    WXU.log
      .Info()
      .Str("file", "channels.home.js")
      .JSON("feed", feed)
      .Msg("onGotoNextFeed callback");
    WXU.set_cur_video();
    WXU.set_feed(feed);
    WXU.emit(WXE.Events.Feed, feed);
  });
  WXU.onGotoPrevFeed((feed) => {
    WXU.log
      .Info()
      .Str("file", "channels.home.js")
      .JSON("feed", feed)
      .Msg("onGotoPrevFeed callback");
    WXU.set_cur_video();
    WXU.set_feed(feed);
    WXU.emit(WXE.Events.Feed, feed);
  });
  WXU.onHomeFeedChanged((feed) => {
    WXU.log
      .Info()
      .Str("file", "channels.home.js")
      .JSON("feed", feed)
      .Msg("onHomeFeedChanged callback");
    WXU.set_cur_video();
    WXU.set_feed(feed);
    WXU.emit(WXE.Events.Feed, feed);
  });
});
