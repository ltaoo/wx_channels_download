/**
 * @file 首页批量下载
 *
 * 微信 4.2.1 的新版视频号首页使用 Vite + Pinia 渲染卡片列表，
 * 页面内部结构在不同版本间变化较大。这里采用两条数据链路：
 * 1. 尽力从 Pinia store 读取当前标签页已加载的视频；
 * 2. 在页面加载阶段劫持 XHR / fetch，直接采集列表接口返回的视频。
 *    该链路不依赖 store 结构，命中率更高，也不要求用户先在首页滚动。
 */
(() => {
  "use strict";

  var state = {
    visible: false,
    downloading: false,
    inline_mounted: false,
    tab_name: "",
    tab_id: "",
    tab_resolved: false,
    tab_click_name: "",
    tab_click_at: 0,
    last_active_tab_id: "",
    loading_all: false,
    refresh_token: 0,
    last_empty_refresh: 0,
    proxy_status: "",
    profile_loaded_for: "",
    profile_items: [],
    profile_promise: null,
    profile_promise_key: "",
    profile_mode: "",
    profile_username: "",
    profile_cache: null,
    profile_cache_at: null,
    store_scan_count: 0,
    feeds: [],
    selected: new Map(),
  };
  var refs = {};
  var capture_refresh_timer = null;
  var my_username = "";

  try {
    if (typeof WXU !== "undefined" && typeof WXU.onInit === "function") {
      WXU.onInit(function (data) {
        if (data && data.mainFinderUsername) {
          my_username = data.mainFinderUsername;
        }
      });
    }
  } catch (error) {
    // 忽略。
  }

  function log(msg, extra) {
    try {
      if (typeof WXU === "undefined" || !WXU.log) {
        return;
      }
      var text = extra ? msg + " | " + String(extra) : msg;
      WXU.log.Info().Str("file", "channels.batch.js").Msg(text);
    } catch (error) {
      // 日志失败不影响功能。
    }
  }

  log("loaded " + location.pathname + location.search);

  function unwrap(value) {
    return value && typeof value === "object" && value.__v_isRef
      ? value.value
      : value;
  }

  function to_plain(value) {
    try {
      return JSON.parse(JSON.stringify(value));
    } catch (error) {
      return value;
    }
  }

  function stringify_id(value) {
    if (typeof value === "string") {
      return value;
    }
    if (typeof value === "number" && isFinite(value)) {
      return String(value);
    }
    return "";
  }

  function sleep(ms) {
    return new Promise(function (resolve) {
      setTimeout(resolve, ms);
    });
  }

  // ---------------------------------------------------------------------
  // 网络采集：直接读取列表接口响应，不依赖页面 Pinia 结构。
  // ---------------------------------------------------------------------

  var capture = {
    buckets: Object.create(null),
    active_tab_id: "",
    active_at: 0,
    responses: 0,
    api_requests: 0,
    last_api: "",
  };

  function ensure_bucket(tab_id) {
    var key = tab_id || "";
    var bucket = capture.buckets[key];
    if (!bucket) {
      bucket = {
        tab_id: key,
        feeds: new Map(),
        order: [],
        updated: 0,
        template: null,
        next_buffer: "",
        has_more: null,
      };
      capture.buckets[key] = bucket;
    }
    return bucket;
  }

  function is_feed_object(value) {
    return (
      value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      value.id !== undefined &&
      value.id !== null &&
      value.id !== "" &&
      value.id !== "0" &&
      value.objectDesc &&
      typeof value.objectDesc === "object"
    );
  }

  /**
   * 递归查找元素同时包含 id 与 objectDesc 的对象数组。
   * @param {any} payload
   * @returns {Array}
   */
  function collect_feeds_from_payload(payload) {
    var out = [];
    var seen = new Set();
    var budget = { nodes: 0 };

    function walk(node, depth) {
      if (!node || typeof node !== "object" || depth > 8 || budget.nodes > 40000) {
        return;
      }
      budget.nodes += 1;
      if (Array.isArray(node)) {
        var feeds_only = node.length > 0;
        for (var i = 0; i < node.length; i += 1) {
          if (!is_feed_object(node[i])) {
            feeds_only = false;
            break;
          }
        }
        if (feeds_only) {
          for (var j = 0; j < node.length; j += 1) {
            var feed = node[j];
            var id = String(feed.id);
            if (!seen.has(id)) {
              seen.add(id);
              out.push(feed);
            }
          }
          return;
        }
        for (var k = 0; k < node.length; k += 1) {
          walk(node[k], depth + 1);
        }
        return;
      }
      var keys = Object.keys(node);
      for (var n = 0; n < keys.length; n += 1) {
        walk(node[keys[n]], depth + 1);
      }
    }

    walk(payload, 0);
    return out;
  }

  /**
   * 从请求体 / URL 中提取标签页标识（tagItem[0].id / tabId / tagId）。
   * @param {any} value
   * @returns {string}
   */
  function extract_tab_id(value) {
    if (!value) {
      return "";
    }
    if (typeof value === "string") {
      var text = value.trim();
      if (!text) {
        return "";
      }
      if (text.charAt(0) === "{" || text.charAt(0) === "[") {
        try {
          value = JSON.parse(text);
        } catch (error) {
          return "";
        }
      } else if (text.indexOf("=") !== -1) {
        try {
          var params = new URLSearchParams(text);
          return (
            params.get("tab") ||
            params.get("tabId") ||
            params.get("tagId") ||
            ""
          );
        } catch (error) {
          return "";
        }
      } else {
        return "";
      }
    }
    if (typeof value !== "object") {
      return "";
    }
    var found = "";
    (function walk(node, depth) {
      if (found || !node || typeof node !== "object" || depth > 4) {
        return;
      }
      if (Array.isArray(node)) {
        for (var i = 0; i < node.length && !found; i += 1) {
          walk(node[i], depth + 1);
        }
        return;
      }
      var tag_item = node.tagItem;
      if (tag_item) {
        var first = Array.isArray(tag_item) ? tag_item[0] : tag_item;
        if (first && typeof first === "object") {
          var id = stringify_id(first.id);
          if (id) {
            found = id;
          }
        }
      }
      if (!found) {
        var names = ["tabId", "tagId", "tab_id"];
        for (var n = 0; n < names.length && !found; n += 1) {
          var value_id = stringify_id(node[names[n]]);
          if (value_id) {
            found = value_id;
          }
        }
      }
      var keys = Object.keys(node);
      for (var k = 0; k < keys.length && !found; k += 1) {
        walk(node[keys[k]], depth + 1);
      }
    })(value, 0);
    return found;
  }

  function extract_tab_id_from_url(url) {
    try {
      var parsed = new URL(url, location.href);
      return (
        parsed.searchParams.get("tab") ||
        parsed.searchParams.get("tabId") ||
        parsed.searchParams.get("tagId") ||
        ""
      );
    } catch (error) {
      return "";
    }
  }

  function find_pagination_meta(payload) {
    var meta = { lastBuffer: "", hasMore: null };
    var budget = { nodes: 0 };

    function walk(node, depth) {
      if (!node || typeof node !== "object" || depth > 5 || budget.nodes > 20000) {
        return;
      }
      budget.nodes += 1;
      if (!Array.isArray(node)) {
        if (
          !meta.lastBuffer &&
          typeof node.lastBuffer === "string" &&
          node.lastBuffer
        ) {
          meta.lastBuffer = node.lastBuffer;
        }
        if (meta.hasMore === null) {
          if (typeof node.hasMore === "boolean") {
            meta.hasMore = node.hasMore;
          } else if (typeof node.has_more === "boolean") {
            meta.hasMore = node.has_more;
          }
        }
      }
      var keys = Object.keys(node);
      for (var i = 0; i < keys.length; i += 1) {
        walk(node[keys[i]], depth + 1);
      }
    }

    walk(payload, 0);
    return meta.lastBuffer || meta.hasMore !== null ? meta : null;
  }

  function ingest_feeds(req, text, status) {
    if (!text || text.indexOf("objectDesc") === -1) {
      return 0;
    }
    var payload = null;
    try {
      payload = JSON.parse(text);
    } catch (error) {
      return 0;
    }
    var feeds = collect_feeds_from_payload(payload);
    if (feeds.length === 0) {
      return 0;
    }
    var tab_id =
      extract_tab_id(req.body) || extract_tab_id_from_url(req.url) || "";
    var bucket = ensure_bucket(tab_id);
    var added = 0;
    feeds.forEach(function (feed) {
      var id = String(feed.id);
      if (!bucket.feeds.has(id)) {
        bucket.order.push(id);
        added += 1;
      }
      bucket.feeds.set(id, feed);
    });
    bucket.updated = Date.now();
    if (tab_id) {
      capture.active_tab_id = tab_id;
      capture.active_at = Date.now();
    }
    var meta = find_pagination_meta(payload);
    if (meta) {
      if (meta.lastBuffer) {
        bucket.next_buffer = meta.lastBuffer;
      }
      if (meta.hasMore !== null) {
        bucket.has_more = meta.hasMore;
      }
    }
    if (req.body && String(req.body).charAt(0) === "{") {
      bucket.template = {
        url: req.url,
        method: req.method || "POST",
        headers: req.headers || {},
        body: String(req.body),
      };
      delete bucket.template.headers["Content-Length"];
      delete bucket.template.headers["content-length"];
    }
    log(
      "capture tab=" +
        (tab_id || "-") +
        " http=" +
        status +
        " feeds=" +
        feeds.length +
        " added=" +
        added +
        " bucket=" +
        bucket.order.length,
    );
    if (state.visible) {
      schedule_capture_refresh();
    }
    return added;
  }

  function collect_request_headers(headers, target) {
    if (!headers) {
      return;
    }
    try {
      if (Array.isArray(headers)) {
        headers.forEach(function (pair) {
          if (pair && pair.length >= 2) {
            target[String(pair[0])] = String(pair[1]);
          }
        });
        return;
      }
      if (typeof headers.forEach === "function") {
        headers.forEach(function (value, key) {
          target[String(key)] = String(value);
        });
        return;
      }
      Object.keys(headers).forEach(function (key) {
        target[key] = String(headers[key]);
      });
    } catch (error) {
      // 忽略无法读取的 headers。
    }
  }

  function install_xhr_capture() {
    if (
      typeof XMLHttpRequest === "undefined" ||
      XMLHttpRequest.prototype.__wx_batch_hooked
    ) {
      return;
    }
    var proto = XMLHttpRequest.prototype;
    var raw_open = proto.open;
    var raw_send = proto.send;
    var raw_set_header = proto.setRequestHeader;
    proto.open = function (method, url) {
      try {
        this.__wx_batch_req = {
          method: String(method || "GET").toUpperCase(),
          url: String(url || ""),
          headers: {},
          body: "",
        };
      } catch (error) {
        this.__wx_batch_req = null;
      }
      return raw_open.apply(this, arguments);
    };
    proto.setRequestHeader = function (name, value) {
      try {
        if (this.__wx_batch_req && name) {
          this.__wx_batch_req.headers[String(name)] = String(value);
        }
      } catch (error) {
        // 忽略。
      }
      return raw_set_header.apply(this, arguments);
    };
    proto.send = function (body) {
      var xhr = this;
      var req = xhr.__wx_batch_req;
      if (req && typeof body === "string") {
        req.body = body;
      }
      if (req && req.url && req.url.indexOf("/cgi-bin/") !== -1) {
        capture.api_requests += 1;
        capture.last_api = req.url;
      }
      if (req && req.url) {
        xhr.addEventListener("loadend", function on_load() {
          try {
            xhr.removeEventListener("loadend", on_load);
            if (!req.url || req.url.indexOf("/__assets/") === 0) {
              return;
            }
            capture.responses += 1;
            var text = "";
            var type = xhr.responseType;
            if (type === "" || type === "text") {
              text = xhr.responseText || "";
            } else if (type === "json") {
              try {
                text = JSON.stringify(xhr.response);
              } catch (error) {
                text = "";
              }
            }
            if (text) {
              ingest_feeds(req, text, xhr.status);
            }
          } catch (error) {
            // 采集失败不影响页面。
          }
        });
      }
      return raw_send.apply(this, arguments);
    };
    proto.__wx_batch_hooked = true;
  }

  function install_fetch_capture() {
    if (
      typeof window.fetch !== "function" ||
      window.fetch.__wx_batch_hooked
    ) {
      return;
    }
    var raw_fetch = window.fetch;
    var wrapped = function (input, init) {
      var req = { method: "GET", url: "", headers: {}, body: "" };
      try {
        if (typeof input === "string") {
          req.url = input;
        } else if (input && input.url) {
          req.url = input.url;
          req.method = String(input.method || "GET").toUpperCase();
        }
        if (init && init.method) {
          req.method = String(init.method).toUpperCase();
        }
        if (init && typeof init.body === "string") {
          req.body = init.body;
        }
        collect_request_headers(init && init.headers, req.headers);
      } catch (error) {
        // 忽略。
      }
      var promise = raw_fetch.apply(this, arguments);
      try {
        promise.then(function (response) {
          try {
            if (!response || !req.url || req.url.indexOf("/__assets/") === 0) {
              return;
            }
            if (req.url.indexOf("/cgi-bin/") !== -1) {
              capture.api_requests += 1;
              capture.last_api = req.url;
            }
            var content_type =
              response.headers && response.headers.get
                ? String(response.headers.get("content-type") || "")
                : "";
            if (
              content_type.indexOf("json") === -1 &&
              req.url.indexOf("/cgi-bin/") === -1
            ) {
              return;
            }
            capture.responses += 1;
            response.clone().text().then(
              function (text) {
                try {
                  ingest_feeds(req, text, response.status);
                } catch (error) {
                  // 忽略。
                }
              },
              function () {},
            );
          } catch (error) {
            // 忽略。
          }
        }, function () {});
      } catch (error) {
        // 忽略。
      }
      return promise;
    };
    wrapped.__wx_batch_hooked = true;
    try {
      window.fetch = wrapped;
    } catch (error) {
      // 忽略。
    }
  }

  install_xhr_capture();
  install_fetch_capture();

  /**
   * 页面被拦截脚本改写后会派发列表事件，事件里的就是页面刚拿到的视频。
   * 作为网络采集之外的补充数据源，无法关联标签页时先放入默认分组。
   * @param {any} feeds
   * @param {string} tab_id
   * @returns {number}
   */
  function ingest_feed_list(feeds, tab_id) {
    if (!Array.isArray(feeds) || feeds.length === 0) {
      return 0;
    }
    var bucket = ensure_bucket(tab_id || "");
    var added = 0;
    feeds.forEach(function (raw) {
      var feed = unwrap(raw);
      if (!feed || feed.id === undefined || feed.id === null || !feed.objectDesc) {
        return;
      }
      var id = String(feed.id);
      if (!bucket.feeds.has(id)) {
        bucket.order.push(id);
        added += 1;
      }
      bucket.feeds.set(id, to_plain(feed));
    });
    bucket.updated = Date.now();
    if (tab_id) {
      capture.active_tab_id = tab_id;
      capture.active_at = Date.now();
    }
    if (added > 0) {
      log(
        "event feeds tab=" +
          (tab_id || "-") +
          " feeds=" +
          feeds.length +
          " added=" +
          added,
      );
      if (state.visible) {
        schedule_capture_refresh();
      }
    }
    return added;
  }

  function subscribe_page_events() {
    if (typeof WXU === "undefined" || typeof WXU.on !== "function") {
      return;
    }
    try {
      WXU.on("channels:RecommendFeedsLoaded", function (feeds) {
        ingest_feed_list(feeds, "");
      });
      WXU.on("channels:PCFlowLoaded", function (feeds) {
        ingest_feed_list(feeds, "");
      });
      WXU.on("channels:PreloadFeeds", function (feeds) {
        ingest_feed_list(feeds, "");
      });
      // LiteApp 页面（微信 4.2.1）的数据由页面 JS 直接请求，不会经过代理。
      // runtime.js 会给列表接口补发带标签页信息的统一事件。
      WXU.on("channels:FeedsLoaded", function (payload) {
        if (!payload || !Array.isArray(payload.feeds)) {
          return;
        }
        ingest_feed_list(payload.feeds, payload.tabId || "");
      });
      WXU.on("channels:UserFeedsLoaded", function (feeds) {
        ingest_feed_list(feeds, "user");
      });
      WXU.on("channels:LiveUserFeedsLoaded", function (feeds) {
        ingest_feed_list(feeds, "live");
      });
    } catch (error) {
      // 忽略。
    }
  }

  subscribe_page_events();

  function capture_total() {
    var ids = new Set();
    Object.keys(capture.buckets).forEach(function (key) {
      var bucket = capture.buckets[key];
      bucket.order.forEach(function (id) {
        ids.add(id);
      });
    });
    return ids.size;
  }

  function schedule_capture_refresh() {
    if (capture_refresh_timer) {
      return;
    }
    capture_refresh_timer = setTimeout(function () {
      capture_refresh_timer = null;
      if (state.visible) {
        refresh_items();
      }
    }, 600);
  }

  // ---------------------------------------------------------------------
  // Pinia 读取（仅作为网络采集之外的补充数据源）。
  // ---------------------------------------------------------------------

  function get_pinia_stores() {
    try {
      var $app = document.querySelector("#app");
      var app = $app && $app.__vue_app__;
      var pinia =
        app && app.config && app.config.globalProperties
          ? app.config.globalProperties.$pinia
          : null;
      if (!pinia || !pinia._s) {
        return [];
      }
      var stores = [];
      try {
        if (typeof pinia._s.get === "function") {
          var home = pinia._s.get("home");
          if (home) {
            stores.push(home);
          }
        }
      } catch (error) {
        // 忽略。
      }
      if (typeof pinia._s.forEach === "function") {
        pinia._s.forEach(function (store) {
          if (store && stores.indexOf(store) === -1) {
            stores.push(store);
          }
        });
      } else {
        Object.keys(pinia._s).forEach(function (key) {
          if (pinia._s[key] && stores.indexOf(pinia._s[key]) === -1) {
            stores.push(pinia._s[key]);
          }
        });
      }
      return stores;
    } catch (error) {
      return [];
    }
  }

  function get_tab(tabs, tab_id) {
    if (!tabs || tab_id === undefined || tab_id === null || tab_id === "") {
      return null;
    }
    if (typeof tabs.get === "function") {
      var tab = tabs.get(tab_id);
      if (!tab) {
        var numeric_id = Number(tab_id);
        if (!isNaN(numeric_id)) {
          tab = tabs.get(numeric_id);
        }
      }
      return tab || null;
    }
    if (Array.isArray(tabs)) {
      return (
        tabs.find(function (entry) {
          return entry && String(entry.id) === String(tab_id);
        }) || null
      );
    }
    return tabs[tab_id] || null;
  }

  function get_media(feed) {
    if (!feed || !feed.objectDesc) {
      return null;
    }
    var media = feed.objectDesc.media;
    return media && media.length > 0 ? media[0] : null;
  }

  /**
   * 直播、直播回放、结束占位卡片都不能作为普通视频创建下载任务。
   */
  function is_downloadable(feed) {
    if (!feed || !feed.id || feed.id === "0") {
      return false;
    }
    if (feed.flowEndText || feed.flowEndIcon) {
      return false;
    }
    var desc = feed.objectDesc;
    if (!desc) {
      return false;
    }
    if (desc.mediaType === 9) {
      return false;
    }
    var media = get_media(feed);
    if (!media) {
      return false;
    }
    if (desc.mediaType === 4) {
      return Boolean(media.url || media.urlToken);
    }
    return desc.mediaType === 2;
  }

  function feed_cover(feed, profile) {
    var media = get_media(feed);
    return (
      (profile && profile.cover_url) ||
      (media &&
        (media.coverUrl ||
          media.thumbUrl ||
          media.fullThumbUrl ||
          media.fullUrl)) ||
      ""
    );
  }

  function feed_title(feed, profile) {
    if (profile && profile.title) {
      return profile.title;
    }
    var desc = feed.objectDesc || {};
    if (desc.description) {
      return desc.description;
    }
    if (desc.flowCardDesc && desc.flowCardDesc.description) {
      return desc.flowCardDesc.description;
    }
    return feed.id || "";
  }

  function format_duration(seconds) {
    var total = Number(seconds);
    if (!isFinite(total) || total <= 0) {
      return "";
    }
    total = Math.floor(total);
    var minute = Math.floor(total / 60);
    var second = total % 60;
    return minute + ":" + (second < 10 ? "0" : "") + second;
  }

  function build_item(feed, tab_name) {
    var profile = null;
    try {
      profile = WXU.format_feed(feed);
    } catch (error) {
      profile = null;
    }
    var media = get_media(feed);
    var contact =
      (profile && profile.contact) || feed.contact || feed.anchorContact || {};
    var duration = profile && profile.duration;
    if (!duration && media) {
      duration = media.videoPlayLen;
    }
    return {
      id: String(feed.id),
      feed: feed,
      title: feed_title(feed, profile),
      cover: feed_cover(feed, profile),
      author: contact.nickname || "",
      duration: format_duration(duration),
      tab_name: tab_name || "",
      type: profile && profile.type === "picture" ? "picture" : "video",
    };
  }

  function count_tab_items(tab) {
    if (!tab) {
      return 0;
    }
    var total = 0;
    ["feeds", "objects", "items", "list", "feedList", "cards"].forEach(
      function (key) {
        var list = unwrap(tab[key]);
        if (Array.isArray(list)) {
          total += list.length;
        }
      },
    );
    if (total === 0) {
      try {
        Object.keys(tab).forEach(function (key) {
          var value = unwrap(tab[key]);
          if (!value || typeof value !== "object" || Array.isArray(value)) {
            return;
          }
          ["feeds", "objects", "items", "list"].forEach(function (inner) {
            var list = unwrap(value[inner]);
            if (Array.isArray(list)) {
              total += list.length;
            }
          });
        });
      } catch (error) {
        // 忽略。
      }
    }
    return total;
  }

  /**
   * 读取当前激活标签页：直播 Tab 优先，其次常规 Tab，最后 flowTab。
   * @param {any} store
   * @returns {any}
   */
  function get_active_tab(store) {
    if (!store) {
      return null;
    }
    var tabs = unwrap(store.tabs);
    var live_tabs = unwrap(store.liveTabs);
    var live_id =
      stringify_id(unwrap(store.activeLiveTabId)) ||
      stringify_id(unwrap(store.activeLiveTabID));
    if (live_id) {
      var live_tab = get_tab(live_tabs, live_id);
      if (live_tab) {
        return live_tab;
      }
    }
    var active_id =
      stringify_id(unwrap(store.activeTabId)) ||
      stringify_id(unwrap(store.currentTabId)) ||
      stringify_id(unwrap(store.flowTabId));
    if (active_id) {
      var active_tab = get_tab(tabs, active_id);
      if (active_tab) {
        return active_tab;
      }
    }
    var flow_tab = unwrap(store.flowTab);
    if (flow_tab) {
      return flow_tab;
    }
    // 无法确定激活 Tab 时，取第一个已加载视频的 Tab。
    var candidates = [];
    try {
      if (tabs && typeof tabs.forEach === "function") {
        tabs.forEach(function (tab) {
          if (tab) {
            candidates.push(tab);
          }
        });
      } else if (tabs && typeof tabs === "object") {
        Object.keys(tabs).forEach(function (key) {
          if (tabs[key]) {
            candidates.push(tabs[key]);
          }
        });
      }
    } catch (error) {
      // 忽略。
    }
    for (var i = 0; i < candidates.length; i += 1) {
      if (count_tab_items(candidates[i]) > 0) {
        return candidates[i];
      }
    }
    return candidates.length > 0 ? candidates[0] : null;
  }

  /**
   * 收集单个标签页内已加载的全部视频。
   * @param {any} tab
   * @returns {Array}
   */
  function collect_tab_feeds(tab) {
    var items = [];
    var seen = new Set();
    var tab_name = unwrap(tab.name) || unwrap(tab.title) || "";

    function add_feed(raw_feed) {
      var feed = unwrap(raw_feed);
      if (!feed || !is_downloadable(feed) || seen.has(String(feed.id))) {
        return;
      }
      seen.add(String(feed.id));
      items.push(build_item(to_plain(feed), tab_name));
    }

    function add_list(list) {
      var feeds = unwrap(list);
      if (Array.isArray(feeds)) {
        feeds.forEach(add_feed);
      }
    }

    add_list(tab.feeds);
    add_list(tab.objects);
    add_list(tab.items);
    add_list(tab.list);
    add_list(tab.feedList);
    add_list(tab.cards);
    if (items.length === 0) {
      // 视频列表可能包在 flowTab 之类的子对象里，或使用未知字段名，递归兜底。
      var budget = { nodes: 0 };
      (function scan(node, depth) {
        if (
          !node ||
          typeof node !== "object" ||
          depth > 4 ||
          budget.nodes > 6000
        ) {
          return;
        }
        budget.nodes += 1;
        if (Array.isArray(node)) {
          var all_feeds = node.length > 0;
          for (var i = 0; i < node.length; i += 1) {
            if (!is_feed_object(node[i])) {
              all_feeds = false;
              break;
            }
          }
          if (all_feeds) {
            node.forEach(add_feed);
            return;
          }
          var limit = Math.min(node.length, 100);
          for (var j = 0; j < limit; j += 1) {
            scan(node[j], depth + 1);
          }
          return;
        }
        var keys;
        try {
          keys = Object.keys(node);
        } catch (error) {
          return;
        }
        for (var k = 0; k < keys.length; k += 1) {
          var key = keys[k];
          if (key.charAt(0) === "$" || key.charAt(0) === "_") {
            continue;
          }
          scan(node[key], depth + 1);
        }
      })(tab, 0);
    }
    return items;
  }

  /**
   * 深度扫描所有 store，找出带视频列表的“标签页”对象。
   * 不同版本的字段名差异较大，这里不依赖 tabs/flowTab 等固定结构。
   * @returns {Array<{tab: any, id: string, name: string}>}
   */
  function scan_tab_candidates() {
    var stores = get_pinia_stores();
    var out = [];
    var seen = new Set();
    var budget = { nodes: 0 };

    function walk(node, depth) {
      if (
        !node ||
        typeof node !== "object" ||
        depth > 5 ||
        budget.nodes > 20000 ||
        out.length >= 200
      ) {
        return;
      }
      budget.nodes += 1;
      if (Array.isArray(node)) {
        var limit = Math.min(node.length, 50);
        for (var i = 0; i < limit; i += 1) {
          walk(node[i], depth + 1);
        }
        return;
      }
      if (
        typeof node.forEach === "function" &&
        typeof node.get === "function" &&
        typeof node.size === "number"
      ) {
        node.forEach(function (value) {
          walk(value, depth + 1);
        });
        return;
      }
      if (seen.has(node)) {
        return;
      }
      seen.add(node);
      var name = node.name !== undefined ? node.name : node.title;
      var id = node.id;
      if ((typeof name === "string" && name) || id !== undefined) {
        var lists = [];
        ["feeds", "objects", "items", "list", "feedList", "cards"].forEach(
          function (key) {
            var value = unwrap(node[key]);
            if (Array.isArray(value) && value.some(is_feed_object)) {
              lists.push(value);
            }
          },
        );
        if (lists.length > 0) {
          out.push({
            tab: node,
            id: stringify_id(id),
            name: typeof name === "string" ? name : "",
          });
        }
      }
      var keys;
      try {
        keys = Object.keys(node);
      } catch (error) {
        return;
      }
      for (var k = 0; k < keys.length; k += 1) {
        var key = keys[k];
        if (key.charAt(0) === "$" || key.charAt(0) === "_") {
          continue;
        }
        walk(node[key], depth + 1);
      }
    }

    for (var s = 0; s < stores.length; s += 1) {
      try {
        walk(stores[s].$state || stores[s], 0);
      } catch (error) {
        // 忽略无法读取的 store。
      }
    }
    return out;
  }

  function normalize_tab_name(value) {
    return String(value || "").replace(/\s+/g, "");
  }

  function find_tab_candidate(name, id) {
    var candidates = scan_tab_candidates();
    var target_name = normalize_tab_name(name);
    var target_id = stringify_id(id);
    if (target_name) {
      for (var i = 0; i < candidates.length; i += 1) {
        var candidate_name = normalize_tab_name(candidates[i].name);
        if (
          candidate_name &&
          (candidate_name === target_name ||
            candidate_name.indexOf(target_name) !== -1 ||
            target_name.indexOf(candidate_name) !== -1)
        ) {
          return candidates[i];
        }
      }
    }
    if (target_id) {
      for (var j = 0; j < candidates.length; j += 1) {
        if (candidates[j].id && candidates[j].id === target_id) {
          return candidates[j];
        }
      }
    }
    return null;
  }

  /**
   * 解析当前激活的标签页。优先参考用户刚点击的 Tab 名称，
   * 其次读取 home store 的 activeTabId，最后参考列表接口的 tabId。
   * @returns {{tab: any, id: string, name: string}|null}
   */
  function resolve_active_tab() {
    var stores = get_pinia_stores();
    var traditional = null;
    for (var i = 0; i < stores.length; i += 1) {
      var tab = get_active_tab(stores[i]);
      if (tab) {
        traditional = {
          tab: tab,
          id: stringify_id(tab.id),
          name: unwrap(tab.name) || unwrap(tab.title) || "",
        };
        break;
      }
    }
    if (
      state.tab_click_name &&
      Date.now() - state.tab_click_at < 15000 &&
      (!traditional ||
        normalize_tab_name(traditional.name) !==
          normalize_tab_name(state.tab_click_name))
    ) {
      var by_name = find_tab_candidate(state.tab_click_name, "");
      if (by_name) {
        return by_name;
      }
    }
    if (traditional) {
      return traditional;
    }
    if (capture.active_tab_id) {
      var by_id = find_tab_candidate("", capture.active_tab_id);
      if (by_id) {
        return by_id;
      }
    }
    return null;
  }

  function collect_feeds() {
    var info = resolve_active_tab();
    if (!info) {
      state.tab_resolved = false;
      return [];
    }
    state.tab_id = info.id || "";
    state.tab_name = info.name || "";
    state.tab_resolved = true;
    var items = collect_tab_feeds(info.tab);
    log(
      "collect tab=" +
        (info.id || "-") +
        " name=" +
        (info.name || "-") +
        " count=" +
        items.length,
    );
    return items;
  }

  function lookup_tab_name(tab_id) {
    var stores = get_pinia_stores();
    for (var i = 0; i < stores.length; i += 1) {
      var store = stores[i];
      var tab =
        get_tab(unwrap(store.tabs), tab_id) ||
        get_tab(unwrap(store.liveTabs), tab_id);
      if (tab) {
        var name = unwrap(tab.name) || unwrap(tab.title) || "";
        if (name) {
          return name;
        }
      }
    }
    return "";
  }

  function get_active_tab_id() {
    var stores = get_pinia_stores();
    for (var i = 0; i < stores.length; i += 1) {
      var tab = get_active_tab(stores[i]);
      if (tab) {
        var id = stringify_id(tab.id);
        if (id) {
          return id;
        }
      }
    }
    return "";
  }

  function select_capture_tab_id() {
    if (state.tab_resolved) {
      // 已识别当前标签页时，只使用该标签页的接口数据，避免串到其它 Tab。
      var active_id = state.tab_id || "";
      var active_bucket = capture.buckets[active_id];
      if (active_bucket && active_bucket.order.length > 0) {
        return active_id;
      }
      return "";
    }
    var candidates = [capture.active_tab_id, get_active_tab_id(), state.tab_id];
    for (var i = 0; i < candidates.length; i += 1) {
      var id = candidates[i];
      var bucket = capture.buckets[id || ""];
      if (bucket && bucket.order.length > 0) {
        return id || "";
      }
    }
    var best = "";
    var best_at = 0;
    Object.keys(capture.buckets).forEach(function (key) {
      var bucket = capture.buckets[key];
      if (bucket.order.length > 0 && bucket.updated >= best_at) {
        best = key;
        best_at = bucket.updated;
      }
    });
    return best;
  }

  function items_from_capture(tab_id) {
    var bucket = capture.buckets[tab_id || ""];
    if (!bucket || bucket.order.length === 0) {
      return [];
    }
    var tab_name = "";
    if (bucket.tab_id === "live" || bucket.tab_id.indexOf("live:") === 0) {
      tab_name = "直播回放";
    } else if (
      bucket.tab_id === "user" ||
      bucket.tab_id.indexOf("user:") === 0
    ) {
      tab_name = "作者视频";
    }
    if (!tab_name) {
      tab_name = lookup_tab_name(bucket.tab_id) || state.tab_name || "";
    }
    var items = [];
    bucket.order.forEach(function (id) {
      var feed = bucket.feeds.get(id);
      if (!feed || !is_downloadable(feed)) {
        return;
      }
      items.push(build_item(to_plain(feed), tab_name));
    });
    if (bucket.tab_id && !state.tab_id) {
      state.tab_id = bucket.tab_id;
    }
    if (tab_name) {
      state.tab_name = tab_name;
    }
    return items;
  }

  function items_from_all_capture() {
    var items = [];
    var seen = new Set();
    Object.keys(capture.buckets).forEach(function (key) {
      var bucket = capture.buckets[key];
      bucket.order.forEach(function (id) {
        if (seen.has(id)) {
          return;
        }
        seen.add(id);
        var feed = bucket.feeds.get(id);
        if (feed && is_downloadable(feed)) {
          items.push(build_item(to_plain(feed), ""));
        }
      });
    });
    return items;
  }

  function describe_stores(stores) {
    try {
      if (!stores || stores.length === 0) {
        return "0";
      }
      var parts = [String(stores.length)];
      stores.slice(0, 6).forEach(function (store) {
        var id = store && store.$id ? store.$id : "?";
        var tabs = unwrap(store && store.tabs);
        var marks = [];
        if (unwrap(store && store.flowTab)) {
          marks.push("flow");
        }
        if (tabs && typeof tabs.size === "number") {
          marks.push("tabs=" + tabs.size);
        }
        var active =
          stringify_id(unwrap(store && store.activeTabId)) ||
          stringify_id(unwrap(store && store.activeLiveTabId));
        if (active) {
          marks.push("active=" + active);
        }
        parts.push(id + "[" + marks.join(",") + "]");
      });
      return parts.join(" ");
    } catch (error) {
      return "err";
    }
  }

  function short_api(url) {
    try {
      var parsed = new URL(url, location.href);
      return parsed.pathname.slice(0, 80);
    } catch (error) {
      return String(url || "").slice(0, 80);
    }
  }

  function update_diag() {
    if (!refs.diag) {
      return;
    }
    try {
      var parts = [];
      parts.push("页面: " + location.pathname);
      parts.push("Pinia: " + describe_stores(get_pinia_stores()));
      parts.push("LiteApp API: " + describe_api());
      parts.push(
        "Tab: " +
          (state.tab_id || "-") +
          (state.tab_resolved ? "" : "(未识别)") +
          (state.tab_click_name ? " click=" + state.tab_click_name : ""),
      );
      parts.push("Store扫描: " + state.store_scan_count);
      parts.push(
        "已捕获: " +
          capture_total() +
          (capture.active_tab_id ? "（tab=" + capture.active_tab_id + "）" : ""),
      );
      parts.push("接口: " + (state.proxy_status || "未请求"));
      parts.push(
        "页面请求: " +
          capture.api_requests +
          (capture.last_api ? " " + short_api(capture.last_api) : ""),
      );
      refs.diag.textContent = parts.join("\n");
    } catch (error) {
      refs.diag.textContent = "";
    }
  }

  /**
   * 代理采集接口地址。优先使用本地 API（与下载面板一致，已验证可用），
   * 再退回页面同源路径。
   * @param {string} tab_id
   * @returns {Array<string>}
   */
  function server_feed_urls(tab_id) {
    var query = tab_id ? "?tab=" + encodeURIComponent(tab_id) : "";
    var urls = [];
    try {
      if (typeof WXEnv !== "undefined" && typeof WXEnv.get === "function") {
        var origin = WXEnv.get("apiOrigin");
        if (origin) {
          urls.push(
            String(origin).replace(/\/$/, "") +
              "/api/v1/wxchannels/feeds" +
              query,
          );
        }
      }
    } catch (error) {
      // 忽略。
    }
    urls.push("/__assets/wxchannels/feeds" + query);
    return urls;
  }

  /**
   * 从代理采集接口读取列表数据（不依赖页面 Pinia store）。
   * @param {string} tab_id
   * @returns {Promise<Array>}
   */
  async function fetch_server_feeds(tab_id) {
    var urls = server_feed_urls(tab_id);
    for (var i = 0; i < urls.length; i += 1) {
      var url = urls[i];
      var kind = i === 0 && urls.length > 1 ? "api" : "proxy";
      try {
        var response = await fetch(url, {
          credentials: kind === "api" ? "omit" : "same-origin",
          cache: "no-store",
        });
        state.proxy_status = "HTTP " + response.status + " " + kind;
        if (!response.ok) {
          log("server feeds http=" + response.status + " url=" + url);
          continue;
        }
        var payload = await response.json();
        var data =
          payload && payload.data && typeof payload.data === "object"
            ? payload.data
            : payload;
        var list = Array.isArray(data.feeds) ? data.feeds : [];
        log(
          "server feeds count=" +
            list.length +
            " total=" +
            (data.count || 0) +
            " tab=" +
            (data.tabId || "-"),
        );
        var items = [];
        list.forEach(function (raw) {
          var feed = unwrap(raw);
          if (!is_downloadable(feed)) {
            return;
          }
          items.push(build_item(to_plain(feed), ""));
        });
        return items;
      } catch (error) {
        state.proxy_status = "ERR " + (error && error.message);
        log("server feeds error " + (error && error.message) + " url=" + url);
      }
    }
    return [];
  }

  function with_last_buffer(body_text, last_buffer) {
    if (!body_text) {
      return "";
    }
    var payload = null;
    try {
      payload = JSON.parse(body_text);
    } catch (error) {
      return "";
    }
    var updated = false;
    (function walk(node, depth) {
      if (updated || !node || typeof node !== "object" || depth > 4) {
        return;
      }
      var keys = Object.keys(node);
      for (var i = 0; i < keys.length && !updated; i += 1) {
        var key = keys[i];
        var value = node[key];
        if (key === "lastBuffer" && typeof value === "string") {
          node[key] = last_buffer;
          updated = true;
          return;
        }
        walk(value, depth + 1);
      }
    })(payload, 0);
    if (!updated && payload && typeof payload === "object" && !Array.isArray(payload)) {
      // 首屏请求可能省略 lastBuffer 字段，翻页时补上。
      payload.lastBuffer = last_buffer;
      updated = true;
    }
    if (!updated) {
      return "";
    }
    try {
      return JSON.stringify(payload);
    } catch (error) {
      return "";
    }
  }

  async function replay_request(template, body) {
    try {
      var headers = {};
      Object.keys(template.headers || {}).forEach(function (key) {
        var lower = key.toLowerCase();
        if (
          lower === "content-length" ||
          lower === "host" ||
          lower === "cookie" ||
          lower === "origin" ||
          lower === "referer"
        ) {
          return;
        }
        headers[key] = template.headers[key];
      });
      if (!headers["Content-Type"] && !headers["content-type"]) {
        headers["Content-Type"] = "application/json";
      }
      var response = await fetch(template.url, {
        method: template.method || "POST",
        headers: headers,
        body: body,
        credentials: "same-origin",
      });
      if (!response.ok) {
        log("pump http=" + response.status);
        return false;
      }
      var text = await response.text();
      var added = ingest_feeds(
        {
          url: template.url,
          method: template.method || "POST",
          headers: headers,
          body: body,
        },
        text,
        response.status,
      );
      return added >= 0;
    } catch (error) {
      log("pump error " + (error && error.message));
      return false;
    }
  }

  /**
   * 复用列表接口的请求参数继续翻页，不需要用户滚动首页。
   * 接口不支持的场景会静默停止，只展示已采集到的视频。
   * @param {string} tab_id
   */
  async function pump_pages(tab_id) {
    var bucket = capture.buckets[tab_id || ""];
    if (
      state.loading_all ||
      !bucket ||
      !bucket.template ||
      !bucket.next_buffer ||
      bucket.has_more === false
    ) {
      return;
    }
    state.loading_all = true;
    update_loading_hint(bucket.order.length);
    var guard = 0;
    try {
      while (guard < 6 && state.visible) {
        if (bucket.has_more === false || !bucket.next_buffer) {
          break;
        }
        var next_body = with_last_buffer(
          bucket.template.body,
          bucket.next_buffer,
        );
        if (!next_body) {
          log("pump skip no lastBuffer field");
          break;
        }
        var before = bucket.order.length;
        var ok = await replay_request(bucket.template, next_body);
        if (!ok) {
          break;
        }
        var after = bucket.order.length;
        update_loading_hint(after);
        if (after <= before) {
          break;
        }
        guard += 1;
        refresh_items();
        await sleep(400);
      }
    } finally {
      state.loading_all = false;
      update_loading_hint();
      if (state.visible) {
        refresh_items();
      }
      log("pump done guard=" + guard + " bucket=" + bucket.order.length);
    }
  }

  function update_loading_hint(count) {
    if (!refs.loading) {
      return;
    }
    if (!state.loading_all) {
      refs.loading.style.display = "none";
      refs.loading.textContent = "";
      return;
    }
    refs.loading.style.display = "";
    refs.loading.textContent =
      "正在加载视频…" +
      (typeof count === "number" ? "（已加载 " + count + " 个）" : "");
  }

  function update_selection() {
    if (!refs.summary) {
      return;
    }
    var total = state.feeds.length;
    var selected = state.selected.size;
    var prefix = state.tab_name ? state.tab_name + " · " : "";
    refs.summary.textContent =
      prefix + "共 " + total + " 个视频，已选 " + selected + " 个";
    refs.confirm.disabled = selected === 0 || state.downloading;
    refs.confirm.textContent = state.downloading
      ? "正在创建..."
      : selected > 0
        ? "下载所选(" + selected + ")"
        : "下载所选";
    refs.select_all.checked = total > 0 && selected === total;
    refs.select_all.indeterminate = selected > 0 && selected < total;

    var rows = refs.list.querySelectorAll(".wx-batch-item");
    for (var i = 0; i < rows.length; i += 1) {
      var id = rows[i].getAttribute("data-feed-id");
      var checkbox = rows[i].querySelector(".wx-batch-checkbox");
      if (checkbox) {
        checkbox.checked = state.selected.has(id);
      }
    }
  }

  function set_selected(id, checked) {
    if (checked) {
      var item = state.feeds.find(function (entry) {
        return entry.id === id;
      });
      if (item) {
        state.selected.set(id, item.feed);
      }
    } else {
      state.selected.delete(id);
    }
    update_selection();
  }

  function create_row(item) {
    var label = document.createElement("label");
    label.className = "wx-batch-item";
    label.setAttribute("data-feed-id", item.id);

    var checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.className = "wx-batch-checkbox";
    checkbox.checked = state.selected.has(item.id);
    checkbox.addEventListener("change", function () {
      set_selected(item.id, checkbox.checked);
    });

    var cover = document.createElement("img");
    cover.className = "wx-batch-cover";
    cover.loading = "lazy";
    cover.alt = "";
    cover.referrerPolicy = "no-referrer";
    if (item.cover) {
      cover.src = item.cover;
    } else {
      cover.classList.add("wx-batch-cover--empty");
    }

    var meta = document.createElement("div");
    meta.className = "wx-batch-item-meta";

    var title = document.createElement("div");
    title.className = "wx-batch-item-title";
    title.textContent = item.title || "无标题视频";
    title.title = title.textContent;

    var sub = document.createElement("div");
    sub.className = "wx-batch-item-sub";
    var parts = [];
    if (item.author) {
      parts.push(item.author);
    }
    if (item.type === "picture") {
      parts.push("图文");
    } else if (item.duration) {
      parts.push(item.duration);
    }
    if (item.tab_name) {
      parts.push(item.tab_name);
    }
    sub.textContent = parts.join(" · ");

    meta.appendChild(title);
    meta.appendChild(sub);
    label.appendChild(checkbox);
    label.appendChild(cover);
    label.appendChild(meta);
    return label;
  }

  function render_list() {
    if (!refs.list) {
      return;
    }
    refs.list.textContent = "";
    state.feeds.forEach(function (item) {
      refs.list.appendChild(create_row(item));
    });
    var empty = state.feeds.length === 0;
    refs.list.style.display = empty ? "none" : "";
    refs.empty.style.display = empty ? "flex" : "none";
    update_diag();
    update_selection();
  }

  /**
   * 合并两个来源的视频列表，按 id 去重。
   * @param {Array} primary
   * @param {Array} secondary
   * @returns {Array}
   */
  function merge_feed_items(primary, secondary) {
    var out = [];
    var seen = new Set();
    [primary, secondary].forEach(function (list) {
      list.forEach(function (item) {
        if (seen.has(item.id)) {
          return;
        }
        seen.add(item.id);
        out.push(item);
      });
    });
    return out;
  }

  function get_api_method(name) {
    var handles = ["API", "API2", "API3", "API4", "LiveAPI"];
    try {
      for (var i = 0; i < handles.length; i += 1) {
        var api = WXU[handles[i]];
        if (api && typeof api[name] === "function") {
          return api[name].bind(api);
        }
      }
    } catch (error) {
      // 忽略。
    }
    return null;
  }

  function is_profile_page() {
    var path = location.pathname || "";
    return (
      path.indexOf("/pages/lite/profile") !== -1 ||
      path.indexOf("/web/pages/profile") !== -1
    );
  }

  function get_profile_username() {
    try {
      return new URLSearchParams(location.search).get("username") || "";
    } catch (error) {
      return "";
    }
  }

  /**
   * 读取页面上处于激活状态的 Tab 文本（如「视频」「直播回放」）。
   * @returns {string}
   */
  function get_dom_active_tab_name() {
    try {
      var list = document.querySelectorAll(
        "[role='tab'], [class*='tab'], [aria-selected]",
      );
      for (var i = 0; i < list.length && i < 200; i += 1) {
        var el = list[i];
        var cls = typeof el.className === "string" ? el.className : "";
        var selected =
          el.getAttribute("aria-selected") === "true" ||
          /(^|[\s_-])(active|selected|current|on)([\s_-]|$)/i.test(cls);
        if (!selected) {
          continue;
        }
        var text = (el.textContent || "").replace(/\s+/g, "").trim();
        if (text && text.length <= 8 && /直播|视频|作品/.test(text)) {
          return text;
        }
      }
    } catch (error) {
      // 忽略。
    }
    return "";
  }

  /**
   * 作者主页当前展示的是普通视频还是直播回放。
   * @returns {"video"|"live"}
   */
  function get_profile_mode() {
    // 点击后 DOM 的激活态可能还没更新，优先使用最近点击的 Tab 文本。
    if (state.tab_click_name) {
      return state.tab_click_name.indexOf("直播") !== -1 ? "live" : "video";
    }
    var dom_name = get_dom_active_tab_name();
    if (dom_name) {
      return dom_name.indexOf("直播") !== -1 ? "live" : "video";
    }
    return "video";
  }

  function profile_bucket_key(mode) {
    var username = get_profile_username();
    if (!username) {
      return mode === "live" ? "live" : "user";
    }
    return (mode === "live" ? "live:" : "user:") + username;
  }

  function describe_api() {
    var marks = [];
    if (get_api_method("finderUserPage")) {
      marks.push("user");
    }
    if (get_api_method("finderPcFlow")) {
      marks.push("pcFlow");
    }
    if (get_api_method("finderGetRecommend")) {
      marks.push("recommend");
    }
    if (get_api_method("finderLiveUserPage")) {
      marks.push("liveUser");
    }
    return marks.length > 0 ? marks.join(",") : "0";
  }

  function items_from_raw_feeds(feeds, tab_name) {
    var items = [];
    var seen = new Set();
    (feeds || []).forEach(function (raw) {
      var feed = unwrap(raw);
      if (!feed || !is_downloadable(feed)) {
        return;
      }
      var id = String(feed.id);
      if (seen.has(id)) {
        return;
      }
      seen.add(id);
      items.push(build_item(to_plain(feed), tab_name));
    });
    return items;
  }

  /**
   * 扫描所有 Pinia store 状态里的视频数组。
   * LiteApp 页面没有统一的 tab 结构，这里作为最后的页面内兜底。
   * @returns {Array}
   */
  function collect_store_raw_feeds() {
    var stores = get_pinia_stores();
    var out = [];
    var seen = new Set();
    var budget = { nodes: 0 };

    function walk(node, depth) {
      if (
        !node ||
        typeof node !== "object" ||
        depth > 5 ||
        budget.nodes > 12000
      ) {
        return;
      }
      budget.nodes += 1;
      if (Array.isArray(node)) {
        var all_feeds = node.length > 0;
        for (var i = 0; i < node.length; i += 1) {
          if (!is_feed_object(node[i])) {
            all_feeds = false;
            break;
          }
        }
        if (all_feeds) {
          for (var j = 0; j < node.length; j += 1) {
            var feed_id = String(node[j].id);
            if (!seen.has(feed_id)) {
              seen.add(feed_id);
              out.push(node[j]);
            }
          }
          return;
        }
        var limit = Math.min(node.length, 200);
        for (var k = 0; k < limit; k += 1) {
          walk(node[k], depth + 1);
        }
        return;
      }
      if (
        typeof node.forEach === "function" &&
        typeof node.get === "function" &&
        typeof node.size === "number"
      ) {
        node.forEach(function (value) {
          walk(value, depth + 1);
        });
        return;
      }
      var keys;
      try {
        keys = Object.keys(node);
      } catch (error) {
        return;
      }
      for (var n = 0; n < keys.length; n += 1) {
        var key = keys[n];
        if (key.charAt(0) === "$" || key.charAt(0) === "_") {
          continue;
        }
        walk(node[key], depth + 1);
      }
    }

    for (var s = 0; s < stores.length; s += 1) {
      try {
        walk(stores[s].$state || stores[s], 0);
      } catch (error) {
        // 忽略无法读取的 store。
      }
    }
    return out;
  }

  /**
   * LiteApp 作者主页的视频通过 finderUserPage 直接获取，不经过代理。
   * 打开面板时主动翻页拉取该作者的全部视频。
   * @returns {Promise<Array>}
   */
  async function load_profile_items() {
    var username = get_profile_username();
    if (!username) {
      return [];
    }
    var mode = get_profile_mode();
    var method_name = mode === "live" ? "finderLiveUserPage" : "finderUserPage";
    var fetch_method = get_api_method(method_name);
    if (typeof fetch_method !== "function") {
      log("profile api missing " + method_name);
      return [];
    }
    var bucket_key = profile_bucket_key(mode);
    var cache_key = mode + ":" + username;
    state.profile_cache = state.profile_cache || Object.create(null);
    state.profile_cache_at = state.profile_cache_at || Object.create(null);
    if (
      Object.prototype.hasOwnProperty.call(state.profile_cache, cache_key) &&
      Date.now() - (state.profile_cache_at[cache_key] || 0) < 5 * 60 * 1000
    ) {
      return state.profile_cache[cache_key];
    }
    if (state.profile_promise) {
      if (state.profile_promise_key === cache_key) {
        return state.profile_promise;
      }
      try {
        await state.profile_promise;
      } catch (error) {
        // 忽略上一个模式的结果。
      }
    }
    state.profile_promise_key = cache_key;
    state.profile_promise = (async function () {
      var next = "";
      var guard = 0;
      while (guard < 30) {
        var payload = {
          username: username,
          finderUsername: my_username || username,
          lastBuffer: next,
          needFansCount: 0,
          objectId: "0",
        };
        var result = null;
        try {
          result = await fetch_method(payload);
        } catch (error) {
          log("profile error " + (error && error.message));
          break;
        }
        if (!result || result.errCode !== 0) {
          log("profile errCode " + (result && result.errCode));
          break;
        }
        var feeds = (result.data && result.data.object) || [];
        ingest_feed_list(feeds, bucket_key);
        next = (result.data && result.data.lastBuffer) || "";
        guard += 1;
        update_loading_hint(
          capture.buckets[bucket_key]
            ? capture.buckets[bucket_key].order.length
            : 0,
        );
        if (!next || feeds.length < 15) {
          break;
        }
      }
      var items = items_from_capture(bucket_key);
      state.profile_loaded_for = cache_key;
      state.profile_items = items;
      state.profile_cache[cache_key] = items;
      state.profile_cache_at[cache_key] = Date.now();
      if (items.length > 0) {
        state.tab_name = mode === "live" ? "直播回放" : "作者视频";
      }
      log("profile feeds mode=" + mode + " count=" + items.length);
      return items;
    })();
    try {
      return await state.profile_promise;
    } finally {
      state.profile_promise = null;
      state.profile_promise_key = "";
    }
  }

  async function refresh_items() {
    var token = (state.refresh_token || 0) + 1;
    state.refresh_token = token;
    var source = "pinia";
    var profile = is_profile_page();
    var mode = profile ? get_profile_mode() : "";
    var items = [];
    var capture_tab = "";
    var capture_items = [];

    if (profile) {
      var username = get_profile_username();
      if (state.profile_username && state.profile_username !== username) {
        // 切换到另一个作者时，清除上一个作者页面的 Tab 选择。
        state.tab_click_name = "";
        state.profile_mode = "";
      }
      state.profile_username = username;
      if (state.profile_mode !== mode) {
        state.profile_mode = mode;
        state.profile_loaded_for = "";
        state.profile_items = [];
        state.profile_promise = null;
        state.profile_promise_key = "";
      }
      state.tab_resolved = true;
      state.tab_id = profile_bucket_key(mode);
      state.tab_name = mode === "live" ? "直播回放" : "作者视频";
      state.loading_all = true;
      update_loading_hint();
      try {
        items = await load_profile_items();
      } finally {
        state.loading_all = false;
        update_loading_hint();
      }
      if (token !== state.refresh_token) {
        return;
      }
      if (items.length > 0) {
        source = "profile:" + mode;
      } else {
        capture_items = items_from_capture(state.tab_id);
        if (capture_items.length > 0) {
          items = capture_items;
          source = "profile-capture:" + mode;
        }
      }
    } else {
      items = collect_feeds();
      var pinia_tab = state.tab_id || "";
      capture_tab = select_capture_tab_id();
      if (capture_tab || !state.tab_id) {
        capture_items = items_from_capture(capture_tab);
      }
      if (items.length > 0) {
        // 同一标签页时合并 Pinia 与接口采集的数据，Pinia 在前保持页面顺序。
        if (
          capture_items.length > 0 &&
          (!pinia_tab || !capture_tab || pinia_tab === capture_tab)
        ) {
          var merged = merge_feed_items(items, capture_items);
          source = merged.length > items.length ? "pinia+capture" : "pinia";
          items = merged;
        }
      } else {
        log("collect empty " + describe_stores(get_pinia_stores()));
        if (capture_items.length > 0) {
          items = capture_items;
          source = "capture:" + (capture_tab || "-");
        }
      }
    }
    if (items.length === 0 && !profile && !state.tab_resolved) {
      var store_raw = collect_store_raw_feeds();
      state.store_scan_count = store_raw.length;
      if (store_raw.length > 0) {
        items = items_from_raw_feeds(store_raw, "");
        source = "store";
        if (capture_items.length > 0) {
          items = merge_feed_items(items, capture_items);
          source = "store+capture";
        }
      }
    }
    if (items.length === 0 && !profile) {
      source = "proxy";
      var server_items = await fetch_server_feeds(
        state.tab_id || get_active_tab_id() || "",
      );
      if (token !== state.refresh_token) {
        return;
      }
      items = server_items;
    }
    if (
      items.length === 0 &&
      !profile &&
      !state.tab_resolved &&
      !state.tab_id &&
      !capture.active_tab_id
    ) {
      items = items_from_all_capture();
      if (items.length > 0) {
        source = "capture:*";
        if (!state.tab_name) {
          state.tab_name = "已加载";
        }
      }
    }
    if (token !== state.refresh_token) {
      return;
    }
    state.feeds = items;
    log("refresh list source=" + source + " count=" + state.feeds.length);
    var valid_ids = new Set(
      state.feeds.map(function (item) {
        return String(item.id);
      }),
    );
    state.selected.forEach(function (_, id) {
      if (!valid_ids.has(String(id))) {
        state.selected.delete(id);
      }
    });
    render_list();
  }

  function open_panel() {
    ensure_panel();
    state.last_active_tab_id = get_active_tab_id();
    state.visible = true;
    refs.mask.classList.add("is-visible");
    refresh_items();
    setTimeout(function () {
      if (!state.visible) {
        return;
      }
      pump_pages(select_capture_tab_id());
    }, 500);
    setTimeout(function () {
      if (state.visible) {
        refresh_items();
      }
    }, 2000);
    log(
      "open panel pinia=" +
        (state.last_active_tab_id || "-") +
        " capture=" +
        (select_capture_tab_id() || "-") +
        " captured=" +
        capture_total(),
    );
  }

  function close_panel() {
    state.visible = false;
    if (refs.mask) {
      refs.mask.classList.remove("is-visible");
    }
  }

  async function download_selected() {
    if (state.downloading) {
      return;
    }
    var feeds = Array.from(state.selected.values());
    if (feeds.length === 0) {
      return;
    }
    if (typeof WXU === "undefined") {
      return;
    }
    if (!WXU.downloader || typeof WXU.downloader.create !== "function") {
      WXU.error({
        msg: "下载服务尚未就绪，请稍后重试",
        source: "channels.batch.js",
      });
      return;
    }
    state.downloading = true;
    update_selection();
    try {
      var result = await WXU.downloader.create(feeds, {
        platform: "wxchannels",
        ignore_live_feed: true,
      });
      var err = result && result[0];
      var data = result && result[1];
      if (err) {
        WXU.error({
          msg: "创建下载任务失败：" + (err.message || err),
          source: "channels.batch.js",
        });
        return;
      }
      if (data && data.skipped) {
        // 重复任务会弹出下载器面板中的确认对话框。
        close_panel();
        return;
      }
      var count =
        data && Array.isArray(data.ids) ? data.ids.length : feeds.length;
      WXU.toast("已创建 " + count + " 个下载任务");
      close_panel();
      if (WXU.downloader && typeof WXU.downloader.show === "function") {
        WXU.downloader.show();
      }
    } catch (error) {
      WXU.error({
        msg: "创建下载任务失败：" + (error && error.message ? error.message : error),
        source: "channels.batch.js",
      });
    } finally {
      state.downloading = false;
      update_selection();
    }
  }

  function ensure_panel() {
    if (refs.mask) {
      return;
    }
    var mask = document.createElement("div");
    mask.className = "wx-batch-mask";
    mask.setAttribute("data-n", "wx-batch-mask");
    mask.innerHTML = `
      <div class="wx-batch-dialog" role="dialog" aria-modal="true" aria-label="批量下载">
        <div class="wx-batch-header">
          <div class="wx-batch-title">批量下载</div>
          <button type="button" class="wx-batch-close" aria-label="关闭">×</button>
        </div>
        <div class="wx-batch-toolbar">
          <label class="wx-batch-select-all-label">
            <input type="checkbox" class="wx-batch-select-all">
            <span>全选</span>
          </label>
          <span class="wx-batch-summary">共 0 个视频，已选 0 个</span>
          <span class="wx-batch-loading" style="display: none;"></span>
          <button type="button" class="wx-batch-refresh weui-btn weui-btn_default weui-btn_mini">刷新列表</button>
        </div>
        <div class="wx-batch-list"></div>
        <div class="wx-batch-empty">
          <div class="wx-batch-empty-title">当前标签页暂无可下载视频</div>
          <div class="wx-batch-empty-desc">当前页面没有可下载的视频，或列表尚未加载完成。作者主页会自动加载该作者的全部视频；首页请先切换到目标标签页再打开面板。直播中或加载中的内容会被忽略。</div>
          <div class="wx-batch-diag"></div>
        </div>
        <div class="wx-batch-footer">
          <button type="button" class="wx-batch-cancel weui-btn weui-btn_default weui-btn_mini">取消</button>
          <button type="button" class="wx-batch-confirm weui-btn weui-btn_primary weui-btn_mini" disabled>下载所选</button>
        </div>
      </div>`;
    document.body.appendChild(mask);

    refs.mask = mask;
    refs.list = mask.querySelector(".wx-batch-list");
    refs.empty = mask.querySelector(".wx-batch-empty");
    refs.summary = mask.querySelector(".wx-batch-summary");
    refs.loading = mask.querySelector(".wx-batch-loading");
    refs.select_all = mask.querySelector(".wx-batch-select-all");
    refs.confirm = mask.querySelector(".wx-batch-confirm");
    refs.diag = mask.querySelector(".wx-batch-diag");

    mask.addEventListener("click", function (event) {
      if (event.target === mask) {
        close_panel();
      }
    });
    mask.querySelector(".wx-batch-close").addEventListener("click", close_panel);
    mask.querySelector(".wx-batch-cancel").addEventListener("click", close_panel);
    mask
      .querySelector(".wx-batch-refresh")
      .addEventListener("click", refresh_items);
    refs.confirm.addEventListener("click", download_selected);
    refs.select_all.addEventListener("change", function () {
      if (refs.select_all.checked) {
        state.feeds.forEach(function (item) {
          state.selected.set(item.id, item.feed);
        });
      } else {
        state.selected.clear();
      }
      update_selection();
    });

    document.addEventListener("keydown", function (event) {
      if (event.key === "Escape" && state.visible) {
        close_panel();
      }
    });
  }

  /**
   * 复用单个视频下载按钮的结构（op-item + op-icon + op-text）构建批量按钮。
   * @param {string} extra_class
   * @returns {HTMLElement|null}
   */
  function build_batch_op_btn(extra_class) {
    var $btn = null;
    try {
      $btn = Icons.download_btn2();
    } catch (error) {
      $btn = null;
    }
    if (!$btn) {
      return null;
    }
    $btn.classList.add("wx-batch-op-btn");
    if (extra_class) {
      $btn.classList.add(extra_class);
    }
    var $text = $btn.querySelector(".op-text");
    if ($text) {
      $text.textContent = "批量下载";
    }
    $btn.setAttribute("role", "button");
    $btn.setAttribute("aria-label", "批量下载");
    $btn.style.pointerEvents = "auto";
    $btn.addEventListener("click", function (event) {
      event.preventDefault();
      event.stopPropagation();
      open_panel();
    });
    return $btn;
  }

  function ensure_fab() {
    if (state.inline_mounted) {
      return;
    }
    if (!document.body || document.querySelector(".wx-batch-fab")) {
      return;
    }
    var $wrapper = document.createElement("div");
    $wrapper.className = "wx-batch-fab";
    $wrapper.setAttribute("data-n", "wx-batch-fab");
    var $btn = build_batch_op_btn();
    if (!$btn) {
      return;
    }
    $wrapper.appendChild($btn);
    document.body.appendChild($wrapper);
    log("fab inserted");
  }

  function remove_fab() {
    var fab = document.querySelector(".wx-batch-fab");
    if (fab && fab.parentElement) {
      fab.parentElement.removeChild(fab);
    }
  }

  /**
   * 找到视频号原生的「关注」按钮（详情页作者区等）。
   * @returns {HTMLElement|null}
   */
  function find_follow_btn() {
    var list = document.querySelectorAll(
      ".follow-btn, [class*='follow-btn'], [class*='followBtn']",
    );
    for (var i = 0; i < list.length; i += 1) {
      var el = list[i];
      if (!el || el.classList.contains("wx-batch-inline-btn")) {
        continue;
      }
      var rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        return el;
      }
    }
    return null;
  }

  /**
   * 把批量下载按钮插到原生关注按钮右侧，样式与单个视频下载按钮一致。
   * @param {HTMLElement} follow_btn
   */
  function insert_inline_btn(follow_btn) {
    var parent = follow_btn.parentElement;
    if (!parent) {
      return false;
    }
    if (parent.querySelector(".wx-batch-inline-btn")) {
      state.inline_mounted = true;
      remove_fab();
      return true;
    }
    var $btn = build_batch_op_btn("wx-batch-inline-btn");
    if (!$btn) {
      return false;
    }
    follow_btn.insertAdjacentElement("afterend", $btn);
    state.inline_mounted = true;
    remove_fab();
    log("inline button inserted");
    return true;
  }

  /**
   * 从点击目标向上查找标签页元素，返回其文本（如「视频」「直播回放」）。
   * @param {EventTarget} target
   * @returns {string}
   */
  function detect_tab_label(target) {
    var el = target;
    for (var depth = 0; el && depth < 5; depth += 1, el = el.parentElement) {
      if (!el || el.nodeType !== 1) {
        continue;
      }
      var cls = typeof el.className === "string" ? el.className : "";
      var role = el.getAttribute ? el.getAttribute("role") || "" : "";
      var tag = el.tagName ? String(el.tagName).toLowerCase() : "";
      if (
        role === "tab" ||
        /(^|[\s_-])tabs?([\s_-]|$)/i.test(cls) ||
        tag.indexOf("tab") !== -1 ||
        (el.getAttribute && el.getAttribute("aria-selected") !== null)
      ) {
        var text = (el.textContent || "").replace(/\s+/g, "").trim();
        if (text && text.length <= 8 && /直播|视频|作品/.test(text)) {
          return text;
        }
      }
    }
    return "";
  }

  function install_tab_click_listener() {
    if (typeof document === "undefined" || document.__wx_batch_tab_clicked) {
      return;
    }
    document.__wx_batch_tab_clicked = true;
    document.addEventListener(
      "click",
      function (event) {
        var label = detect_tab_label(event.target);
        if (!label) {
          return;
        }
        state.tab_click_name = label;
        state.tab_click_at = Date.now();
        log("tab click " + label);
        // 立即切换列表，避免继续显示上一个 Tab 的视频。
        if (state.visible) {
          state.feeds = [];
          render_list();
          refresh_items();
        }
      },
      true,
    );
  }

  install_tab_click_listener();

  /**
   * 优先跟随原生关注按钮；找不到时保留右下角悬浮按钮。
   */
  function sync_entry() {
    if (!document.body) {
      return;
    }
    // 面板打开时若用户切换了标签页，自动刷新为当前标签页的视频。
    if (
      state.visible &&
      refs.mask &&
      refs.mask.classList.contains("is-visible")
    ) {
      var active_tab_id = get_active_tab_id();
      if (active_tab_id && active_tab_id !== state.last_active_tab_id) {
        state.last_active_tab_id = active_tab_id;
        refresh_items().then(function () {
          if (state.visible) {
            pump_pages(select_capture_tab_id());
          }
        });
      }
    }
    // 列表为空时持续尝试补数据，避免因页面结构差异一直空列表。
    if (state.visible && state.feeds.length === 0 && !state.loading_all) {
      var now = Date.now();
      if (!state.last_empty_refresh || now - state.last_empty_refresh > 4000) {
        state.last_empty_refresh = now;
        refresh_items();
      }
    }
    var existing = document.querySelector(".wx-batch-inline-btn");
    if (existing && existing.isConnected) {
      state.inline_mounted = true;
      remove_fab();
      return;
    }
    state.inline_mounted = false;
    var follow_btn = find_follow_btn();
    if (follow_btn && insert_inline_btn(follow_btn)) {
      return;
    }
    ensure_fab();
  }

  sync_entry();
  setInterval(sync_entry, 1500);
})();