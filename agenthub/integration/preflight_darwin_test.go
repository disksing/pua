//go:build integration

package integration_test

import (
	"bufio"
	"context"
	"io"
	"net/http"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	discovery "github.com/disksing/pua/agenthub/internal/daemon"
)

func TestStandalonePreflight(t *testing.T) {
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	writeConfig(t, root)
	if err := os.MkdirAll(filepath.Join(root, "fake-home", "Downloads", "private-entry"), 0o700); err != nil {
		t.Fatal(err)
	}
	gate := startGate(t, root, t.TempDir())
	info, err := discovery.ReadState(filepath.Join(root, "state", "server.json"))
	if err != nil || info.PreflightSocket == "" {
		t.Fatalf("preflight discovery: %v", err)
	}
	dir, err := os.Stat(filepath.Dir(info.PreflightSocket))
	if err != nil || dir.Mode().Perm()&0o077 != 0 {
		t.Fatal("socket directory must be private")
	}
	ctx, cancel := context.WithTimeout(t.Context(), 15*time.Second)
	defer cancel()
	env := []string{"HOME=" + t.TempDir(), "AGENTHUB_HOME=" + root, "PATH=/usr/bin:/bin"}
	unattended := exec.CommandContext(ctx, agenthubBinary, "preflight")
	unattended.Env = env
	unattended.Stdin = strings.NewReader("y\n")
	if data, err := unattended.CombinedOutput(); err != nil || !strings.Contains(string(data), "Skipping preflight") {
		t.Fatalf("unattended: %s, %v", data, err)
	}
	command := exec.CommandContext(ctx, "/usr/bin/script", "-q", "/dev/null", agenthubBinary, "preflight")
	command.Env = env
	input, err := command.StdinPipe()
	if err != nil {
		t.Fatal(err)
	}
	defer input.Close()
	output, err := command.StdoutPipe()
	if err != nil {
		t.Fatal(err)
	}
	if err := command.Start(); err != nil {
		t.Fatal(err)
	}
	reader := bufio.NewReader(output)
	if prompt, err := reader.ReadString(']'); err != nil || !strings.Contains(prompt, "[y/N]") {
		t.Fatalf("confirmation: %q, %v", prompt, err)
	}
	if _, err := io.WriteString(input, "y\n"); err != nil {
		t.Fatal(err)
	}
	data, err := io.ReadAll(reader)
	if err != nil {
		t.Fatal(err)
	}
	if err := command.Wait(); err != nil {
		t.Fatalf("preflight: %s, %v", data, err)
	}
	for _, want := range []string{"Downloads: readable", "Desktop: skipped (missing)", "Documents: skipped (missing)", "Provider access remains unverified"} {
		if !strings.Contains(string(data), want) {
			t.Fatalf("missing %q in %s", want, data)
		}
	}
	if strings.Contains(string(data)+gate.logs(), "private-entry") {
		t.Fatal("directory entry leaked")
	}
	response, err := http.Get(gate.endpoint + "/v1/preflight")
	if err != nil {
		t.Fatal(err)
	}
	response.Body.Close()
	if response.StatusCode != http.StatusNotFound {
		t.Fatalf("unexpected HTTP preflight response %d", response.StatusCode)
	}
	gate.stop()
	if _, err := os.Stat(info.PreflightSocket); !os.IsNotExist(err) {
		t.Fatal("socket left after shutdown")
	}
}
