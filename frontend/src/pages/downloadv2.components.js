import {
  resource_file_icon,
  format_file_size,
  build_resource_tree,
  count_tree_files,
  count_tree_children,
  assign_tree_paths,
  clone_tree_nodes,
  flatten_tree,
  tree_compare,
  mounted_element,
} from "@/components/tree.js";
import { format_time } from "@/utils.js";

import {
  format_download_percent,
  format_download_size,
  format_download_speed,
  is_download_open_external,
  is_download_waiting_status,
  normalize_download_status,
} from "./downloadv2.model.js";

const OVERWRITE_ACTION_ITEMS = [
  {
    value: "overwrite",
    label: "覆盖",
    description: "删除已有任务和文件后重新创建",
    icon: "refresh-cw",
  },
  {
    value: "skip",
    label: "跳过",
    description: "保留已有任务，不创建当前任务",
    icon: "corner-down-right",
  },
  {
    value: "duplicate",
    label: "重复",
    description: "保留已有任务，再创建一份",
    icon: "copy",
  },
];

function task_value(task_) {
  return task_ && task_.value !== undefined ? task_.value : task_;
}

function task_files(raw) {
  if (!raw || typeof raw !== "object") return [];
  if (Array.isArray(raw.files)) return raw.files;
  return Array.isArray(raw.resources) ? raw.resources : [];
}

function format_progress_text(percent) {
  const value = Number(percent);
  if (!Number.isFinite(value)) return "0";
  return String(Math.round(Math.max(0, Math.min(100, value))));
}

function is_live_stream_task(raw) {
  return task_files(raw).some((file) => {
    if (!file) return false;
    return [file.type, file.resource_type].some((type) => {
      return String(type || "").toUpperCase() === "STREAM";
    });
  });
}

function task_has_content(raw) {
  if (!raw || typeof raw !== "object") return false;
  const content_id = raw.content_id ?? raw.contentId ?? raw.ContentID;
  if (content_id === undefined || content_id === null) return false;
  return String(content_id).trim() !== "";
}

function DownloadV2ActionButton(props) {
  const { attributes, icon, iconSize: icon_size, label, store, title } = props;
  const semantic_name = props.name || "download-action";
  return Button(
    {
      store,
      class: "dm-button--toolbar",
      attributes: {
        n: semantic_name,
        type: "button",
        title: title || "",
        ...(attributes || {}),
      },
      prefix: icon
        ? Timeless.Icon({
            name: icon,
            size: icon_size || 16,
            attributes: { n: `${semantic_name}-icon` },
          })
        : null,
    },
    typeof label !== "undefined" ? [label] : [],
  );
}

function DownloadV2Number(props = {}) {
  const {
    attributes,
    characterWidth: character_width = "0.65em",
    class: extra_class,
    decimalWidth: decimal_width = "0.3em",
    number,
    separatorWidth: separator_width = "0.4em",
    spaceWidth: space_width = "0.25em",
    value: provided_value,
  } = props;
  const value = provided_value === undefined ? number : provided_value;
  const to_characters = (current_value) =>
    Array.from(current_value == null ? "" : String(current_value)).map(
      (character, index) => ({ key: `${index}:${character}`, character }),
    );
  const characters =
    value && value.__is_ref
      ? computed(value, to_characters)
      : to_characters(value);

  return View(
    {
      class: ["inline-flex items-center whitespace-nowrap", extra_class].filter(Boolean).join(" "),
      attributes: attributes || {},
    },
    [
      For({
        key: "key",
        each: characters,
        render(item) {
          let width = character_width;
          if (item.character === ".") width = decimal_width;
          else if (/\s/.test(item.character)) width = space_width;
          else if (item.character === "/") width = separator_width;
          return View(
            {
              class: "inline-flex shrink-0 items-center justify-center text-center",
              style: {
                width,
                "min-width": width,
                "flex-basis": width,
              },
            },
            [item.character],
          );
        },
      }),
    ],
  );
}

function DownloadV2InfinityIcon(props = {}) {
  const { size = 14 } = props;
  return SVG.SVG(
    {
      class: "block shrink-0",
      attributes: {
        width: String(size),
        height: String(size),
        xmlns: "http://www.w3.org/2000/svg",
        viewBox: "0 0 24 24",
        fill: "none",
        stroke: "currentColor",
        "stroke-width": "2",
        "stroke-linecap": "round",
        "stroke-linejoin": "round",
        "aria-hidden": "true",
      },
    },
    [
      SVG.Path({
        attributes: {
          d: "M6 16c5 0 7-8 12-8a4 4 0 0 1 0 8c-5 0-7-8-12-8a4 4 0 1 0 0 8",
        },
      }),
    ],
  );
}

function DownloadV2Skeleton(props = {}) {
  const { attributes, class: extra_class } = props;
  return View({
    class: ["relative block overflow-hidden bg-skeleton-bg [&::after]:content-[\"\"] [&::after]:absolute [&::after]:inset-0 [&::after]:transform-[translateX(-100%)] [&::after]:bg-[linear-gradient(_90deg,_transparent,_var(--dm-skeleton-highlight),_transparent_)] [&::after]:animation-[dm-skeleton-shimmer_1.2s_ease-in-out_infinite]", extra_class].filter(Boolean).join(" "),
    attributes: attributes || {},
  });
}

function DownloadV2TaskState(task$) {
  return combine(
    {
      status: task$.state.status,
      progress: task$.state.progress,
      error: task$.state.error,
      raw: task$.state.raw,
    },
    (source) => {
      const raw = source.raw || {};
      const progress = source.progress || {};
      const percent = format_download_percent({ progress });
      const is_live_stream = is_live_stream_task(raw);
      const status = normalize_download_status(source.status);
      const is_paused = status === "pause";
      const is_running = status === "running";
      const is_failed = status === "error";
      const is_pending = is_download_waiting_status(status);
      const is_completed =
        status === "done" ||
        (percent === 100 &&
          !is_running &&
          !is_failed &&
          !is_paused &&
          !is_pending);
      const files = task_files(raw);
      const deleted_file_count = files.filter((file) => {
        return String((file && file.status) || "").toLowerCase() === "deleted";
      }).length;
      const has_deleted_files = deleted_file_count > 0;
      const all_files_deleted =
        files.length > 0 && deleted_file_count === files.length;
      const files_downloaded_size = files.reduce(
        (sum, file) => sum + (Number(file && file.downloaded) || 0),
        0,
      );
      const files_total_size = files.reduce(
        (sum, file) => sum + (Number(file && file.size) || 0),
        0,
      );
      const downloaded_size = Math.max(
        files_downloaded_size,
        Number(progress.downloaded) || 0,
      );
      const total_size = Math.max(
        files_total_size,
        Number(progress.total) || 0,
      );
      let status_text = source.status || "";
      let status_color = "var(--dm-color-text-secondary)";
      let error_text = "";
      let progress_text = "";
      let speed_text = "";

      if (is_running) {
        speed_text = format_download_speed(progress.speed);
        status_text = "下载中";
        progress_text = is_live_stream ? "" : format_progress_text(percent);
        status_color = "var(--dm-color-primary)";
      } else if (is_completed) {
        status_text = has_deleted_files
          ? all_files_deleted
            ? "文件已删除"
            : "部分文件已删除"
          : "已完成";
        status_color = has_deleted_files
          ? "var(--dm-color-danger)"
          : "var(--dm-color-success)";
      } else if (is_failed) {
        status_text = "失败";
        error_text =
          (source.error && (source.error.message || String(source.error))) ||
          raw.error ||
          raw.error_message ||
          raw._errMsg ||
          "下载失败";
        status_color = "var(--dm-color-danger)";
      } else if (is_pending) {
        status_text = "等待中...";
      } else if (is_paused) {
        status_text = is_live_stream ? "录制已中断" : "已暂停";
        status_color = "var(--dm-color-warning)";
        progress_text = is_live_stream ? "" : format_progress_text(percent);
      }

      return {
        percent,
        is_live_stream,
        is_completed,
        is_paused,
        is_running,
        is_failed,
        is_pending,
        status_text,
        status_color,
        error_text,
        progress_text,
        speed_text,
        downloaded_size_text: format_download_size(downloaded_size),
        total_size_text: format_download_size(total_size),
      };
    },
  );
}

function DownloadV2TaskCover(props) {
  const { state: state_, store: vm$, task: task$ } = props;
  const raw_ = task$.state.raw;
  const progress = Show({
    when: computed(
      state_,
      (state) => !state.is_live_stream && (state.is_running || state.is_paused),
    ),
    ok() {
      return View(
        {
          class: "absolute inset-0 z-2 grid place-items-center text-color-text-primary text-xl font-750 leading-1 pointer-events-none text-shadow-[0_0_2px_var(--dm-color-bg-surface),_0_1px_4px_var(--dm-color-scrim)]",
          attributes: { n: "download-task-cover-progress" },
        },
        [
          DownloadV2Number({
            value: computed(state_, (state) => state.progress_text),
          }),
        ],
      );
    },
  });
  const fallback = () =>
    View({
      class: "group-dl-page-task-cover w-control-height-lg h-control-height-lg flex-[0_0_auto] object-cover transition-[opacity_var(--dm-duration-slow)_var(--dm-ease-standard)] mr-3 flex items-center justify-center rounded-content bg-color-bg-subtle text-color-text-secondary",
      attributes: {
        n: "download-task-cover-fallback",
        "aria-hidden": "true",
      },
    });

  return Show({
    when: computed(raw_, (raw) => Boolean(vm$.methods.taskCoverURL(raw))),
    ok() {
      return View(
        {
          class: "w-control-height-lg h-control-height-lg flex-[0_0_auto] relative mr-3 rounded-content overflow-hidden bg-color-bg-subtle [&_.group-dl-page-task-cover]:absolute [&_.group-dl-page-task-cover]:inset-0 [&_.group-dl-page-task-cover]:mr-0",
          attributes: { n: "download-task-cover-wrap" },
        },
        [
          fallback(),
          LazyImg({
            class: "group-dl-page-task-cover w-control-height-lg h-control-height-lg flex-[0_0_auto] block object-cover transition-[opacity_var(--dm-duration-slow)_var(--dm-ease-standard)]",
            src: computed(raw_, vm$.methods.taskCoverURL),
            alt: task$.state.name,
            attributes: {
              n: "download-task-cover-image",
              loading: "lazy",
              referrerpolicy: "no-referrer",
            },
          }),
          progress,
        ],
      );
    },
  });
}

function DownloadV2TaskActionButton(props) {
  const { name, onClick: on_click, title } = props;
  return TextButton(
    {
      attributes: {
        n: `download-task-action-${name}`,
        type: "button",
        title: title || "",
        "aria-label": title || "",
      },
      onClick: on_click,
    },
    [title],
  );
}

export function DownloadV2TaskActions(props) {
  const { store: vm$, task: task$ } = props;
  const state_ = DownloadV2TaskState(task$);
  const is_open_external = is_download_open_external();

  return [
    DownloadV2TaskActionButton({
      name: "detail",
      title: "详情",
      onClick() {
        vm$.methods.requestTaskDetail(task$);
      },
    }),
    Show({
      when: computed(state_, (state) => state.is_failed),
      ok: () => DownloadV2TaskActionButton({
        name: "edit",
        title: "编辑",
        onClick() { vm$.methods.requestTaskDetail(task$, true); },
      }),
    }),
    Match({
      when: computed(state_, (state) => {
        if (state.is_completed) return 1;
        if (state.is_running) return 2;
        if (state.is_paused) return 3;
        if (state.is_failed) return 4;
        return 0;
      }),
      cases: {
        0() {
          return DownloadV2TaskActionButton({
            name: "start",
            title: "开始",
            onClick() {
              vm$.methods.startTask(task$);
            },
          });
        },
        1() {
          if (!vm$.methods.canShowFile() && !is_open_external) return null;
          return DownloadV2TaskActionButton({
            name: "open",
            title: is_open_external ? "打开链接" : "打开文件夹",
            onClick() {
              vm$.methods.openTask(task$);
            },
          });
        },
        2() {
          return DownloadV2TaskActionButton({
            name: "pause",
            title: computed(state_, (state) =>
              state.is_live_stream ? "停止录制" : "暂停",
            ),
            onClick() {
              vm$.methods.pauseTask(task$, {
                liveStream: state_.value.is_live_stream,
              });
            },
          });
        },
        3() {
          return DownloadV2TaskActionButton({
            name: "resume",
            title: state_.value.is_live_stream ? "恢复录制" : "继续",
            onClick() {
              vm$.methods.resumeTask(task$);
            },
          });
        },
        4() {
          return DownloadV2TaskActionButton({
            name: "retry",
            title: "重试",
            onClick() {
              vm$.methods.retryTask(task$);
            },
          });
        },
      },
    }),
    DownloadV2TaskActionButton({
      name: "delete",
      title: "删除",
      onClick() {
        vm$.methods.requestDeleteTask(task$);
      },
    }),
  ];
}

export function DownloadV2TaskMain(props) {
  const { store: vm$ } = props;
  const task$ = task_value(props.task);
  const state_ = DownloadV2TaskState(task$);

  return [
    DownloadV2TaskCover({ task: task$, state: state_, store: vm$ }),
    View(
      {
        class: "min-w-0 flex-1 flex flex-col",
        attributes: { n: "download-task-info" },
      },
      [
        View(
          {
            class: "min-w-0 flex items-center gap-1-5",
            attributes: { n: "download-task-title-line" },
          },
          [
            View(
              {
                as: "button",
                class: "min-w-0 p-0 overflow-hidden text-color-text-primary [font-family:inherit] text-base font-620 leading-20px text-left text-ellipsis bg-transparent border-0 cursor-pointer whitespace-nowrap",
                attributes: {
                  n: "download-task-preview-trigger",
                  type: "button",
                  title: task$.state.name,
                },
                onClick() {
                  vm$.methods.requestTaskPreview(task$);
                },
              },
              [computed(task$.state.name, (name) => name || "未命名任务")],
            ),
            Show({
              when: computed(state_, (state) => state.is_live_stream),
              ok() {
                return Tag(
                  {
                    class: "flex-[0_0_auto] border-[var(--dm-border-width)_solid_var(--dm-color-danger-border)] bg-color-danger-soft text-color-danger",
                    attributes: { n: "download-task-live-badge" },
                  },
                  ["流媒体"],
                );
              },
            }),
            Show({
              when: computed(task$.state.raw, (raw) => !task_has_content(raw)),
              ok() {
                return Tag(
                  {
                    class: "flex-[0_0_auto]",
                    variant: "warning",
                    attributes: {
                      n: "download-task-missing-detail-badge",
                      title: "该下载任务没有关联内容详情",
                    },
                  },
                  ["缺少详情"],
                );
              },
            }),
          ],
        ),
        View(
          {
            class: "min-w-0 mt-1 flex items-center gap-1 overflow-hidden text-color-text-secondary text-sm leading-18px text-ellipsis whitespace-nowrap",
            attributes: { n: "download-task-description" },
          },
          [
            Show({
              when: computed(state_, (state) => state.is_failed),
              ok() {
                return View(
                  {
                    as: "button",
                    class: "flex-[0_0_auto] p-0 border-0 bg-transparent text-color-danger [font-family:inherit] text-sm leading-18px cursor-pointer hover:text-decoration-underline dm-focus-ring",
                    attributes: {
                      n: "download-task-status",
                      type: "button",
                      title: "查看错误原因",
                      "aria-label": "失败，查看错误原因",
                      "aria-haspopup": "dialog",
                    },
                    onClick(event) {
                      event?.stopPropagation?.();
                      vm$.methods.requestTaskError(state_.value.error_text);
                    },
                  },
                  ["失败"],
                );
              },
              else() {
                return View(
                  {
                    class: "flex-[0_0_auto]",
                    style: computed(state_, (state) => ({
                      color: state.status_color,
                    })),
                    attributes: { n: "download-task-status" },
                  },
                  [computed(state_, (state) => state.status_text)],
                );
              },
            }),
            "·",
            Show({
              when: computed(state_, (state) => state.is_completed),
              ok() {
                return DownloadV2Number({
                  value: computed(state_, (state) => state.total_size_text),
                });
              },
              else() {
                return [
                  DownloadV2Number({
                    value: computed(
                      state_,
                      (state) => `${state.downloaded_size_text} /`,
                    ),
                  }),
                  Show({
                    when: computed(state_, (state) => state.is_live_stream),
                    ok() {
                      return DownloadV2InfinityIcon({ size: 14 });
                    },
                    else() {
                      return DownloadV2Number({
                        value: computed(
                          state_,
                          (state) => state.total_size_text,
                        ),
                      });
                    },
                  }),
                ];
              },
            }),
            Show({
              when: computed(
                state_,
                (state) => state.is_running && Boolean(state.speed_text),
              ),
              ok() {
                return [
                  "·",
                  DownloadV2Number({
                    value: computed(state_, (state) => state.speed_text),
                  }),
                ];
              },
            }),
          ],
        ),
      ],
    ),
  ];
}

export function TaskDetailDialog(props) {
  const { store: vm$ } = props;
  return Dialog(
    {
      store: vm$.ui.taskDetailDialog$,
      class: "dm-dialog--wide",
      attributes: { n: "download-task-detail-dialog" },
    },
    () => [DialogBody(
      { class: "grid gap-4", attributes: { n: "download-task-detail-body" } },
      [
        Show({
          when: vm$.state.task_detail_loading,
          ok: () => View({ attributes: { n: "download-task-detail-loading", role: "status" } }, ["正在加载任务详情…"]),
        }),
        Show({
          when: vm$.state.task_detail_error,
          ok: () => View({ class: "text-color-danger word-break-break-all", attributes: { n: "download-task-detail-error", role: "alert" } }, [vm$.state.task_detail_error]),
        }),
        Show({
          when: vm$.state.task_detail,
          ok() {
            return [
              ...[
                ["name", "任务名称", computed(vm$.state.task_detail, (task) => task?.name || "未命名任务")],
                ["id", "任务 ID", computed(vm$.state.task_detail, (task) => task?.id)],
                ["platform", "平台", computed(vm$.state.task_detail, (task) => task?.platform_id || "—")],
                ["status", "状态", vm$.state.task_detail_status],
                ["error", "错误信息", computed(vm$.state.task_detail, (task) => task?.error || "—")],
                ["size", "总大小", computed(vm$.state.task_detail, (task) => format_download_size(task?.size))],
                ["created-at", "下载时间", computed(vm$.state.task_detail, (task) => format_time(task?.created_at))],
              ].map(([name, label, value]) => View(
                { class: "min-w-0 word-break-break-all", attributes: { n: `download-task-detail-${name}` } },
                [View({ as: "span", class: "text-color-text-secondary", attributes: { n: `download-task-detail-${name}-label` } }, [`${label}：`]), value],
              )),
              Show({
                when: vm$.state.task_detail_editing,
                ok() {
                  return [
                    View({ class: "text-color-text-secondary text-sm", attributes: { n: "download-task-edit-hint" } }, ["修改任务名称和下载链接，保存后点击重试重新下载。"]),
                    View({ as: "label", attributes: { n: "download-task-edit-name-label", for: "download-task-edit-name" } }, ["任务名称"]),
                    Input({ store: vm$.ui.input_task_detail_name$, attributes: { n: "download-task-edit-name", id: "download-task-edit-name", "aria-label": "任务名称" } }),
                    View({ class: "font-semibold", attributes: { n: "download-task-edit-links-heading" } }, ["下载链接"]),
                    For({
                      each: vm$.state.task_detail_edit_files,
                      key: "id",
                      render(file) {
                        return View({ class: "min-w-0 grid gap-2", attributes: { n: "download-task-edit-file" } }, [
                          View({ class: "word-break-break-all", attributes: { n: "download-task-edit-file-label" } }, [file.name]),
                          Input({ store: file.input$, attributes: { n: "download-task-edit-file-url", type: "url", "aria-label": `${file.name} 的下载链接` } }),
                        ]);
                      },
                    }),
                  ];
                },
              }),
              Show({
                when: computed(vm$.state.task_detail_editing, (editing) => !editing),
                ok: () => [
                  View({ class: "font-semibold", attributes: { n: "download-task-detail-links-heading" } }, ["下载链接"]),
                  Show({
                    when: computed(vm$.state.task_detail_links, (links) => !links.length),
                    ok: () => View({ class: "text-color-text-secondary", attributes: { n: "download-task-detail-links-empty" } }, ["暂无下载链接"]),
                  }),
                  For({
                    each: vm$.state.task_detail_links,
                    key: "id",
                    render(link) {
                      return View(
                        { class: "min-w-0 grid gap-2", attributes: { n: "download-task-detail-link" } },
                        [
                          View({ class: "flex items-center justify-between gap-2", attributes: { n: "download-task-detail-link-header" } }, [
                            View({ class: "min-w-0 word-break-break-all", attributes: { n: "download-task-detail-link-name" } }, [link.name]),
                            TextButton({
                              attributes: { n: "download-task-detail-link-copy", type: "button", "aria-label": `复制 ${link.name} 的下载链接` },
                              onClick() { vm$.methods.copyTaskDownloadURL(link.url); },
                            }, ["复制链接"]),
                          ]),
                          View({
                            class: "p-3 rounded-content bg-color-bg-subtle text-sm whitespace-pre-wrap word-break-break-all",
                            attributes: { n: "download-task-detail-link-url" },
                          }, [link.url]),
                        ],
                      );
                    },
                  }),
                ],
              }),
            ];
          },
        }),
      ],
    ),
    Show({
      when: vm$.state.task_detail_editing,
      ok() {
        return DialogFooter({}, [
          Button({ store: vm$.ui.btn_save_task_detail$, attributes: { n: "download-task-edit-save", type: "button" } }, ["保存修改"]),
        ]);
      },
    })],
  );
}

export function TaskErrorDialog(props) {
  const { store: vm$ } = props;
  return Dialog(
    {
      store: vm$.ui.taskErrorDialog$,
      attributes: { n: "download-task-error-dialog" },
    },
    () => [
      DialogBody({}, [
        View(
          {
            class: "whitespace-pre-wrap word-break-break-all",
            attributes: { n: "download-task-error-reason" },
          },
          [vm$.state.task_error],
        ),
      ]),
    ],
  );
}

export function DownloadV2TaskSkeletonRow() {
  return View(
    {
      class:
        "dm-table-row dm-grid dm-items-center w-full max-w-none hover:bg-color-bg-subtle max-760:grid-cols-[32px_minmax(0,_1fr)_136px_92px] max-520:grid-cols-[32px_minmax(0,_1fr)_124px_78px] pointer-events-none user-select-none",
      attributes: { n: "download-task-skeleton-row", role: "row" },
    },
    [
      View(
        {
          class:
            "dm-table-selection-cell dm-flex dm-items-center dm-justify-center dm-min-w-0",
          attributes: { n: "download-task-skeleton-selection", role: "cell" },
        },
        [
          DownloadV2Skeleton({
            class: "w-18px h-18px rounded-control",
            attributes: { n: "download-task-skeleton-checkbox" },
          }),
        ],
      ),
      View(
        {
          class: "dm-table-cell min-w-0 flex items-center",
          attributes: { n: "download-task-skeleton-main", role: "cell" },
        },
        [
          DownloadV2Skeleton({
            class: "w-control-height-lg h-control-height-lg mr-3 rounded-content",
            attributes: { n: "download-task-skeleton-cover" },
          }),
          View(
            {
              class: "min-w-0 flex-1 flex flex-col",
              attributes: { n: "download-task-skeleton-info" },
            },
            [
              DownloadV2Skeleton({
                class: "dl-skeleton-line w-[56%] h-14px rounded-content",
                attributes: { n: "download-task-skeleton-title" },
              }),
              DownloadV2Skeleton({
                class: "dl-skeleton-line w-[36%] h-12px mt-7px rounded-content",
                attributes: { n: "download-task-skeleton-status" },
              }),
            ],
          ),
        ],
      ),
      View(
        {
          class: "dm-table-cell",
          attributes: {
            n: "download-task-skeleton-created-at",
            role: "cell",
          },
        },
        [
          DownloadV2Skeleton({
            class: "w-128px h-12px rounded-content",
            attributes: { n: "download-task-skeleton-created-at-value" },
          }),
        ],
      ),
      View(
        {
          class: "dm-table-cell flex items-center justify-end gap-1-5 max-760:gap-1",
          attributes: { n: "download-task-skeleton-actions", role: "cell" },
        },
        [
          DownloadV2Skeleton({
            class: "w-34px h-34px rounded-control",
            attributes: { n: "download-task-skeleton-primary-action" },
          }),
          DownloadV2Skeleton({
            class: "w-34px h-34px rounded-control",
            attributes: { n: "download-task-skeleton-delete-action" },
          }),
        ],
      ),
    ],
  );
}

function DownloadV2StatusTab(vm$, status, label) {
  const active_status_ = vm$.state.active_status;
  const status_counts_ = vm$.state.status_counts;

  return View(
    {
      type: "button",
      attributes: {
        n: `download-status-${status}-tab`,
        type: "button",
        "aria-pressed": computed(active_status_, (active_status) =>
          active_status === status ? "true" : "false",
        ),
      },
      class: computed(active_status_, (active_status) =>
        [
          "relative h-control-height-md box-sizing-border-box flex-[0_0_auto] inline-flex items-center justify-center gap-tabs-tab-gap p-0 appearance-none border-0 rounded-0 bg-transparent text-tabs-tab-text cursor-pointer text-base font-regular leading-tight whitespace-nowrap transition-[color_var(--dm-duration-base)_var(--dm-ease-standard)] hover:text-color-primary-hover motion-reduce:transition-none dm-focus-ring",
          active_status === status ? "group-dl-v2-tab-active text-color-primary hover:text-color-primary [&::after]:content-[\"\"] [&::after]:absolute [&::after]:right-0 [&::after]:bottom--1px [&::after]:left-0 [&::after]:h-border-width-strong [&::after]:bg-color-primary [&::after]:rounded-[var(--dm-radius-round)_var(--dm-radius-round)_0_0] [&_.group-dl-v2-tab-count]:bg-color-primary-soft [&_.group-dl-v2-tab-count]:text-color-primary" : "",
          status === "error" ? "[&:not(.group-dl-v2-tab-active)_.group-dl-v2-tab-count]:bg-tabs-count-danger-bg [&:not(.group-dl-v2-tab-active)_.group-dl-v2-tab-count]:text-tabs-count-danger-text" : "",
        ]
          .filter(Boolean)
          .join(" "),
      ),
      onClick() {
        vm$.methods.setStatusFilter(status);
      },
    },
    [
      View(
        {
          class: "dl-v2-tab-label",
          attributes: { n: `download-status-${status}-label` },
        },
        [label],
      ),
      Tag(
        {
          class: "group-dl-v2-tab-count min-w-tabs-count-min-width h-tabs-count-height box-sizing-border-box inline-flex items-center justify-center p-[0_var(--dm-tabs-count-padding-inline)] rounded-badge bg-tabs-count-bg text-tabs-count-text font-mono text-xs font-variant-numeric-tabular-nums font-bold leading-1",
          attributes: { n: `download-status-${status}-count` },
        },
        [
          computed(status_counts_, (counts) => {
            return String(Number(counts[status]) || 0);
          }),
        ],
      ),
    ],
  );
}

function DownloadV2StatusCounts(props) {
  const { store: vm$ } = props;

  return View(
    {
      class: "min-w-0 flex items-center flex-nowrap overflow-hidden max-520:w-full max-520:overflow-x-auto h-control-height-md flex-[1_1_480px] gap-8 p-0 overflow-x-auto border-bottom-[var(--dm-border-width)_solid_var(--dm-tabs-border)] bg-transparent scrollbar-width-none [&::-webkit-scrollbar]:hidden max-760:w-full max-760:flex-[0_0_auto]",
      attributes: {
        n: "download-status-tabs",
        role: "group",
        "aria-label": "Download status filters",
      },
    },
    [
      DownloadV2StatusTab(vm$, "total", "全部"),
      DownloadV2StatusTab(vm$, "running", "下载中"),
      DownloadV2StatusTab(vm$, "pause", "暂停"),
      DownloadV2StatusTab(vm$, "wait", "等待中"),
      DownloadV2StatusTab(vm$, "done", "已完成"),
      DownloadV2StatusTab(vm$, "error", "失败"),
    ],
  );
}

function DownloadV2StatusActions(props) {
  const { store: vm$ } = props;

  return View({ class: "flex-[0_0_auto] inline-flex items-center gap-2 max-760:w-full max-760:overflow-x-auto flex-[0_0_auto] max-760:w-full" }, [
    DownloadV2ActionButton({
      name: "download-refresh-action",
      store: vm$.ui.btn_refresh_tasks$,
      icon: "refresh-cw",
      label: "刷新",
    }),
    DownloadV2ActionButton({
      name: "download-start-all-action",
      store: vm$.ui.btn_start_all_tasks$,
      icon: "play",
      label: "全部开始",
    }),
    DownloadV2ActionButton({
      name: "download-pause-all-action",
      store: vm$.ui.btn_pause_all_tasks$,
      icon: "pause",
      label: "全部暂停",
    }),
    DownloadV2ActionButton({
      name: "download-clear-action",
      store: vm$.ui.btn_clear_tasks$,
      icon: "trash2",
      label: "清空记录",
    }),
  ]);
}

export function DownloadV2StatusBar(props) {
  const { store: vm$ } = props;
  return View({ class: "group-content-toolbar-wrap p-[var(--dm-space-4)_var(--dm-space-4)_0] flex-[0_0_auto]" }, [
    View({ class: "group-content-toolbar flex items-center justify-between gap-3 max-760:flex-wrap items-center max-760:items-stretch max-760:flex-col" }, [
      DownloadV2StatusCounts({ store: vm$ }),
      DownloadV2StatusActions({ store: vm$ }),
    ]),
  ]);
}

export function DownloadV2SelectionBar(props) {
  const { store: vm$ } = props;
  const selected_task_count_ = vm$.state.selected_task_count;

  return Show({
    when: computed(selected_task_count_, (count) => count > 0),
    ok() {
      return View(
        {
          class: "absolute left-[50%] bottom-[max(var(--dm-space-4),_env(safe-area-inset-bottom))] z-sticky w-[min(460px,_calc(100%_-_var(--dm-space-8)))] min-h-56px box-sizing-border-box flex items-center justify-between gap-4 p-[var(--dm-space-2-5)_var(--dm-space-3)] border-[var(--dm-border-width)_solid_var(--dm-color-border)] rounded-overlay bg-[color-mix(in_srgb,_var(--dm-color-bg-surface)_94%,_transparent)] shadow-lg transform-[translateX(-50%)] -webkit-backdrop-filter-[blur(14px)] backdrop-filter-[blur(14px)]",
          attributes: {
            role: "toolbar",
            "aria-label": "选中任务操作",
          },
        },
        [
          View({ class: "min-w-0 overflow-hidden text-color-text-primary text-sm font-semibold text-ellipsis whitespace-nowrap" }, [
            computed(selected_task_count_, (count) => `已选中 ${count} 个任务`),
          ]),
          DownloadV2ActionButton({
            name: "download-delete-selected-action",
            store: vm$.ui.btn_delete_selected_tasks$,
            icon: "trash2",
            label: computed(
              selected_task_count_,
              (count) => `删除选中 ${count}`,
            ),
          }),
        ],
      );
    },
  });
}

function DownloadV2Field(props) {
  const { control, hint, label } = props;
  return View(
    { class: "grid gap-1-5" },
    [
      View({ type: "label", class: "text-color-text-secondary text-sm font-semibold" }, [label]),
      control,
      hint
        ? View(
            {
              class: "text-color-text-secondary text-xs leading-base",
            },
            [hint],
          )
        : null,
    ].filter(Boolean),
  );
}

function DownloadV2DialogHeading(props) {
  const { description, title } = props;
  return DialogHeader(
    {},
    [
      DialogTitle({}, [title]),
      Show({
        when: description,
        ok() {
          return DialogDescription({}, [description]);
        },
      }),
    ].filter(Boolean),
  );
}

function boolean_toggle(props) {
  const { checked: checked_, label, name, onToggle: on_toggle } = props;
  const checkbox_store = createCheckboxStore({
    checked: checked_,
    onChange: on_toggle,
  });
  return View(
    {
      class: "flex items-center gap-2-5 p-[var(--dm-space-2)_0] text-base leading-base cursor-pointer user-select-none",
      attributes: { n: `${name}-control` },
      onClick() {
        checkbox_store.toggle();
      },
    },
    [
      Checkbox({
        store: checkbox_store,
        attributes: {
          n: `${name}-checkbox`,
          "aria-label": label,
        },
        onClick(event) {
          event.stopPropagation();
        },
      }),
      View(
        {
          as: "span",
          attributes: { n: `${name}-label` },
        },
        [label],
      ),
    ],
  );
}

export function CreateTaskDialog(props) {
  const { store: vm$ } = props;
  return Dialog(
    {
      store: vm$.ui.createTaskDialog$,
      zIndex: 10000,
      class: "dm-dialog--form",
      okText: "下一步",
    },
    [
      DownloadV2DialogHeading({
        title: "创建下载任务",
        description: "输入可直接访问的资源地址，确认信息后创建任务。",
      }),
      DialogBody(
        {
          class: "grid gap-4",
        },
        [
          DownloadV2Field({
            label: "下载地址",
            control: Input({
              store: vm$.ui.input_create_task_url$,
              attributes: {
                type: "url",
                inputmode: "url",
                autocomplete: "off",
                "aria-label": "下载地址",
              },
            }),
          }),
          DownloadV2Field({
            label: "文件名",
            hint: "留空时由服务端根据下载地址自动识别。",
            control: Input({
              store: vm$.ui.input_create_task_filename$,
              attributes: {
                type: "text",
                autocomplete: "off",
                "aria-label": "文件名",
              },
            }),
          }),
        ],
      ),
    ],
  );
}

export function CreatePlatformTaskDialog(props) {
  const { store: vm$ } = props;
  return Dialog(
    {
      store: vm$.ui.createPlatformTaskDialog$,
      zIndex: 10000,
      class: "dm-dialog--form",
      okText: "下一步",
    },
    [
      DownloadV2DialogHeading({
        title: "创建平台任务",
        description: "使用平台解析器准备资源，并在预览后创建下载任务。",
      }),
      DialogBody(
        {
          class: "grid gap-4 dm-dialog-body--scrollable",
        },
        [
          DownloadV2Field({
            label: "平台名称",
            control: Input({
              store: vm$.ui.input_create_platform$,
              attributes: {
                type: "text",
                autocomplete: "off",
                "aria-label": "平台名称",
              },
            }),
          }),
          DownloadV2Field({
            label: "内容 JSON",
            control: Textarea({
              store: vm$.ui.input_create_platform_json$,
              class: "dm-textarea--tall",
              attributes: {
                rows: "5",
                spellcheck: "false",
                "aria-label": "平台内容 JSON",
              },
            }),
          }),
          DownloadV2Field({
            label: "下载目录（可选）",
            control: Input({
              store: vm$.ui.input_create_platform_download_dir$,
              attributes: { type: "text", "aria-label": "下载目录" },
            }),
          }),
          DownloadV2Field({
            label: "文件名（可选）",
            control: Input({
              store: vm$.ui.input_create_platform_filename$,
              attributes: { type: "text", "aria-label": "文件名" },
            }),
          }),
          boolean_toggle({
            checked: vm$.state.create_platform_download_cover,
            label: "同时下载封面",
            name: "create-platform-download-cover",
            onToggle(checked) {
              vm$.state.create_platform_download_cover.as(checked);
            },
          }),
        ],
      ),
    ],
  );
}

function preview_value(value, fallback = "-") {
  if (value === undefined || value === null || value === "") return fallback;
  if (typeof value === "object") {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

function PreviewResourceRow(props) {
  const { row, collapsed_, onToggle } = props;
  const { node, depth } = row;
  const is_directory = node && node.type === "directory";
  const is_collapsed = is_directory && collapsed_.value.has(node._path);
  const indent_px = `${Math.min(depth * 18, 180)}px`;

  if (is_directory) {
    return View(
      {
        class: "grid grid-cols-[18px_20px_minmax(0,_1fr)_auto] items-center gap-1 p-[4px_var(--dm-space-1-5)] text-color-text-primary text-sm rounded-content [&.is-directory]:text-color-text-secondary [&.is-directory]:font-semibold [&.is-directory]:cursor-pointer [&.is-directory:hover]:bg-color-bg-hover is-directory",
        style: { "padding-left": indent_px },
        attributes: { n: "preview-tree-dir", title: node._path || node.name },
        onClick() {
          onToggle(node._path);
        },
      },
      [
        View({ class: "w-18px shrink-0 text-center text-13px text-color-text-muted leading-1" }, [is_collapsed ? "›" : "⌄"]),
        View({ class: "w-18px shrink-0" }, [
          Timeless.Icon({ name: "folder", size: 16 }),
        ]),
        View({ class: "min-w-0 dm-truncate" }, [node.name || "根目录"]),
        View({ class: "text-color-text-muted text-11px font-normal whitespace-nowrap pl-2" }, [`${count_tree_children(node)} 项`]),
      ],
    );
  }

  return View(
    {
      class: "grid grid-cols-[18px_20px_minmax(0,_1fr)_auto] items-center gap-1 p-[4px_var(--dm-space-1-5)] text-color-text-primary text-sm rounded-content [&.is-directory]:text-color-text-secondary [&.is-directory]:font-semibold [&.is-directory]:cursor-pointer [&.is-directory:hover]:bg-color-bg-hover",
      style: { "padding-left": indent_px },
      attributes: { n: "preview-tree-file", title: node._path || node.name },
    },
    [
      View({ class: "w-18px shrink-0 text-center text-13px text-color-text-muted leading-1" }),
      View({ class: "w-18px shrink-0" }, [
        Timeless.Icon({
          name: resource_file_icon(node && node.name),
          size: 16,
        }),
      ]),
      View({ class: "min-w-0 dm-truncate" }, [
        (node && node.name) || "文件",
      ]),
      View({ class: "text-color-text-muted text-11px font-normal whitespace-nowrap pl-2" }, [format_file_size(node && node.size)]),
    ],
  );
}

function PreviewDetailRow(props) {
  const { label, value } = props;
  return View(
    {
      class: "grid grid-cols-[104px_minmax(0,_1fr)] gap-3 p-[9px_0] border-bottom-[var(--dm-border-width)_solid_var(--dm-color-border-translucent)]",
    },
    [
      View({ class: "text-color-text-secondary text-sm font-semibold" }, [label]),
      View(
        {
          class: "text-color-text-primary text-base leading-base word-break-break-all",
        },
        [value],
      ),
    ],
  );
}

function PreviewResourceList(props) {
  const { preview: preview_ } = props;
  const tree_ = computed(preview_, (preview) => build_resource_tree(preview));
  const tree_nodes_ = computed(tree_, (tree) => {
    return tree && Array.isArray(tree.children) ? tree.children : [];
  });
  const resource_count_ = computed(tree_, (tree) => {
    return count_tree_files(tree);
  });

  const collapsed_ = ref(new Set());

  const assigned_nodes_ = computed(tree_nodes_, (nodes) => {
    const copy = clone_tree_nodes(nodes);
    assign_tree_paths(copy, "");
    return copy;
  });

  const flat_rows_ = refarr([]);
  combine(
    { nodes: assigned_nodes_, collapsed: collapsed_ },
    ({ nodes, collapsed }) => {
      const rows = flatten_tree(
        nodes.slice().sort(tree_compare),
        collapsed,
        0,
        [],
      );
      flat_rows_.as(rows, { reset: true });
    },
  );

  const scroll_top_ = ref(0);
  const viewport_height_ = ref(320);

  function onToggle(path) {
    const next = new Set(collapsed_.value);
    if (next.has(path)) {
      next.delete(path);
    } else {
      next.add(path);
    }
    collapsed_.value = next;
  }

  return Show({
    when: computed(tree_nodes_, (nodes) => nodes.length > 0),
    ok() {
      return View(
        {
          class: "grid gap-2 p-3 bg-color-bg-subtle border-[var(--dm-border-width)_solid_var(--dm-color-border-translucent)] rounded-card",
        },
        [
          View({ class: "text-color-text-secondary text-sm font-semibold" }, [
            "资源列表（",
            computed(resource_count_, (count) => String(count)),
            " 项）",
          ]),
          View(
            {
              class: "max-h-360px overflow-y-auto overflow-x-hidden relative",
              onScroll(event) {
                scroll_top_.value = event.target.scrollTop;
              },
              onMounted(event) {
                const el = mounted_element(event);
                if (!el) return;
                if (el.clientHeight) {
                  viewport_height_.value = el.clientHeight;
                }
                if (typeof ResizeObserver !== "undefined") {
                  const ro = new ResizeObserver((entries) => {
                    for (const entry of entries) {
                      viewport_height_.value = entry.contentRect.height;
                    }
                  });
                  ro.observe(el);
                }
              },
            },
            [
              VirtualListView({
                class: "dl-preview-tree-virtual",
                attributes: { n: "preview-tree-virtual" },
                style: { "min-height": "100%", overflow: "visible" },
                each: flat_rows_,
                key: "path",
                size: 20,
                buffer: 6,
                itemHeight: 32,
                externalScroll: true,
                scrollTop: scroll_top_,
                viewportHeight: viewport_height_,
                render(row) {
                  return PreviewResourceRow({ row, collapsed_, onToggle });
                },
              }),
            ],
          ),
        ],
      );
    },
  });
}

function PreviewDialogContent(props) {
  const { platform, preview: preview_ } = props;
  return DialogBody(
    {
      class: "dm-grid dm-gap-3 dm-dialog-body--scrollable",
    },
    [
      View({}, [
        platform
          ? PreviewDetailRow({
              label: "平台",
              value: computed(preview_, (preview) =>
                preview_value(preview && preview.platform),
              ),
            })
          : PreviewDetailRow({
              label: "协议",
              value: computed(preview_, (preview) =>
                preview_value(preview && preview.protocol),
              ),
            }),
        PreviewDetailRow({
          label: "任务名称",
          value: computed(preview_, (preview) =>
            preview_value(preview && (preview.task_name || preview.name)),
          ),
        }),
        PreviewDetailRow({
          label: "资源类型",
          value: computed(preview_, (preview) =>
            preview_value(preview && preview.resource_type),
          ),
        }),
        PreviewDetailRow({
          label: "下载目录",
          value: computed(preview_, (preview) =>
            preview_value(preview && preview.download_dir),
          ),
        }),
      ]),
      PreviewResourceList({ preview: preview_ }),
    ],
  );
}

export function CreateTaskPreviewDialog(props) {
  const { store: vm$ } = props;
  return Dialog(
    {
      store: vm$.ui.createTaskPreviewDialog$,
      zIndex: 10001,
      class: "dm-dialog--form",
      okText: "创建任务",
    },
    [
      DownloadV2DialogHeading({
        title: "下载任务预览",
        description: "请确认解析后的资源信息。",
      }),
      PreviewDialogContent({ preview: vm$.state.create_task_preview }),
    ],
  );
}

export function CreatePlatformTaskPreviewDialog(props) {
  const { store: vm$ } = props;
  return Dialog(
    {
      store: vm$.ui.createPlatformTaskPreviewDialog$,
      zIndex: 10001,
      class: "dm-dialog--form",
      okText: "创建任务",
    },
    [
      DownloadV2DialogHeading({
        title: "平台任务预览",
        description: "请确认平台解析后的资源信息。",
      }),
      PreviewDialogContent({
        platform: true,
        preview: vm$.state.create_platform_preview,
      }),
    ],
  );
}

function DeleteFilesControl(props) {
  const { store: vm$ } = props;
  return boolean_toggle({
    checked: vm$.state.delete_delete_files,
    label: "同时删除已下载的文件",
    name: "delete-downloaded-files",
    onToggle() {
      vm$.methods.handleClickCheckboxConfirmDeleteFiles();
    },
  });
}

export function TaskDeleteConfirmDialog(props) {
  const { store: vm$ } = props;
  return Dialog(
    {
      store: vm$.ui.deleteConfirmDialog$,
      zIndex: 10000,
      class: "dm-dialog--form",
      okText: "删除",
    },
    [
      DownloadV2DialogHeading({
        title: "删除下载任务",
        description: computed(vm$.state.pending_delete_task_count, (count) => {
          const total = Number(count) || 1;
          return `确定删除 ${total} 个下载任务记录？此操作不可恢复。`;
        }),
      }),
      DialogBody({}, [DeleteFilesControl({ store: vm$ })]),
    ],
  );
}

export function ClearTasksConfirmDialog(props) {
  const { store: vm$ } = props;
  return Dialog(
    {
      store: vm$.ui.clearConfirmDialog$,
      zIndex: 10000,
      class: "dm-dialog--form",
      okText: "清空",
    },
    [
      DownloadV2DialogHeading({
        title: "清空下载记录",
        description: computed(vm$.state.task_count, (count) => {
          return `确定清空当前的 ${Number(count) || 0} 个下载任务记录？`;
        }),
      }),
      DialogBody({}, [
        DeleteFilesControl({ store: vm$ }),
        Show({
          when: vm$.state.clearing_tasks,
          ok() {
            return View(
              {
                class: "dm-text-xs dm-text-muted",
              },
              ["正在清空任务..."],
            );
          },
        }),
      ]),
    ],
  );
}

function OverwriteActionList(props) {
  const { store: vm$ } = props;
  const processing_ = vm$.state.overwrite_processing;
  const selected_action_ = vm$.state.overwrite;

  function select(action) {
    if (!processing_.value) vm$.methods.setOverwriteAction(action);
  }

  return View(
    {
      role: "radiogroup",
      class: "dm-choice-list",
    },
    [
      For({
        each: OVERWRITE_ACTION_ITEMS,
        render(item) {
          const row_state_ = combine(
            { processing: processing_, selected: selected_action_ },
            (state) => ({
              checked: state.selected && state.selected.value === item.value,
              processing: Boolean(state.processing),
            }),
          );
          return View(
            {
              role: "radio",
              tabIndex: "0",
              attributes: {
                "aria-checked": computed(row_state_, (state) =>
                  state.checked ? "true" : "false",
                ),
                "aria-disabled": computed(row_state_, (state) =>
                  state.processing ? "true" : undefined,
                ),
              },
              class: computed(row_state_, (state) =>
                [
                  "dm-choice-row",
                  state.checked ? "is-selected" : "",
                  state.processing ? "is-processing" : "",
                ]
                  .filter(Boolean)
                  .join(" "),
              ),
              onClick() {
                select(item.value);
              },
              onKeyDown(event) {
                if (event.key === " " || event.key === "Enter") {
                  event.preventDefault();
                  select(item.value);
                }
              },
            },
            [
              View(
                {
                  class: "dm-choice-row__icon",
                },
                [Timeless.Icon({ name: item.icon, size: 16 })],
              ),
              View({ class: "dm-min-w-0 dm-flex-1" }, [
                View(
                  {
                    class: "dm-choice-row__title",
                  },
                  [item.label],
                ),
                View(
                  {
                    class: "dm-choice-row__description",
                  },
                  [item.description],
                ),
              ]),
              Show({
                when: computed(row_state_, (state) => state.checked),
                ok() {
                  return Timeless.Icon({ name: "check", size: 18 });
                },
              }),
            ],
          );
        },
      }),
    ],
  );
}

function OverwriteConflictCard(props) {
  const { store: vm$ } = props;
  const conflict_ = vm$.state.overwrite_conflict;

  return Show({
    when: computed(conflict_, (conflict) => Boolean(conflict && conflict.name)),
    ok() {
      return View(
        {
          class: "dm-notice-row",
        },
        [
          Timeless.Icon({ name: "circle-alert", size: 18 }),
          View(
            {
              class: "dm-truncate dm-flex-1 dm-text-sm dm-font-semibold",
              attributes: {
                title: computed(conflict_, (conflict) => conflict.name || ""),
              },
            },
            [computed(conflict_, (conflict) => conflict.name || "")],
          ),
          Show({
            when: computed(conflict_, (conflict) => Number(conflict.total) > 1),
            ok() {
              return View(
                {
                  class: "dm-text-xs dm-text-muted",
                },
                [
                  computed(conflict_, (conflict) => {
                    return `${conflict.index || 1}/${conflict.total || 1}`;
                  }),
                ],
              );
            },
          }),
        ],
      );
    },
  });
}

function OverwriteApplyAllControl(props) {
  const { store: vm$ } = props;
  return boolean_toggle({
    checked: vm$.state.overwrite_apply_all,
    label: "将此选择应用给本批次的所有冲突任务",
    name: "overwrite-apply-all",
    onToggle() {
      if (!vm$.state.overwrite_processing.value) {
        vm$.methods.toggleOverwriteApplyAll();
      }
    },
  });
}

function OverwriteDialogBody(props) {
  const { batch, store: vm$ } = props;
  return DialogBody(
    { class: "dm-grid dm-gap-3" },
    [
      OverwriteConflictCard({ store: vm$ }),
      OverwriteActionList({ store: vm$ }),
      batch ? OverwriteApplyAllControl({ store: vm$ }) : null,
      Show({
        when: vm$.state.overwrite_processing,
        ok() {
          return View(
            {
              role: "status",
              class: "dm-status-inline",
            },
            [
              View({
                class: "dm-spinner",
                attributes: { "aria-hidden": "true" },
              }),
              "正在处理冲突...",
            ],
          );
        },
      }),
    ].filter(Boolean),
  );
}

export function OverwriteConfirmDialog(props) {
  const { store: vm$ } = props;
  return Dialog(
    {
      store: vm$.ui.overwriteConfirmDialog$,
      zIndex: 10000,
      class: "dm-dialog--form",
      okText: "继续",
    },
    [
      DownloadV2DialogHeading({
        title: "文件已存在",
        description: "已存在相同下载内容，请选择本次创建方式。",
      }),
      OverwriteDialogBody({ store: vm$, batch: false }),
    ],
  );
}

export function SingleOverwriteConfirmDialog(props) {
  const { store: vm$ } = props;
  return Dialog(
    {
      store: vm$.ui.singleOverwriteConfirmDialog$,
      zIndex: 10000,
      class: "dm-dialog--form",
      okText: "继续",
    },
    [
      DownloadV2DialogHeading({
        title: "已存在确认",
        description: "请选择如何处理当前冲突任务。",
      }),
      OverwriteDialogBody({ store: vm$, batch: false }),
    ],
  );
}

export function BatchOverwriteConfirmDialog(props) {
  const { store: vm$ } = props;
  return Dialog(
    {
      store: vm$.ui.batchOverwriteConfirmDialog$,
      zIndex: 10001,
      class: "dm-dialog--form",
      okText: "继续",
    },
    [
      DownloadV2DialogHeading({
        title: "批量任务冲突",
        description: "当前批次中存在相同下载内容，请选择处理方式。",
      }),
      OverwriteDialogBody({ store: vm$, batch: true }),
    ],
  );
}
