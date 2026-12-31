package fanqienoveladapter

import (
	"testing"

	"wx_channel/internal/adapter"
	"wx_channel/internal/events"
	"wx_channel/internal/services"
)

func TestRegisterRuntimeReportsAvailability(t *testing.T) {
	book_adapter := NewFanqieNovelAdapter()
	bus := events.NewBus()
	statuses := services.NewRuntimeStatusService()
	statuses.UpdatePlatformStatus(events.PlatformStatusChanged{
		Platform: PlatformID, Status: "unavailable", Reason: "等待 adapter 状态上报",
	})
	bus.Subscribe(events.TypePlatformStatusChanged, func(event events.Event) {
		statuses.UpdatePlatformStatus(event.(events.PlatformStatusChanged))
	})
	handle, err := book_adapter.RegisterRuntime(&adapter.AdapterOptions{Bus: bus})
	if err != nil {
		t.Fatal(err)
	}
	if handle != book_adapter {
		t.Fatal("runtime must return its adapter handle")
	}
	t.Cleanup(handle.Stop)
	status := statuses.PlatformStatuses()[PlatformID]
	if status.Platform != PlatformID || status.Key != PlatformID || status.Name != "番茄小说" ||
		status.Status != "available" || !status.Available || status.Reason != "" {
		t.Fatalf("runtime did not replace the waiting status: %+v", status)
	}
}

func TestRegisterRuntimeWithoutEventBus(t *testing.T) {
	book_adapter := NewFanqieNovelAdapter()
	if _, err := book_adapter.RegisterRuntime(nil); err == nil {
		t.Fatal("missing runtime dependencies must fail")
	}
	handle, err := book_adapter.RegisterRuntime(&adapter.AdapterOptions{})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(handle.Stop)
}
