package preflight

import (
	"context"
	"fmt"
	"io"
	"net"
	"os"
	"os/exec"
	"path/filepath"
	"time"

	"golang.org/x/sys/unix"
)

const limit = 60 * time.Second

type Server struct {
	listener *net.UnixListener
	cancel   context.CancelFunc
	ctx      context.Context
	active   chan struct{}
}

func Listen(parent context.Context) (*Server, error) {
	dir, err := os.MkdirTemp("/private/tmp", "agenthub-")
	if err != nil {
		return nil, err
	}
	listener, err := net.ListenUnix("unix", &net.UnixAddr{Name: filepath.Join(dir, "preflight.sock"), Net: "unix"})
	if err != nil {
		os.Remove(dir)
		return nil, err
	}
	ctx, cancel := context.WithCancel(parent)
	return &Server{listener: listener, ctx: ctx, cancel: cancel, active: make(chan struct{}, 1)}, nil
}

func (server *Server) Path() string {
	if server == nil {
		return ""
	}
	return server.listener.Addr().String()
}

func (server *Server) Close() {
	server.cancel()
	server.listener.Close()
	os.Remove(filepath.Dir(server.Path()))
	select {
	case server.active <- struct{}{}:
	case <-time.After(time.Second):
	}
}

func (server *Server) Serve() {
	for {
		conn, err := server.listener.AcceptUnix()
		if err != nil {
			return
		}
		if !trustedPeer(conn, 0) {
			conn.Close()
			continue
		}
		select {
		case server.active <- struct{}{}:
			go func() {
				defer func() { <-server.active }()
				defer conn.Close()
				handle(server.ctx, conn, limit, launch)
			}()
		default:
			fmt.Fprintln(conn, "busy")
			conn.Close()
		}
	}
}

func trustedPeer(conn *net.UnixConn, pid int) bool {
	raw, err := conn.SyscallConn()
	if err != nil {
		return false
	}
	var trusted bool
	err = raw.Control(func(fd uintptr) {
		cred, err := unix.GetsockoptXucred(int(fd), unix.SOL_LOCAL, unix.LOCAL_PEERCRED)
		if err != nil || int(cred.Uid) != os.Geteuid() {
			return
		}
		peer, err := unix.GetsockoptInt(int(fd), unix.SOL_LOCAL, unix.LOCAL_PEERPID)
		if err != nil || peer <= 0 {
			return
		}
		if pid != 0 {
			trusted = peer == pid
			return
		}
		process, err := unix.SysctlKinfoProc("kern.proc.pid", peer)
		trusted = err == nil && process.Eproc.Tpgid > 0 && process.Eproc.Tpgid == process.Eproc.Pgid
	})
	return err == nil && trusted
}

func handle(parent context.Context, conn net.Conn, timeout time.Duration, start func(context.Context, io.Writer) error) {
	ctx, cancel := context.WithTimeout(parent, timeout)
	defer cancel()
	stop := context.AfterFunc(parent, func() { conn.Close() })
	defer stop()
	conn.SetReadDeadline(time.Now().Add(2 * time.Second))
	var request [1]byte
	if _, err := io.ReadFull(conn, request[:]); err != nil || request[0] != 1 {
		return
	}
	conn.SetReadDeadline(time.Time{})
	go func() {
		conn.Read(request[:])
		cancel()
	}()
	conn.SetWriteDeadline(time.Now().Add(timeout + time.Second))
	err := start(ctx, conn)
	switch ctx.Err() {
	case context.DeadlineExceeded:
		fmt.Fprintln(conn, "timeout")
	case context.Canceled:
		return
	default:
		if err != nil {
			fmt.Fprintln(conn, "failed")
			return
		}
		fmt.Fprintln(conn, "done")
	}
}

func launch(ctx context.Context, output io.Writer) error {
	executable, err := os.Executable()
	if err != nil {
		return err
	}
	command := exec.CommandContext(ctx, executable, "__preflight-worker")
	command.Stdout = output
	return command.Run()
}
