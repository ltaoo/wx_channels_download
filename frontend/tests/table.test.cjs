const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

function load_table(overrides = {}) {
  const context = vm.createContext({
    console, setTimeout, clearTimeout, clearInterval,
    setInterval(fn, ms) { const timer = setInterval(fn, ms); timer.unref(); return timer; },
    window: {},
    ...overrides,
  });
  const root = path.join(__dirname, "..");
  vm.runInContext(fs.readFileSync(path.join(root, "public/timeless/0.34.2/timeless.umd.min.js"), "utf8"), context);
  context.window.Timeless = context.Timeless;
  context.ref = context.Timeless.ref;
  context.computed = context.Timeless.computed;
  context.View = (props, children = []) => ({ props, children });
  vm.runInContext(fs.readFileSync(path.join(root, "src/dmui.js"), "utf8")
    .replace(/^export \{[\s\S]*?\};/gm, "").replace(/^export /gm, ""), context);
  return context;
}

test("table header tracks scrolling and resizing, resets on remount, and releases listeners", () => {
  const frames = new Map();
  const observers = [];
  let frame_id = 0;
  class Observer {
    constructor(callback) { this.callback = callback; observers.push(this); }
    observe() {}
    disconnect() { this.disconnected = true; }
  }
  const context = load_table({
    ResizeObserver: Observer,
    MutationObserver: Observer,
    window: {
      requestAnimationFrame(fn) { frames.set(++frame_id, fn); return frame_id; },
      cancelAnimationFrame(id) { frames.delete(id); },
    },
  });
  const columns = [
    { name: "name", fixed: "left" }, { name: "type", fixed: "left" },
    { name: "content" }, { name: "status", fixed: "right" }, { name: "actions", fixed: "right" },
  ];
  const widths = [32, 240, 80, 300, 90, 110];
  const header = { scrollLeft: 0, firstElementChild: {
    children: widths.map((_, index) => ({ getBoundingClientRect: () => ({ width: widths[index] }) })),
  } };
  const model = context.create_table_scrollbar_model(columns, true);
  model.methods.mountHeader(header);
  assert.equal(model.state.fixedOffsets.value.type, 240);
  assert.equal(model.state.fixedOffsets.value.status, 110);
  function scroll_element() {
    return {
      offsetWidth: 500, clientWidth: 494, scrollWidth: 1120, scrollHeight: 900, clientHeight: 200, scrollLeft: 0,
      listeners: new Set(),
      addEventListener(type, callback) { assert.equal(type, "scroll"); this.listeners.add(callback); },
      removeEventListener(type, callback) { assert.equal(type, "scroll"); this.listeners.delete(callback); },
      scroll(left) { this.scrollLeft = left; this.listeners.forEach(callback => callback()); },
    };
  }
  const element = scroll_element();
  model.methods.mount({ target: { get$elm: () => element } });
  assert.equal(model.state.width.value, 6);
  assert.equal(model.state.shadows.value.left, false);
  assert.equal(model.state.shadows.value.right, true);
  element.scroll(150.5);
  assert.equal(model.state.scrollLeft.value, 150.5);
  assert.equal(header.scrollLeft, 150.5);
  assert.equal(model.state.shadows.value.left, true);
  assert.equal(model.state.shadows.value.right, true);
  element.scroll(625.5);
  assert.equal(model.state.shadows.value.left, true);
  assert.equal(model.state.shadows.value.right, false);
  element.scroll(0.5);
  assert.equal(model.state.shadows.value.left, false);
  assert.equal(model.state.shadows.value.right, true);
  element.clientWidth = 500;
  element.scrollLeft = 0;
  element.scrollWidth = 500;
  widths[1] = 260.5;
  widths[5] = 120;
  observers[0].callback();
  const [id, callback] = [...frames][0];
  frames.delete(id);
  callback();
  assert.equal(model.state.width.value, 0);
  assert.equal(model.state.scrollLeft.value, 0);
  assert.equal(header.scrollLeft, 0);
  assert.equal(model.state.shadows.value.left, false);
  assert.equal(model.state.shadows.value.right, false);
  assert.equal(model.state.fixedOffsets.value.type, 260.5);
  assert.equal(model.state.fixedOffsets.value.status, 120);
  element.scroll(-5);
  assert.equal(model.state.shadows.value.left, false);
  assert.equal(model.state.shadows.value.right, false);

  element.scroll(90);
  const replacement = scroll_element();
  model.methods.mount(replacement);
  assert.equal(element.listeners.size, 0);
  assert.equal(model.state.scrollLeft.value, 0);
  assert.equal(header.scrollLeft, 0);
  assert.equal(model.state.shadows.value.left, false);
  assert.equal(model.state.shadows.value.right, true);
  element.scroll(200);
  assert.equal(model.state.scrollLeft.value, 0);
  replacement.scroll(80);
  assert.equal(model.state.scrollLeft.value, 80);
  model.methods.measure();
  assert.equal(frames.size, 1);
  model.methods.mountHeader(header);
  assert.equal(frames.size, 0);
  model.methods.measure();
  model.methods.destroy();
  assert.equal(model.state.shadows.value.left, false);
  assert.equal(model.state.shadows.value.right, false);
  assert.equal(frames.size, 0);
  assert.equal(replacement.listeners.size, 0);
  assert.ok(observers.every(observer => observer.disconnected));
});

test("fixed cells use live offsets on both sides and preserve custom cell styles", () => {
  const context = load_table();
  const offsets = context.ref({ name: 40, actions: 90 });
  const header = context.TableHeaderCell({ name: "sample", fixedOffsets: offsets,
    column: { name: "name", title: "Name", fixed: "left", headerStyle: { color: "red" } },
  });
  const cell = context.TableDataCell({ name: "sample", item: { actions: "Run" }, fixedOffsets: offsets,
    column: { name: "actions", fixed: "right", cellStyle: () => ({ color: "blue" }) },
  });
  assert.match(header.props.class, /dm-table-cell-fixed-left/);
  assert.equal(header.props.style.value.left, "40px");
  assert.equal(header.props.style.value.color, "red");
  assert.match(cell.props.class, /dm-table-cell-fixed-right/);
  assert.equal(cell.props.style.value.right, "90px");
  assert.equal(cell.props.style.value.color, "blue");
  offsets.as({ name: 60, actions: 110 });
  assert.equal(header.props.style.value.left, "60px");
  assert.equal(cell.props.style.value.right, "110px");
  const plain = context.TableDataCell({ name: "sample", item: { value: "Plain" },
    column: { name: "value", cellStyle: { color: "green" } },
  });
  assert.doesNotMatch(plain.props.class, /dm-table-cell-fixed/);
  assert.equal(plain.props.style.color, "green");
  assert.equal(plain.props.style.left, undefined);
});
