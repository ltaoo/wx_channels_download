//go:build windows

package system

import (
	"testing"
	"unsafe"
)

func TestShellExecuteInfoSize(t *testing.T) {
	got := unsafe.Sizeof(shellExecuteInfo{})
	var want uintptr = 60
	if unsafe.Sizeof(uintptr(0)) == 8 {
		want = 112
	}
	if got != want {
		t.Fatalf("sizeof(shellExecuteInfo) = %d, want %d", got, want)
	}
}

func TestShellExecuteExWAvailable(t *testing.T) {
	if err := shell_execute_ex.Find(); err != nil {
		t.Fatalf("ShellExecuteExW lookup failed: %v", err)
	}
}
