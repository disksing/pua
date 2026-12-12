package preflight

import (
	"bufio"
	"errors"
	"fmt"
	"io"
	"net"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/disksing/pua/agenthub/internal/daemon"
	"github.com/disksing/pua/agenthub/internal/paths"
	"golang.org/x/sys/unix"
)

func state() (daemon.State, error) {
	resolved, err := paths.Resolve()
	if err != nil {
		return daemon.State{}, err
	}
	info, err := daemon.ReadState(resolved.ServerFile)
	if err != nil || info.PreflightSocket == "" || info.PID <= 0 {
		return daemon.State{}, errors.New("start a local standalone AgentHub daemon with preflight support first")
	}
	return info, nil
}

func Run() error {
	if os.Getenv("AGENTHUB_ENDPOINT") != "" {
		return errors.New("preflight is local only; unset AGENTHUB_ENDPOINT")
	}
	_, err := unix.IoctlGetTermios(int(os.Stdin.Fd()), unix.TIOCGETA)
	if err != nil || os.Getenv("SSH_CONNECTION") != "" || os.Getenv("SSH_CLIENT") != "" || os.Getenv("SSH_TTY") != "" {
		fmt.Fprintln(os.Stderr, "Skipping preflight: use an interactive local terminal.")
		return nil
	}
	info, err := state()
	if err != nil {
		return err
	}
	fmt.Fprintln(os.Stderr, "The local daemon will check Downloads, Desktop and Documents. macOS may ask for access.")
	fmt.Fprint(os.Stderr, "Check once? [y/N] ")
	answer, err := bufio.NewReader(os.Stdin).ReadString('\n')
	if err != nil || !strings.EqualFold(strings.TrimSpace(answer), "y") {
		fmt.Fprintln(os.Stderr, "Skipped.")
		return nil
	}
	return request(info, os.Stdout)
}

func request(info daemon.State, output io.Writer) error {
	conn, err := net.DialTimeout("unix", info.PreflightSocket, 2*time.Second)
	if err != nil {
		return errors.New("local preflight unavailable")
	}
	defer conn.Close()
	if !trustedPeer(conn.(*net.UnixConn), info.PID) {
		return errors.New("unexpected local daemon identity")
	}
	conn.SetDeadline(time.Now().Add(limit + 2*time.Second))
	if _, err := conn.Write([]byte{1}); err != nil {
		return errors.New("cannot start local preflight")
	}
	fmt.Fprintln(output, "Checking for up to 60 seconds. Ctrl-C cancels. Provider access remains unverified.")
	scanner := bufio.NewScanner(conn)
	for scanner.Scan() {
		line := scanner.Text()
		switch line {
		case "busy":
			return errors.New("a preflight is already running")
		case "timeout":
			return errors.New("preflight timed out; remaining folders unverified")
		case "failed":
			return errors.New("preflight incomplete; check folder results")
		case "done":
			return nil
		default:
			fmt.Fprintln(output, line)
		}
	}
	return errors.New("preflight interrupted; remaining folders unverified")
}

func Worker() error {
	info, err := state()
	if err != nil || info.PID != os.Getppid() {
		return errors.New("preflight worker requires the local daemon")
	}
	home, err := os.UserHomeDir()
	if err != nil || !filepath.IsAbs(home) || filepath.Clean(home) == "/" {
		return errors.New("cannot determine home directory")
	}
	return checkFolders(home, os.Stdout)
}

func checkFolders(home string, output io.Writer) error {
	var failure error
	for _, name := range []string{"Downloads", "Desktop", "Documents"} {
		if _, err := fmt.Fprintf(output, "Checking %s...\n", name); err != nil {
			return err
		}
		result := "readable"
		err := readOne(filepath.Join(home, name))
		switch {
		case errors.Is(err, os.ErrNotExist):
			result = "skipped (missing)"
		case errors.Is(err, os.ErrPermission):
			result = "denied"
			failure = errors.New("folder access denied")
		case err != nil:
			result = "unavailable"
			failure = errors.New("folder unavailable")
		}
		if _, err := fmt.Fprintf(output, "%s: %s\n", name, result); err != nil {
			return err
		}
	}
	return failure
}

func readOne(path string) error {
	fd, err := unix.Open(path, unix.O_RDONLY|unix.O_CLOEXEC|unix.O_DIRECTORY|unix.O_NOFOLLOW_ANY, 0)
	if err != nil {
		return err
	}
	dir := os.NewFile(uintptr(fd), path)
	defer dir.Close()
	_, err = dir.Readdirnames(1)
	if errors.Is(err, io.EOF) {
		return nil
	}
	return err
}
