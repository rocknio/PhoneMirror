package main

import (
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"io"
	"log/slog"
	"net"
	"net/http"
	"os"
	"os/signal"
	"strings"
	"sync"
	"syscall"
	"time"

	"github.com/phonemirror/core/internal/adb"
	"github.com/phonemirror/core/internal/mdns"
	"github.com/phonemirror/core/internal/server"
)

type readyHandshake struct {
	Status          string `json:"status"`
	Addr            string `json:"addr"`
	Port            int    `json:"port"`
	PID             int    `json:"pid"`
	ProtocolVersion int    `json:"protocolVersion"`
}

func main() {
	var (
		listenAddr    = flag.String("listen", "127.0.0.1:0", "loopback listen address (127.0.0.1:0 for ephemeral port)")
		bundledAdb    = flag.String("bundled-adb", "", "path to bundled adb executable")
		customAdb     = flag.String("custom-adb", "", "path to user-configured adb executable")
		scrcpyJar     = flag.String("scrcpy-jar", "", "path to scrcpy-server.jar")
		scrcpyVersion = flag.String("scrcpy-version", "3.3.4", "scrcpy-server protocol version")
		logLevel      = flag.String("log-level", "info", "log level (debug|info|warn|error)")
	)
	flag.Parse()

	logger := initLogger(*logLevel)

	token := strings.TrimSpace(os.Getenv("PHONEMIRROR_AUTH_TOKEN"))
	if len(token) < 16 {
		logger.Error("PHONEMIRROR_AUTH_TOKEN environment variable is missing or too short (minimum 16 chars)")
		os.Exit(2)
	}

	if err := validateLoopbackAddr(*listenAddr); err != nil {
		logger.Error("invalid listen address", "addr", *listenAddr, "error", err)
		os.Exit(2)
	}

	rootCtx, rootCancel := context.WithCancel(context.Background())
	defer rootCancel()

	adbClient := adb.NewClient(*bundledAdb, *customAdb)
	if st, err := adbClient.EnsureDaemon(rootCtx); err != nil {
		// Non-fatal on boot: user may configure custom ADB path in Settings later.
		logger.Warn("ADB daemon unavailable at startup; continuing in degraded mode", "error", err)
	} else {
		logger.Info("ADB daemon ready", "source", st.Source, "port", st.Port, "version", st.Version)
	}

	tracker := adb.NewTracker(adbClient)
	discovery := mdns.NewDiscovery()

	go tracker.Run(rootCtx)
	go discovery.Run(rootCtx)

	var shutdownOnce sync.Once
	triggerShutdown := func(reason string) {
		shutdownOnce.Do(func() {
			logger.Info("initiating graceful shutdown", "reason", reason)
			rootCancel()
		})
	}

	appSrv := server.NewAppServer(server.Options{
		AuthToken:     token,
		ScrcpyJarPath: *scrcpyJar,
		ScrcpyVersion: *scrcpyVersion,
		ADBClient:     adbClient,
		Tracker:       tracker,
		Discovery:     discovery,
		OnShutdown: func() {
			triggerShutdown("api_shutdown")
		},
	})

	ln, err := net.Listen("tcp", *listenAddr)
	if err != nil {
		logger.Error("failed to listen", "addr", *listenAddr, "error", err)
		os.Exit(1)
	}

	tcpAddr := ln.Addr().(*net.TCPAddr)
	httpSrv := &http.Server{
		Handler:           appSrv,
		ReadHeaderTimeout: 10 * time.Second,
	}

	// Watch OS signals for graceful shutdown.
	sigCh := make(chan os.Signal, 2)
	signal.Notify(sigCh, syscall.SIGINT, syscall.SIGTERM)
	go func() {
		select {
		case sig := <-sigCh:
			triggerShutdown("signal:" + sig.String())
		case <-rootCtx.Done():
		}
	}()

	// Watch stdin pipe EOF so if Electron Main crashes, Go Core restores phone screens and exits cleanly.
	go func() {
		buf := make([]byte, 256)
		for {
			_, rErr := os.Stdin.Read(buf)
			if rErr != nil {
				if errors.Is(rErr, io.EOF) || !errors.Is(rErr, os.ErrDeadlineExceeded) {
					triggerShutdown("stdin_eof")
					return
				}
			}
		}
	}()

	serveErrCh := make(chan error, 1)
	go func() {
		if err := httpSrv.Serve(ln); err != nil && !errors.Is(err, http.ErrServerClosed) {
			serveErrCh <- err
		}
		close(serveErrCh)
	}()

	// Emit single-line ready JSON handshake to stdout.
	handshake := readyHandshake{
		Status:          "ready",
		Addr:            fmt.Sprintf("127.0.0.1:%d", tcpAddr.Port),
		Port:            tcpAddr.Port,
		PID:             os.Getpid(),
		ProtocolVersion: server.ProtocolVersion,
	}
	line, _ := json.Marshal(handshake)
	_, _ = fmt.Fprintf(os.Stdout, "%s\n", string(line))
	_ = os.Stdout.Sync()

	logger.Info("phonemirror-core listening", "addr", handshake.Addr, "pid", handshake.PID)

	select {
	case <-rootCtx.Done():
	case err := <-serveErrCh:
		if err != nil {
			logger.Error("HTTP server exited with error", "error", err)
		}
	}

	// Ensure all active mirror sessions restore display power before process exits.
	appSrv.CloseAllSessions()

	shutdownCtx, cancel := context.WithTimeout(context.Background(), 1500*time.Millisecond)
	defer cancel()
	_ = httpSrv.Shutdown(shutdownCtx)
	logger.Info("phonemirror-core exited cleanly")
}

func initLogger(level string) *slog.Logger {
	var lvl slog.Level
	switch strings.ToLower(strings.TrimSpace(level)) {
	case "debug":
		lvl = slog.LevelDebug
	case "warn":
		lvl = slog.LevelWarn
	case "error":
		lvl = slog.LevelError
	default:
		lvl = slog.LevelInfo
	}
	return slog.New(slog.NewJSONHandler(os.Stderr, &slog.HandlerOptions{Level: lvl}))
}

func validateLoopbackAddr(addr string) error {
	host, _, err := net.SplitHostPort(addr)
	if err != nil {
		return err
	}
	if host != "127.0.0.1" && host != "localhost" && host != "::1" {
		return fmt.Errorf("only loopback bind addresses are allowed, got %q", host)
	}
	return nil
}
