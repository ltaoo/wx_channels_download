//go:build windows

package certificate

import (
	"encoding/hex"
	"strings"
	"testing"
)

func TestFetchCertificatesWindows(t *testing.T) {
	certs, err := FetchCertificates()
	if err != nil {
		t.Fatalf("FetchCertificates() error = %v", err)
	}
	if len(certs) == 0 {
		t.Fatalf("FetchCertificates() returned 0 root certificates")
	}
	for _, cert := range certs {
		if len(cert.Thumbprint) != 40 {
			t.Fatalf("unexpected SHA-1 thumbprint length: %q", cert.Thumbprint)
		}
		if cert.Thumbprint != strings.ToUpper(cert.Thumbprint) {
			t.Fatalf("thumbprint is not uppercase hex: %q", cert.Thumbprint)
		}
		if _, err := hex.DecodeString(cert.Thumbprint); err != nil {
			t.Fatalf("invalid hex thumbprint %q: %v", cert.Thumbprint, err)
		}
	}
}
