//go:build !darwin

package system

func ProxyConflict(device, expected string, beforeStart bool) (string, error) {
	if beforeStart {
		return "", nil
	}
	cur, err := FetchCurProxy(ProxySettings{Device: device})
	if err != nil || cur == nil {
		return "", err
	}
	if address := cur.Hostname + ":" + cur.Port; address != expected {
		return address, nil
	}
	return "", nil
}
