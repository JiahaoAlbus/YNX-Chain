package main

import "testing"

func TestNetworkCurrent4DefaultAndIncompleteHostProfile(t *testing.T) {
	beforeImage, beforeInfo := current4HostImageSHA256, current4HostInfoSHA256
	t.Cleanup(func() { current4HostImageSHA256, current4HostInfoSHA256 = beforeImage, beforeInfo })
	current4HostImageSHA256, current4HostInfoSHA256 = "", ""
	if host, err := openCurrent4Host(); host != nil || err != nil {
		t.Fatal("C-only25 default changed", host, err)
	}
	current4HostImageSHA256 = "PUBLIC_INCOMPLETE_BUILD_PIN"
	if host, err := openCurrent4Host(); host != nil || err == nil {
		t.Fatal("partial package profile admitted", host, err)
	}
	current4HostImageSHA256 = ""
	current4HostInfoSHA256 = "PUBLIC_INCOMPLETE_BUILD_PIN"
	if host, err := openCurrent4Host(); host != nil || err == nil {
		t.Fatal("inverse partial package profile admitted", host, err)
	}
}
