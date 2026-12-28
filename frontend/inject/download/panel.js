/// <reference path="../utils.js" />
/// <reference path="model.js" />
/// <reference path="view.js" />
/**
 * @file Download manager popup panel entry
 */
function DownloaderConnectionStatusDot(props) {
  return View(
    {
      style: computed(props.connected, (connected) => ({
        position: "absolute",
        top: "-2px",
        right: "-2px",
        width: "6px",
        height: "6px",
        "border-radius": "9999px",
        "background-color": connected ? "#22c55e" : "#ef4444",
        "box-sizing": "border-box",
      })),
      attributes: {
        "data-n": "download-panel-connection-status",
        title: computed(props.connected, (connected) =>
          connected ? "WebSocket 已连接" : "WebSocket 已断开",
        ),
        "aria-label": computed(props.connected, (connected) =>
          connected ? "WebSocket 已连接" : "WebSocket 已断开",
        ),
      },
    },
    [],
  );
}

function DownloaderEntry(props) {
  const vm$ =
    typeof __d_vm$ !== undefined ? __d_vm$ : DownloaderPanelViewModel({});
  return Fragment({}, [
    Popover(
      {
        store: props.popover$,
        content: [
          DownloaderPanelView({
            store: vm$,
          }),
        ],
      },
      [
        View(
          {
            class: "download-panel-entry",
            attributes: { "data-n": "download-panel-entry" },
          },
          [
            View(
              {
                class: "download-panel-trigger",
                attributes: {
                  "data-n": "download-panel-trigger",
                  "aria-label": "下载面板",
                },
                onMounted() {
                  vm$.methods.connect().catch(() => {});
                  if (typeof props.onMounted === "function") {
                    props.onMounted(vm$);
                  }
                },
              },
              [
                Timeless.Icon({
                  name: "download",
                  size: 20,
                  class: "h-full w-full",
                }),
                DownloaderConnectionStatusDot({
                  connected: vm$.state.websocket_connected,
                }),
              ],
            ),
          ],
        ),
      ],
    ),
    TaskDeleteConfirmDialog({
      store: vm$,
    }),
    ClearTasksConfirmDialog({
      store: vm$,
    }),
    // SingleOverwriteDownloadConfirmDialog({
    //   store: vm$,
    // }),
    BatchOverwriteDownloadConfirmDialog({
      store: vm$,
    }),
    OverwriteDownloadConfirmDialog({
      store: vm$,
    }),
  ]);
}

(() => {
  const popover$ = new Timeless.vm.PopoverCore({
    offsetY: 4,
    destroyOnClose: false,
  });
  WXU.downloader.show = function () {
    popover$.show();
  };
  WXU.downloader.hide = function () {
    popover$.hide();
  };
  WXU.downloader.toggle = function () {
    popover$.toggle();
  };
  function insert_downloader($wrap, $trigger, $before = $wrap.firstChild) {
    $wrap.insertBefore($trigger, $before);
    Timeless.DOM.render(
      DownloaderEntry({
        popover$,
        onMounted(vm$) {
          WXU.downloader.create = function (feeds, opt) {
            return vm$.methods.createDownloadTask(feeds, opt);
          };
          WXU.downloader.browse = function (feeds, opt) {
            return vm$.methods.createBrowseHistories(feeds, opt);
          };
        },
      }),
      $trigger,
    );
  }
  let mounted = false;
  const profile_page = window.location.pathname === "/web/pages/profile";
  if (profile_page || window.__wxchannels_liteapp_rewrite__) {
    WXU.observe_node({
      selector: ".page-profile",
      container: "#app",
      onOk() {
        var $page = document.querySelector(".page-profile");
        if (mounted || !$page) {
          return;
        }
        var $box = $page;
        var $btn_wrap = document.createElement("div");
        $btn_wrap.className = "download-panel-trigger-container";
        $btn_wrap.setAttribute("data-n", "download-panel-trigger-container");
        $btn_wrap.style.cssText =
          "z-index: 999; position: fixed; right: 40px; top: 36px;";
        insert_downloader($box, $btn_wrap);
        mounted = true;
      },
    });
    if (profile_page) return;
  }
  WXU.log
    .Info()
    .Str("file", "/download/panel.js")
    .Msg("before observer .home-header");
  WXU.observe_node({
    selector: ".home-header",
    container: "#app",
    onOk() {
      var $header = document.querySelector(".home-header");
      WXU.log
        .Info()
        .Str("file", "/download/panel.js")
        .Bool("$header", !!$header)
        .Bool("mounted", !!mounted)
        .Msg("in observer callback");
      if (mounted || !$header) {
        return;
      }
      var $search_bar = $header.querySelector(".search-bar");
      var $box = $search_bar
        ? $search_bar.parentElement
        : $header.querySelector(".min-w-6.justify-end") || $header.lastElementChild;
      if (!$box) return;
      var $download_panel_button = Icons.download_btn7();
      WXU.log
        .Info()
        .Str("file", "/download/panel.js:124")
        .Msg("before insert_downloader");
      // Search and user can share the same action container. Anchor to search
      // so the order stays search, download, user in both header layouts.
      insert_downloader(
        $box,
        $download_panel_button,
        $search_bar ? $search_bar.nextSibling : $box.firstChild,
      );
      mounted = true;
    },
  });
})();
