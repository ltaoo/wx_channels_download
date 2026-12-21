//go:build windows

package certificate

import (
	"crypto/sha1"
	"crypto/x509"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"unsafe"

	"golang.org/x/sys/windows"
)

func fetch_certificates() ([]Certificate, error) {
	rootStorePtr, err := windows.UTF16PtrFromString("ROOT")
	if err != nil {
		return nil, fmt.Errorf("获取证书时发生错误，%v\n", err)
	}
	store, err := windows.CertOpenStore(
		windows.CERT_STORE_PROV_SYSTEM,
		0,
		0,
		windows.CERT_SYSTEM_STORE_LOCAL_MACHINE|windows.CERT_STORE_READONLY_FLAG,
		uintptr(unsafe.Pointer(rootStorePtr)),
	)
	if err != nil {
		return nil, fmt.Errorf("获取证书时发生错误，%v\n", err)
	}
	defer windows.CertCloseStore(store, 0)

	var certificates []Certificate
	var prev *windows.CertContext
	for {
		ctx, err := windows.CertEnumCertificatesInStore(store, prev)
		if err != nil {
			if errors.Is(err, windows.Errno(windows.CRYPT_E_NOT_FOUND)) {
				break
			}
			return nil, fmt.Errorf("获取证书时发生错误，%v\n", err)
		}
		if ctx == nil {
			break
		}
		prev = ctx

		raw := unsafe.Slice(ctx.EncodedCert, ctx.Length)
		sum := sha1.Sum(raw)
		thumbprint := fmt.Sprintf("%X", sum)

		subj := CertificateSubject{}
		if parsed, parseErr := x509.ParseCertificate(raw); parseErr == nil {
			subj.CN = parsed.Subject.CommonName
			if len(parsed.Subject.OrganizationalUnit) > 0 {
				subj.OU = parsed.Subject.OrganizationalUnit[0]
			}
			if len(parsed.Subject.Organization) > 0 {
				subj.O = parsed.Subject.Organization[0]
			}
			if len(parsed.Subject.Locality) > 0 {
				subj.L = parsed.Subject.Locality[0]
			}
			if len(parsed.Subject.Province) > 0 {
				subj.S = parsed.Subject.Province[0]
			}
			if len(parsed.Subject.Country) > 0 {
				subj.C = parsed.Subject.Country[0]
			}
		}
		certificates = append(certificates, Certificate{
			Thumbprint: thumbprint,
			Subject:    subj,
		})
	}
	return certificates, nil
}

func install_certificate(cert_data []byte) error {
	cert_file, err := os.CreateTemp("", "wx_channels_download-*.cer")
	if err != nil {
		return fmt.Errorf("没有创建证书的权限，%v\n", err.Error())
	}
	defer os.Remove(cert_file.Name())
	if _, err := cert_file.Write(cert_data); err != nil {
		return fmt.Errorf("获取证书失败，%v\n", err.Error())
	}
	if err := cert_file.Close(); err != nil {
		return fmt.Errorf("生成证书失败，%v\n", err.Error())
	}
	// Use certutil for Windows 7 compatibility
	cmd := exec.Command("certutil", "-addstore", "Root", cert_file.Name())
	output, err2 := cmd.CombinedOutput()
	if err2 != nil {
		return fmt.Errorf("安装证书时发生错误，%v\n", string(output))
	}
	return nil
}

func check_certificate_trusted(cert_name string) (bool, error) {
	// Windows: Certificates in LocalMachine\Root are inherently trusted.
	// If the cert is installed, it's trusted.
	installed, err := CheckHasCertificate(cert_name)
	if err != nil {
		return false, err
	}
	return installed, nil
}

func check_certificate_data_trusted(cert_data []byte, _ string) (bool, error) {
	return CheckHasCertificateData(cert_data)
}

func uninstall_certificate(name string) error {
	certificates, err := fetch_certificates()
	if err != nil {
		return err
	}
	var matched *Certificate
	for _, cert := range certificates {
		if cert.Subject.CN == name {
			matched = &cert
			break
		}
	}
	if matched == nil {
		return errors.New("没有找到要删除的证书")
	}
	cmd := exec.Command("certutil", "-delstore", "Root", matched.Thumbprint)
	output, err2 := cmd.CombinedOutput()
	if err2 != nil {
		return fmt.Errorf("删除证书时发生错误，%v\n", string(output))
	}
	return nil
}
