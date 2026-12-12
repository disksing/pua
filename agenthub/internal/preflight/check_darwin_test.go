package preflight

import (
	"bytes"
	"context"
	"errors"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestStandardFoldersOnly(t *testing.T) {
	home, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"Desktop", "Downloads/private-entry", "unrelated"} {
		if err := os.MkdirAll(filepath.Join(home, name), 0o700); err != nil {
			t.Fatal(err)
		}
	}
	var output bytes.Buffer
	if err := checkFolders(home, &output); err != nil {
		t.Fatal(err)
	}
	const want = "Checking Downloads...\nDownloads: readable\nChecking Desktop...\nDesktop: readable\nChecking Documents...\nDocuments: skipped (missing)\n"
	if output.String() != want {
		t.Fatal(output.String())
	}
	if _, err := os.Stat(filepath.Join(home, "Documents")); !errors.Is(err, os.ErrNotExist) {
		t.Fatal("missing directory was created")
	}
}

func TestRejectSymlinksAndFiles(t *testing.T) {
	home, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(home, "Documents"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(home, filepath.Join(home, "Desktop")); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(home, "Downloads"), []byte("secret"), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"Desktop", "Desktop/Documents", "Downloads"} {
		if err := readOne(filepath.Join(home, name)); err == nil {
			t.Fatalf("unexpected access through %s", name)
		}
	}
	var output bytes.Buffer
	if err := checkFolders(home, &output); err == nil {
		t.Fatal("expected a failed preflight")
	}
	if strings.Count(output.String(), "unavailable") != 2 || !strings.Contains(output.String(), "Documents: readable") {
		t.Fatal(output.String())
	}
}

func TestBlockedWorkerIsKilledAndReaped(t *testing.T) {
	for _, mode := range []string{"timeout", "disconnect", "shutdown"} {
		t.Run(mode, func(t *testing.T) {
			parent, stop := context.WithCancel(t.Context())
			defer stop()
			client, server := net.Pipe()
			defer client.Close()
			client.SetDeadline(time.Now().Add(5 * time.Second))
			started := make(chan struct{})
			result := make(chan *os.ProcessState, 1)
			timeout := limit
			if mode == "timeout" {
				timeout = 250 * time.Millisecond
			}
			go func() {
				defer server.Close()
				handle(parent, server, timeout, func(ctx context.Context, output io.Writer) error {
					cmd := exec.CommandContext(ctx, "/bin/sleep", "30")
					if err := cmd.Start(); err != nil {
						return err
					}
					close(started)
					err := cmd.Wait()
					result <- cmd.ProcessState
					return err
				})
			}()
			if _, err := client.Write([]byte{1}); err != nil {
				t.Fatal(err)
			}
			select {
			case <-started:
			case <-time.After(2 * time.Second):
				t.Fatal("worker did not start")
			}
			switch mode {
			case "disconnect":
				client.Close()
			case "shutdown":
				stop()
			case "timeout":
				data, err := io.ReadAll(client)
				if err != nil || string(data) != "timeout\n" {
					t.Fatalf("timeout reply: %q, %v", data, err)
				}
			}
			select {
			case state := <-result:
				if state == nil || state.Success() {
					t.Fatalf("unexpected worker exit: %v", state)
				}
			case <-time.After(2 * time.Second):
				t.Fatal("worker still running")
			}
		})
	}
}
