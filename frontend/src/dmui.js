const Runtime = window.Timeless;

export function SonnerModel({ duration = 6000, limit = 4 } = {}) {
  // 当前运行时的 ToasterModel 尚未公开 error/dismiss 方法。
  const toasts = Runtime.refarr([]);
  const expanded = Runtime.ref(false);
  const timers = new Map();
  const removal_timers = new Map();
  const pauses = new Set();
  let sequence = 0;
  const layout = Runtime.derive({ toasts, expanded }, ({ toasts, expanded }) => {
    const active = toasts.filter((toast) => !toast.removed);
    const front_height = active.at(-1)?.height || 72;
    const cards = {};
    let offset = 0;
    [...active].reverse().forEach((toast, depth) => {
      const height = toast.height || 72;
      cards[toast.id] = {
        height: expanded ? height : front_height,
        offset: expanded ? offset : depth * 14,
        scale: expanded ? 1 : 1 - depth * 0.05,
        depth,
        hidden: !expanded && depth > 0,
        removed: false,
        z_index: active.length - depth,
      };
      offset += height + 14;
    });
    toasts.filter((toast) => toast.removed).forEach((toast) => {
      cards[toast.id] = { ...toast.exit_layout, removed: true };
    });
    return {
      cards,
      height: active.length ? (expanded ? offset - 14 : front_height + (active.length - 1) * 14) : 0,
    };
  });

  function sync_expanded() {
    expanded.as(pauses.has("hover") || pauses.has("focus"));
  }

  function dismiss(id) {
    const toast = toasts.value.find((toast) => toast.id === id);
    if (!toast || toast.removed) return;
    clearTimeout(timers.get(id)?.timer);
    timers.delete(id);
    const exit_layout = layout.value.cards[id];
    toasts.as(toasts.value.map((toast) => toast.id === id
      ? { ...toast, removed: true, exit_layout } : toast));
    removal_timers.set(id, setTimeout(() => {
      removal_timers.delete(id);
      toasts.as(toasts.value.filter((toast) => toast.id !== id));
    }, 400));
    if (!toasts.value.some((toast) => !toast.removed)) {
      pauses.delete("hover");
      pauses.delete("focus");
      sync_expanded();
    }
  }

  function start_timer(id, remaining) {
    const entry = { remaining, started: Date.now(), timer: null };
    if (!pauses.size) entry.timer = setTimeout(() => dismiss(id), remaining);
    timers.set(id, entry);
  }

  function show(type, value) {
    const message = String(value?.message || value || "").trim();
    if (!message) return null;
    const toast = { id: ++sequence, type, message, height: 0, removed: false };
    toasts.as([...toasts.value, toast]);
    start_timer(toast.id, duration);
    while (toasts.value.filter((toast) => !toast.removed).length > limit) {
      dismiss(toasts.value.find((toast) => !toast.removed).id);
    }
    return toast.id;
  }

  return {
    state: { toasts, expanded, layout },
    error(value) { return show("error", value); },
    warn(value) { return show("warn", value); },
    success(value) { return show("success", value); },
    info(value) { return show("info", value); },
    message(value) { return show("normal", value); },
    dismiss,
    measure(id, height) {
      const toast = toasts.value.find((toast) => toast.id === id);
      if (!toast || toast.removed || height <= 0 || toast.height === height) return;
      toasts.as(toasts.value.map((toast) => toast.id === id ? { ...toast, height } : toast));
    },
    pause(reason) {
      if (pauses.has(reason)) return;
      if (!pauses.size) {
        timers.forEach((entry) => {
          clearTimeout(entry.timer);
          entry.remaining = Math.max(0, entry.remaining - (Date.now() - entry.started));
        });
      }
      pauses.add(reason);
      sync_expanded();
    },
    resume(reason) {
      if (!pauses.delete(reason)) return;
      sync_expanded();
      if (pauses.size) return;
      timers.forEach((entry, id) => start_timer(id, entry.remaining));
    },
    clear() {
      timers.forEach((entry) => clearTimeout(entry.timer));
      timers.clear();
      removal_timers.forEach(clearTimeout);
      removal_timers.clear();
      toasts.as([]);
      pauses.delete("hover");
      pauses.delete("focus");
      sync_expanded();
    },
  };
}

export function Toaster({ store }) {
  const { expanded, layout } = store.state;
  const visibility_change = () => document.hidden
    ? store.pause("document") : store.resume("document");
  const blur = (event) => {
    if (!event?.relatedTarget?.closest(".dm-sonner")) store.resume("focus");
  };
  // Portal 挂到 body，避免根节点的 transform / overflow 影响 fixed 定位。
  return Runtime.Portal({}, [Runtime.View({
    class: "dm-sonner",
    attributes: { n: "sonner-root", role: "region", "aria-label": "通知" },
    onMounted() {
      document.addEventListener("visibilitychange", visibility_change);
      visibility_change();
    },
    onUnmounted() {
      document.removeEventListener("visibilitychange", visibility_change);
      store.resume("document");
      store.resume("hover");
      store.resume("focus");
    },
  }, [Runtime.View({
    class: "dm-sonner-viewport",
    attributes: { n: "sonner-viewport", "data-expanded": Runtime.computed(expanded, String) },
    onMouseEnter() { store.pause("hover"); },
    onMouseLeave() { store.resume("hover"); },
  }, [Runtime.View({
    class: "dm-sonner-list",
    attributes: { n: "sonner-list" },
    style: { height: Runtime.computed(layout, (value) => `${value.height}px`) },
  }, [Runtime.For({
    each: store.state.toasts,
    key: "id",
    render(toast) {
      toast = source_value(toast);
      const card = Runtime.computed(layout, (value) => value.cards[toast.id] || {});
      let observer;
      return Runtime.View({
        class: `dm-sonner-toast dm-sonner-toast--${toast.type}`,
        style: {
          height: Runtime.computed(card, (value) => `${value.height || 72}px`),
          transform: Runtime.computed(card, (value) => value.removed
            ? `translateY(calc(-${value.offset}px - 100%)) scale(${value.scale})`
            : `translateY(-${value.offset}px) scale(${value.scale})`),
          opacity: Runtime.computed(card, (value) => value.removed ? 0 : 1),
          "z-index": Runtime.computed(card, (value) => value.z_index),
          "pointer-events": Runtime.computed(card, (value) => value.removed ? "none" : "auto"),
        },
        attributes: {
          n: `sonner-toast-${toast.id}`,
          role: toast.type === "error" ? "alert" : "status",
          "aria-atomic": "true",
          "aria-hidden": Runtime.computed(card, (value) => value.removed ? "true" : "false"),
        },
      }, [Runtime.View({
        class: "dm-sonner-content",
        attributes: { n: "sonner-toast-content" },
        style: { opacity: Runtime.computed(card, (value) => value.hidden ? 0 : 1) },
        onMounted(event) {
          const element = dom_element(event);
          if (!element || observer) return;
          // ResizeObserver 首次回调在列表挂载完成后执行，避免同步测量触发重入渲染。
          observer = new ResizeObserver(() => {
            const parent = element.parentElement;
            store.measure(toast.id, element.offsetHeight + parent.offsetHeight - parent.clientHeight);
          });
          observer.observe(element);
        },
        onUnmounted() { observer?.disconnect(); },
      }, [
        Runtime.Icon({ name: {
          error: "circle-alert", warn: "circle-alert", success: "check",
          info: "message-circle", normal: "message-circle",
        }[toast.type], size: 22,
          attributes: { n: "sonner-toast-icon", "aria-hidden": "true" } }),
        Runtime.View({
          class: "dm-sonner-message dm-focus-ring",
          attributes: {
            n: "sonner-toast-message",
            tabindex: Runtime.computed(card, (value) => value.removed ? "-1" : "0"),
          },
          onFocus() { store.pause("focus"); },
          onBlur: blur,
        }, [toast.message]),
        Runtime.Button({
          class: "dm-sonner-close dm-focus-ring",
          attributes: {
            n: "sonner-toast-dismiss", type: "button", "aria-label": "关闭通知",
            tabindex: Runtime.computed(card, (value) => value.removed ? "-1" : "0"),
          },
          onFocus() { store.pause("focus"); },
          onBlur: blur,
          onClick() {
            store.dismiss(toast.id);
            store.resume("focus");
          },
        }, [Runtime.Icon({ name: "x", size: 20, attributes: { n: "sonner-toast-dismiss-icon", "aria-hidden": "true" } })]),
      ])]);
    },
  })])])])]);
}

export function ErrorMessage(props) {
  return Runtime.Button({
    class: "dm-button dm-button--ghost dm-button--sm dm-focus-ring",
    attributes: { n: props.name || "error-details-action", type: "button" },
    onClick(event) {
      event?.stopPropagation?.();
      const error = source_value(props.error);
      props.tip({ msg: [error?.message || String(error)], type: "error" });
    },
  }, ["查看错误详情"]);
}

function class_names(values) {
  return Runtime.classNames(values.filter(Boolean));
}

function static_classes(values) {
  return values.filter(Boolean).join(" ");
}

function require_store(component, store) {
  if (!store) {
    throw new TypeError(`${component} 需要对应的 Timeless store`);
  }
  return store;
}

function is_source(value) {
  return Boolean(
    value &&
    typeof value === "object" &&
    "value" in value &&
    typeof value.subscribe === "function",
  );
}

function source_value(value, fallback) {
  if (is_source(value)) {
    return value.value;
  }
  return value === undefined ? fallback : value;
}

function subscribe_source(source, handler) {
  if (!is_source(source)) {
    return null;
  }
  return source.subscribe({ onChange: handler });
}

function own_store_bindings(store, unlistens) {
  store.__dm_owned_bindings = true;
  store.__dm_dispose_bindings = function () {
    while (unlistens.length > 0) {
      const unlisten = unlistens.pop();
      if (typeof unlisten === "function") {
        unlisten();
      }
    }
  };
  return store;
}

function dispose_owned_store(store) {
  if (
    store &&
    store.__dm_owned_bindings &&
    typeof store.__dm_dispose_bindings === "function"
  ) {
    store.__dm_dispose_bindings();
  }
}

function lazy_img_source(value) {
  const resolved = source_value(value, "");
  if (resolved === null || resolved === undefined) {
    return "";
  }
  return String(resolved).trim();
}

function create_lazy_img_model(props) {
  const eager = props.loading === "eager";
  const failed_ = ref(false);
  const exposed_ = ref(eager);
  const loaded_ = ref(false);
  const src_ = ref(eager ? lazy_img_source(props.src) : "");
  const srcset_ = ref(eager ? lazy_img_source(props.srcset) : "");
  const unlistens = [];
  let exposed = eager;

  function handle_load(event) {
    failed_.as(false);
    loaded_.as(true);
    if (typeof props.onLoad === "function") {
      props.onLoad(event);
    }
  }

  function handle_error(event) {
    console.log("handle error", event);
    failed_.as(true);
    loaded_.as(false);
    if (typeof props.onError === "function") {
      props.onError(event);
    }
  }

  function reset_failure() {
    failed_.as(false);
    loaded_.as(false);
  }

  function expose() {
    if (exposed) return;
    exposed = true;
    srcset_.as(lazy_img_source(props.srcset));
    src_.as(lazy_img_source(props.src));
    exposed_.as(true);
  }

  function sync_source() {
    reset_failure();
    if (!exposed) return;
    srcset_.as(lazy_img_source(props.srcset));
    src_.as(lazy_img_source(props.src));
  }

  const src_unlisten = subscribe_source(props.src, sync_source);
  const srcset_unlisten = subscribe_source(props.srcset, sync_source);
  if (src_unlisten) unlistens.push(src_unlisten);
  if (srcset_unlisten) unlistens.push(srcset_unlisten);

  return {
    state: {
      failed: failed_,
      exposed: exposed_,
      loaded: loaded_,
      src: src_,
      srcset: srcset_,
    },
    methods: {
      expose,
      load: handle_load,
      error: handle_error,
      destroy() {
        while (unlistens.length > 0) {
          const unlisten = unlistens.pop();
          if (typeof unlisten === "function") unlisten();
        }
        failed_.destroy?.();
        exposed_.destroy?.();
        loaded_.destroy?.();
        src_.destroy?.();
        srcset_.destroy?.();
      },
    },
  };
}

function lazy_img_attributes(props) {
  const attributes = { ...(props.attributes || {}) };
  delete attributes.src;
  delete attributes.srcset;
  const image_attributes = {
    alt:
      props.alt === undefined
        ? attributes.alt === undefined
          ? ""
          : attributes.alt
        : props.alt,
    width: props.width,
    height: props.height,
    loading: props.loading || "lazy",
    decoding: props.decoding,
    srcset: props.srcset,
    crossorigin: props.crossOrigin,
    sizes: props.sizes,
    "data-lazy-img-state": props.loaded,
    referrerpolicy: props.referrerPolicy,
    fetchpriority: props.fetchPriority,
    usemap: props.useMap,
    ismap: props.isMap,
  };
  Object.entries(image_attributes).forEach(([name, value]) => {
    if (value !== undefined) attributes[name] = value;
  });
  return attributes;
}

function lazy_img_failure_attributes(props) {
  const attributes = { ...(props.attributes || {}) };
  const alt = lazy_img_source(
    props.alt === undefined ? attributes.alt : props.alt,
  );
  [
    "src",
    "srcset",
    "alt",
    "loading",
    "decoding",
    "crossorigin",
    "sizes",
    "referrerpolicy",
    "fetchpriority",
    "usemap",
    "ismap",
  ].forEach((name) => delete attributes[name]);
  attributes["data-lazy-img-state"] = "error";
  attributes.n = attributes.n || "lazy-img-error";
  attributes.role = attributes.role || "img";
  attributes["aria-label"] =
    attributes["aria-label"] ||
    (alt ? `${alt}（图片加载失败）` : "图片加载失败");
  attributes.title = attributes.title || "图片加载失败";
  return attributes;
}

function lazy_img_failure_mark() {
  return View({
    class: "dm-lazy-img-error-symbol",
    attributes: {
      n: "lazy-img-error-symbol",
      "aria-hidden": "true",
    },
  });
}

function lazy_img_placeholder(props) {
  return View({
    class: static_classes([props.class, "dm-lazy-img-placeholder"]),
    style: props.style,
    attributes: {
      n: "lazy-img-placeholder",
      "aria-hidden": "true",
    },
    onExpose: props.onExpose,
  });
}

export function LazyImg(props = {}) {
  const {
    src,
    srcset,
    alt,
    width,
    height,
    loading,
    decoding,
    crossOrigin,
    sizes,
    referrerPolicy,
    fetchPriority,
    useMap,
    isMap,
    onLoad,
    onError,
    onExpose,
    onMounted,
    onUnmounted,
    attributes,
    ...rest
  } = props;
  const image_src = src === undefined ? attributes && attributes.src : src;
  const image_srcset =
    srcset === undefined ? attributes && attributes.srcset : srcset;
  const model = create_lazy_img_model({
    src: image_src,
    srcset: image_srcset,
    loading,
    onLoad,
    onError,
  });

  return Fragment(
    {
      onUnmounted() {
        model.methods.destroy();
        if (typeof onUnmounted === "function") onUnmounted();
      },
    },
    [
      Show({
        when: model.state.failed,
        ok() {
          return View(
            {
              ...rest,
              class: static_classes([rest.class, "dm-lazy-img-error"]),
              attributes: lazy_img_failure_attributes({ attributes, alt }),
            },
            [lazy_img_failure_mark()],
          );
        },
        else() {
          return View(
            {
              class: static_classes([rest.class, "dm-lazy-img-frame"]),
              style: rest.style,
              attributes: { n: "lazy-img-frame" },
            },
            [
              lazy_img_placeholder({
                onExpose(event) {
                  model.methods.expose(event);
                },
              }),
              Show({
                when: model.state.exposed,
                ok() {
                  return Img({
                    ...rest,
                    class: static_classes([rest.class, "dm-lazy-img-image"]),
                    src: model.state.src,
                    attributes: lazy_img_attributes({
                      attributes,
                      alt,
                      width,
                      height,
                      loading,
                      decoding,
                      srcset: model.state.srcset,
                      loaded: model.state.loaded,
                      crossOrigin,
                      sizes,
                      referrerPolicy,
                      fetchPriority,
                      useMap,
                      isMap,
                    }),
                    onLoad: model.methods.load,
                    onError: model.methods.error,
                    onExpose(event) {
                      model.methods.expose();
                      if (typeof onExpose === "function") onExpose(event);
                    },
                    onMounted,
                  });
                },
                else() {
                  return null;
                },
              }),
            ],
          );
        },
      }),
    ],
  );
}

export function createInputStore(props = {}) {
  const value_source = props.value;
  const default_value = source_value(
    value_source,
    props.defaultValue === undefined ? "" : props.defaultValue,
  );
  const store = new vm.InputCore({
    defaultValue: default_value,
    placeholder: props.placeholder || "",
    type: props.type || "text",
    disabled: Boolean(source_value(props.disabled, false)),
    autoFocus: Boolean(props.autoFocus),
    autoComplete: Boolean(props.autoComplete),
    allowClear: props.allowClear !== false,
    maxLength: props.maxLength,
    minLength: props.minLength,
    ignoreEnterEvent: Boolean(props.ignoreEnterEvent),
    onChange(value) {
      if (value_source && typeof value_source.as === "function") {
        value_source.as(value);
      }
      if (typeof props.onChange === "function") {
        props.onChange(value);
      }
    },
    onEnter: props.onEnter,
    onKeyDown: props.onKeyDown,
    onBlur: props.onBlur,
    onClear: props.onClear,
  });
  const unlistens = [];
  const value_unlisten = subscribe_source(value_source, (value) => {
    if (store.value !== value) {
      store.setValue(value, { silence: true });
    }
  });
  const disabled_unlisten = subscribe_source(props.disabled, (value) => {
    store.disabled = Boolean(value);
    store.emitStateChange?.();
    store.setValue(store.value, { silence: true });
  });
  if (value_unlisten) unlistens.push(value_unlisten);
  if (disabled_unlisten) unlistens.push(disabled_unlisten);
  return own_store_bindings(store, unlistens);
}

export function createCheckboxStore(props = {}) {
  const checked_source = props.checked;
  const store = new vm.CheckboxCore({
    checked: Boolean(source_value(checked_source, false)),
    disabled: Boolean(source_value(props.disabled, false)),
    onChange(value) {
      if (typeof props.onChange === "function") {
        props.onChange(value);
      } else if (checked_source && typeof checked_source.as === "function") {
        checked_source.as(value);
      }
      const controlled_value = Boolean(source_value(checked_source, value));
      if (store.value !== controlled_value) {
        store.setValue(controlled_value, { silence: true });
      }
    },
  });
  const unlistens = [];
  const checked_unlisten = subscribe_source(checked_source, (value) => {
    const checked = Boolean(value);
    if (store.value !== checked) {
      checked ? store.check() : store.uncheck();
    }
  });
  if (checked_unlisten) unlistens.push(checked_unlisten);
  return own_store_bindings(store, unlistens);
}

const BUTTON_VARIANTS = {
  default: "",
  primary: "dm-button--primary",
  secondary: "dm-button--secondary",
  outline: "dm-button--outline",
  ghost: "dm-button--ghost",
  destructive: "dm-button--danger",
  danger: "dm-button--danger",
  warn: "dm-button--danger",
  link: "dm-button--link",
};

const BUTTON_SIZES = {
  xs: "dm-button--xs",
  sm: "dm-button--sm",
  default: "dm-button--md",
  md: "dm-button--md",
  lg: "dm-button--lg",
  icon: "dm-button--icon",
  "icon-sm": "dm-button--icon-sm",
};

function button_class(state) {
  return static_classes([
    "dm-button dm-focus-ring",
    BUTTON_VARIANTS[state.variant] || BUTTON_VARIANTS.default,
    BUTTON_SIZES[state.size] || BUTTON_SIZES.default,
    state.loading ? "is-loading" : "",
    state.disabled ? "is-disabled" : "",
  ]);
}

function button_suffix(suffix) {
  return suffix ? View({
    type: "span",
    class: "dm-button__suffix",
    attributes: { n: "button-suffix" },
  }, Array.isArray(suffix) ? suffix : [suffix]) : null;
}

export function Button(props, children = []) {
  const {
    store: provided_store,
    class: extra_class,
    prefix,
    suffix,
    onUnmounted,
    ...rest
  } = props || {};
  const store = require_store("Button", provided_store, vm.ButtonCore);
  const state_ = refobj(store.state);
  const unlisten = store.onStateChange((state) => state_.as(state));

  return ui.ButtonPrimitive.Root(
    {
      ...rest,
      store,
      class: class_names([
        computed(state_, (state) => button_class(state)),
        extra_class,
      ]),
      attributes: {
        ...(rest.attributes || {}),
        type: (rest.attributes && rest.attributes.type) || "button",
        disabled: computed(state_, (state) =>
          state.disabled || state.loading ? true : undefined,
        ),
        "aria-busy": computed(state_, (state) =>
          state.loading ? "true" : undefined,
        ),
      },
      onUnmounted() {
        if (typeof unlisten === "function") unlisten();
        dispose_owned_store(store);
        if (typeof onUnmounted === "function") onUnmounted();
      },
    },
    [
      ui.ButtonPrimitive.Loading({ store }, [
        View({ class: "dm-spinner", attributes: { "aria-hidden": "true" } }),
      ]),
      prefix
        ? ui.ButtonPrimitive.Prefix(
            { class: "dm-button__prefix" },
            Array.isArray(prefix) ? prefix : [prefix],
          )
        : null,
      ui.ButtonPrimitive.Content({}, children),
      button_suffix(suffix),
    ].filter(Boolean),
  );
}

export function TextButton(props, children = []) {
  const render = props.href ? Link : props.store ? Button : View;
  return render({
    ...props,
    ...(!props.href && { type: "button" }),
    class: class_names([
      "dm-button dm-focus-ring dm-button--link dm-button--sm text-decoration-none",
      props.class,
    ]),
    attributes: { n: "text-button", ...(!props.href && { type: "button" }), ...props.attributes },
  }, render === Button || !props.suffix ? children : [...children, button_suffix(props.suffix)]);
}

export function IconButton(props, children = []) {
  const store = require_store(
    "IconButton",
    props && props.store,
    vm.ButtonCore,
  );
  if (!String(store.state.size || "").startsWith("icon")) {
    store.setSize("icon");
  }
  return Button(
    {
      ...props,
      store,
      class: class_names(["dm-icon-button", props.class]),
    },
    children,
  );
}

export function Input(props) {
  const {
    store: provided_store,
    class: extra_class,
    rootClass,
    rootAttributes,
    prefix,
    suffix,
    attributes,
    onMounted,
    onUnmounted,
    onChange,
    onKeyDown,
    onEnter,
    ...rest
  } = props || {};
  const store = require_store("Input", provided_store, vm.InputCore);
  const state_ = refobj(store.state);
  const unlisten = store.onStateChange((state) => state_.as(state));
  const show_clear_ = combine({ state: state_ }, ({ state }) =>
    Boolean(
      state.allowClear &&
      state.value !== "" &&
      state.value !== null &&
      state.value !== undefined &&
      !state.loading &&
      !state.disabled,
    ),
  );
  const show_suffix_ = combine(
    { state: state_, clear: show_clear_ },
    ({ state, clear }) => Boolean(suffix || clear || state.loading),
  );

  return ui.InputPrimitive.Root(
    {
      store,
      class: class_names([
        "dm-input-affix-wrapper",
        computed(state_, (state) =>
          static_classes([
            state.focus ? "dm-input-affix-wrapper-focused" : "",
            state.hovering && !state.disabled
              ? "dm-input-affix-wrapper-hovered"
              : "",
            state.disabled ? "dm-input-affix-wrapper-disabled" : "",
            state.loading ? "dm-input-affix-wrapper-loading" : "",
          ]),
        ),
        rootClass,
      ]),
      attributes: { n: "input-wrapper", ...(rootAttributes || {}) },
      onClick() {
        if (!state_.value.disabled) store.focus();
      },
      onUnmounted() {
        if (typeof unlisten === "function") unlisten();
        dispose_owned_store(store);
        if (typeof onUnmounted === "function") onUnmounted();
      },
    },
    [
      prefix
        ? View(
            {
              class: "dm-input-prefix",
              attributes: { n: "input-prefix" },
            },
            Array.isArray(prefix) ? prefix : [prefix],
          )
        : null,
      ui.InputPrimitive.Input({
        ...rest,
        store,
        class: class_names(["dm-input", extra_class]),
        attributes: { n: "input", ...(attributes || {}) },
        onMounted(event) {
          // The runtime renderer overwrites autocomplete with its default state.
          if (typeof attributes?.autocomplete === "string") {
            event.target.get$elm().setAttribute("autocomplete", attributes.autocomplete);
          }
          if (state_.value.autoFocus) event.target.get$elm().focus();
          if (typeof onMounted === "function") return onMounted(event);
        },
        onChange(event) {
          store.handleChange(event);
          if (typeof onChange === "function") onChange(event);
        },
        onKeyDown(event) {
          if (!event.isComposing && event.keyCode !== 229) {
            store.handleKeyDown(event);
            if (event.key === "Enter" && !store.ignoreEnterEvent && typeof onEnter === "function") onEnter(store.state.value);
          }
          if (typeof onKeyDown === "function") onKeyDown(event);
        },
      }),
      Show({
        when: show_suffix_,
        ok() {
          return View(
            {
              class: "dm-input-suffix",
              attributes: { n: "input-suffix" },
            },
            [
              ...(suffix ? (Array.isArray(suffix) ? suffix : [suffix]) : []),
              Show({
                when: show_clear_,
                ok() {
                  return ui.InputPrimitive.Clear(
                    {
                      as: "button",
                      store,
                      class: "dm-input-clear-icon dm-focus-ring",
                      attributes: {
                        n: "input-clear",
                        type: "button",
                        "aria-label": "清空输入",
                      },
                    },
                    [
                      Runtime.Icon({
                        name: "circle-x",
                        size: 14,
                        attributes: { n: "input-clear-icon" },
                      }),
                    ],
                  );
                },
              }),
              Show({
                when: computed(state_, (state) => state.loading),
                ok() {
                  return View({
                    class: "dm-input-loading dm-spinner",
                    attributes: {
                      n: "input-loading",
                      "aria-hidden": "true",
                    },
                  });
                },
              }),
            ],
          );
        },
      }),
    ],
  );
}

export function ArrayField(props = {}) {
  const { store: provided_store, render, onUnmounted, ...rest } = props;
  const store = require_store("ArrayField", provided_store, vm.ArrayFieldCore);
  const fields_ = ref(store.fields.slice());
  const unlisten = store.onStateChange(() => fields_.as(store.fields.slice()));
  return View(
    {
      ...rest,
      class: class_names(["dm-array-field", rest.class]),
      attributes: { n: "array-field", ...rest.attributes },
      onUnmounted() {
        unlisten();
        if (typeof onUnmounted === "function") onUnmounted();
      },
    },
    [For({ each: fields_, key: "id", render })],
  );
}

export function Textarea(props) {
  const {
    store: provided_store,
    class: extra_class,
    rootClass,
    showCount = false,
    rootAttributes,
    attributes,
    onMounted,
    onUnmounted,
    onKeyDown,
    ...rest
  } = props || {};
  const store = require_store("Textarea", provided_store, vm.InputCore);
  const state_ = refobj(store.state);
  const unlisten = store.onStateChange((state) => state_.as(state));

  return ui.TextareaPrimitive.Root(
    {
      store,
      class: class_names(["dm-textarea-root", rootClass]),
      attributes: { n: "textarea-root", ...rootAttributes },
      onUnmounted() {
        if (typeof unlisten === "function") unlisten();
        dispose_owned_store(store);
        if (typeof onUnmounted === "function") onUnmounted();
      },
    },
    [
      ui.TextareaPrimitive.Textarea({
        ...rest,
        store,
        attributes: { n: "textarea-input", ...attributes },
        onMounted(event) {
          // Timeless 0.33 applies initial textarea attributes before the DOM exists.
          const element = table_scroll_element(event);
          for (const [name, source] of Object.entries({
            n: "textarea-input",
            ...attributes,
          })) {
            const value = source_value(source);
            if (value !== undefined && value !== null && value !== false)
              element.setAttribute(name, value === true ? "" : String(value));
          }
          if (typeof onMounted === "function") onMounted(event);
        },
        class: class_names(["dm-textarea dm-field", extra_class]),
        onKeyDown(event) {
          store.handleKeyDown(event);
          if (typeof onKeyDown === "function") onKeyDown(event);
        },
      }),
      showCount
        ? ui.TextareaPrimitive.Count(
            {
              store,
              class: "dm-textarea-count",
              attributes: { n: "textarea-count" },
            },
            [],
          )
        : null,
    ].filter(Boolean),
  );
}

function file_picker_state_class(value, class_name) {
  return is_source(value)
    ? computed(value, (active) => (active ? class_name : ""))
    : value
      ? class_name
      : "";
}

export function FilePicker(props = {}) {
  const store = require_store("FilePicker", props.store, vm.FilePickerCore);
  const name = props.name || "file-picker";
  const error_visible = is_source(props.error)
    ? computed(props.error, (error) => Boolean(error))
    : Boolean(props.error);

  return ui.FilePickerPrimitive.Root(
    {
      store,
      class: class_names(["dm-file-picker", props.class]),
      attributes: { n: name, ...(props.attributes || {}) },
    },
    [
      ui.FilePickerPrimitive.Input({
        store,
        accept: props.accept ?? store.accept,
        multiple: Boolean(props.multiple),
        class: "dm-sr-only",
        attributes: {
          n: `${name}-input`,
          "aria-label": props.inputLabel || "选择文件",
          ...(props.inputAttributes || {}),
        },
        onChange: props.onChange,
      }),
      ui.FilePickerPrimitive.DropZone(
        {
          store,
          class: class_names([
            "dm-file-picker__drop-zone",
            file_picker_state_class(props.dragging, "is-dragging"),
            file_picker_state_class(props.invalid, "is-invalid"),
            file_picker_state_class(props.loading, "is-loading"),
          ]),
          attributes: {
            n: `${name}-drop-zone`,
            role: "button",
            tabindex: "0",
            "aria-label": props.dropZoneLabel || "点击选择或拖拽文件",
            ...(props.dropZoneAttributes || {}),
          },
          onKeyDown: props.onKeyDown,
        },
        [
          View(
            {
              class: "dm-file-picker__icon",
              attributes: { n: `${name}-icon`, "aria-hidden": "true" },
            },
            [
              Runtime.Icon({
                name: props.icon || "upload",
                size: props.iconSize || 24,
                attributes: { n: `${name}-upload-icon` },
              }),
            ],
          ),
          View(
            {
              class: "dm-file-picker__title",
              attributes: { n: `${name}-title` },
            },
            [props.title || "拖拽文件到此处"],
          ),
          props.hint
            ? View(
                {
                  class: "dm-file-picker__hint",
                  attributes: { n: `${name}-hint` },
                },
                [props.hint],
              )
            : null,
          props.formats
            ? View(
                {
                  class: "dm-file-picker__formats",
                  attributes: { n: `${name}-formats` },
                },
                [props.formats],
              )
            : null,
          Show({
            when: error_visible,
            ok() {
              return View(
                {
                  class: "dm-file-picker__error",
                  attributes: { n: `${name}-error`, role: "alert" },
                },
                [
                  Runtime.Icon({
                    name: "circle-alert",
                    size: 14,
                    attributes: { n: `${name}-error-icon` },
                  }),
                  View({ attributes: { n: `${name}-error-message` } }, [
                    props.error,
                  ]),
                ],
              );
            },
          }),
        ].filter(Boolean),
      ),
    ],
  );
}

function select_entry(select_store, entry) {
  if (is_instance(entry, vm.SelectGroupCore)) {
    return Fragment(
      {},
      [
        entry.label
          ? View(
              {
                class: "dm-select-group-label",
                attributes: { n: "select-group-label" },
              },
              [entry.label],
            )
          : null,
        For({
          each: entry.options || [],
          render(child) {
            return select_entry(select_store, child);
          },
        }),
      ].filter(Boolean),
    );
  }

  const item_ = refobj(entry.state);
  const unlisten = entry.onStateChange((state) => item_.as(state));
  const item = ui.SelectPrimitive.Item(
    {
      select$: select_store,
      item$: entry,
      attributes: {
        n: "select-option",
        role: "option",
        "aria-selected": computed(item_, (state) => String(state.selected)),
      },
      class: computed(item_, (state) =>
        static_classes([
          "dm-select-item",
          state.focused ? "is-focused" : "",
          state.selected ? "is-selected" : "",
          state.disabled ? "is-disabled" : "",
        ]),
      ),
    },
    [
      ui.SelectPrimitive.ItemText(
        {
          class: "dm-select-item-text",
          attributes: { n: "select-option-label" },
        },
        [entry.label],
      ),
      ui.SelectPrimitive.ItemIndicator(
        {
          store: entry,
          class: "dm-select-item-indicator",
          attributes: { n: "select-option-indicator" },
        },
        [
          Runtime.Icon({
            name: "check",
            size: 12,
            attributes: { n: "select-option-check-icon" },
          }),
        ],
      ),
    ],
  );

  return View(
    {
      class: "dm-select-item-root",
      attributes: { n: "select-option-root" },
      onMouseEnter() {
        select_store.handleMouseEnterItem(entry);
      },
      onMouseLeave() {
        select_store.handleMouseLeaveItem(entry);
      },
      onUnmounted() {
        if (typeof unlisten === "function") unlisten();
        item_.destroy?.();
      },
    },
    [item],
  );
}

function clear_select(store) {
  store.selected_item$?.setSelected(false);
  store.clear();
  store.hide();
}

export function Select(props = {}) {
  const {
    contentClass: content_class,
    rootClass: root_class,
    store: provided_store,
    class: extra_class,
    onUnmounted,
    ...rest
  } = props;
  const {
    onClick: provided_on_click,
    onPointerDown: provided_on_pointer_down,
    attributes: trigger_attributes,
    ...trigger_props
  } = rest;
  const store = require_store("Select", provided_store, vm.SelectCore);
  // Conditional children can finish mounting after the root starts unmounting.
  // Keep every derived Select state null-safe because refobj.destroy() clears
  // its snapshot before those queued computations have necessarily completed.
  const state_ = refobj(store.state);
  const unlisten = store.onStateChange((state) => state_.as(state));
  let suppress_next_click = false;
  let click_suppression_timer = null;

  function suppress_click_once() {
    suppress_next_click = true;
    globalThis.clearTimeout(click_suppression_timer);
    click_suppression_timer = globalThis.setTimeout(() => {
      suppress_next_click = false;
      click_suppression_timer = null;
    }, 1000);
  }

  function consume_click_suppression() {
    const suppressed = suppress_next_click;
    suppress_next_click = false;
    globalThis.clearTimeout(click_suppression_timer);
    click_suppression_timer = null;
    return suppressed;
  }

  function ensure_trigger_reference(event) {
    const event_target = event.currentTarget || event.target;
    const trigger_element =
      event_target?.get$elm?.() ||
      event_target?.closest?.(".dm-select") ||
      event_target;
    if (!trigger_element?.getBoundingClientRect) {
      return;
    }
    store.setTrigger?.(trigger_element);
    store.popper$?.setReference(
      {
        $el: trigger_element,
        getRect() {
          return trigger_element.getBoundingClientRect();
        },
      },
      { force: true },
    );
  }

  const primitive_select = ui.SelectPrimitive.Root(
    {
      store,
    },
    [
      ui.SelectPrimitive.Trigger(
        {
          ...trigger_props,
          store,
          attributes: {
            n: "select-trigger",
            ...trigger_attributes,
          },
          class: class_names([
            "dm-field dm-select",
            computed(state_, (state) =>
              static_classes([
                state?.open ? "is-open" : "",
                state?.disabled ? "is-disabled" : "",
              ]),
            ),
            extra_class,
          ]),
          onPointerDown(event) {
            const target = event.target;
            if (
              target?.tagName === "INPUT" ||
              target?.tagName === "TEXTAREA" ||
              target?.isContentEditable
            ) {
              provided_on_pointer_down?.(event);
              return;
            }
            event.preventDefault();
            event.stopPropagation();
            event.stopImmediatePropagation?.();
            ensure_trigger_reference(event);
            suppress_click_once();
            store.handleClickTrigger();
            provided_on_pointer_down?.(event);
          },
          onClick(event) {
            if (!consume_click_suppression()) {
              event.preventDefault();
              event.stopPropagation();
              ensure_trigger_reference(event);
              store.handleClickTrigger();
            }
            provided_on_click?.(event);
          },
        },
        [
          Show({
            when: computed(state_, (state) => Boolean(state?.search)),
            ok() {
              return ui.SelectPrimitive.Search({
                store,
                class: "dm-select-search",
                attributes: { n: "select-search-input" },
              });
            },
            else() {
              return View(
                {
                  class: class_names([
                    "dm-select-value",
                    computed(state_, (state) =>
                      state?.selectedOption ? "has-value" : "is-placeholder",
                    ),
                  ]),
                  attributes: { n: "select-value" },
                },
                [
                  computed(
                    state_,
                    (state) =>
                      state?.selectedOption?.label ??
                      state?.selectedOption?.value ??
                      state?.placeholder ??
                      "请选择",
                  ),
                ],
              );
            },
          }),
          View(
            {
              as: "button",
              class: "dm-select-clear dm-select-action dm-focus-ring",
              attributes: {
                n: "select-clear-button",
                type: "button",
                "aria-label": "清除选择",
              },
              onPointerDown(event) {
                event.preventDefault();
                event.stopPropagation();
              },
              onClick(event) {
                event.preventDefault();
                event.stopPropagation();
                clear_select(store);
              },
            },
            [
              Runtime.Icon({
                name: "circle-x",
                size: 14,
                attributes: { n: "select-clear-icon" },
              }),
            ],
          ),
          ui.SelectPrimitive.Icon(
            {
              store,
              class: "dm-select-action dm-select-chevron",
              attributes: { n: "select-chevron" },
            },
            [
              Runtime.Icon({
                name: "chevron-down",
                size: 14,
                attributes: { n: "select-chevron-icon" },
                class: class_names([
                  computed(state_, (state) => (state?.open ? "is-open" : "")),
                ]),
              }),
            ],
          ),
        ],
      ),
      Show({
        when: computed(state_, (state) => Boolean(state?.open)),
        ok() {
          return ui.SelectPrimitive.Content(
            {
              store,
              class: class_names(["dm-select-content", content_class]),
              attributes: { n: "select-popup", role: "listbox" },
              animation: {
                in: "is-entering",
                out: "is-exiting",
              },
            },
            () => [
              ui.SelectPrimitive.Viewport(
                {
                  store,
                  class: "dm-select-viewport",
                  attributes: { n: "select-options" },
                },
                [
                  Show({
                    when: computed(state_, (state) => Boolean(state?.loading)),
                    ok() {
                      return View(
                        {
                          class: "dm-select-state",
                          attributes: { n: "select-loading-state" },
                        },
                        ["加载中…"],
                      );
                    },
                    else() {
                      return Show({
                        when: computed(
                          state_,
                          (state) =>
                            (state?.options || store.raw_options || []).length >
                            0,
                        ),
                        ok() {
                          return For({
                            each: computed(
                              state_,
                              (state) =>
                                state?.options || store.raw_options || [],
                            ),
                            render(entry) {
                              return select_entry(store, entry);
                            },
                          });
                        },
                        else() {
                          return View(
                            {
                              class: "dm-select-state",
                              attributes: { n: "select-empty-state" },
                            },
                            ["暂无选项"],
                          );
                        },
                      });
                    },
                  }),
                ],
              ),
            ],
          );
        },
      }),
    ],
  );

  return View(
    {
      class: class_names([
        computed(state_, (state) =>
          static_classes([
            "dm-select-root",
            state?.allowClear &&
            state?.value !== null &&
            !state?.loading &&
            !state?.disabled
              ? "can-clear"
              : "",
            state?.open ? "is-open" : "",
            state?.disabled ? "is-disabled" : "",
          ]),
        ),
        root_class,
      ]),
      attributes: { n: "select-root" },
      onUnmounted() {
        consume_click_suppression();
        if (typeof unlisten === "function") unlisten();
        state_.destroy?.();
        if (typeof onUnmounted === "function") onUnmounted();
      },
    },
    [primitive_select],
  );
}

export function Checkbox(props) {
  const {
    store: provided_store,
    class: extra_class,
    id,
    indeterminate = false,
    text,
    textAttributes: text_attributes,
    onUnmounted,
    attributes,
    ...rest
  } = props || {};
  const store = require_store("Checkbox", provided_store, vm.CheckboxCore);
  const state_ = refobj(store.state);
  const unlisten = store.onStateChange((state) => state_.as(state));
  const indeterminate_class = is_source(indeterminate)
    ? computed(indeterminate, (value) => (value ? "is-indeterminate" : ""))
    : indeterminate
      ? "is-indeterminate"
      : "";
  const aria_checked_ = is_source(indeterminate)
    ? combine({ state: state_, indeterminate }, (state) =>
        state.indeterminate ? "mixed" : String(Boolean(state.state.checked)),
      )
    : computed(state_, (state) =>
        indeterminate ? "mixed" : String(Boolean(state.checked)),
      );

  return ui.CheckboxPrimitive.Root({ store }, [
    ui.CheckboxPrimitive.Input({
      store,
      id,
      attributes: { n: "checkbox-input" },
    }),
    ui.CheckboxPrimitive.Box(
      {
        ...rest,
        store,
        attributes: {
          n: "checkbox",
          type: "button",
          role: "checkbox",
          "aria-checked": aria_checked_,
          ...(attributes || {}),
        },
        class: class_names([
          computed(state_, (state) =>
            static_classes([
              "dm-checkbox",
              state.checked ? "is-checked" : "",
              state.disabled ? "is-disabled" : "",
            ]),
          ),
          indeterminate_class,
          extra_class,
        ]),
        onUnmounted() {
          if (typeof unlisten === "function") unlisten();
          dispose_owned_store(store);
          if (typeof onUnmounted === "function") onUnmounted();
        },
      },
      [
        View(
          {
            class: "dm-checkbox-box",
            attributes: { n: "checkbox-box" },
          },
          [
            Show({
              when: indeterminate,
              ok() {
                return View({
                  class: "dm-checkbox-indeterminate",
                  attributes: { n: "checkbox-indeterminate-icon" },
                });
              },
              else() {
                return Runtime.Icon({
                  name: "check",
                  size: 14,
                  attributes: { n: "checkbox-check-icon" },
                });
              },
            }),
          ],
        ),
        ...(typeof text === "undefined"
          ? []
          : [
              View(
                {
                  class: "dm-checkbox-text",
                  attributes: {
                    n: "checkbox-text",
                    ...(text_attributes || {}),
                  },
                },
                [text],
              ),
            ]),
      ],
    ),
  ]);
}

export function Dialog(props, children = []) {
  const {
    store: provided_store,
    class: extra_class,
    style,
    zIndex: manual_z_index,
    showClose = true,
    closeLabel = "关闭",
    cancelText = "取消",
    okText = "确认",
    onUnmounted,
    attributes,
    ...rest
  } = props || {};
  const store = require_store("Dialog", provided_store, vm.DialogCore);
  if (store.okBtn.state.variant === "default") {
    store.okBtn.setVariant("primary");
  }
  const state_ = refobj(store.state);
  const presence_state_ = refobj(store.presence.state);
  const was_exiting_ = ref(false);
  const layer_manager =
    typeof vm.getGlobalLayerManager === "function"
      ? vm.getGlobalLayerManager()
      : null;
  const z_index =
    manual_z_index ?? 200 + (layer_manager ? layer_manager.size * 50 : 0);
  const unlistens = [
    store.onStateChange((state) => state_.as(state)),
    store.presence.onStateChange((state) => {
      presence_state_.as(state);
      if (state.exit) was_exiting_.as(true);
      if (state.mounted) was_exiting_.as(false);
    }),
  ];

  return ui.DialogPrimitive.Root(
    {
      store,
      onUnmounted() {
        unlistens.forEach((unlisten) => {
          if (typeof unlisten === "function") unlisten();
        });
        if (typeof onUnmounted === "function") onUnmounted();
      },
    },
    () => [
      ui.DialogPrimitive.Overlay({
        store,
        zIndex: z_index,
        class: computed(presence_state_, (state) =>
          static_classes([
            "dm-dialog-overlay",
            state.enter ? "is-entering" : "",
            state.exit || (!state.mounted && was_exiting_.value)
              ? "is-exiting"
              : "",
          ]),
        ),
      }),
      View(
        {
          class: "dm-dialog-positioner",
          style: { "z-index": z_index + 1 },
        },
        [
          View(
            {
              style: computed(state_, (state) => {
                const rect = state.viewportRect;
                if (!rect) return {};
                return {
                  position: "fixed",
                  left: `${rect.left + rect.width / 2}px`,
                  top: `${rect.top + rect.height / 2}px`,
                  transform: "translate(-50%, -50%)",
                };
              }),
            },
            [
              ui.DialogPrimitive.Content(
                {
                  ...rest,
                  store,
                  zIndex: z_index + 1,
                  style,
                  attributes: {
                    role: "dialog",
                    "aria-modal": "true",
                    ...attributes,
                  },
                  class: computed(presence_state_, (state) =>
                    static_classes([
                      "dm-dialog-content",
                      state.enter ? "is-entering" : "",
                      state.exit || (!state.mounted && was_exiting_.value)
                        ? "is-exiting"
                        : "",
                      extra_class,
                    ]),
                  ),
                },
                [
                  Show({
                    when: computed(state_, (state) => Boolean(state.title)),
                    ok() {
                      return ui.DialogPrimitive.Header(
                        { store, class: "dm-dialog-header" },
                        [
                          ui.DialogPrimitive.Title(
                            { store, class: "dm-dialog-title" },
                            [computed(state_, (state) => state.title || "")],
                          ),
                        ],
                      );
                    },
                  }),
                  Fragment(
                    {},
                    typeof children === "function" ? children() : children,
                  ),
                  showClose
                    ? ui.DialogPrimitive.Close(
                        {
                          store,
                          class: "dm-dialog-close dm-focus-ring",
                          attributes: { "aria-label": closeLabel },
                        },
                        [Runtime.Icon({ name: "x", size: 16 })],
                      )
                    : null,
                  Show({
                    when: computed(state_, (state) => Boolean(state.footer)),
                    ok() {
                      return ui.DialogPrimitive.Footer(
                        { store, class: "dm-dialog-footer" },
                        [
                          Button({ store: store.cancelBtn }, [cancelText]),
                          Button({ store: store.okBtn }, [okText]),
                        ],
                      );
                    },
                  }),
                ].filter(Boolean),
              ),
            ],
          ),
        ],
      ),
    ],
  );
}

export function DialogHeader(props = {}, children = []) {
  return View(
    { ...props, class: class_names(["dm-dialog-header", props.class]) },
    children,
  );
}

export function DialogTitle(props = {}, children = []) {
  return View(
    {
      ...props,
      class: class_names(["dm-dialog-title", props.class]),
    },
    children,
  );
}

export function DialogDescription(props = {}, children = []) {
  return View(
    {
      ...props,
      class: class_names(["dm-dialog-description", props.class]),
    },
    children,
  );
}

export function DialogBody(props = {}, children = []) {
  return View(
    { ...props, class: class_names(["dm-dialog-body", props.class]) },
    children,
  );
}

export function DialogFooter(props = {}, children = []) {
  return View(
    { ...props, class: class_names(["dm-dialog-footer", props.class]) },
    children,
  );
}

export function Confirm(props = {}, children = []) {
  const {
    name = "confirm",
    title = "确认操作",
    description = "",
    attributes,
    ...dialog_props
  } = props;
  const content = Array.isArray(children) ? children : [children];

  return Dialog(
    {
      ...dialog_props,
      showClose: dialog_props.showClose ?? false,
      attributes: {
        ...attributes,
        n: `${name}-dialog`,
        role: "alertdialog",
      },
    },
    [
      DialogHeader(
        { attributes: { n: `${name}-header` } },
        [
          DialogTitle({ attributes: { n: `${name}-title` } }, [title]),
          description
            ? DialogDescription({ attributes: { n: `${name}-description` } }, [
                description,
              ])
            : null,
        ].filter(Boolean),
      ),
      ...content,
    ].filter(Boolean),
  );
}

export function Drawer(props, children = []) {
  const {
    store: provided_store,
    class: extra_class,
    style,
    placement = "right",
    zIndex: manual_z_index,
    showClose = true,
    closeLabel = "关闭",
    cancelText = "取消",
    okText = "确认",
    onUnmounted,
    attributes,
    ...rest
  } = props || {};
  const store = require_store("Drawer", provided_store, vm.DialogCore);
  const state_ = refobj(store.state);
  const presence_state_ = refobj(store.presence.state);
  const was_exiting_ = ref(false);
  const resolved_placement = placement === "left" ? "left" : "right";
  const layer_manager =
    typeof vm.getGlobalLayerManager === "function"
      ? vm.getGlobalLayerManager()
      : null;
  const z_index =
    manual_z_index ?? 200 + (layer_manager ? layer_manager.size * 50 : 0);
  const unlistens = [
    store.onStateChange((state) => state_.as(state)),
    store.presence.onStateChange((state) => {
      presence_state_.as(state);
      if (state.exit) was_exiting_.as(true);
      if (state.mounted) was_exiting_.as(false);
    }),
  ];

  return ui.DialogPrimitive.Root(
    {
      store,
      onUnmounted() {
        unlistens.forEach((unlisten) => {
          if (typeof unlisten === "function") unlisten();
        });
        if (typeof onUnmounted === "function") onUnmounted();
      },
    },
    () => [
      ui.DialogPrimitive.Overlay({
        store,
        zIndex: z_index,
        onClick(event) {
          if (event.target === event.currentTarget && state_.value.closeable) {
            store.hide();
          }
        },
        class: computed(presence_state_, (state) =>
          static_classes([
            "dm-drawer-overlay",
            state.enter ? "is-entering" : "",
            state.exit || (!state.mounted && was_exiting_.value)
              ? "is-exiting"
              : "",
          ]),
        ),
      }),
      View(
        {
          class: static_classes([
            "dm-drawer-positioner",
            `is-${resolved_placement}`,
          ]),
          style: { "z-index": z_index + 1 },
        },
        [
          ui.DialogPrimitive.Content(
            {
              ...rest,
              store,
              zIndex: z_index + 1,
              style,
              attributes: {
                role: "dialog",
                "aria-modal": "true",
                ...attributes,
              },
              class: computed(presence_state_, (state) =>
                static_classes([
                  "dm-drawer-content",
                  `is-${resolved_placement}`,
                  state.enter ? "is-entering" : "",
                  state.exit || (!state.mounted && was_exiting_.value)
                    ? "is-exiting"
                    : "",
                  extra_class,
                ]),
              ),
            },
            [
              Show({
                when: computed(state_, (state) => Boolean(state.title)),
                ok() {
                  return ui.DialogPrimitive.Header(
                    { store, class: "dm-drawer-header" },
                    [
                      ui.DialogPrimitive.Title(
                        { store, class: "dm-drawer-title" },
                        [computed(state_, (state) => state.title || "")],
                      ),
                    ],
                  );
                },
              }),
              Fragment(
                {},
                typeof children === "function" ? children() : children,
              ),
              showClose
                ? ui.DialogPrimitive.Close(
                    {
                      store,
                      class: "dm-drawer-close dm-focus-ring",
                      attributes: { "aria-label": closeLabel },
                    },
                    [Runtime.Icon({ name: "x", size: 18 })],
                  )
                : null,
              Show({
                when: computed(state_, (state) => Boolean(state.footer)),
                ok() {
                  return ui.DialogPrimitive.Footer(
                    { store, class: "dm-drawer-footer" },
                    [
                      Button({ store: store.cancelBtn }, [cancelText]),
                      Button({ store: store.okBtn }, [okText]),
                    ],
                  );
                },
              }),
            ].filter(Boolean),
          ),
        ],
      ),
    ],
  );
}

export function DrawerHeader(props = {}, children = []) {
  return View(
    { ...props, class: class_names(["dm-drawer-header", props.class]) },
    children,
  );
}

export function DrawerTitle(props = {}, children = []) {
  return View(
    {
      ...props,
      class: class_names(["dm-drawer-title", props.class]),
    },
    children,
  );
}

export function DrawerDescription(props = {}, children = []) {
  return View(
    {
      ...props,
      class: class_names(["dm-drawer-description", props.class]),
    },
    children,
  );
}

export function DrawerBody(props = {}, children = []) {
  return View(
    { ...props, class: class_names(["dm-drawer-body", props.class]) },
    children,
  );
}

export function DrawerFooter(props = {}, children = []) {
  return View(
    { ...props, class: class_names(["dm-drawer-footer", props.class]) },
    children,
  );
}

function create_tooltip_model(store) {
  let hide_timeout = null;
  let content_hovered = false;
  const layer = new vm.DismissableLayerCore();
  layer.setRect(() => store.popper.floating?.getRect());
  layer.addBranch(() => store.popper.reference?.getRect());

  function clear_hide() {
    clearTimeout(hide_timeout);
    hide_timeout = null;
  }

  function hide() {
    clear_hide();
    layer.unregister();
    store.hide();
  }

  function show() {
    clear_hide();
    store.show();
    layer.register();
  }

  function schedule_hide() {
    clear_hide();
    hide_timeout = setTimeout(hide, 240);
  }

  const unlisten_dismiss = layer.onDismiss(hide);

  return {
    show,
    hide,
    schedule_hide,
    enter_content() {
      content_hovered = true;
      show();
    },
    leave_content() {
      content_hovered = false;
      schedule_hide();
    },
    blur() {
      if (!content_hovered) hide();
    },
    destroy() {
      hide();
      unlisten_dismiss();
      store.presence.unmount();
    },
  };
}

export function Tooltip(props, children = []) {
  const {
    store: provided_store,
    content,
    class: extra_class,
    attributes,
    onContentMouseEnter,
    onContentMouseLeave,
  } = props;
  const store = require_store("Tooltip", provided_store);
  const model = create_tooltip_model(store);
  const tooltip_id = `dm-tooltip-${store.unique_id}`;
  const state_ = refobj(store.state);
  const unlisten = store.onStateChange((state) => state_.as(state));

  return Fragment(
    {
      onUnmounted() {
        unlisten();
        state_.destroy();
        model.destroy();
      },
    },
    [
      View(
        {
          class: "dm-tooltip-trigger dm-focus-ring",
          attributes: {
            n: "tooltip-trigger",
            tabindex: "0",
            "aria-describedby": tooltip_id,
            ...attributes,
          },
          onMounted({ target }) {
            store.popper.setReference({
              $el: target,
              getRect: () => target.getBoundingClientRect(),
            });
          },
          onMouseEnter: model.show,
          onMouseLeave: model.schedule_hide,
          onFocus: model.show,
          onBlur: model.blur,
          onKeyDown(event) {
            if (event.key === "Escape") model.hide();
          },
        },
        children,
      ),
      Runtime.Portal({}, [
        ui.PopperPrimitive.Content(
          {
            store: store.popper,
            zIndex: 1100,
            attributes: { n: "tooltip-positioner" },
            style: computed(state_, (state) => ({
              display: state.visible ? "block" : "none",
            })),
            onReferenceOutOfView: model.hide,
            onMouseEnter(event) {
              model.enter_content();
              if (typeof onContentMouseEnter === "function")
                onContentMouseEnter(event);
            },
            onMouseLeave(event) {
              model.leave_content();
              if (typeof onContentMouseLeave === "function")
                onContentMouseLeave(event);
            },
          },
          [
            ui.TooltipPrimitive.Content(
              {
                store,
                class: class_names(["dm-tooltip-content", extra_class]),
                attributes: {
                  n: "tooltip-content",
                  id: tooltip_id,
                  role: "tooltip",
                },
              },
              [content],
            ),
          ],
        ),
      ]),
    ],
  );
}

export function Popover(props, children = []) {
  const {
    store: provided_store,
    content,
    title,
    class: extra_class,
    triggerClass,
    onTriggerMouseEnter,
    onTriggerMouseLeave,
    onContentMouseEnter,
    onContentMouseLeave,
    onUnmounted,
    ...content_props
  } = props || {};
  const store = require_store("Popover", provided_store, vm.PopoverCore);
  const presence_state_ = refobj(store.presence.state);
  const was_exiting_ = ref(false);
  const unlisten = store.presence.onStateChange((state) => {
    presence_state_.as(state);
    if (state.exit) was_exiting_.as(true);
    if (state.mounted) was_exiting_.as(false);
  });
  const uses_hover_trigger =
    typeof onTriggerMouseEnter === "function" ||
    typeof onTriggerMouseLeave === "function";
  const trigger = uses_hover_trigger
    ? View(
        {
          class: class_names(["dm-popover-trigger", triggerClass]),
          onMounted(event) {
            const root = event.target;
            const trigger_children =
              typeof root.getChildren === "function" ? root.getChildren() : [];
            const target =
              trigger_children.find(
                (child) => child && child.getType && child.getType() === "view",
              ) ||
              trigger_children[0] ||
              root;
            store.popper.setReference(
              {
                $el: target,
                getRect: () => target.getBoundingClientRect(),
              },
              { force: true },
            );
          },
          onMouseEnter: onTriggerMouseEnter,
          onMouseLeave: onTriggerMouseLeave,
        },
        children,
      )
    : ui.PopoverPrimitive.Trigger(
        { store, class: class_names(["dm-popover-trigger", triggerClass]) },
        children,
      );

  return ui.PopoverPrimitive.Root(
    {
      store,
      onUnmounted() {
        if (typeof unlisten === "function") unlisten();
        if (typeof onUnmounted === "function") onUnmounted();
      },
    },
    [
      trigger,
      ui.PopoverPrimitive.Portal({ store }, [
        ui.PopoverPrimitive.Content(
          {
            ...content_props,
            store,
            zIndex: 1000,
            onMouseEnter: onContentMouseEnter,
            onMouseLeave: onContentMouseLeave,
            class: computed(presence_state_, (state) =>
              static_classes([
                "dm-popover-content",
                state.enter ? "is-entering" : "",
                state.exit || (!state.mounted && was_exiting_.value)
                  ? "is-exiting"
                  : "",
                extra_class,
              ]),
            ),
          },
          [
            title ? View({ class: "dm-popover-title" }, [title]) : null,
            Fragment({}, content || []),
          ].filter(Boolean),
        ),
      ]),
    ],
  );
}

function is_instance(value, Type) {
  return Boolean(typeof Type === "function" && value instanceof Type);
}

function dropdown_separator() {
  return ui.DropdownMenuPrimitive.Separator({
    class: "dm-dropdown-separator",
  });
}

function dropdown_group(group) {
  const state_ = refobj(group.state);
  const unlisten = group.onStateChange((state) => state_.as(state));
  return ui.DropdownMenuPrimitive.Group(
    {
      store: group,
      onUnmounted() {
        if (typeof unlisten === "function") unlisten();
      },
    },
    [
      Show({
        when: computed(state_, (state) => Boolean(state.label)),
        ok() {
          return ui.DropdownMenuPrimitive.Label(
            { class: "dm-dropdown-label" },
            [computed(state_, (state) => state.label || "")],
          );
        },
      }),
      For({
        each: computed(state_, (state) => state.items || []),
        render: dropdown_entry,
      }),
    ],
  );
}

function dropdown_item(store) {
  const state_ = refobj(store.state);
  const menu_state_ = refobj(store.menu ? store.menu.state : {});
  const unlistens = [
    store.onStateChange((state) => state_.as(state)),
    store.menu
      ? store.menu.onStateChange((state) => menu_state_.as(state))
      : null,
  ];
  const is_checkable_ = computed(state_, (state) =>
    Object.prototype.hasOwnProperty.call(state, "checked"),
  );
  const is_checked_ = computed(state_, (state) =>
    Boolean(state.checked === true || state.checked === "indeterminate"),
  );

  return View(
    {
      onUnmounted() {
        unlistens.forEach((unlisten) => {
          if (typeof unlisten === "function") unlisten();
        });
      },
    },
    [
      ui.DropdownMenuPrimitive.Item(
        {
          store,
          class: computed(state_, (state) =>
            static_classes([
              "dm-dropdown-item",
              state.focused ? "is-focused" : "",
              state.disabled ? "is-disabled" : "",
              state.variant === "destructive" ? "is-destructive" : "",
            ]),
          ),
        },
        [
          Show({
            when: is_checkable_,
            ok() {
              return View({ class: "dm-dropdown-check" }, [
                Show({
                  when: is_checked_,
                  ok() {
                    return Runtime.Icon({ name: "check", size: 14 });
                  },
                }),
              ]);
            },
          }),
          store.icon ? View({ class: "dm-dropdown-icon" }, [store.icon]) : null,
          View({ class: "dm-dropdown-item-label" }, [store.label]),
          store.shortcut
            ? View({ class: "dm-dropdown-shortcut" }, [store.shortcut])
            : null,
          store.menu ? Runtime.Icon({ name: "chevron-right", size: 14 }) : null,
        ].filter(Boolean),
      ),
      store.menu
        ? Show({
            when: computed(menu_state_, (state) => Boolean(state.open)),
            ok() {
              return ui.DropdownMenuPrimitive.SubMenuContent(
                { store: store.menu },
                [
                  View({ class: "dm-dropdown-content" }, [
                    For({
                      each: computed(menu_state_, (state) => state.items || []),
                      render: dropdown_entry,
                    }),
                  ]),
                ],
              );
            },
          })
        : null,
    ].filter(Boolean),
  );
}

function dropdown_entry(entry) {
  if (is_instance(entry, vm.MenuSeparatorCore)) {
    return dropdown_separator();
  }
  if (is_instance(entry, vm.MenuGroupCore)) {
    return dropdown_group(entry);
  }
  return dropdown_item(entry);
}

export function DropdownMenu(props, children = []) {
  const { store: provided_store, class: extra_class, ...rest } = props || {};
  const store = require_store(
    "DropdownMenu",
    provided_store,
    vm.DropdownMenuCore,
  );
  const state_ = refobj(store.state);
  const unlisten = store.onStateChange((state) => state_.as(state));

  return Fragment(
    {
      onUnmounted() {
        if (typeof unlisten === "function") unlisten();
      },
    },
    [
      children.length
        ? ui.DropdownMenuPrimitive.Trigger({ store }, children)
        : null,
      ui.DropdownMenuPrimitive.Content({
        ...rest,
        store,
        class: class_names(["dm-dropdown-content", extra_class]),
        attributes: { n: "dropdown-menu", ...(rest.attributes || {}) },
        animation: { in: "is-entering", out: "is-exiting" },
      }, () => [
        For({
          each: computed(state_, (state) => state.items || []),
          render: dropdown_entry,
        }),
      ]),
    ].filter(Boolean),
  );
}

export const Dropdown = DropdownMenu;

function pagination_source(value, fallback) {
  return is_source(value) ? value : ref(value === undefined ? fallback : value);
}

export function pagination_items(page, page_count) {
  const total = Math.max(1, Number(page_count) || 1);
  const current = Math.min(total, Math.max(1, Number(page) || 1));
  const item = (value) => ({ key: `page-${value}`, page: value });
  const ellipsis = (key) => ({ key, page: null });

  if (total <= 7) {
    return Array.from({ length: total }, (_, index) => item(index + 1));
  }
  if (current <= 4) {
    return [1, 2, 3, 4, 5].map(item).concat(ellipsis("next"), item(total));
  }
  if (current >= total - 3) {
    return [
      item(1),
      ellipsis("previous"),
      ...[total - 4, total - 3, total - 2, total - 1, total].map(item),
    ];
  }
  return [
    item(1),
    ellipsis("previous"),
    item(current - 1),
    item(current),
    item(current + 1),
    ellipsis("next"),
    item(total),
  ];
}

function create_pagination_model(props) {
  const page_ = pagination_source(props.page, 1);
  const page_count_ = pagination_source(props.pageCount, 1);
  const initial_ = pagination_source(props.list?.state.initial ?? props.initial, false);
  const loading_ = pagination_source(props.list?.state.loading ?? props.loading, false);
  const busy_ = combine({ initial: initial_, loading: loading_ }, ({ initial, loading }) => initial || loading);
  const refreshing_ = combine({ initial: initial_, loading: loading_ }, ({ initial, loading }) => !initial && loading);
  const has_change_handler = typeof props.onChange === "function";
  const previous_disabled_ = combine(
    { page: page_, loading: busy_ },
    (state) =>
      state.loading ||
      (!has_change_handler && typeof props.onPrevious !== "function") ||
      Number(state.page) <= 1,
  );
  const next_disabled_ = combine(
    { page: page_, pageCount: page_count_, loading: busy_ },
    (state) =>
      state.loading ||
      (!has_change_handler && typeof props.onNext !== "function") ||
      Number(state.page) >= Math.max(1, Number(state.pageCount)),
  );
  const page_items_ = combine(
    { page: page_, pageCount: page_count_ },
    (state) => pagination_items(state.page, state.pageCount),
  );

  function change_page(target_page) {
    const current = Math.max(1, Number(page_.value) || 1);
    const page_count = Math.max(1, Number(page_count_.value) || 1);
    const target = Math.min(page_count, Math.max(1, Number(target_page) || 1));
    if (busy_.value || target === current) return null;
    if (has_change_handler) {
      return props.onChange(target, source_value(props.pageSize));
    }
    if (target === current - 1 && typeof props.onPrevious === "function") {
      return props.onPrevious();
    }
    if (target === current + 1 && typeof props.onNext === "function") {
      return props.onNext();
    }
    return null;
  }

  const ui = {
    next_button$: new vm.ButtonCore({
      variant: "outline",
      size: "icon-sm",
      disabled: Boolean(next_disabled_.value),
      onClick() {
        return change_page(Number(page_.value) + 1);
      },
    }),
    previous_button$: new vm.ButtonCore({
      variant: "outline",
      size: "icon-sm",
      disabled: Boolean(previous_disabled_.value),
      onClick() {
        return change_page(Number(page_.value) - 1);
      },
    }),
  };
  const unlistens = [
    next_disabled_.subscribe({
      onChange(value) {
        if (value) {
          ui.next_button$.disable();
        } else {
          ui.next_button$.enable();
        }
      },
    }),
    previous_disabled_.subscribe({
      onChange(value) {
        if (value) {
          ui.previous_button$.disable();
        } else {
          ui.previous_button$.enable();
        }
      },
    }),
  ];

  return {
    state: {
      initial: initial_,
      loading: loading_,
      busy: busy_,
      refreshing: refreshing_,
      page: page_,
      page_items: page_items_,
    },
    ui,
    methods: {
      changePage: change_page,
      destroy() {
        unlistens.forEach((unlisten) => unlisten?.());
        Object.values(ui).forEach((store) => store.destroy?.());
        previous_disabled_.destroy?.();
        next_disabled_.destroy?.();
        page_items_.destroy?.();
        busy_.destroy?.();
        refreshing_.destroy?.();
      },
    },
  };
}

export function Pagination(props = {}) {
  const model = create_pagination_model(props);
  return View(
    {
      class: class_names(["dm-pagination", props.class]),
      attributes: {
        n: "pagination",
        role: "navigation",
        "aria-label": props.ariaLabel || "分页",
        ...(props.attributes || {}),
      },
      onUnmounted() {
        model.methods.destroy();
        if (typeof props.onUnmounted === "function") {
          props.onUnmounted();
        }
      },
    },
    [
      View(
        {
          class: computed(model.state.initial, (initial) =>
            static_classes([
              "dm-pagination__summary",
              initial ? "is-loading" : "",
            ]),
          ),
          attributes: {
            n: "pagination-summary",
            "aria-live": "polite",
            "aria-busy": model.state.busy,
          },
        },
        [
          props.summary || "",
          Show({
            when: model.state.initial,
            ok() {
              return Skeleton({
                class: "dm-pagination__summary-skeleton",
                attributes: {
                  n: "pagination-summary-skeleton",
                  "aria-hidden": "true",
                },
              });
            },
          }),
          Show({
            when: model.state.refreshing,
            ok() {
              return View({
                class: "dm-spinner",
                style: { display: "inline-block", "margin-inline-start": "var(--dm-space-2)", "vertical-align": "middle" },
                attributes: { n: "pagination-loading", role: "status", "aria-label": "分页加载中" },
              });
            },
          }),
        ],
      ),
      View(
        {
          class: computed(model.state.initial, (initial) =>
            static_classes([
              "dm-pagination__controls",
              initial ? "is-loading" : "",
            ]),
          ),
          attributes: {
            n: "pagination-controls",
            "aria-busy": model.state.busy,
          },
        },
        [
          Button(
            {
              store: model.ui.previous_button$,
              class: "dm-pagination__button",
              attributes: {
                n: "pagination-previous",
                type: "button",
                title: props.previousLabel || "上一页",
                "aria-label": props.previousLabel || "上一页",
              },
            },
            [
              Runtime.Icon({
                name: "chevron-left",
                size: 15,
                attributes: { n: "pagination-previous-icon" },
              }),
            ],
          ),
          View(
            {
              class: "dm-pagination__pages",
              attributes: { n: "pagination-pages", "aria-live": "polite" },
            },
            [
              For({
                key: "key",
                each: model.state.page_items,
                render(item) {
                  if (item.page === null) {
                    return View(
                      {
                        class: "dm-pagination__ellipsis",
                        attributes: {
                          n: `pagination-${item.key}-ellipsis`,
                          "aria-hidden": "true",
                        },
                      },
                      ["…"],
                    );
                  }
                  return View(
                    {
                      as: "button",
                      class: computed(model.state.page, (page) =>
                        static_classes([
                          "dm-pagination__page dm-focus-ring",
                          Number(page) === item.page ? "is-active" : "",
                        ]),
                      ),
                      attributes: {
                        n: `pagination-page-${item.page}`,
                        type: "button",
                        "aria-label": `第 ${item.page} 页`,
                        "aria-current": computed(model.state.page, (page) =>
                          Number(page) === item.page ? "page" : undefined,
                        ),
                        disabled: computed(model.state.busy, (busy) =>
                          busy || typeof props.onChange !== "function"
                            ? true
                            : undefined,
                        ),
                      },
                      onClick() {
                        return model.methods.changePage(item.page);
                      },
                    },
                    [String(item.page)],
                  );
                },
              }),
            ],
          ),
          Button(
            {
              store: model.ui.next_button$,
              class: "dm-pagination__button",
              attributes: {
                n: "pagination-next",
                type: "button",
                title: props.nextLabel || "下一页",
                "aria-label": props.nextLabel || "下一页",
              },
            },
            [
              Runtime.Icon({
                name: "chevron-right",
                size: 15,
                attributes: { n: "pagination-next-icon" },
              }),
            ],
          ),
          Show({
            when: model.state.initial,
            ok() {
              return Skeleton({
                class: "dm-pagination__controls-skeleton",
                attributes: {
                  n: "pagination-controls-skeleton",
                  "aria-hidden": "true",
                },
              });
            },
          }),
        ].filter(Boolean),
      ),
    ],
  );
}

function field_part(part, props, children, render = View) {
  return render({
    ...props,
    class: class_names([`dm-form-${part}`, props.class]),
    attributes: { n: part, ...props.attributes },
  }, children);
}

export function Field(props = {}, children = []) {
  return field_part("field", props, children);
}

export function FieldLabel(props = {}, children = []) {
  const { group = false, ...rest } = props;
  return field_part("field-label", rest, children, group ? View : Runtime.Label);
}

export function FieldContent(props = {}, children = []) {
  return field_part("field-content", props, children);
}

export function FieldPrefix(props = {}, children = []) {
  return field_part("field-prefix", props, children);
}

export function FieldInput(props = {}, children = []) {
  return field_part("field-input", props, children);
}

export function FieldHelp(props = {}, children = []) {
  return field_part("field-help", props, children);
}

export function FieldError(props = {}, children = []) {
  return field_part("field-error", { ...props, attributes: { role: "alert", ...props.attributes } }, children);
}

export function Label(props = {}, children = []) {
  return View(
    {
      ...props,
      class: class_names(["dm-label", props.class]),
      attributes: { n: "label", ...(props.attributes || {}) },
    },
    children,
  );
}

export function Tag(props = {}, children = []) {
  const { variant = "default", name = "tag", ...rest } = props;
  const variants = {
    default: "",
    success: "dm-tag--success",
    warning: "dm-tag--warning",
    destructive: "dm-tag--danger",
    danger: "dm-tag--danger",
    info: "dm-tag--info",
  };
  return View(
    {
      as: "span",
      ...rest,
      class: class_names(["dm-tag", variants[variant] || "", rest.class]),
      attributes: { n: name, ...(rest.attributes || {}) },
    },
    children,
  );
}

export function PlatformIcon(props = {}) {
  const favicon = String(source_value(props.favicon, "") || "");
  if (!favicon.includes("#")) return null;
  const semantic_name = props.name || "platform-icon";
  return Runtime.SVG.SVG(
    {
      class: props.class,
      attributes: {
        n: semantic_name,
        viewBox: "0 0 32 32",
        "aria-hidden": "true",
        focusable: "false",
        ...(props.attributes || {}),
      },
    },
    [
      Runtime.SVG.Use({
        attributes: { n: `${semantic_name}-symbol`, href: props.favicon },
      }),
    ],
  );
}

export function PlatformTag(props = {}) {
  const { favicon, label, name = "platform-tag", ...rest } = props;
  return Tag(
    {
      ...rest,
      name,
      class: class_names(["dm-platform-tag", rest.class]),
    },
    [
      Show({
        when: favicon,
        ok() {
          return PlatformIcon({
            class: "dm-platform-tag__icon",
            favicon,
            name: `${name}-icon`,
          });
        },
      }),
      View(
        {
          as: "span",
          class: "dm-platform-tag__label",
          attributes: { n: `${name}-label` },
        },
        Array.isArray(label) ? label : [label ?? ""],
      ),
    ],
  );
}

export { Tag as Badge };

function tabs_handle_keydown(event, orientation) {
  const key = event && event.key;
  const previous_key = orientation === "vertical" ? "ArrowUp" : "ArrowLeft";
  const next_key = orientation === "vertical" ? "ArrowDown" : "ArrowRight";
  if (![previous_key, next_key, "Home", "End"].includes(key)) return;

  const tablist = event.currentTarget;
  const tabs = Array.from(
    tablist.querySelectorAll('[role="tab"]:not([disabled])'),
  );
  if (tabs.length === 0) return;

  const current_index = tabs.indexOf(event.target.closest('[role="tab"]'));
  let next_index = current_index < 0 ? 0 : current_index;
  if (key === "Home") next_index = 0;
  else if (key === "End") next_index = tabs.length - 1;
  else if (key === previous_key) {
    next_index = (next_index - 1 + tabs.length) % tabs.length;
  } else {
    next_index = (next_index + 1) % tabs.length;
  }

  event.preventDefault();
  tabs[next_index].focus();
  tabs[next_index].click();
}

export function Tabs(props = {}, children = []) {
  const {
    class: extra_class,
    each,
    key = "value",
    orientation = "horizontal",
    onKeyDown,
    render,
    ...rest
  } = props;
  const tab_children =
    each && typeof render === "function"
      ? [For({ each, key, render })]
      : children;
  return View(
    {
      ...rest,
      class: class_names(["dm-tabs", extra_class]),
      attributes: {
        n: "tabs",
        role: "tablist",
        "aria-orientation": orientation,
        ...(rest.attributes || {}),
      },
      onKeyDown(event) {
        tabs_handle_keydown(event, orientation);
        if (typeof onKeyDown === "function") onKeyDown(event);
      },
    },
    tab_children,
  );
}

export function Tab(props = {}, children = []) {
  const { class: extra_class, selected = false, ...rest } = props;
  const selected_class = is_source(selected)
    ? computed(selected, (value) => (value ? "is-active" : ""))
    : selected
      ? "is-active"
      : "";
  const aria_selected = is_source(selected)
    ? computed(selected, (value) => String(Boolean(value)))
    : String(Boolean(selected));
  const tab_index = is_source(selected)
    ? computed(selected, (value) => (value ? "0" : "-1"))
    : selected
      ? "0"
      : "-1";
  return View(
    {
      ...rest,
      type: "button",
      class: class_names(["dm-tab dm-focus-ring", selected_class, extra_class]),
      attributes: {
        n: "tab",
        type: "button",
        role: "tab",
        "aria-selected": aria_selected,
        tabindex: tab_index,
        ...(rest.attributes || {}),
      },
    },
    children,
  );
}

export function Card(props = {}, children = []) {
  return View(
    {
      ...props,
      class: class_names(["dm-card dm-panel", props.class]),
      attributes: { n: "card", ...(props.attributes || {}) },
    },
    children,
  );
}

export function CardHeader(props = {}, children = []) {
  return View(
    {
      ...props,
      class: class_names(["dm-card-header", props.class]),
      attributes: { n: "card-header", ...(props.attributes || {}) },
    },
    children,
  );
}

export function CardTitle(props = {}, children = []) {
  return View(
    {
      ...props,
      class: class_names(["dm-card-title", props.class]),
      attributes: { n: "card-title", ...(props.attributes || {}) },
    },
    children,
  );
}

export function CardDescription(props = {}, children = []) {
  return View(
    {
      ...props,
      class: class_names(["dm-card-description", props.class]),
      attributes: { n: "card-description", ...(props.attributes || {}) },
    },
    children,
  );
}

export function CardContent(props = {}, children = []) {
  return View(
    {
      ...props,
      class: class_names(["dm-card-content", props.class]),
      attributes: { n: "card-content", ...(props.attributes || {}) },
    },
    children,
  );
}

export function CardFooter(props = {}, children = []) {
  return View(
    {
      ...props,
      class: class_names(["dm-card-footer", props.class]),
      attributes: { n: "card-footer", ...(props.attributes || {}) },
    },
    children,
  );
}

function dom_element(event) {
  let target = event && (event.currentTarget || event.target || event);
  for (let depth = 0; depth < 4; depth += 1) {
    if (target && typeof target.get$elm === "function") {
      target = target.get$elm();
      continue;
    }
    if (target && target.$elm) {
      target = target.$elm;
      continue;
    }
    if (
      target &&
      typeof target.addEventListener === "function" &&
      typeof target.getBoundingClientRect === "function"
    ) {
      return target;
    }
    break;
  }
  return null;
}

function waterfall_item_key(item, index, key) {
  const value =
    typeof key === "function"
      ? key(item, index)
      : key && item && typeof item === "object"
        ? item[key]
        : index;
  return value === undefined || value === null || value === "" ? index : value;
}

let waterfall_id_seed = 0;

function create_waterfall_id() {
  waterfall_id_seed += 1;
  return `dm-waterfall-${waterfall_id_seed}`;
}

// Waterfall virtualizes every masonry column independently while sharing one
// scroll viewport. Records are inserted into the currently shortest column.
export function Waterfall(props = {}) {
  const {
    each,
    render,
    footer,
    key = "id",
    columns,
    minColumnWidth = 240,
    maxColumns = 4,
    gap = 16,
    itemHeight = 280,
    size = 8,
    buffer = 3,
    paddingBottom = 0,
    reachBottomThreshold = 240,
    onItemResize,
    onReachBottom,
    onScroll,
    onMounted,
    onUnmounted,
    class: extra_class,
    style: extra_style,
    attributes: extra_attributes,
    ...view_props
  } = props;
  const scroll_top_ = ref(0);
  const waterfall_id = create_waterfall_id();
  const viewport_height_ = ref(1);
  const column_width_ = ref(Math.max(1, Number(minColumnWidth) || 240));
  const column_records_ = Runtime.refarr([]);
  const measured_heights = new Map();
  const column_assignments = new Map();
  const column_sources = [];
  const cleanups = [];
  let root = null;
  let resize_observer = null;
  let resize_handler = null;
  let distribute_frame = 0;
  let fallback_mount_timer = 0;
  let fallback_mount_attempts = 0;
  let root_width = 0;
  let layout_column_count = 0;
  let layout_column_width = 0;
  let reached_bottom = false;

  function requested_column_count(width) {
    const fixed_count = Math.floor(Number(source_value(columns, 0)) || 0);
    if (fixed_count > 0) return fixed_count;
    const column_gap = Math.max(0, Number(source_value(gap, 16)) || 0);
    const minimum_width = Math.max(
      1,
      Number(source_value(minColumnWidth, 240)) || 240,
    );
    const maximum = Math.max(
      1,
      Math.floor(Number(source_value(maxColumns, 4)) || 4),
    );
    return Math.max(
      1,
      Math.min(
        maximum,
        Math.floor(
          (Math.max(0, width) + column_gap) / (minimum_width + column_gap),
        ) || 1,
      ),
    );
  }

  function ensure_columns(count) {
    const current = column_records_.value || [];
    if (current.length === count) return current;
    const next = Array.from({ length: count }, (_, index) => {
      if (current[index]) return current[index];
      const items_ = Runtime.refarr([]);
      column_sources.push(items_);
      return { id: `waterfall-column-${index}`, index, items_, height: 0 };
    });
    column_records_.as(next, { reset: true });
    return next;
  }

  function estimated_item_height(item, index) {
    const fallback = 280;
    const value =
      typeof itemHeight === "function"
        ? itemHeight(item, index, column_width_.value)
        : source_value(itemHeight, fallback);
    const height = Number(value);
    return Number.isFinite(height) && height > 0 ? height : fallback;
  }

  function distribute() {
    distribute_frame = 0;
    const records = Array.isArray(source_value(each, []))
      ? source_value(each, [])
      : [];
    const width = root ? root.clientWidth : 0;
    const column_gap = Math.max(0, Number(source_value(gap, 16)) || 0);
    const column_count = requested_column_count(width);
    const target_columns = ensure_columns(column_count);
    if (!root || width <= 0) {
      target_columns.forEach((column) => {
        if ((column.items_.value || []).length > 0) {
          column.items_.as([], { reset: true });
        }
      });
      return;
    }
    const column_width = Math.max(
      1,
      (Math.max(width, Number(source_value(minColumnWidth, 240)) || 240) -
        column_gap * (column_count - 1)) /
        column_count,
    );
    const layout_changed =
      layout_column_count !== column_count ||
      Math.abs(layout_column_width - column_width) >= 1;
    if (layout_changed) {
      measured_heights.clear();
      column_assignments.clear();
      layout_column_count = column_count;
      layout_column_width = column_width;
    }
    if (Math.abs(column_width_.value - column_width) >= 1) {
      column_width_.as(column_width);
    }
    const buckets = Array.from({ length: column_count }, () => []);
    const heights = Array.from({ length: column_count }, () => 0);
    const key_occurrences = new Map();
    const active_height_keys = new Set();

    records.forEach((item, index) => {
      const source_key = waterfall_item_key(item, index, key);
      const key_base = `${typeof source_key}:${String(source_key)}`;
      const occurrence = key_occurrences.get(key_base) || 0;
      key_occurrences.set(key_base, occurrence + 1);
      const height_key = `${key_base}:${occurrence}`;
      active_height_keys.add(height_key);
      let target_index = column_assignments.get(height_key);
      if (!Number.isInteger(target_index) || target_index >= column_count) {
        target_index = 0;
        for (
          let column_index = 1;
          column_index < heights.length;
          column_index += 1
        ) {
          if (heights[column_index] < heights[target_index]) {
            target_index = column_index;
          }
        }
        column_assignments.set(height_key, target_index);
      }
      const estimated_height =
        measured_heights.get(height_key) || estimated_item_height(item, index);
      const bucket = buckets[target_index];
      if (bucket.length > 0) heights[target_index] += column_gap;
      bucket.push({
        item,
        index,
        source_key,
        height_key,
        estimated_height,
        virtual_key: height_key,
      });
      heights[target_index] += estimated_height;
    });

    for (const height_key of column_assignments.keys()) {
      if (!active_height_keys.has(height_key)) {
        column_assignments.delete(height_key);
        measured_heights.delete(height_key);
      }
    }

    target_columns.forEach((column, index) => {
      column.height = heights[index];
      column.items_.as(buckets[index], { reset: true });
    });
  }

  function schedule_distribute() {
    if (distribute_frame) return;
    distribute_frame = window.requestAnimationFrame(distribute);
  }

  function measure_viewport() {
    if (!root) return;
    const height = Math.max(1, Number(root.clientHeight) || 1);
    if (viewport_height_.value !== height) viewport_height_.as(height);
    const width = Math.max(0, Number(root.clientWidth) || 0);
    if (Math.abs(root_width - width) >= 1) {
      root_width = width;
      schedule_distribute();
    }
  }

  function mount_root(event) {
    const next_root =
      dom_element(event) ||
      document.querySelector(`[data-dm-waterfall-id="${waterfall_id}"]`);
    if (!next_root) return false;
    if (root !== next_root) {
      root?.removeEventListener("scroll", handle_scroll);
      resize_observer?.disconnect();
      if (resize_handler) window.removeEventListener("resize", resize_handler);
      root = next_root;
      root_width = 0;
      root.addEventListener("scroll", handle_scroll, { passive: true });
      resize_handler = null;
      if (typeof ResizeObserver !== "undefined") {
        resize_observer = new ResizeObserver(measure_viewport);
        resize_observer.observe(root);
      } else {
        resize_handler = measure_viewport;
        window.addEventListener("resize", resize_handler);
      }
    }
    measure_viewport();
    return true;
  }

  function schedule_fallback_mount() {
    if (fallback_mount_timer || root || fallback_mount_attempts >= 10) return;
    fallback_mount_attempts += 1;
    fallback_mount_timer = window.setTimeout(() => {
      fallback_mount_timer = 0;
      if (!mount_root(null)) schedule_fallback_mount();
    }, 0);
  }

  function handle_scroll(event) {
    const target = dom_element(event) || root;
    if (!target) return;
    const scroll_top = Math.max(0, Number(target.scrollTop) || 0);
    scroll_top_.as(scroll_top);
    const client_height = Math.max(1, Number(target.clientHeight) || 1);
    if (viewport_height_.value !== client_height) {
      viewport_height_.as(client_height);
    }
    const position = {
      target,
      scrollTop: scroll_top,
      clientHeight: client_height,
      scrollHeight: Math.max(0, Number(target.scrollHeight) || 0),
    };
    if (typeof onScroll === "function") onScroll(position);
    if (typeof onReachBottom !== "function") return;
    const threshold = Math.max(
      0,
      Number(source_value(reachBottomThreshold, 240)) || 0,
    );
    const near_bottom =
      position.scrollHeight > 0 &&
      position.scrollTop + position.clientHeight >=
        position.scrollHeight - threshold;
    if (near_bottom && !reached_bottom) {
      reached_bottom = true;
      onReachBottom(position);
    } else if (!near_bottom) {
      reached_bottom = false;
    }
  }

  if (is_source(each)) {
    cleanups.push(
      each.subscribe({
        onPatch: schedule_distribute,
        onChange: schedule_distribute,
      }),
    );
  }
  [columns, minColumnWidth, maxColumns, gap, itemHeight].forEach((source) => {
    const cleanup = subscribe_source(source, schedule_distribute);
    if (cleanup) cleanups.push(cleanup);
  });
  distribute();
  schedule_fallback_mount();

  return View(
    {
      ...view_props,
      class: class_names(["dm-waterfall", extra_class]),
      style: {
        "--dm-waterfall-gap": `${Math.max(0, Number(source_value(gap, 16)) || 0)}px`,
        ...(extra_style || {}),
      },
      attributes: {
        n: "waterfall",
        "data-dm-waterfall-id": waterfall_id,
        ...(extra_attributes || {}),
      },
      onMounted(event) {
        if (!mount_root(event)) schedule_fallback_mount();
        const cleanup = onMounted?.(event);
        if (typeof cleanup === "function") cleanups.push(cleanup);
      },
      onUnmounted() {
        if (distribute_frame) window.cancelAnimationFrame(distribute_frame);
        if (fallback_mount_timer) window.clearTimeout(fallback_mount_timer);
        root?.removeEventListener("scroll", handle_scroll);
        resize_observer?.disconnect();
        if (resize_handler)
          window.removeEventListener("resize", resize_handler);
        cleanups.forEach((cleanup) => cleanup?.());
        column_sources.forEach((source) => source.destroy?.());
        measured_heights.clear();
        column_assignments.clear();
        column_records_.destroy?.();
        scroll_top_.destroy?.();
        viewport_height_.destroy?.();
        column_width_.destroy?.();
        root = null;
        onUnmounted?.();
      },
    },
    [
      View(
        {
          class: "dm-waterfall__columns",
          attributes: { n: "waterfall-columns" },
        },
        [
          For({
            key: "id",
            each: column_records_,
            render(column) {
              return VirtualListView({
                class: "dm-waterfall__column",
                attributes: {
                  n: "waterfall-column",
                  "data-waterfall-column": String(column.index),
                },
                style: { overflow: "visible" },
                each: column.items_,
                key: "virtual_key",
                size,
                buffer,
                gutter: gap,
                itemHeight(entry) {
                  return entry.estimated_height;
                },
                paddingBottom,
                externalScroll: true,
                scrollTop: scroll_top_,
                viewportHeight: viewport_height_,
                onItemResize(event) {
                  const entry = event.item;
                  if (!entry) return;
                  measured_heights.set(entry.height_key, event.height);
                  onItemResize?.({ ...event, item: entry.item });
                },
                render(entry_, index_) {
                  const entry = source_value(entry_, {});
                  return typeof render === "function"
                    ? render(entry.item, index_, column.index)
                    : null;
                },
              });
            },
          }),
        ],
      ),
      footer === undefined || footer === null
        ? null
        : View(
            {
              class: "dm-waterfall__footer",
              attributes: { n: "waterfall-footer" },
            },
            Array.isArray(footer) ? footer : [footer],
          ),
    ].filter(Boolean),
  );
}

function table_source(value) {
  return Boolean(
    value && typeof value === "object" && typeof value.subscribe === "function",
  );
}

function table_has_rows(rows) {
  const has_rows = (items) => Array.isArray(items) && items.length > 0;
  return table_source(rows) ? computed(rows, has_rows) : has_rows(rows);
}

function table_keyed_rows(rows, row_key) {
  if (typeof row_key !== "function") return rows;
  const wrap_rows = (items) =>
    (Array.isArray(items) ? items : []).map((item, index) => ({
      __table_row_key: row_key(item, index),
      item,
    }));
  return table_source(rows) ? computed(rows, wrap_rows) : wrap_rows(rows);
}

function table_keyed_item(entry, row_key) {
  return typeof row_key === "function" ? entry.item : entry;
}

function table_item_value(item_) {
  return table_source(item_) ? item_.value : item_;
}

function table_resolve(value, ...args) {
  return typeof value === "function" ? value(...args) : value;
}

function table_value(value) {
  return table_source(value) ? value.value : value;
}

function table_is_last_row(items, index) {
  return Array.isArray(items) && items.length > 0 && index === items.length - 1;
}

function table_last_row(rows, index_) {
  if (table_source(rows) && table_source(index_)) {
    return combine({ rows, index: index_ }, (state) =>
      table_is_last_row(state.rows, state.index),
    );
  }
  if (table_source(rows)) {
    return computed(rows, (items) =>
      table_is_last_row(items, table_value(index_)),
    );
  }
  if (table_source(index_)) {
    return computed(index_, (index) => table_is_last_row(rows, index));
  }
  return table_is_last_row(rows, index_);
}

function table_loading_state(status, loading, initial_loading) {
  const resolve = (current_status, current_loading) => {
    return current_status === "initial"
      ? initial_loading
      : Boolean(current_loading);
  };
  if (table_source(status) && table_source(loading)) {
    return combine({ status, loading }, (state) =>
      resolve(state.status, state.loading),
    );
  }
  if (table_source(status)) {
    return computed(status, (current_status) =>
      resolve(current_status, table_value(loading)),
    );
  }
  if (table_source(loading)) {
    return computed(loading, (current_loading) =>
      resolve(table_value(status), current_loading),
    );
  }
  return resolve(status, loading);
}

function table_loading_visible(status, loading) {
  return table_loading_state(status, loading, false);
}

function table_children(value) {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

function table_column_width(column) {
  const width = column && column.width;
  if (width === undefined || width === null || width === "") {
    return "minmax(0, 1fr)";
  }
  return typeof width === "number" ? `${width}px` : String(width);
}

function table_grid_columns(props) {
  const columns = props.columns.map(table_column_width);
  if (props.rowSelection) {
    columns.unshift(
      table_column_width({ width: props.rowSelection.width ?? 32 }),
    );
  }
  return columns.join(" ");
}

function table_cell_alignment(value) {
  const align = value === "center" || value === "right" ? value : "left";
  return {
    "text-align": align,
    "justify-content":
      align === "right"
        ? "flex-end"
        : align === "center"
          ? "center"
          : "flex-start",
  };
}

function table_scrollbar_width(element) {
  if (!element || element.scrollHeight <= element.clientHeight) return 0;
  return Math.max(0, element.offsetWidth - element.clientWidth);
}

function table_fixed_offsets(columns, widths) {
  const offsets = {};
  let left = 0;
  let right = 0;
  columns.forEach((column, index) => {
    if (column.fixed !== "left") return;
    offsets[column.name] = left;
    left += widths[index] || 0;
  });
  for (let index = columns.length - 1; index >= 0; index -= 1) {
    const column = columns[index];
    if (column.fixed !== "right") continue;
    offsets[column.name] = right;
    right += widths[index] || 0;
  }
  return offsets;
}

function table_fixed_cell_style(column, style, offsets) {
  const base = { ...table_cell_alignment(column.align), ...style };
  if (column.fixed !== "left" && column.fixed !== "right") return base;
  return computed(offsets, (value) => ({
    ...base,
    [column.fixed]: `${value[column.name] || 0}px`,
  }));
}

function table_fixed_cell_class(column) {
  return column.fixed === "left" || column.fixed === "right"
    ? `dm-table-cell-fixed dm-table-cell-fixed-${column.fixed}`
    : "";
}

function create_table_scrollbar_model(columns = [], selection = false) {
  const width_ = ref(0);
  const scroll_left_ = ref(0);
  const shadows_ = ref({ left: false, right: false });
  const fixed_offsets_ = ref({});
  let element = null;
  let header_element = null;
  let header_resize_observer = null;
  let resize_observer = null;
  let mutation_observer = null;
  let frame = 0;

  function measure() {
    if (frame) window.cancelAnimationFrame(frame);
    frame = 0;
    const width = table_scrollbar_width(element);
    if (width_.value !== width) width_.as(width);
    if (header_element && columns.some((column) => column.fixed)) {
      const cells = [...header_element.firstElementChild.children];
      const widths = cells.slice(selection ? 1 : 0)
        .map((cell) => cell.getBoundingClientRect().width);
      const offsets = table_fixed_offsets(columns, widths);
      if (JSON.stringify(offsets) !== JSON.stringify(fixed_offsets_.value)) {
        fixed_offsets_.as(offsets);
      }
    }
    sync_scroll();
  }

  function sync_scroll() {
    const left = Number(element?.scrollLeft) || 0;
    const max_left = Math.max(0,
      (Number(element?.scrollWidth) || 0) - (Number(element?.clientWidth) || 0));
    const shadows = { left: max_left > 1 && left > 1, right: max_left > 1 && max_left - left > 1 };
    if (shadows.left !== shadows_.value.left || shadows.right !== shadows_.value.right) {
      shadows_.as(shadows);
    }
    scroll_left_.as(left);
    if (header_element && header_element.scrollLeft !== left) {
      header_element.scrollLeft = left;
    }
  }

  function schedule_measure() {
    if ((!element && !header_element) || frame) return;
    frame = window.requestAnimationFrame(measure);
  }

  function unmount() {
    if (frame) window.cancelAnimationFrame(frame);
    frame = 0;
    resize_observer?.disconnect();
    mutation_observer?.disconnect();
    element?.removeEventListener("scroll", sync_scroll);
    resize_observer = null;
    mutation_observer = null;
    element = null;
    if (width_.value !== 0) width_.as(0);
    sync_scroll();
  }

  function unmount_header() {
    header_resize_observer?.disconnect();
    header_resize_observer = null;
    header_element = null;
  }

  return {
    state: { width: width_, scrollLeft: scroll_left_, shadows: shadows_, fixedOffsets: fixed_offsets_ },
    methods: {
      mountHeader(event) {
        unmount_header();
        header_element = table_scroll_element(event);
        if (!header_element) return;
        header_resize_observer = new ResizeObserver(schedule_measure);
        header_resize_observer.observe(header_element);
        for (const cell of header_element.firstElementChild.children) {
          header_resize_observer.observe(cell);
        }
        measure();
      },
      unmountHeader: unmount_header,
      mount(event) {
        unmount();
        element = table_scroll_element(event);
        if (!element) return;
        element.addEventListener("scroll", sync_scroll, { passive: true });
        resize_observer = new ResizeObserver(schedule_measure);
        resize_observer.observe(element);
        mutation_observer = new MutationObserver(schedule_measure);
        mutation_observer.observe(element, {
          attributes: true,
          childList: true,
          characterData: true,
          subtree: true,
        });
        measure();
      },
      measure: schedule_measure,
      unmount,
      destroy() {
        unmount();
        unmount_header();
        width_.destroy?.();
        scroll_left_.destroy?.();
        shadows_.destroy?.();
        fixed_offsets_.destroy?.();
      },
    },
  };
}

function table_state_icon(value, fallback_name, fallback_size) {
  const icon = table_resolve(value);
  if (icon === false || icon === null) return null;
  if (icon === undefined) {
    return Runtime.Icon({ name: fallback_name, size: fallback_size });
  }
  return typeof icon === "string"
    ? Runtime.Icon({ name: icon, size: fallback_size })
    : icon;
}

function brand_state_size(size) {
  if (size === undefined || size === null || size === "") return undefined;
  return typeof size === "number" ? `${size}px` : size;
}

export function BrandLoading(props = {}) {
  const size = brand_state_size(props.size);
  const label = props.label || "加载中";
  const decorative = Boolean(props.decorative);

  return View(
    {
      class: class_names([
        "dm-brand-loading",
        props.labelVisible && "dm-brand-loading--with-label",
        props.class,
      ]),
      style: {
        ...(size ? { "--dm-brand-state-size": size } : {}),
        ...(props.style || {}),
      },
      attributes: {
        n: props.name || "brand-loading",
        ...(decorative
          ? { "aria-hidden": "true" }
          : { role: "status", "aria-label": label }),
        ...(props.attributes || {}),
      },
    },
    [
      View(
        {
          class: "dm-brand-loading__visual",
          attributes: { "aria-hidden": "true" },
        },
        [View({ class: "dm-brand-loading__symbol" })],
      ),
      props.labelVisible
        ? View({ class: "dm-brand-loading__label" }, [label])
        : null,
    ].filter(Boolean),
  );
}

export function BrandEmpty(props = {}) {
  const size = brand_state_size(props.size);

  return View(
    {
      class: class_names(["dm-brand-empty", props.class]),
      style: {
        ...(size ? { "--dm-brand-state-size": size } : {}),
        ...(props.style || {}),
      },
      attributes: {
        n: props.name || "brand-empty",
        "aria-hidden": "true",
        ...(props.attributes || {}),
      },
    },
    [
      View({ class: "dm-brand-empty__well" }),
      View({ class: "dm-brand-empty__symbol" }),
    ],
  );
}

export function BrandError(props = {}) {
  const size = brand_state_size(props.size);

  return View(
    {
      class: class_names(["dm-brand-error", props.class]),
      style: {
        ...(size ? { "--dm-brand-state-size": size } : {}),
        ...(props.style || {}),
      },
      attributes: {
        n: props.name || "brand-error",
        "aria-hidden": "true",
        ...(props.attributes || {}),
      },
    },
    [
      View({ class: "dm-brand-error__well" }),
      View({ class: "dm-brand-error__symbol" }),
    ],
  );
}

function TableState(props) {
  const icon = table_resolve(props.icon);
  const title = table_resolve(props.title);
  const description = table_resolve(props.description);
  const action = table_resolve(props.action);
  const children = [];

  if (icon) children.push(icon);
  if (title !== undefined && title !== null) {
    children.push(
      View(
        {
          class: "dm-table-state-title",
          attributes: { n: `${props.name}-${props.state}-title` },
        },
        table_children(title),
      ),
    );
  }
  if (description !== undefined && description !== null) {
    children.push(
      View(
        {
          class: "dm-table-state-text",
          attributes: {
            n: `${props.name}-${props.state}-${props.descriptionSuffix}`,
          },
        },
        table_children(description),
      ),
    );
  }
  children.push(...table_children(action));

  return View(
    {
      class: static_classes(["dm-table-state", props.class]),
      attributes: {
        n: `${props.name}-${props.state}`,
        ...(props.attributes || {}),
      },
    },
    children,
  );
}

function TableRetryAction(props) {
  const retry = props.retry;
  if (!retry || !retry.store) return null;

  return Button(
    {
      store: retry.store,
      class: "dm-button--toolbar",
      attributes: {
        n: `${props.name}-retry`,
        type: "button",
        ...(retry.attributes || {}),
      },
      prefix:
        retry.icon === false
          ? null
          : Runtime.Icon({
              name: retry.icon || "refresh-cw",
              size: retry.iconSize || 16,
            }),
    },
    table_children(retry.label ?? "重试"),
  );
}

function TableEmpty(props) {
  const action =
    typeof props.renderEmptyAction === "function"
      ? props.renderEmptyAction()
      : props.emptyAction;
  return TableState({
    name: props.name,
    state: "empty",
    class: props.emptyClass,
    attributes: props.emptyAttributes,
    icon:
      props.emptyIcon === undefined
        ? BrandEmpty({ size: 132, name: `${props.name}-empty-symbol` })
        : table_state_icon(props.emptyIcon, "inbox", 36),
    title: props.emptyTitle ?? "暂无数据",
    description: props.emptyDescription,
    descriptionSuffix: "description",
    action,
  });
}

export function EmptyCard(props = {}) {
  return TableEmpty({
    name: props.name || "empty-card",
    emptyClass: static_classes(["dm-empty-state", props.class]),
    emptyAttributes: props.attributes,
    emptyTitle: props.title,
    emptyDescription: props.description,
    emptyIcon: props.icon,
    emptyAction: props.action,
  });
}

function TableError(props) {
  const action =
    typeof props.renderErrorAction === "function"
      ? props.renderErrorAction(props.error)
      : props.errorAction === undefined
        ? TableRetryAction(props)
        : props.errorAction;
  return TableState({
    name: props.name,
    state: "error",
    class: static_classes(["dm-table-state--error", props.errorClass]),
    attributes: {
      role: "alert",
      ...(props.errorAttributes || {}),
    },
    icon:
      props.errorIcon === undefined
        ? BrandError({ size: 132, name: `${props.name}-error-symbol` })
        : table_state_icon(props.errorIcon, "circle-alert", 32),
    title: props.errorTitle ?? "数据加载失败",
    description: null,
    descriptionSuffix: "message",
    action,
  });
}

function TableSelectionCheckbox(props) {
  const state_ = props.state;
  const checked_ = table_source(state_)
    ? computed(state_, (state) => Boolean(state.checked))
    : Boolean(state_ && state_.checked);
  const indeterminate_ = table_source(state_)
    ? computed(state_, (state) => Boolean(state.indeterminate))
    : Boolean(state_ && state_.indeterminate);
  let toggle_event = null;
  const checkbox_store = createCheckboxStore({
    checked: checked_,
    onChange() {
      const event = toggle_event;
      toggle_event = null;
      if (typeof props.onToggle === "function") props.onToggle(event);
    },
  });

  return Checkbox({
    store: checkbox_store,
    indeterminate: indeterminate_,
    attributes: {
      n: props.name,
      "aria-label": props.ariaLabel,
    },
    onClick(event) {
      event?.stopPropagation?.();
      toggle_event = event;
    },
    onUnmounted() {
      if (table_source(checked_)) checked_.destroy?.();
      if (table_source(indeterminate_)) indeterminate_.destroy?.();
    },
  });
}

function TableSelectionHeaderCell(props) {
  const row_selection = props.rowSelection;
  return View(
    {
      class: static_classes([
        "dm-min-w-0 dm-table-selection-cell dm-items-center dm-justify-center dm-flex",
        row_selection.headerClass,
      ]),
      style: row_selection.headerStyle || {},
      attributes: {
        n: `${props.name}-selection-header`,
        role: "columnheader",
      },
    },
    [
      TableSelectionCheckbox({
        state: row_selection.headerState,
        name: `${props.name}-select-all-checkbox`,
        ariaLabel: row_selection.allAriaLabel || "全选表格数据",
        onToggle: row_selection.onSelectAll,
      }),
    ],
  );
}

function TableHeaderCell(props) {
  const column = props.column;
  return View(
    {
      class: static_classes([
        "dm-table-header-cell",
        props.cellClass,
        column.headerClass,
        table_fixed_cell_class(column),
      ]),
      style: table_fixed_cell_style(column, column.headerStyle, props.fixedOffsets),
      attributes: {
        n: `${props.name}-${column.name}-header`,
        role: "columnheader",
        ...(column.headerAttributes || {}),
      },
    },
    [
      View(
        {
          class: "dm-table-head-label",
          style: {
            overflow: "hidden",
            "text-overflow": "ellipsis",
            "white-space": "nowrap",
          },
          attributes: { n: `${props.name}-${column.name}-header-label` },
        },
        [column.title ?? column.label],
      ),
    ],
  );
}

function TableScrollbarHeaderCell(props) {
  return View({
    class: "dm-table-scrollbar-gutter",
    style: computed(props.width, (width) => ({ width: `${width}px` })),
    attributes: {
      n: `${props.name}-scrollbar-gutter`,
      "aria-hidden": "true",
    },
  });
}

function DataTableHeader(props) {
  const cells = props.columns.map((column) =>
    TableHeaderCell({
      name: props.name,
      cellClass: props.headerCellClass,
      column,
      fixedOffsets: props.scrollbar.state.fixedOffsets,
    }),
  );
  if (props.rowSelection) {
    cells.unshift(
      TableSelectionHeaderCell({
        name: props.name,
        rowSelection: props.rowSelection,
      }),
    );
  }
  return View(
    {
      class: "dm-table-header-viewport",
      style: computed(props.scrollbar.state.width, (width) =>
        width > 0 ? { "padding-right": `${width}px` } : {},
      ),
      attributes: { n: `${props.name}-header-viewport` },
    },
    [
      View(
        {
          class: "dm-table-header-scroll",
          attributes: { n: `${props.name}-header-scroll` },
          onMounted: props.scrollbar.methods.mountHeader,
          onUnmounted: props.scrollbar.methods.unmountHeader,
        },
        [
          View({
            class: static_classes([
              "dm-grid dm-items-center dm-table-row dm-table-header",
              props.headerClass,
            ]),
            attributes: { n: `${props.name}-header`, role: "row" },
          }, cells),
        ],
      ),
      Show({
        when: props.scrollbar.state.width,
        ok() {
          return TableScrollbarHeaderCell({
            name: props.name,
            width: props.scrollbar.state.width,
          });
        },
      }),
    ],
  );
}

function TableSelectionCell(props) {
  const row_selection = props.rowSelection;
  const enabled =
    typeof row_selection.enabled !== "function" ||
    row_selection.enabled(props.item, props.itemSource);
  return View(
    {
      class: static_classes([
        "dm-min-w-0 dm-table-selection-cell dm-items-center dm-justify-center dm-flex",
        row_selection.cellClass,
      ]),
      style: row_selection.cellStyle || {},
      attributes: {
        n: `${props.name}-selection-cell`,
        role: "cell",
      },
    },
    enabled
      ? [
          TableSelectionCheckbox({
            state: row_selection.itemState(props.item, props.itemSource),
            name: `${props.name}-row-checkbox`,
            ariaLabel:
              typeof row_selection.itemAriaLabel === "function"
                ? row_selection.itemAriaLabel(props.item)
                : row_selection.itemAriaLabel || "选择表格数据",
            onToggle(event) {
              row_selection.onSelect(props.item, event, props.itemSource);
            },
          }),
        ]
      : [],
  );
}

function TableDataCell(props) {
  const column = props.column;
  const context = {
    itemSource: props.itemSource,
    name: props.name,
  };
  return View(
    {
      class: static_classes([
        "dm-table-cell",
        table_resolve(column.cellClass, props.item, context),
        table_fixed_cell_class(column),
      ]),
      style: table_fixed_cell_style(column,
        table_resolve(column.cellStyle, props.item, context), props.fixedOffsets),
      attributes: {
        n: `${props.name}-${column.name}-cell`,
        role: "cell",
        ...(table_resolve(column.cellAttributes, props.item, context) || {}),
      },
    },
    table_children(
      typeof column.render === "function"
        ? column.render(props.item, context)
        : props.item && props.item[column.dataIndex || column.name],
    ),
  );
}

function TableDataRow(props) {
  const item = table_item_value(props.itemSource);
  if (typeof props.isPlaceholder === "function" && props.isPlaceholder(item)) {
    if (typeof props.onPlaceholder === "function") {
      props.onPlaceholder(item, props.itemSource);
    }
    return typeof props.renderPlaceholderRow === "function"
      ? props.renderPlaceholderRow(item, props.itemSource)
      : null;
  }

  const row_props =
    typeof props.onRow === "function"
      ? props.onRow(item, props.itemSource) || {}
      : {};
  const {
    attributes: row_attributes,
    class: row_class,
    style: row_style,
    ...row_events
  } = row_props;
  const last_row_class = table_source(props.lastRow)
    ? computed(props.lastRow, (last_row) =>
        last_row ? "dm-table-row-last" : "",
      )
    : props.lastRow
      ? "dm-table-row-last"
      : "";
  const striped_row_class = table_source(props.rowIndex)
    ? computed(props.rowIndex, (index) =>
        Number(index) % 2 === 1 ? "dm-table-row-striped" : "",
      )
    : Number(props.rowIndex) % 2 === 1
      ? "dm-table-row-striped"
      : "";
  const cells = props.columns.map((column) =>
    TableDataCell({
      name: props.name,
      column,
      fixedOffsets: props.scrollbar.state.fixedOffsets,
      item,
      itemSource: props.itemSource,
    }),
  );
  if (props.rowSelection) {
    cells.unshift(
      TableSelectionCell({
        name: props.name,
        item,
        itemSource: props.itemSource,
        rowSelection: props.rowSelection,
      }),
    );
  }

  return View(
    {
      ...row_events,
      class: class_names([
        "dm-grid dm-items-center dm-table-row",
        table_resolve(props.rowClass, item, props.itemSource),
        row_class,
        last_row_class,
        striped_row_class,
      ]),
      style: row_style || {},
      attributes: {
        n: `${props.name}-row`,
        role: "row",
        ...(row_attributes || {}),
      },
    },
    cells,
  );
}

function TableList(props) {
  const keyed_rows = table_keyed_rows(props.rows, props.rowKey);
  const row_key =
    typeof props.rowKey === "function" ? "__table_row_key" : props.rowKey;
  const scroll_view$ = new Runtime.vm.ScrollViewCore({
    onScroll(position) {
      if (typeof props.onListScroll === "function") {
        props.onListScroll(table_scroll_position(position));
      }
    },
  });
  return TableScrollView(props, scroll_view$, [
    Show({
      when: table_has_rows(props.rows),
      ok() {
        return For({
          key: row_key,
          each: keyed_rows,
          render(entry, index_) {
            return TableDataRow({
              ...props,
              itemSource: table_keyed_item(entry, props.rowKey),
              lastRow: table_last_row(props.rows, index_),
              rowIndex: index_,
            });
          },
        });
      },
      else() {
        return typeof props.renderEmpty === "function"
          ? props.renderEmpty()
          : null;
      },
    }),
  ]);
}

function TableVirtualList(props) {
  const scroll_top_ = ref(0);
  const viewport_height_ = ref(
    Math.max(1, Number(props.itemHeight) || 1) *
      Math.max(1, Number(props.size) || 1),
  );
  const scroll_view$ = new Runtime.vm.ScrollViewCore({
    onScroll(value) {
      const position = table_scroll_position(value);
      scroll_top_.as(position.scrollTop);
      if (position.clientHeight > 0) {
        viewport_height_.as(position.clientHeight);
      }
      if (typeof props.onListScroll === "function") {
        props.onListScroll(position);
      }
    },
  });
  const content = Show({
    when: table_has_rows(props.rows),
    ok() {
      return Show({
        when: props.renderEnabled,
        ok() {
          return VirtualListView({
            attributes: { n: `${props.name}-virtual-list` },
            style: {
              height: "auto",
              "min-height": "100%",
              overflow: "visible",
              position: "relative",
              "box-sizing": "border-box",
              "background-color": "transparent",
              ...(props.virtualListStyle || {}),
            },
            key: props.rowKey,
            size: props.size,
            buffer: props.buffer,
            gutter: props.gutter,
            itemHeight: props.itemHeight,
            paddingBottom: props.paddingBottom,
            each: props.rows,
            externalScroll: true,
            scrollTop: scroll_top_,
            viewportHeight: viewport_height_,
            onMounted: props.onListMounted,
            onScrollTopAdjust(delta) {
              const scroll_top = Math.max(0, scroll_top_.value + delta);
              scroll_top_.as(scroll_top);
              scroll_view$.setScrollTop(scroll_top);
            },
            render(item_, index_) {
              return TableDataRow({
                ...props,
                itemSource: item_,
                lastRow: table_last_row(props.rows, index_),
                rowIndex: index_,
              });
            },
          });
        },
      });
    },
    else() {
      return typeof props.renderEmpty === "function"
        ? props.renderEmpty()
        : null;
    },
  });
  return TableScrollView(props, scroll_view$, [content], () => {
    scroll_top_.destroy?.();
    viewport_height_.destroy?.();
  });
}

function TableScrollView(props, scroll_view$, children, on_unmounted) {
  props.onScrollView?.(scroll_view$);
  return Runtime.ui.ScrollViewPrimitive.Root(
    {
      store: scroll_view$,
      class: static_classes(["dm-table-list", props.listClass]),
      style: {
        overflow: "auto",
        ...(props.listStyle || {}),
      },
      attributes: { n: `${props.name}-list` },
      onMounted(event) {
        props.scrollbar.methods.mount(event);
      },
      onUnmounted() {
        props.scrollbar.methods.unmount();
        scroll_view$.destroy();
        on_unmounted?.();
      },
    },
    children,
  );
}

function TableLoading(props) {
  const render_skeleton_row = props.renderSkeletonRow;
  return View(
    {
      class: static_classes([
        "dm-table-list",
        props.listClass,
        props.loadingClass,
      ]),
      style: {
        overflow: "auto",
        ...(props.listStyle || {}),
      },
      attributes: { n: `${props.name}-loading`, role: "status" },
      onMounted(event) {
        props.scrollbar.methods.mount(event);
      },
      onUnmounted() {
        props.scrollbar.methods.unmount();
      },
    },
    typeof render_skeleton_row === "function"
      ? Array.from({ length: props.skeletonCount }, () => render_skeleton_row())
      : [],
  );
}

function TableLoadingOverlay(props) {
  return View(
    {
      class: "dm-table-loading-overlay",
      attributes: {
        n: `${props.name}-loading-overlay`,
        role: "status",
        "aria-label": "列表加载中",
      },
    },
    [
      BrandLoading({
        size: 84,
        name: `${props.name}-loading-watermark`,
        decorative: true,
      }),
    ],
  );
}

function TablePanel(props, render_list) {
  return View(
    {
      class: class_names([
        "dm-min-w-0 dm-flex-col dm-overflow-hidden dm-panel dm-flex dm-table-panel",
        props.border !== false && "dm-table--bordered",
        props.panelClass,
        computed(props.scrollbar.state.shadows, ({ left, right }) => static_classes([
          left && "dm-table--shadow-left",
          right && "dm-table--shadow-right",
        ])),
      ]),
      style: {
        "--dm-table-columns": table_grid_columns(props),
        ...(props.panelStyle || {}),
      },
      attributes: {
        n: `${props.name}-panel`,
        role: "table",
        ...(props.panelAttributes || {}),
      },
    },
    [
      Show({
        when: props.headerVisible,
        ok() {
          return DataTableHeader(props);
        },
      }),
      render_list(props),
    ],
  );
}

function table_scroll_position(event) {
  const element = table_scroll_element(event);
  return {
    target: element,
    scrollTop: Number(element?.scrollTop) || 0,
    clientHeight: Number(element?.clientHeight) || 0,
    scrollHeight: Number(element?.scrollHeight) || 0,
  };
}

function table_scroll_element(event) {
  const target = event && (event.currentTarget || event.target || event);
  return target && typeof target.get$elm === "function"
    ? target.get$elm()
    : target;
}

function table_scroll_to_top(scroll_view) {
  scroll_view?.setScrollTop(0);
}

export function list_scroll_props(list) {
  return {
    onMounted(event) {
      const element = table_scroll_element(event);
      return list.state.completed.subscribe({ onChange() {
        if (typeof element?.scrollTo === "function") element.scrollTo({ top: 0 });
        else if (element) element.scrollTop = 0;
      } });
    },
  };
}

export function ListState(props) {
  const name = props.name;
  return Match({ when: props.list.state.status, cases: {
    initial() {
      return View({ attributes: { n: `${name}-skeleton`, "aria-busy": "true" } },
        Array.from({ length: props.skeletonCount || 3 }, () =>
          Skeleton({ attributes: { n: `${name}-skeleton-row` }, style: { height: "64px", margin: "8px 0" } })));
    },
    loading() { return BrandLoading({ name: `${name}-loading`, labelVisible: true }); },
    error() {
      return EmptyCard({ name: `${name}-error`, title: props.errorTitle || "列表加载失败",
        description: props.list.state.error,
        action: props.retry ? Button({ store: props.retry, attributes: { n: `${name}-retry`, type: "button" } }, ["重试"]) : null });
    },
    empty() { return props.renderEmpty ? props.renderEmpty() : EmptyCard({ name: `${name}-empty`, title: props.emptyTitle || "暂无数据" }); },
    normal() {
      return Fragment({}, [
        Show({ when: props.list.state.loading, ok() { return BrandLoading({ name: `${name}-refreshing` }); } }),
        props.render(),
      ]);
    },
  } });
}

function TablePagination(props) {
  const pagination = props.pagination;
  if (!pagination) return null;
  return Show({
    when: typeof pagination.visible === "undefined" ? true : pagination.visible,
    ok() {
      return Pagination({
        ...pagination,
        list: props.list,
        loading: props.loading ?? pagination.loading,
      });
    },
  });
}

function table_render(props, render_list) {
  const name = props.name || "table";
  const scrollbar_model = create_table_scrollbar_model(props.columns || [], Boolean(props.rowSelection));
  let scroll_view = null;
  const unlisten_completed = props.list?.state.completed.subscribe({
    onChange() { table_scroll_to_top(scroll_view); },
  });
  const status = props.status || "normal";
  const show_header_when_empty = props.showHeaderWhenEmpty !== false;
  const header_visible = table_source(status)
    ? computed(
        status,
        (current_status) =>
          current_status !== "empty" || show_header_when_empty,
      )
    : status !== "empty" || show_header_when_empty;
  const table_props = {
    ...props,
    name,
    scrollbar: scrollbar_model,
    columns: props.columns || [],
    panelClass: props.panelClass,
    headerClass: props.headerClass,
    headerCellClass: props.headerCellClass,
    listClass: props.listClass,
    rowClass: props.rowClass,
    onScrollView(value) {
      scroll_view = value;
      props.onScrollView?.(value);
    },
  };

  function render_empty() {
    return typeof props.renderEmpty === "function"
      ? props.renderEmpty()
      : TableEmpty(table_props);
  }

  function render_error_state() {
    return typeof props.renderError === "function"
      ? props.renderError(props.error)
      : TableError(table_props);
  }

  const table = View(
    {
      class: static_classes(["dm-table-container", props.containerClass]),
      attributes: {
        n: `${name}-container`,
        ...(props.containerAttributes || {}),
      },
      onUnmounted() {
        unlisten_completed?.();
        scrollbar_model.methods.destroy();
        props.onUnmounted?.();
      },
    },
    [
      TablePanel({ ...table_props, headerVisible: header_visible }, () =>
        Match({
          when: status,
          cases: {
            loading() {
              return render_list({ ...table_props, rows: [], renderEmpty: () => null });
            },
            initial() {
              return TableLoading({
                ...table_props,
                loadingClass: props.loadingClass,
                skeletonCount: props.skeletonCount || 8,
              });
            },
            empty() {
              return show_header_when_empty
                ? render_list({ ...table_props, renderEmpty: render_empty })
                : render_empty();
            },
            error() {
              return render_list({
                ...table_props,
                rows: [],
                renderEmpty: render_error_state,
              });
            },
            normal() {
              return render_list({
                ...table_props,
                renderEmpty: render_empty,
              });
            },
          },
        }),
      ),
      Show({
        when: table_loading_visible(status, props.loading),
        ok() {
          return TableLoadingOverlay({ name });
        },
      }),
    ],
  );
  if (!props.pagination) return table;
  return Fragment({}, [
    table,
    TablePagination(props),
  ]);
}

export function TableFields(props) {
  const name = props.name || "table-fields";
  return View({
    type: "dl",
    class: class_names(["dm-table-fields", props.class]),
    attributes: { n: name, ...props.attributes },
  }, props.fields.map((field, index) => {
    const field_name = field.name || `${name}-field-${index}`;
    return View({ class: "dm-table-fields__row", attributes: { n: field_name } }, [
      View({
        type: "dt",
        class: "dm-table-fields__label",
        attributes: { n: `${field_name}-label` },
      }, [field.label]),
      View({
        type: "dd",
        class: "dm-table-fields__value",
        attributes: { n: `${field_name}-value` },
      }, Array.isArray(field.value) ? field.value : [field.value]),
    ]);
  }));
}

export function Table(props) {
  return table_render(props, TableList);
}

export function TableWithVirtualList(props) {
  return table_render(
    {
      ...props,
      renderEnabled:
        typeof props.renderEnabled === "undefined" ? true : props.renderEnabled,
      rowKey: props.rowKey || "id",
      size: props.size || 10,
      buffer: props.buffer ?? 6,
      gutter: props.gutter ?? 0,
      itemHeight: props.itemHeight || 72,
      paddingBottom: props.paddingBottom ?? 0,
    },
    TableVirtualList,
  );
}

export function Skeleton(props = {}) {
  return View({
    ...props,
    class: class_names(["dm-skeleton", props.class]),
    attributes: { n: "skeleton", ...(props.attributes || {}) },
  });
}

export function Progress(props = {}) {
  const { store: provided_store, class: extra_class, ...rest } = props;
  const store = require_store("Progress", provided_store, vm.ProgressCore);
  return ui.ProgressPrimitive.Root(
    {
      ...rest,
      store,
      class: class_names(["dm-progress", extra_class]),
    },
    [
      ui.ProgressPrimitive.Indicator({
        store,
        class: "dm-progress-indicator",
      }),
    ],
  );
}

export function Separator(props = {}) {
  const { orientation = "horizontal", ...rest } = props;
  return View(
    {
      ...rest,
      class: class_names([
        "dm-separator",
        orientation === "vertical" ? "is-vertical" : "is-horizontal",
        rest.class,
      ]),
      attributes: {
        n: "separator",
        role: "separator",
        "aria-orientation": orientation,
        ...(rest.attributes || {}),
      },
    },
    [],
  );
}

export function Alert(props = {}, children = []) {
  const { variant = "default", ...rest } = props;
  return View(
    {
      ...rest,
      class: class_names([
        "dm-alert",
        variant === "destructive" || variant === "danger"
          ? "is-destructive"
          : "",
        rest.class,
      ]),
      attributes: {
        n: "alert",
        role: "alert",
        ...(rest.attributes || {}),
      },
    },
    children,
  );
}

export function AlertTitle(props = {}, children = []) {
  return View(
    {
      ...props,
      class: class_names(["dm-alert-title", props.class]),
      attributes: { n: "alert-title", ...(props.attributes || {}) },
    },
    children,
  );
}

export function AlertDescription(props = {}, children = []) {
  return View(
    {
      ...props,
      class: class_names(["dm-alert-description", props.class]),
      attributes: { n: "alert-description", ...(props.attributes || {}) },
    },
    children,
  );
}

Object.assign(window, {
  Toaster,
  ErrorMessage,
  createInputStore,
  createCheckboxStore,
  LazyImg,
  Button,
  TextButton,
  IconButton,
  Input,
  ArrayField,
  Textarea,
  FilePicker,
  Select,
  Checkbox,
  Dialog,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogBody,
  DialogFooter,
  Confirm,
  Drawer,
  DrawerHeader,
  DrawerTitle,
  DrawerDescription,
  DrawerBody,
  DrawerFooter,
  Tooltip,
  Popover,
  DropdownMenu,
  Dropdown,
  pagination_items,
  Pagination,
  Label,
  Tag,
  Badge: Tag,
  PlatformIcon,
  PlatformTag,
  Tabs,
  Tab,
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
  CardFooter,
  Waterfall,
  BrandLoading,
  BrandEmpty,
  BrandError,
  Table,
  TableFields,
  TableWithVirtualList,
  Skeleton,
  Progress,
  Separator,
  Alert,
  AlertTitle,
  AlertDescription,
});
