const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

function load_fields() {
  const context = vm.createContext({ window: {}, console, setTimeout, clearTimeout, clearInterval,
    setInterval(fn, ms) { const timer = setInterval(fn, ms); timer.unref(); return timer; },
  });
  const root = path.join(__dirname, "..");
  vm.runInContext(fs.readFileSync(path.join(root, "public/timeless/0.33.1/timeless.umd.min.js"), "utf8"), context);
  context.window.Timeless = context.Timeless;
  Object.assign(context, {
    View: (props, children = []) => ({ props, children }),
    computed: context.Timeless.computed,
    Show: (props) => ({ show: props }),
  });
  context.Timeless.Label = (props, children) => context.View({ ...props, type: "label" }, children);
  for (const file of ["src/dmui.js", "src/pages/automation.components.js"]) {
    vm.runInContext(fs.readFileSync(path.join(root, file), "utf8")
      .replace(/^import[\s\S]*?;\n/gm, "").replace(/^export \{[\s\S]*?\};/gm, "").replace(/^export /gm, ""), context);
  }
  context.Checkbox = (props) => ({ props, children: [] });
  return context;
}

function find_node(node, name) {
  if (!node) return null;
  if (node.props?.attributes?.n === name) return node;
  if (node.show) return node.show.when.value ? find_node(node.show.ok(), name) : null;
  for (const child of node.children || []) {
    const found = find_node(child, name);
    if (found) return found;
  }
  return null;
}

test("config fields share labeled content, inheritance prefix, input and help", () => {
  const context = load_fields();
  const inherited = context.Timeless.ref(true);
  const toggle = {};
  const input = { props: { attributes: { n: "sample" } }, children: [] };
  const extra = { props: { attributes: { n: "secret-popover" } }, children: [] };
  const field = context.AutomationConfigField({ name: "sample", label: "配置项", required: true,
    inheritance: { inherit$: toggle, inherited, text: "••••••" }, help: "填写说明", render_inherited_extra: () => extra,
  }, [input]);
  const label = find_node(field, "sample-label");
  assert.equal(label.props.type, "label");
  assert.equal(label.props.attributes.for, "sample");
  assert.equal(label.children[0], "配置项 *");
  assert.equal(find_node(field, "sample-inherit").props.store, toggle);
  assert.equal(find_node(field, "sample-prefix").children.length, 1);
  assert.equal(find_node(field, "sample-editor").props.style.value.visibility, "hidden");
  assert.equal(find_node(field, "sample-inherited-text").children[0], "••••••");
  assert.equal(find_node(field, "secret-popover"), extra);
  assert.equal(find_node(field, "sample-help").props.attributes.id, "sample-help");
  assert.equal(find_node(field, "sample-controls").children.includes(find_node(field, "sample-help")), true);
  inherited.as(false);
  assert.equal(find_node(field, "sample-editor").props.style.value.visibility, "visible");
  assert.equal(find_node(field, "sample-inherited-value"), null);
  assert.equal(find_node(field, "sample"), input);
});

test("plain fields and schedule groups keep their label semantics", () => {
  const context = load_fields();
  const plain = context.AutomationConfigField({ name: "plain", label: "普通项" });
  assert.equal(find_node(plain, "plain-prefix"), null);
  assert.equal(find_node(plain, "plain-inherited-value"), null);
  assert.equal(find_node(plain, "plain-help"), null);
  const group = context.AutomationConfigField({ name: "schedule", label: "定时规则", group: true });
  assert.equal(group.props.attributes.role, "group");
  assert.equal(group.props.attributes["aria-labelledby"], "schedule-label");
  assert.equal(find_node(group, "schedule-label").props.type, undefined);
  assert.equal(find_node(group, "schedule-label").props.attributes.for, undefined);
  assert.equal(context.FieldError().props.attributes.role, "alert");
});
