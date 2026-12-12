//go:build !darwin

package preflight

import (
	"context"
	"errors"
)

type Server struct{}

func Listen(context.Context) (*Server, error) { return nil, nil }
func (*Server) Path() string                  { return "" }
func (*Server) Close()                        {}
func (*Server) Serve()                        {}
func Run() error                              { return errors.New("folder preflight requires macOS") }
func Worker() error                           { return Run() }
