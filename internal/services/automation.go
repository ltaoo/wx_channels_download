package services

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"reflect"
	"strings"
	"sync"
	"time"

	"github.com/robfig/cron/v3"
	"github.com/rs/zerolog"
	"gorm.io/gorm"

	"wx_channel/internal/config"
	"wx_channel/internal/database/model"
	"wx_channel/internal/events"
	"wx_channel/pkg/flowengine"
)

const (
	default_automation_page_size = 20
	max_automation_page_size     = 200
	default_schedule_timeout_sec = 3600
	max_schedule_timeout_sec     = 24 * 60 * 60

	// automation_metadata_key stores UI trigger metadata alongside user context.
	// Keeping it inside initial_data avoids a migration while still allowing a
	// schedule to select a custom start node and event key.
	automation_metadata_key = "__automation"

	// Defaults for the two scheduler knobs, overridable through application
	// config. The tick drives scheduling; the cron parser only computes the
	// next fire time, so the effective resolution never exceeds the interval.
	default_automation_tick_interval    = 30 * time.Second
	default_automation_tick_batch_limit = 64

	// automation_event_schedule_cache_ttl bounds how stale the in-memory
	// event-trigger index may be. A burst of download completion events then
	// costs at most one flow_schedule scan per TTL instead of one per event.
	automation_event_schedule_cache_ttl = 2 * time.Second

	// automation_node_log_buffer_limit bounds the in-memory audit rows queued
	// for the batched writer; overflow falls back to a synchronous insert.
	automation_node_log_buffer_limit = 2048
	// automation_node_log_flush_interval bounds how long a queued audit row
	// waits before it is written.
	automation_node_log_flush_interval = 200 * time.Millisecond
	// automation_cleanup_interval is how often old run history is pruned.
	automation_cleanup_interval = time.Hour
	// automation_cleanup_batch_limit caps how many runs one prune removes so a
	// large first cleanup cannot hold the single SQLite writer for long.
	automation_cleanup_batch_limit = 500
)

var err_automation_busy = errors.New("该自动化已有进行中的执行，请等待结束后再触发")

// AutomationService owns persisted flow schedules, drives them from a database
// backed ticker, and records every execution. It is transport agnostic so the
// HTTP API, the MCP server, and the CLI can share the same behaviour.
type AutomationService struct {
	lifecycle_context context.Context
	lifecycle_cancel  context.CancelFunc
	db                *gorm.DB
	logger            *zerolog.Logger
	flow_engine       *flowengine.FlowEngine
	custom_nodes      *flowengine.CustomNodeRegistry
	syncing_triggers  bool
	event_bus         events.Publisher
	cron_parser       cron.Parser

	claim_mu          sync.Mutex
	download_event_mu sync.Mutex
	// node_states caches each live run's node state map so status events never
	// cost a database round trip; the map rides along with the next checkpoint
	// write and the terminal update.
	node_states_mu sync.Mutex
	node_states    map[string]*automation_run_node_states
	active_runs    sync.Map
	start_once     sync.Once
	stop_once      sync.Once
	stop           chan struct{}
	wg             sync.WaitGroup
	// running holds the schedules with an in-flight execution. It is the
	// concurrency guard that keeps one slow run from being started again by the
	// next tick before it finishes.
	running sync.Map

	// tick_interval and tick_batch_limit come from application config once at
	// startup and tune how often and how many due schedules a scan may start.
	tick_interval    time.Duration
	tick_batch_limit int

	// event_schedules caches event-trigger matching so a burst of download
	// completion events does not re-scan flow_schedule for every event.
	event_schedules_mu sync.Mutex
	event_schedules    map[string][]model.FlowSchedule
	event_schedules_at time.Time

	// run_retention prunes terminal run history (and its node logs) after this
	// window; zero keeps everything.
	run_retention   time.Duration
	cleanup_mu      sync.Mutex
	last_cleanup_at time.Time

	// Node audit rows are buffered and written in batches so each attempt does
	// not cost its own SQLite transaction. The writer flushes on a short timer.
	node_log_mu        sync.Mutex
	node_log_pending   []model.FlowRunNodeLog
	node_log_shutdown  chan struct{}
	node_log_done      chan struct{}
	node_log_stop_once sync.Once
}

// NewAutomationService builds the automation service. A nil flow engine still
// allows schedule management; only execution is unavailable.
func NewAutomationService(
	db *gorm.DB,
	logger *zerolog.Logger,
	flow_engine *flowengine.FlowEngine,
	event_bus events.Publisher,
	application_config *config.Config,
	custom_nodes ...*flowengine.CustomNodeRegistry,
) *AutomationService {
	lifecycle_context, lifecycle_cancel := context.WithCancel(context.Background())
	max_concurrent_runs := config.DefaultAutomationMaxConcurrentRuns()
	tick_interval := default_automation_tick_interval
	tick_batch_limit := default_automation_tick_batch_limit
	run_retention := 30 * 24 * time.Hour
	if application_config != nil {
		max_concurrent_runs = application_config.GetInt("automation.maxConcurrentRuns")
		tick_interval = time.Duration(application_config.GetInt("automation.tickIntervalSeconds")) * time.Second
		tick_batch_limit = application_config.GetInt("automation.tickBatchLimit")
		run_retention = time.Duration(application_config.GetInt("automation.runRetentionDays")) * 24 * time.Hour
	}
	max_concurrent_runs = clamp_int(max_concurrent_runs, 1, 128)
	tick_interval = clamp_duration_seconds(tick_interval, 1, 600, default_automation_tick_interval)
	tick_batch_limit = clamp_int(tick_batch_limit, 1, 1024)
	if run_retention < 0 {
		run_retention = 0
	}
	service := &AutomationService{
		lifecycle_context: lifecycle_context, lifecycle_cancel: lifecycle_cancel,
		db:               db,
		logger:           logger,
		flow_engine:      flow_engine,
		event_bus:        event_bus,
		tick_interval:    tick_interval,
		tick_batch_limit: tick_batch_limit,
		run_retention:    run_retention,
		// Descriptor is enabled alongside the standard five fields so
		// convenience expressions such as "@every 1m" and "@daily" are accepted.
		cron_parser:       cron.NewParser(cron.Minute | cron.Hour | cron.Dom | cron.Month | cron.Dow | cron.Descriptor),
		stop:              make(chan struct{}),
		node_states:       map[string]*automation_run_node_states{},
		node_log_shutdown: make(chan struct{}),
		node_log_done:     make(chan struct{}),
	}
	// The batched audit writer starts immediately so it can be shut down
	// deterministically even if the service is never started.
	go service.node_log_writer_loop()
	if len(custom_nodes) > 0 {
		service.custom_nodes = custom_nodes[0]
	}
	if flow_engine != nil {
		flow_engine.SetNodeExecutionLogHandler(service.log_node_execution)
		flow_engine.SetNodeExecutionStatusHandler(service.publish_node_execution_status)
	}
	if flow_engine != nil {
		flow_engine.SetCheckpointHandler(service.save_run_checkpoint)
	}
	if flow_engine != nil {
		flow_engine.SetConcurrencyLimit(max_concurrent_runs)
	}
	service.load_user_flows()
	return service
}

func clamp_int(value, min_value, max_value int) int {
	if value < min_value {
		return min_value
	}
	if value > max_value {
		return max_value
	}
	return value
}

func clamp_duration_seconds(value time.Duration, min_seconds, max_seconds int, fallback time.Duration) time.Duration {
	seconds := int(value / time.Second)
	if seconds < min_seconds || seconds > max_seconds {
		return fallback
	}
	return time.Duration(seconds) * time.Second
}

// FlowEngine exposes the shared engine so callers can register flow
// definitions that schedules refer to.
func (s *AutomationService) FlowEngine() *flowengine.FlowEngine {
	if s == nil {
		return nil
	}
	return s.flow_engine
}

// Start launches the scheduler loop. Calling it more than once is a no-op.
func (s *AutomationService) Start() {
	if s == nil || s.db == nil {
		return
	}
	s.start_once.Do(func() {
		s.wg.Add(1)
		s.recover_interrupted_runs()
		go s.scheduler_loop()
		s.log_info("automation scheduler started")
	})
}

// Stop stops new scheduling, cancels execution contexts and waits for workers.
func (s *AutomationService) Stop() {
	if s == nil {
		return
	}
	s.stop_once.Do(func() {
		close(s.stop)
		if s.lifecycle_cancel != nil {
			s.lifecycle_cancel()
		}
		s.active_runs.Range(func(_, value interface{}) bool { value.(context.CancelFunc)(); return true })
		if s.flow_engine != nil {
			s.flow_engine.CancelAllRuns()
		}
	})
	s.wg.Wait()
	// All runs have enqueued their audit rows; drain and stop the writer.
	s.stop_node_log_writer()
}

func (s *AutomationService) scheduler_loop() {
	defer s.wg.Done()
	tick_interval := s.tick_interval
	if tick_interval <= 0 {
		tick_interval = default_automation_tick_interval
	}
	ticker := time.NewTicker(tick_interval)
	defer ticker.Stop()
	s.tick()
	for {
		select {
		case <-s.stop:
			return
		case <-ticker.C:
			s.tick()
		}
	}
}

func (s *AutomationService) tick() {
	if s == nil || s.db == nil {
		return
	}
	s.expire_waiting_runs()
	s.maybe_cleanup_old_runs()
	now := time.Now().UnixMilli()
	batch_limit := s.tick_batch_limit
	if batch_limit <= 0 {
		batch_limit = default_automation_tick_batch_limit
	}
	var due []model.FlowSchedule
	err := s.db.
		Where("enabled = ? AND next_run_at IS NOT NULL AND next_run_at <= ? AND deleted_at IS NULL", true, now).
		Where("instance_id IN (?)", s.db.Model(&model.UserFlowInstance{}).Select("id").Where("disabled = ? AND deleted_at IS NULL", false)).
		Order("next_run_at ASC").
		Limit(batch_limit).
		Find(&due).Error
	if err != nil {
		s.log_error(err, "failed to query due flow schedules")
		return
	}
	for index := range due {
		schedule := due[index]
		// Move the plan forward before launching, whether or not this tick can
		// start it. Otherwise a crash, a failed run or a slow run leaves the
		// schedule overdue and it is re-selected on every tick (and consumes a
		// batch slot) until it finishes.
		s.advance_claimed_schedule(schedule)
		if _, claimed := s.running.LoadOrStore(schedule.ID, struct{}{}); claimed {
			// The previous run of this schedule is still executing; skip this
			// tick and let the next one pick it up.
			continue
		}
		s.wg.Add(1)
		go func(schedule model.FlowSchedule) {
			defer s.wg.Done()
			defer s.running.Delete(schedule.ID)
			s.execute_schedule(schedule, model.FlowRunTriggerCron, schedule.CronExpr)
		}(schedule)
	}
}

// CreateScheduleInput describes a new schedule. InitialData is stored as JSON
// and handed to the flow as its starting context.
type CreateScheduleInput struct {
	InstanceID  string
	Name        string
	Description string
	CronExpr    string
	Schedule    *flowengine.SchedulePolicy
	FlowID      string
	InitialData map[string]interface{}
	Enabled     *bool
	TimeoutSec  int
}

// UpdateScheduleInput patches an existing schedule. Nil fields are left
// untouched; a non-nil InitialData replaces the stored JSON.
type UpdateScheduleInput struct {
	InstanceID  *string
	Name        *string
	Description *string
	CronExpr    *string
	Schedule    *flowengine.SchedulePolicy
	FlowID      *string
	InitialData map[string]interface{}
	Enabled     *bool
	TimeoutSec  *int
}

// ListSchedulesInput filters and paginates schedule listings.
type ListSchedulesInput struct {
	InstanceID string
	Page       int
	PageSize   int
	FlowID     string
	Enabled    *bool
	Keyword    string
}

// ListRunsInput filters and paginates run history listings.
type ListRunsInput struct {
	InstanceID string
	Summary    bool
	Page       int
	PageSize   int
	ScheduleID string
	FlowID     string
	Status     string
}

// CreateSchedule validates the cron expression, computes the first fire time and persists the schedule.
func (s *AutomationService) CreateSchedule(input CreateScheduleInput) (*model.FlowSchedule, error) {
	if s == nil || s.db == nil {
		return nil, fmt.Errorf("自动化服务未初始化")
	}
	name := strings.TrimSpace(input.Name)
	if name == "" {
		return nil, fmt.Errorf("name 不能为空")
	}
	cron_expr := strings.TrimSpace(input.CronExpr)
	if cron_expr == "" && input.Schedule != nil {
		cron_expr = "@daily" // Legacy storage value; schedule policy takes precedence.
	}
	flow_id := strings.TrimSpace(input.FlowID)
	if input.InstanceID != "" {
		instance, err := s.GetUserFlowInstance(input.InstanceID)
		if err != nil {
			return nil, err
		}
		if flow_id != "" && flow_id != instance.FlowID {
			return nil, fmt.Errorf("实例不属于指定流程")
		}
		flow_id = instance.FlowID
	}
	if input.InstanceID == "" {
		return nil, fmt.Errorf("请指定流程实例 instance_id")
	}
	if flow_id == "" {
		return nil, fmt.Errorf("flow_id 不能为空")
	}
	timeout_sec := input.TimeoutSec
	if timeout_sec <= 0 {
		timeout_sec = default_schedule_timeout_sec
	}
	if timeout_sec > max_schedule_timeout_sec {
		return nil, fmt.Errorf("timeout_sec 不能超过 %d", max_schedule_timeout_sec)
	}
	initial_data, err := marshal_schedule_initial_data(input.InitialData, input.Schedule)
	if err != nil {
		return nil, err
	}
	metadata := automation_schedule_metadata(model.FlowSchedule{
		InitialData: initial_data,
	})

	now := time.Now().UnixMilli()
	enabled := metadata.Type == model.FlowRunTriggerCron
	if input.Enabled != nil {
		enabled = *input.Enabled
	}
	if enabled && metadata.Type != model.FlowRunTriggerCron {
		return nil, fmt.Errorf("%s 触发的流程不能启用 Cron 调度", metadata.Type)
	}
	schedule := &model.FlowSchedule{
		ID:          fmt.Sprintf("sched-%d", time.Now().UnixNano()),
		Name:        name,
		Description: strings.TrimSpace(input.Description),
		CronExpr:    cron_expr,
		FlowID:      flow_id,
		InstanceID:  input.InstanceID,
		InitialData: initial_data,
		Enabled:     enabled,
		TimeoutSec:  timeout_sec,
		Timestamps: model.Timestamps{
			CreatedAt: now,
			UpdatedAt: now,
		},
	}
	next_run, err := s.next_schedule_run_at(*schedule, time.Now())
	if err != nil {
		return nil, err
	}
	if enabled {
		schedule.NextRunAt = next_run
	}
	if err := s.persist_schedule_change(schedule.InstanceID, "", map[string]interface{}{}, func(tx *gorm.DB) error { return tx.Create(schedule).Error }); err != nil {
		return nil, fmt.Errorf("创建定时任务失败: %w", err)
	}
	return schedule, nil
}

// UpdateSchedule patches a schedule and recomputes the next fire time when the
// cron expression or the enabled flag changed.
func (s *AutomationService) UpdateSchedule(id string, input UpdateScheduleInput) (*model.FlowSchedule, error) {
	schedule, err := s.GetSchedule(id)
	if err != nil {
		return nil, err
	}
	updates := map[string]interface{}{}
	if input.InstanceID != nil {
		instance, err := s.GetUserFlowInstance(*input.InstanceID)
		if err != nil {
			return nil, err
		}
		updates["instance_id"] = instance.ID
		updates["flow_id"] = instance.FlowID
	}
	if input.FlowID != nil && schedule.InstanceID != "" && *input.FlowID != schedule.FlowID {
		return nil, fmt.Errorf("请通过 instance_id 修改关联实例")
	}
	if input.Name != nil {
		name := strings.TrimSpace(*input.Name)
		if name == "" {
			return nil, fmt.Errorf("name 不能为空")
		}
		updates["name"] = name
	}
	if input.Description != nil {
		updates["description"] = strings.TrimSpace(*input.Description)
	}
	if input.FlowID != nil {
		flow_id := strings.TrimSpace(*input.FlowID)
		if flow_id == "" {
			return nil, fmt.Errorf("flow_id 不能为空")
		}
		updates["flow_id"] = flow_id
	}
	if input.TimeoutSec != nil {
		if *input.TimeoutSec <= 0 || *input.TimeoutSec > max_schedule_timeout_sec {
			return nil, fmt.Errorf("timeout_sec 必须在 1 到 %d 之间", max_schedule_timeout_sec)
		}
		updates["timeout_sec"] = *input.TimeoutSec
	}
	if input.CronExpr != nil && input.Schedule == nil {
		metadata, _ := input.InitialData[automation_metadata_key].(map[string]interface{})
		if _, has_policy := metadata["schedule"]; !has_policy {
			previous_policy, err := automation_schedule_policy(*schedule)
			if err != nil {
				return nil, err
			}
			if previous_policy != nil {
				input.Schedule = &flowengine.SchedulePolicy{Mode: "cron", Cron: strings.TrimSpace(*input.CronExpr), Timezone: previous_policy.Timezone}
			}
		}
	}
	if input.InitialData != nil || input.Schedule != nil {
		data := input.InitialData
		if data == nil {
			data = decode_initial_data(schedule.InitialData)
		}
		policy := input.Schedule
		metadata, _ := data[automation_metadata_key].(map[string]interface{})
		_, has_policy := metadata["schedule"]
		if policy == nil && !has_policy {
			var err error
			policy, err = automation_schedule_policy(*schedule)
			if err != nil {
				return nil, err
			}
		}
		initial_data, err := marshal_schedule_initial_data(data, policy)
		if err != nil {
			return nil, err
		}
		updates["initial_data"] = initial_data
	}

	// Resolve the cron expression and enabled flag after patching so the next
	// fire time matches the values being persisted.
	cron_expr := schedule.CronExpr
	if input.CronExpr != nil {
		cron_expr = strings.TrimSpace(*input.CronExpr)
		if cron_expr == "" {
			return nil, fmt.Errorf("cron_expr 不能为空")
		}
		updates["cron_expr"] = cron_expr
	}
	enabled := schedule.Enabled
	enabled_changed := false
	if input.Enabled != nil {
		enabled = *input.Enabled
		enabled_changed = true
		updates["enabled"] = enabled
	}
	initial_data := schedule.InitialData
	if value, exists := updates["initial_data"]; exists {
		initial_data, _ = value.(string)
	}
	metadata := automation_schedule_metadata(model.FlowSchedule{
		InitialData: initial_data,
	})
	if enabled && metadata.Type != model.FlowRunTriggerCron {
		return nil, fmt.Errorf("%s 触发的流程不能启用 Cron 调度", metadata.Type)
	}
	previous_metadata := automation_schedule_metadata(*schedule)
	previous_policy, err := automation_schedule_policy(*schedule)
	if err != nil {
		return nil, err
	}
	patched := *schedule
	patched.CronExpr, patched.InitialData = cron_expr, initial_data
	policy, err := automation_schedule_policy(patched)
	if err != nil {
		return nil, err
	}
	next_run, err := s.next_schedule_run_at(patched, time.Now())
	if err != nil {
		return nil, err
	}
	policy_changed := !reflect.DeepEqual(previous_policy, policy)
	if input.CronExpr != nil || enabled_changed || policy_changed || metadata.Type != previous_metadata.Type {
		if enabled {
			updates["next_run_at"] = next_run
		} else {
			updates["next_run_at"] = nil
		}
	}
	if len(updates) == 0 {
		return schedule, nil
	}
	updates["updated_at"] = time.Now().UnixMilli()
	var overrides map[string]interface{}
	for _, field := range []string{"name", "cron_expr", "enabled", "timeout_sec"} {
		if value, ok := updates[field]; ok {
			if overrides == nil {
				overrides = map[string]interface{}{}
			}
			overrides[field] = value
		}
	}
	if policy_changed {
		if overrides == nil {
			overrides = map[string]interface{}{}
		}
		overrides["schedule"] = policy
	}
	if metadata.Active != previous_metadata.Active || metadata.EventKey != previous_metadata.EventKey {
		if overrides == nil {
			overrides = map[string]interface{}{}
		}
		if metadata.Active != previous_metadata.Active {
			overrides["active"] = metadata.Active
		}
		if metadata.EventKey != previous_metadata.EventKey {
			overrides["event_key"] = metadata.EventKey
		}
	}
	if input.InstanceID != nil || metadata.Type != previous_metadata.Type || metadata.StartNodeID != previous_metadata.StartNodeID || metadata.DefaultTriggerID != previous_metadata.DefaultTriggerID {
		overrides = map[string]interface{}{}
	}
	if err := s.persist_schedule_change(schedule.InstanceID, previous_metadata.DefaultTriggerID, overrides, func(tx *gorm.DB) error {
		if input.InstanceID != nil {
			if err := tx.Model(&model.UserFlowInstance{}).Where("id=?", *input.InstanceID).Update("inherit_triggers", false).Error; err != nil {
				return err
			}
		}
		return tx.Model(&model.FlowSchedule{}).Where("id = ? AND deleted_at IS NULL", id).Updates(updates).Error
	}); err != nil {
		return nil, fmt.Errorf("更新定时任务失败: %w", err)
	}
	return s.GetSchedule(id)
}

// DeleteSchedule soft-deletes a schedule and clears its pending fire time so a
// tick that already loaded it cannot start another run.
func (s *AutomationService) DeleteSchedule(id string) error {
	if s == nil || s.db == nil {
		return fmt.Errorf("自动化服务未初始化")
	}
	id = strings.TrimSpace(id)
	if id == "" {
		return fmt.Errorf("id 不能为空")
	}
	schedule, err := s.GetSchedule(id)
	if err != nil {
		return err
	}
	now := time.Now().UnixMilli()
	return s.persist_schedule_change(schedule.InstanceID, "", map[string]interface{}{}, func(tx *gorm.DB) error {
		result := tx.Model(&model.FlowSchedule{}).Where("id = ? AND deleted_at IS NULL", id).
			Updates(map[string]interface{}{"deleted_at": now, "next_run_at": nil, "updated_at": now})
		if result.Error != nil {
			return fmt.Errorf("删除定时任务失败: %w", result.Error)
		}
		if result.RowsAffected == 0 {
			return fmt.Errorf("定时任务不存在: %s", id)
		}
		return nil
	})
}

// GetSchedule loads a single schedule by id.
func (s *AutomationService) GetSchedule(id string) (*model.FlowSchedule, error) {
	if s == nil || s.db == nil {
		return nil, fmt.Errorf("自动化服务未初始化")
	}
	id = strings.TrimSpace(id)
	if id == "" {
		return nil, fmt.Errorf("id 不能为空")
	}
	var schedule model.FlowSchedule
	if err := s.db.Where("id = ? AND deleted_at IS NULL", id).First(&schedule).Error; err != nil {
		return nil, fmt.Errorf("定时任务不存在: %s", id)
	}
	return &schedule, nil
}

// ListSchedules returns one page of schedules and the total matching count.
func (s *AutomationService) ListSchedules(input ListSchedulesInput) ([]model.FlowSchedule, int64, error) {
	if s == nil || s.db == nil {
		return nil, 0, fmt.Errorf("自动化服务未初始化")
	}
	page, page_size, err := normalize_automation_page(input.Page, input.PageSize)
	if err != nil {
		return nil, 0, err
	}
	query := s.db.Model(&model.FlowSchedule{}).Where("deleted_at IS NULL")
	if instance_id := strings.TrimSpace(input.InstanceID); instance_id != "" {
		query = query.Where("instance_id = ?", instance_id)
	}
	if flow_id := strings.TrimSpace(input.FlowID); flow_id != "" {
		query = query.Where("flow_id = ?", flow_id)
	}
	if input.Enabled != nil {
		query = query.Where("enabled = ?", *input.Enabled)
	}
	if keyword := strings.TrimSpace(input.Keyword); keyword != "" {
		like := "%" + keyword + "%"
		query = query.Where("name LIKE ? OR description LIKE ?", like, like)
	}
	var total int64
	if err := query.Count(&total).Error; err != nil {
		return nil, 0, fmt.Errorf("查询定时任务数量失败: %w", err)
	}
	schedules := make([]model.FlowSchedule, 0, page_size)
	if total > 0 {
		if err := query.Order("created_at DESC").
			Offset((page - 1) * page_size).
			Limit(page_size).
			Find(&schedules).Error; err != nil {
			return nil, 0, fmt.Errorf("查询定时任务失败: %w", err)
		}
	}
	return schedules, total, nil
}

// ToggleSchedule flips the enabled flag and recomputes the next fire time.
func (s *AutomationService) ToggleSchedule(id string) (*model.FlowSchedule, error) {
	schedule, err := s.GetSchedule(id)
	if err != nil {
		return nil, err
	}
	enabled := !schedule.Enabled
	metadata := automation_schedule_metadata(*schedule)
	if enabled && metadata.Type != model.FlowRunTriggerCron {
		return nil, fmt.Errorf("%s 触发的流程不能启用 Cron 调度", metadata.Type)
	}
	updates := map[string]interface{}{
		"enabled":    enabled,
		"updated_at": time.Now().UnixMilli(),
	}
	if enabled {
		next_run, err := s.next_schedule_run_at(*schedule, time.Now())
		if err != nil {
			return nil, err
		}
		updates["next_run_at"] = next_run
	} else {
		updates["next_run_at"] = nil
	}
	if err := s.persist_schedule_change(schedule.InstanceID, metadata.DefaultTriggerID, map[string]interface{}{"enabled": enabled}, func(tx *gorm.DB) error {
		return tx.Model(&model.FlowSchedule{}).Where("id = ? AND deleted_at IS NULL", id).Updates(updates).Error
	}); err != nil {
		return nil, fmt.Errorf("切换定时任务状态失败: %w", err)
	}
	return s.GetSchedule(id)
}

// TriggerSchedule runs a schedule immediately as a manual trigger.
func (s *AutomationService) TriggerSchedule(id string) (*model.FlowRunRecord, error) {
	return s.TriggerScheduleAs(id, model.FlowRunTriggerManual, "")
}

// TriggerScheduleAs runs a schedule immediately with an explicit trigger type.
// It lets the HTTP API distinguish an event trigger from a button-driven
// manual trigger while sharing the same concurrency and persistence path.
func (s *AutomationService) TriggerScheduleAs(id string, trigger_type string, trigger_key string) (*model.FlowRunRecord, error) {
	schedule, err := s.GetSchedule(id)
	if err != nil {
		return nil, err
	}
	if s.flow_engine == nil {
		return nil, fmt.Errorf("流程引擎未初始化")
	}
	metadata := automation_schedule_metadata(*schedule)
	switch trigger_type {
	case model.FlowRunTriggerManual, model.FlowRunTriggerEvent, model.FlowRunTriggerWebhook:
	case model.FlowRunTriggerCron:
		return nil, fmt.Errorf("Cron 触发由调度器执行")
	default:
		return nil, fmt.Errorf("不支持的触发类型: %s", trigger_type)
	}
	if trigger_key == "" {
		trigger_key = metadata.EventKey
	}
	if trigger_type == model.FlowRunTriggerEvent && (metadata.Type != model.FlowRunTriggerEvent || metadata.EventKey != trigger_key || !metadata.Active) {
		return nil, fmt.Errorf("事件 key 不匹配或触发器已停用")
	}
	if trigger_type == model.FlowRunTriggerWebhook && metadata.Type != model.FlowRunTriggerWebhook {
		return nil, fmt.Errorf("不是 Webhook 触发器")
	}
	if _, claimed := s.running.LoadOrStore(schedule.ID, struct{}{}); claimed {
		return nil, fmt.Errorf("定时任务 %s 正在执行中", schedule.ID)
	}
	defer s.running.Delete(schedule.ID)
	run, err := s.prepare_run(*schedule, trigger_type, trigger_key, "", "")
	if err != nil {
		return nil, err
	}
	return s.execute_prepared_run(*schedule, run), nil
}

// ListRuns returns one page of run history and the total matching count.
func (s *AutomationService) ListRuns(input ListRunsInput) ([]model.FlowRunRecord, int64, error) {
	if s == nil || s.db == nil {
		return nil, 0, fmt.Errorf("自动化服务未初始化")
	}
	page, page_size, err := normalize_automation_page(input.Page, input.PageSize)
	if err != nil {
		return nil, 0, err
	}
	query := s.db.Model(&model.FlowRunRecord{}).Where("deleted_at IS NULL")
	if schedule_id := strings.TrimSpace(input.ScheduleID); schedule_id != "" {
		query = query.Where("schedule_id = ?", schedule_id)
	}
	if instance_id := strings.TrimSpace(input.InstanceID); instance_id != "" {
		query = query.Where("instance_id = ?", instance_id)
	}
	if flow_id := strings.TrimSpace(input.FlowID); flow_id != "" {
		query = query.Where("flow_id = ?", flow_id)
	}
	if status := strings.TrimSpace(input.Status); status != "" {
		query = query.Where("status = ?", status)
	}
	var total int64
	if err := query.Count(&total).Error; err != nil {
		return nil, 0, fmt.Errorf("查询运行记录数量失败: %w", err)
	}
	runs := make([]model.FlowRunRecord, 0, page_size)
	if total > 0 {
		if input.Summary {
			query = query.Select("id", "created_at", "status")
		} else {
			query = query.Omit("checkpoint", "definition", "initial_data", "node_logs", "node_outputs", "node_attempts", "node_states")
		}
		if err := query.Order("created_at DESC").
			Offset((page - 1) * page_size).
			Limit(page_size).
			Find(&runs).Error; err != nil {
			return nil, 0, fmt.Errorf("查询运行记录失败: %w", err)
		}
	}
	return runs, total, nil
}

// ClearRuns soft-deletes finished runs of one flow without interrupting active runs.
func (s *AutomationService) ClearRuns(flow_id string) (int64, error) {
	if s == nil || s.db == nil {
		return 0, fmt.Errorf("自动化服务未初始化")
	}
	flow_id = strings.TrimSpace(flow_id)
	if flow_id == "" {
		return 0, fmt.Errorf("flow_id 不能为空")
	}
	now := time.Now().UnixMilli()
	result := s.db.Model(&model.FlowRunRecord{}).
		Where("instance_id = ? AND deleted_at IS NULL AND status IN ?", flow_id, []string{
			model.FlowRunStatusCompleted, model.FlowRunStatusFailed, model.FlowRunStatusCancelled,
		}).Updates(map[string]interface{}{"deleted_at": now, "updated_at": now})
	if result.Error != nil {
		return 0, fmt.Errorf("清除执行记录失败: %w", result.Error)
	}
	return result.RowsAffected, nil
}

// GetRun loads a single run record by id.
func (s *AutomationService) GetRun(id string) (*model.FlowRunRecord, error) {
	return s.get_run(id, false, true)
}

// GetRunMetadata loads status, trigger and errors without node or snapshot payloads.
func (s *AutomationService) GetRunMetadata(id string) (*model.FlowRunRecord, error) {
	return s.get_run(id, true, false)
}

func (s *AutomationService) get_run(id string, metadata_only, include_logs bool) (*model.FlowRunRecord, error) {
	if s == nil || s.db == nil {
		return nil, fmt.Errorf("自动化服务未初始化")
	}
	id = strings.TrimSpace(id)
	if id == "" {
		return nil, fmt.Errorf("id 不能为空")
	}
	var run model.FlowRunRecord
	query := s.db.Where("id = ? AND deleted_at IS NULL", id)
	if metadata_only {
		query = query.Omit("checkpoint", "definition", "initial_data", "node_logs", "node_outputs", "node_attempts", "node_states")
	}
	if err := query.First(&run).Error; err != nil {
		return nil, fmt.Errorf("运行记录不存在: %s", id)
	}
	if include_logs {
		var entries []string
		if err := s.db.Model(&model.FlowRunNodeLog{}).Where("run_id=?", id).Order("id ASC").Pluck("entry", &entries).Error; err != nil {
			return nil, err
		}
		logs := make([]json.RawMessage, 0, len(entries))
		for _, entry := range entries {
			logs = append(logs, json.RawMessage(entry))
		}
		run.NodeLogs = marshal_json(logs)
	}
	return &run, nil
}

// GetRunNodeStates returns only node IDs and statuses for the execution canvas.
func (s *AutomationService) GetRunNodeStates(id string, flow_ids ...string) (map[string]string, error) {
	if s == nil || s.db == nil {
		return nil, fmt.Errorf("自动化服务未初始化")
	}
	var run model.FlowRunRecord
	if err := s.db.Select("id", "flow_id", "node_states", "status", "current_node").Where("id=? AND deleted_at IS NULL", strings.TrimSpace(id)).First(&run).Error; err != nil {
		return nil, fmt.Errorf("运行记录不存在: %s", id)
	}
	scope_id := run.FlowID
	if len(flow_ids) > 0 && strings.TrimSpace(flow_ids[0]) != "" {
		scope_id = strings.TrimSpace(flow_ids[0])
	}
	// Live runs keep fresh states in memory between checkpoint writes.
	states, cached := s.node_states_for_scope(run.ID, scope_id)
	if !cached {
		var scopes map[string]map[string]string
		_ = json.Unmarshal([]byte(run.NodeStates), &scopes)
		states = scopes[scope_id]
	}
	if states == nil {
		states = map[string]string{}
	}
	if scope_id == run.FlowID && run.CurrentNode != "" {
		active := map[string]string{"QUEUED": "PENDING", "RUNNING": "RUNNING", "WAITING": "WAITING_FOR_USER", "FAILED": "FAILED", "CANCELLED": "CANCELLED"}[run.Status]
		if active != "" {
			states[run.CurrentNode] = active
		}
	}
	return states, nil
}

type FlowRunNodeLogPage struct {
	List         []json.RawMessage `json:"list"`
	HasMore      bool              `json:"has_more"`
	NextBeforeID int64             `json:"next_before_id"`
}

func (s *AutomationService) GetRunNodeLogs(id, node_id string, flow_ids ...string) ([]json.RawMessage, error) {
	scope_id := ""
	if len(flow_ids) > 0 {
		scope_id = flow_ids[0]
	}
	page, err := s.GetRunNodeLogPage(id, node_id, scope_id, 0, 100)
	if err != nil {
		return nil, err
	}
	return page.List, nil
}

// Cursor pages keep repeated invocations bounded without collapsing attempts.
func (s *AutomationService) GetRunNodeLogPage(id, node_id, scope_id string, before_id int64, page_size int) (*FlowRunNodeLogPage, error) {
	if s == nil || s.db == nil {
		return nil, fmt.Errorf("自动化服务未初始化")
	}
	id, node_id, scope_id = strings.TrimSpace(id), strings.TrimSpace(node_id), strings.TrimSpace(scope_id)
	if id == "" || node_id == "" {
		return nil, fmt.Errorf("id 和 node_id 不能为空")
	}
	if page_size == 0 {
		page_size = 100
	}
	if before_id < 0 || page_size < 1 || page_size > 200 {
		return nil, fmt.Errorf("before_id 必须非负，page_size 必须在 1 到 200 之间")
	}
	var run model.FlowRunRecord
	if err := s.db.Select("id", "flow_id").Where("id=? AND deleted_at IS NULL", id).First(&run).Error; err != nil {
		return nil, fmt.Errorf("运行记录不存在: %s", id)
	}
	if scope_id == "" {
		scope_id = run.FlowID
	}
	query := s.db.Where("run_id=? AND flow_id=? AND node_id=?", id, scope_id, node_id)
	if before_id > 0 {
		query = query.Where("id < ?", before_id)
	}
	var rows []model.FlowRunNodeLog
	if err := query.Order("id DESC").Limit(page_size + 1).Find(&rows).Error; err != nil {
		return nil, err
	}
	page := &FlowRunNodeLogPage{List: make([]json.RawMessage, 0, page_size), HasMore: len(rows) > page_size}
	if page.HasMore {
		rows = rows[:page_size]
		page.NextBeforeID = rows[len(rows)-1].ID
	}
	for index := len(rows) - 1; index >= 0; index-- {
		row := rows[index]
		var entry map[string]json.RawMessage
		if err := json.Unmarshal([]byte(row.Entry), &entry); err != nil {
			return nil, err
		}
		entry["log_id"] = json.RawMessage(fmt.Sprint(row.ID))
		page.List = append(page.List, json.RawMessage(marshal_json(entry)))
	}
	return page, nil
}

// CancelRun cancels node I/O and marks a terminal state which completion cannot overwrite.
func (s *AutomationService) CancelRun(id string) error {
	run, err := s.GetRunMetadata(id)
	if err != nil {
		return err
	}
	if is_terminal_run_status(run.Status) {
		return fmt.Errorf("运行记录已结束，无法取消: %s", id)
	}
	now := time.Now().UnixMilli()
	result := s.db.Model(&model.FlowRunRecord{}).Where("id = ? AND status IN ?", id, []string{"QUEUED", "RUNNING", "WAITING"}).Updates(map[string]interface{}{"status": "CANCELLED", "error": "cancelled by user", "completed_at": now, "updated_at": now})
	if result.Error != nil {
		return result.Error
	}
	if result.RowsAffected != 1 {
		return fmt.Errorf("运行记录已结束")
	}
	if cancel, ok := s.active_runs.Load(id); ok {
		cancel.(context.CancelFunc)()
	}
	if s.flow_engine != nil {
		s.flow_engine.CancelRun(id)
	}
	s.forget_run_node_states(id)
	run.Status = model.FlowRunStatusCancelled
	run.Error = "cancelled by user"
	s.publish_run_result(run)
	return nil
}

func (s *AutomationService) execute_schedule(schedule model.FlowSchedule, trigger_type, trigger_key string) *model.FlowRunRecord {
	run, err := s.prepare_run(schedule, trigger_type, trigger_key, "", "")
	if err != nil {
		s.log_error(err, "failed to start automation run")
		if run != nil {
			return run
		}
		return &model.FlowRunRecord{FlowID: schedule.FlowID, Status: model.FlowRunStatusFailed, Error: err.Error()}
	}
	return s.execute_prepared_run(schedule, run)
}

func (s *AutomationService) execute_prepared_run(schedule model.FlowSchedule, run *model.FlowRunRecord) *model.FlowRunRecord {
	// The run stays QUEUED until the engine acquires a concurrency slot: the
	// first checkpoint then flips it to RUNNING (see save_run_checkpoint), so
	// "RUNNING" reflects execution rather than queueing.
	s.publish(events.AutomationRunStarted{ScheduleID: run.ScheduleID, RunID: run.ID, FlowID: run.FlowID, InstanceID: run.InstanceID, Trigger: run.TriggerType})
	execution_context, cancel := context.WithDeadline(s.lifecycle_context, time.UnixMilli(run.DeadlineAt))
	s.active_runs.Store(run.ID, context.CancelFunc(cancel))
	defer s.active_runs.Delete(run.ID)
	defer cancel()
	// Cancellation may have won between persistence and launching this goroutine.
	if current, err := s.GetRunMetadata(run.ID); err != nil || current.Status == model.FlowRunStatusCancelled {
		if current != nil {
			return current
		}
		return run
	}
	var definition *flowengine.FlowDefinition
	if run.Definition != "" {
		parsed := flowengine.FlowDefinition{}
		if json.Unmarshal([]byte(run.Definition), &parsed) == nil {
			definition = &parsed
		}
	}
	start_node_id := automation_schedule_metadata(schedule).StartNodeID
	if definition != nil {
		start_node_id = definition.StartNodeID
	}
	// Seed the in-memory node state cache with the graph snapshot so live status
	// events only touch memory until the next checkpoint write.
	s.prime_run_node_states(run.ID, run.NodeStates, run.Definition)
	_, run_err := s.flow_engine.StartFlowWithOptions(run.FlowID, decode_initial_data(run.InitialData), flowengine.StartFlowOptions{
		Context: execution_context, Definition: definition, RunID: run.ID, ValidateSchemas: strings.HasPrefix(run.FlowID, user_flow_id_prefix),
		StartNodeID: start_node_id,
		Trigger:     flowengine.TriggerInfo{Type: flowengine.TriggerType(run.TriggerType), Key: run.TriggerKey, Source: run.ScheduleID},
	})
	return s.finish_run(schedule, run, run_err)
}

func (s *AutomationService) finish_run(schedule model.FlowSchedule, run *model.FlowRunRecord, run_err error) *model.FlowRunRecord {
	status := model.FlowRunStatusCompleted
	error_text := ""
	if run_err != nil {
		status = model.FlowRunStatusFailed
		error_text = run_err.Error()
		if errors.Is(run_err, context.Canceled) {
			status = model.FlowRunStatusCancelled
		}
	}
	updates := map[string]interface{}{}
	if snapshot, ok := s.flow_engine.GetRunSnapshot(run.ID); ok && snapshot != nil {
		updates["current_node"] = snapshot.CurrentNode
		updates["node_attempts"] = marshal_json(snapshot.NodeAttempts)
		updates["node_outputs"] = marshal_json(snapshot.NodeOutputs)
		if run_err == nil && snapshot.Status == flowengine.RunStatusWaiting {
			status = model.FlowRunStatusWaiting
		}
	}
	// Flush the states accumulated in memory since the last checkpoint; the
	// cache entry is dropped afterwards so late events cannot leak into it.
	if states, ok := s.node_states_snapshot(run.ID); ok {
		updates["node_states"] = states
	}
	now := time.Now().UnixMilli()
	updates["status"] = status
	updates["error"] = error_text
	updates["updated_at"] = now
	if is_terminal_run_status(status) {
		updates["completed_at"] = now
	}
	if err := s.db.Model(&model.FlowRunRecord{}).Where("id = ? AND status != ?", run.ID, model.FlowRunStatusCancelled).Updates(updates).Error; err != nil {
		s.log_error(err, "failed to finish automation run")
	}
	// Make this run's audit rows queryable as soon as it is terminal instead of
	// waiting for the next flush tick.
	s.flush_node_logs()
	s.forget_run_node_states(run.ID)
	persisted, err := s.GetRunMetadata(run.ID)
	if err != nil {
		run.Status = model.FlowRunStatusFailed
		run.Error = err.Error()
		return run
	}
	s.advance_schedule(schedule, persisted)
	s.publish_run_result(persisted)
	return persisted
}

func (s *AutomationService) publish_run_result(run *model.FlowRunRecord) {
	switch run.Status {
	case model.FlowRunStatusCompleted:
		s.publish(events.AutomationRunCompleted{ScheduleID: run.ScheduleID, RunID: run.ID, FlowID: run.FlowID, InstanceID: run.InstanceID, Trigger: run.TriggerType})
	case model.FlowRunStatusWaiting:
		s.publish(events.AutomationRunWaiting{ScheduleID: run.ScheduleID, RunID: run.ID, FlowID: run.FlowID, InstanceID: run.InstanceID, Trigger: run.TriggerType})
	default:
		s.publish(events.AutomationRunFailed{ScheduleID: run.ScheduleID, RunID: run.ID, FlowID: run.FlowID, InstanceID: run.InstanceID, Trigger: run.TriggerType, Error: run.Error, Status: run.Status})
	}
}

// advance_schedule records the run outcome on the schedule and moves the cron
// plan forward so the next tick does not immediately re-fire it.
func (s *AutomationService) advance_schedule(schedule model.FlowSchedule, run *model.FlowRunRecord) {
	if s.db == nil {
		return
	}
	updates := map[string]interface{}{
		"last_run_id":     run.ID,
		"last_run_status": run.Status,
		"updated_at":      time.Now().UnixMilli(),
	}
	if run.TriggerType == model.FlowRunTriggerCron {
		if latest, err := s.GetSchedule(schedule.ID); err == nil && latest.Enabled {
			if next_run, err := s.next_schedule_run_at(*latest, time.Now()); err == nil {
				updates["next_run_at"] = next_run
			}
		}
	}
	if err := s.db.Model(&model.FlowSchedule{}).
		Where("id = ? AND deleted_at IS NULL", schedule.ID).
		Updates(updates).Error; err != nil {
		s.log_error(err, "failed to advance flow schedule")
	}
}

// maybe_cleanup_old_runs prunes terminal run history at most once per interval
// so flow_run_record and flow_run_node_log do not grow without bound. Only
// terminal runs older than the configured retention window are removed.
func (s *AutomationService) maybe_cleanup_old_runs() {
	if s == nil || s.db == nil || s.run_retention <= 0 {
		return
	}
	s.cleanup_mu.Lock()
	defer s.cleanup_mu.Unlock()
	now := time.Now()
	if !s.last_cleanup_at.IsZero() && now.Sub(s.last_cleanup_at) < automation_cleanup_interval {
		return
	}
	s.last_cleanup_at = now
	cutoff := now.Add(-s.run_retention).UnixMilli()
	var ids []string
	if err := s.db.Model(&model.FlowRunRecord{}).
		Where("status IN ? AND completed_at IS NOT NULL AND completed_at > 0 AND completed_at < ?",
			[]string{model.FlowRunStatusCompleted, model.FlowRunStatusFailed, model.FlowRunStatusCancelled}, cutoff).
		Order("completed_at ASC").
		Limit(automation_cleanup_batch_limit).
		Pluck("id", &ids).Error; err != nil {
		s.log_error(err, "query expired automation runs")
		return
	}
	if len(ids) == 0 {
		return
	}
	if err := s.db.Transaction(func(tx *gorm.DB) error {
		if err := tx.Where("run_id IN ?", ids).Delete(&model.FlowRunNodeLog{}).Error; err != nil {
			return err
		}
		return tx.Where("id IN ?", ids).Delete(&model.FlowRunRecord{}).Error
	}); err != nil {
		s.log_error(err, "prune expired automation runs")
	}
}

// advance_claimed_schedule moves a due schedule's next fire time forward as
// soon as a tick picks it, so a crash, a failed run or a long-running execution
// cannot re-trigger the same overdue slot on every scan. advance_schedule still
// recomputes the plan from the real finish time once the run ends.
func (s *AutomationService) advance_claimed_schedule(schedule model.FlowSchedule) {
	if s == nil || s.db == nil {
		return
	}
	next_run, err := s.next_schedule_run_at(schedule, time.Now())
	if err != nil {
		return
	}
	if err := s.db.Model(&model.FlowSchedule{}).
		Where("id = ? AND deleted_at IS NULL AND next_run_at IS NOT NULL AND next_run_at <= ?", schedule.ID, time.Now().UnixMilli()).
		Update("next_run_at", next_run).Error; err != nil {
		s.log_error(err, "failed to advance claimed flow schedule")
	}
}

// next_run_at validates the cron expression and returns the next fire time in
// epoch milliseconds.
func (s *AutomationService) next_run_at(expression string, from time.Time) (*int64, error) {
	expression = strings.TrimSpace(expression)
	if expression == "" {
		return nil, fmt.Errorf("cron_expr 不能为空")
	}
	schedule, err := s.cron_parser.Parse(expression)
	if err != nil {
		return nil, fmt.Errorf("cron 表达式无效: %w", err)
	}
	next_time := schedule.Next(from)
	if next_time.IsZero() {
		return nil, fmt.Errorf("Cron 没有可执行时间")
	}
	next := next_time.UnixMilli()
	return &next, nil
}

func (s *AutomationService) publish(event events.Event) {
	if s == nil || s.event_bus == nil {
		return
	}
	s.event_bus.Publish(event)
}

func (s *AutomationService) log_info(message string) {
	if s == nil || s.logger == nil {
		return
	}
	s.logger.Info().Str("file", "internal/services/automation.go").Msg(message)
}

func (s *AutomationService) log_error(err error, message string) {
	if s == nil || s.logger == nil {
		return
	}
	s.logger.Error().Err(err).Str("file", "internal/services/automation.go").Msg(message)
}

func (s *AutomationService) log_node_execution(entry flowengine.NodeExecutionLog) {
	s.persist_node_log(entry)
	s.publish_node_execution_log(entry)
	if s == nil || s.logger == nil {
		return
	}
	log_event := s.logger.Info()
	if entry.Error != "" || entry.Outcome == "failed" {
		log_event = s.logger.Error()
	}
	log_event.
		Str("file", "internal/services/automation.go").
		Str("event", "automation_node_execution").
		Time("node_started_at", entry.Timestamp).
		Str("flow_id", entry.FlowID).
		Str("run_id", entry.RunID).
		Str("node_id", entry.NodeID).
		Str("node_name", entry.NodeName).
		Str("node_type", entry.NodeType).
		Int("attempt", entry.Attempt).
		Str("outcome", entry.Outcome).
		Int64("duration_ms", entry.DurationMs).
		Bool("success", entry.Success).
		Strs("next_node_ids", entry.NextNodeIDs).
		Interface("node_input", entry.Input).
		Interface("node_behavior", entry.Behavior).
		Interface("node_output", entry.Output).
		Strs("removed_output_keys", entry.RemovedOutputKeys).
		Str("node_error", entry.Error).
		Msg("automation flow node executed")
}

func (s *AutomationService) publish_node_execution_status(status flowengine.NodeExecutionStatus) {
	s.cache_node_status(status)
	if status.NodeStates != nil {
		s.persist_node_log(flowengine.NodeExecutionLog{
			Timestamp: status.Timestamp, FlowID: status.FlowID, RunID: status.RunID, NodeID: status.NodeID,
			Outcome: "reset", NodeStates: status.NodeStates,
		})
	}
	s.publish(events.AutomationNodeStatusChanged{Node: status})
}

func (s *AutomationService) publish_node_execution_log(entry flowengine.NodeExecutionLog) {
	s.publish(events.AutomationNodeLogCreated{Log: entry})
}

func is_terminal_run_status(status string) bool {
	switch status {
	case model.FlowRunStatusCompleted, model.FlowRunStatusFailed, model.FlowRunStatusCancelled:
		return true
	default:
		return false
	}
}

func normalize_automation_page(page int, page_size int) (int, int, error) {
	if page == 0 {
		page = 1
	}
	if page_size == 0 {
		page_size = default_automation_page_size
	}
	if page < 1 {
		return 0, 0, fmt.Errorf("page 必须是正整数")
	}
	if page_size < 1 || page_size > max_automation_page_size {
		return 0, 0, fmt.Errorf("page_size 必须在 1 到 %d 之间", max_automation_page_size)
	}
	return page, page_size, nil
}

type automation_schedule_config struct {
	DefaultTriggerID string
	Active           bool
	WebhookToken     string
	Type             string
	StartNodeID      string
	EventKey         string
}

func automation_schedule_metadata(schedule model.FlowSchedule) automation_schedule_config {
	raw, _ := decode_initial_data(schedule.InitialData)[automation_metadata_key].(map[string]interface{})
	config := automation_schedule_config{
		Type: model.FlowRunTriggerCron, Active: true,
	}
	if raw == nil {
		return config
	}
	if value, _ := raw["type"].(string); value != "" {
		switch value {
		case model.FlowRunTriggerCron, model.FlowRunTriggerEvent, model.FlowRunTriggerManual, model.FlowRunTriggerWebhook:
			config.Type = value
		}
	}
	if active, ok := raw["active"].(bool); ok {
		config.Active = active
	}
	config.WebhookToken, _ = raw["webhook_token"].(string)
	config.StartNodeID, _ = raw["start_node"].(string)
	config.EventKey, _ = raw["event_key"].(string)
	config.DefaultTriggerID, _ = raw["default_trigger_id"].(string)
	return config
}

func flow_initial_data(schedule model.FlowSchedule) map[string]interface{} {
	data := decode_initial_data(schedule.InitialData)
	delete(data, automation_metadata_key)
	return data
}

func marshal_initial_data(initial_data map[string]interface{}) (string, error) {
	if initial_data == nil {
		return "", nil
	}
	encoded, err := json.Marshal(initial_data)
	if err != nil {
		return "", fmt.Errorf("initial_data 无法序列化: %w", err)
	}
	return string(encoded), nil
}

// decode_initial_data tolerates empty and malformed values so a bad schedule
// still runs with an empty context instead of failing to start.
func decode_initial_data(raw string) map[string]interface{} {
	raw = strings.TrimSpace(raw)
	if raw == "" {
		return map[string]interface{}{}
	}
	var data map[string]interface{}
	if err := json.Unmarshal([]byte(raw), &data); err != nil || data == nil {
		return map[string]interface{}{}
	}
	return data
}

func marshal_json(value interface{}) string {
	if value == nil {
		return ""
	}
	encoded, err := json.Marshal(value)
	if err != nil {
		return ""
	}
	return string(encoded)
}

// Policies share the existing trigger metadata so old databases need no migration.
func marshal_schedule_initial_data(data map[string]interface{}, policy *flowengine.SchedulePolicy) (string, error) {
	if policy == nil {
		return marshal_automation_initial_data(data)
	}
	if _, err := flowengine.NextScheduleAt(*policy, time.Now()); err != nil {
		return "", err
	}
	cloned := make(map[string]interface{}, len(data)+1)
	for key, value := range data {
		cloned[key] = value
	}
	metadata := map[string]interface{}{}
	if raw, ok := data[automation_metadata_key].(map[string]interface{}); ok {
		for key, value := range raw {
			metadata[key] = value
		}
	}
	metadata["schedule"] = policy
	cloned[automation_metadata_key] = metadata
	return marshal_automation_initial_data(cloned)
}

func automation_schedule_policy(schedule model.FlowSchedule) (*flowengine.SchedulePolicy, error) {
	metadata, _ := decode_initial_data(schedule.InitialData)[automation_metadata_key].(map[string]interface{})
	if metadata["schedule"] == nil {
		return nil, nil
	}
	raw, err := json.Marshal(metadata["schedule"])
	if err != nil {
		return nil, err
	}
	var policy flowengine.SchedulePolicy
	if err := json.Unmarshal(raw, &policy); err != nil {
		return nil, fmt.Errorf("定时策略格式无效: %w", err)
	}
	return &policy, nil
}

func (s *AutomationService) next_schedule_run_at(schedule model.FlowSchedule, from time.Time) (*int64, error) {
	policy, err := automation_schedule_policy(schedule)
	if err != nil {
		return nil, err
	}
	if policy == nil {
		return s.next_run_at(schedule.CronExpr, from)
	}
	next, err := flowengine.NextScheduleAt(*policy, from)
	if err != nil {
		return nil, err
	}
	if next.IsZero() {
		return nil, nil
	}
	value := next.UnixMilli()
	return &value, nil
}
