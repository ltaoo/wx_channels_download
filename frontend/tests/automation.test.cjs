const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { test } = require("node:test");

function load_model(t, client) {
  const root = path.join(__dirname, "..");
  const context = vm.createContext({
    console: { ...console, log() {} }, URL, clearTimeout, clearInterval, queueMicrotask,
    setTimeout(fn, ms) { const timer = setTimeout(fn, ms); timer.unref(); return timer; },
    setInterval(fn, ms) { const timer = setInterval(fn, ms); timer.unref(); return timer; },
    window: { __store: { socket_client$: {} }, location: { origin: "http://localhost" } },
    track_error: (state) => state,
  });
  try {
    vm.runInContext(fs.readFileSync(path.join(root, "public/timeless/0.34.2/timeless.umd.min.js"), "utf8"), context);
    Object.assign(context, context.Timeless);
    for (const file of ["src/biz/request.js", "src/list.model.js", "src/pages/pipeline_editor.model.js", "src/pages/automation.model.js"]) {
      vm.runInContext(fs.readFileSync(path.join(root, file), "utf8")
        .replace(/^import[\s\S]*?;\n/gm, "").replace(/^export \{[\s\S]*?\};/gm, "").replace(/^export /gm, ""), context);
    }
    const model = context.AutomationPageViewModel({ client, tip() {}, view: { query: {} } });
    t.after(() => model.methods.destroy());
    return { model, context, Result: context.Timeless.Result };
  } catch (error) { throw new Error(error.message); }
}

function click_button(button) {
  return new Promise((resolve) => {
    button.onStateChange((state) => {
      if (!state.loading) resolve();
    });
    button.click();
  });
}

function toggle_instance(model, pipeline) {
  return click_button(model.methods.pipelineActionButton("toggle", pipeline));
}

test("instance action button disables and reenables execution without changing triggers", { timeout: 3000 }, async (t) => {
  const client = {}, calls = [];
  const { model, Result } = load_model(t, client);
  let instance = { id: "instance-one", flow_id: "flow-one", name: "One", disabled: false };
  client.post = async (url, body) => {
    calls.push({ url, body });
    if (url.endsWith("update_flow_instance")) {
      assert.deepEqual(JSON.parse(JSON.stringify(body)), { id: instance.id, disabled: !instance.disabled });
      instance = { ...instance, disabled: body.disabled };
      return Result.Ok(instance);
    }
    if (url.endsWith("list_flow_instances")) return Result.Ok({ list: [instance, { id: "untouched", name: "Two" }] });
    return Result.Ok({ list: [], total: 0 });
  };
  await model.methods.refresh();
  const untouched = model.state.pipelines.value[1];
  calls.length = 0;
  const loading = [];
  model.state.loading.subscribe({ onChange(value) { loading.push(value); } });
  let pipeline = model.state.pipelines.value[0];
  assert.equal(model.methods.pipelineActionButton("trigger", pipeline).state.disabled, false);
  await toggle_instance(model, pipeline);
  pipeline = model.state.pipelines.value[0];
  assert.equal(pipeline.disabled, true);
  assert.equal(model.methods.pipelineActionButton("trigger", pipeline).state.disabled, true);
  // A stale row must also be rejected by the model before issuing a request.
  await model.ui.btn_pipeline_trigger$.bind({ ...pipeline, disabled: false }).click();
  assert.match(model.state.error.value, /已禁用/);
  assert.equal(calls.some(({ url }) => url.endsWith("trigger_flow_instance")), false);
  await toggle_instance(model, pipeline);
  pipeline = model.state.pipelines.value[0];
  assert.equal(pipeline.disabled, false);
  assert.equal(model.methods.pipelineActionButton("trigger", pipeline).state.disabled, false);
  assert.equal(model.state.pipelines.value[1], untouched);
  assert.equal(model.state.paged_pipelines.value[1], untouched);
  assert.equal(calls.length, 2);
  assert.ok(calls.every(({ url }) => url.endsWith("update_flow_instance")));
  assert.equal(loading.includes(true), false);
});

test("a failed instance state update preserves the saved state and allows retry", { timeout: 3000 }, async (t) => {
  const client = {};
  const { model, Result } = load_model(t, client);
  const instance = { id: "instance-one", name: "One", disabled: true };
  client.post = async (url) => {
    if (url.endsWith("update_flow_instance")) return Result.Err("状态保存失败");
    return Result.Ok({ list: url.endsWith("list_flow_instances") ? [instance] : [], total: 0 });
  };
  await model.methods.refresh();
  const pipeline = model.state.pipelines.value[0];
  await toggle_instance(model, pipeline);
  assert.equal(model.state.pipelines.value[0].disabled, true);
  assert.match(model.state.error.value, /状态保存失败/);
  assert.equal(model.ui.btn_pipeline_toggle$.bind(pipeline).state.loading, false);
  assert.equal(model.methods.pipelineActionButton("trigger", pipeline).state.disabled, true);
});

test("renaming an instance updates only that record and reapplies the current search", { timeout: 3000 }, async (t) => {
  const client = {}, calls = [];
  const { model, Result } = load_model(t, client);
  const instance = { id: "instance-one", name: "Original", updated_at: 100 };
  client.post = async (url, body) => {
    calls.push({ url, body });
    if (url.endsWith("update_flow_instance")) return Result.Ok({ ...instance, name: body.name });
    return Result.Ok({ list: url.endsWith("list_flow_instances") ? [instance, { id: "untouched", name: "Two" }] : [] });
  };
  await model.methods.refresh();
  const untouched = model.state.pipelines.value[1];
  model.ui.input_keyword$.setValue("Original");
  await model.methods.search();
  calls.length = 0;
  const editor = model.methods.pipelineNameEditor(model.state.pipelines.value[0]);
  editor.input$.setValue("Renamed");
  await click_button(editor.save$);
  assert.equal(model.state.pipelines.value[0].name, "Renamed");
  assert.equal(model.state.pipelines.value[1], untouched);
  assert.equal(model.state.paged_pipelines.value.length, 0);
  assert.equal(model.state.total.value, 0);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].url.endsWith("update_flow_instance"));
});

test("saving instance configuration replaces its values and trigger bindings without reloading the list", { timeout: 3000 }, async (t) => {
  const client = {}, calls = [];
  const { model, Result } = load_model(t, client);
  const instance = { id: "instance-one", name: "One", updated_at: 100,
    definition: { nodes: { start: { type: "StartNode", config_schema: [{ key: "message", type: "string" }] } } },
    node_configs: { start: { message: "before" } } };
  const other_schedule = { id: "other-schedule", instance_id: "untouched", enabled: true };
  let saved = false;
  client.post = async (url, body) => {
    calls.push({ url, body });
    if (url.endsWith("get_flow_instance")) return Result.Ok(instance);
    if (url.endsWith("update_flow_instance")) {
      saved = true;
      return Result.Ok({ ...instance, node_configs: body.node_configs });
    }
    if (url.endsWith("list_schedules")) return Result.Ok({ list: body.instance_id
      ? [{ id: saved ? "new-schedule" : "old-schedule", instance_id: instance.id, enabled: !saved }]
      : [other_schedule, { id: "old-schedule", instance_id: instance.id }] });
    return Result.Ok({ list: url.endsWith("list_flow_instances") ? [instance, { id: "untouched", name: "Two" }] : [] });
  };
  await model.methods.refresh();
  const untouched = model.state.pipelines.value[1];
  await model.methods.openPipelineConfig(model.state.pipelines.value[0]);
  const field = model.state.config_groups.value[0].fields[0];
  field.inherited.as(false);
  field.input$.setValue("after");
  calls.length = 0;
  await model.methods.savePipelineConfig();
  const fresh = model.state.pipelines.value[0];
  assert.equal(fresh.node_configs.start.message, "after");
  assert.equal(model.methods.pipelineConfigGroups(fresh)[0].fields[0].text, "after");
  assert.equal(fresh.updated_at, 100);
  assert.equal(fresh._revision, 1);
  assert.equal(model.state.pipelines.value[1], untouched);
  assert.equal(model.state.paged_pipelines.value[1], untouched);
  assert.deepEqual(Array.from(model.state.schedules.value, (item) => item.id), ["other-schedule", "new-schedule"]);
  assert.equal(model.state.schedules.value[0], other_schedule);
  assert.equal(calls.length, 2);
  assert.ok(calls[0].url.endsWith("update_flow_instance"));
  assert.ok(calls[1].url.endsWith("list_schedules"));
  assert.equal(calls[1].body.instance_id, instance.id);
});

test("saving shared defaults updates related instances and leaves unrelated records intact", { timeout: 3000 }, async (t) => {
  const client = {}, calls = [];
  const { model, Result } = load_model(t, client);
  const flow = { id: "flow-one", name: "Flow", updated_at: 100, instance_count: 1,
    default_node_configs: {}, default_triggers: [] };
  client.post = async (url, body) => {
    calls.push({ url, body });
    if (url.endsWith("get_flow")) return Result.Ok(flow);
    if (url.endsWith("update_flow")) return Result.Ok({ ...flow, name: body.name, default_node_configs: body.default_node_configs });
    if (url.endsWith("list_flows")) return Result.Ok({ list: [flow, { id: "other-flow", name: "Other" }] });
    return Result.Ok({ list: url.endsWith("list_flow_instances")
      ? [{ id: "instance-one", flow_id: flow.id, name: "One" }, { id: "untouched", flow_id: "other-flow", name: "Two" }] : [] });
  };
  await model.methods.refresh();
  const untouched = model.state.pipelines.value[1];
  const other_flow = model.state.definitions.value[1];
  await model.methods.openPipelineConfig(model.state.definitions.value[0]);
  model.ui.input_config_name$.setValue("Renamed flow");
  calls.length = 0;
  const loading = [];
  model.state.definition_list.state.loading.subscribe({ onChange(value) { loading.push(value); } });
  await model.methods.savePipelineConfig();
  assert.equal(model.state.definitions.value[0].name, "Renamed flow");
  assert.equal(model.state.filtered_definitions.value[0].name, "Renamed flow");
  assert.equal(model.state.pipelines.value[0].definition_name, "Renamed flow");
  assert.equal(model.state.pipelines.value[1], untouched);
  assert.equal(model.state.definitions.value[1], other_flow);
  assert.equal(loading.includes(true), false);
  assert.equal(calls.length, 2);
  assert.ok(calls[0].url.endsWith("update_flow"));
  assert.equal(calls[1].body.instance_id, "instance-one");
});

test("deleting the last instance on a page updates pagination, counts and schedules locally", { timeout: 3000 }, async (t) => {
  const client = {}, calls = [];
  const { model, Result } = load_model(t, client);
  const instances = Array.from({ length: 51 }, (_, index) => ({ id: `instance-${index}`, flow_id: "flow-one", name: `Instance ${index}` }));
  client.post = async (url, body) => {
    calls.push({ url, body });
    if (url.endsWith("list_flow_instances")) return Result.Ok({ list: instances });
    if (url.endsWith("list_flows")) return Result.Ok({ list: [{ id: "flow-one", name: "Flow", instance_count: 51 }] });
    if (url.endsWith("list_schedules")) return Result.Ok({ list: [{ id: "keep", instance_id: "instance-0" }, { id: "remove", instance_id: "instance-50" }] });
    return Result.Ok({ id: body.id });
  };
  await model.methods.refresh();
  await model.methods.changePage(2);
  const untouched = model.state.pipelines.value[0];
  calls.length = 0;
  model.methods.askDeletePipeline(model.state.paged_pipelines.value[0]);
  await model.methods.deleteFlow();
  assert.equal(model.state.pipelines.value.length, 50);
  assert.equal(model.state.pipelines.value[0], untouched);
  assert.equal(model.state.total.value, 50);
  assert.equal(model.state.page.value, 1);
  assert.equal(model.state.paged_pipelines.value.length, 50);
  assert.equal(model.state.definitions.value[0].instance_count, 50);
  assert.deepEqual(Array.from(model.state.schedules.value, (item) => item.id), ["keep"]);
  assert.equal(calls.length, 1);
  assert.ok(calls[0].url.endsWith("delete_flow_instance"));
  assert.equal(calls[0].body.id, "instance-50");
});

test("deleting a definition updates only the definition list and preserves rows on failure", { timeout: 3000 }, async (t) => {
  const client = {}, calls = [];
  const { model, Result } = load_model(t, client);
  let fail = true;
  client.post = async (url, body) => {
    calls.push({ url, body });
    if (url.endsWith("list_flows")) return Result.Ok({ list: [{ id: "flow-one", name: "One" }, { id: "flow-two", name: "Two" }] });
    if (url.endsWith("delete_flow")) return fail ? Result.Err("删除失败") : Result.Ok({ id: body.id });
    return Result.Ok({ list: [] });
  };
  await model.methods.refresh();
  const untouched = model.state.definitions.value[1];
  calls.length = 0;
  model.methods.askDeletePipeline(model.state.definitions.value[0]);
  await model.methods.deleteFlow();
  assert.equal(model.state.definitions.value.length, 2);
  fail = false;
  await model.methods.deleteFlow();
  assert.equal(model.state.definitions.value.length, 1);
  assert.equal(model.state.filtered_definitions.value[0], untouched);
  assert.equal(calls.length, 2);
  assert.ok(calls.every(({ url }) => url.endsWith("delete_flow")));
});


test("schedule forms serialize each mode and preserve legacy cron", (t) => {
  const { context } = load_model(t, {});
  const plain = (value) => JSON.parse(JSON.stringify(value));
  const form = (mode, fields = {}) => ({
    schedule_edited: true, input_cron$: { state: { value: "0 8 * * 1-5" } },
    schedule_form: { mode: { value: mode }, ...Object.fromEntries(Object.entries({ timezone: "UTC", interval: "5", times: "08:00, 12:30", days: "1,2,3,4,5", windows: "6 23:00-01:00 10", outside_interval: "0", ...fields }).map(([key, value]) => [key, { state: { value } }])) },
  });
  assert.equal(context.schedule_form_value({ cron_expr: "@daily" }), undefined);
  assert.deepEqual(plain(context.schedule_form_value(form("interval"))), { mode: "interval", timezone: "UTC", interval: 300 });
  assert.deepEqual(plain(context.schedule_form_value(form("times"))), { mode: "times", timezone: "UTC", days: [1,2,3,4,5], times: ["08:00", "12:30"] });
  assert.deepEqual(plain(context.schedule_form_value(form("windows"))), { mode: "windows", timezone: "UTC", outside_interval: 0, windows: [{ days: [6], start: "23:00", end: "01:00", interval: 600 }] });
  assert.equal(context.schedule_form_value(form("cron")).cron, "0 8 * * 1-5");
  assert.deepEqual(plain(context.schedule_form_value(form("manual"))), { mode: "manual" });
  assert.throws(() => context.schedule_form_value(form("interval", { interval: "0" })), /间隔/);
  assert.throws(() => context.schedule_form_value(form("times", { times: "25:00" })), /HH:mm/);
  assert.throws(() => context.schedule_form_value(form("times", { days: "1,,2" })), /星期/);
  const trigger = context.pipeline_triggers({ id: "instance" }, [{ id: "schedule", instance_id: "instance", cron_expr: "@daily", initial_data: JSON.stringify({ __automation: { schedule: { mode: "interval", interval: 600 } } }) }])[0];
  assert.deepEqual(plain(trigger.schedule), { mode: "interval", interval: 600 });
  assert.equal(context.schedule_label(trigger), "每 10 分钟");
});


test("new timed trigger exposes bound controls for all schedule modes", (t) => {
  const { model, context } = load_model(t, {});
  model.ui.btn_add_cron_trigger$.click();
  const trigger = model.state.edit_triggers.value[0];
  assert.equal(context.schedule_form_value(trigger).interval, 3600);
  trigger.schedule_form.select_mode.setValue("times");
  trigger.schedule_form.times.setValue("09:00, 18:00");
  trigger.schedule_form.days.setValue("1,3,5");
  const policy = JSON.parse(JSON.stringify(context.schedule_form_value(trigger)));
  assert.deepEqual(policy, { mode: "times", timezone: "Asia/Shanghai", days: [1,3,5], times: ["09:00", "18:00"] });
  trigger.schedule_form.select_mode.setValue("manual");
  assert.equal(context.schedule_form_value(trigger).mode, "manual");
});
