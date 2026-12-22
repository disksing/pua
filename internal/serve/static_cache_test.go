package serve

import (
	"crypto/sha256"
	"fmt"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
	"testing/fstest"
)

func cacheRequest(handler http.Handler, method, path, match string) *httptest.ResponseRecorder {
	req := httptest.NewRequest(method, path, nil)
	if match != "" {
		req.Header.Set("If-None-Match", match)
	}
	rec := httptest.NewRecorder()
	handler.ServeHTTP(rec, req)
	return rec
}

func checkCache(t *testing.T, rec *httptest.ResponseRecorder, status int, policy string) {
	t.Helper()
	header := rec.Result().Header
	if rec.Code != status || header.Get("Cache-Control") != policy {
		t.Fatalf("got %d %v, want %d %q", rec.Code, header, status, policy)
	}
	t.Logf("%d %s %s (%d bytes)", status, policy, header.Get("ETag"), rec.Body.Len())
}

func TestStartupAPICache(t *testing.T) {
	mux := http.NewServeMux()
	mux.Handle("/", &readinessHandler{})
	handler := protectAPI(mux)
	checkCache(t, cacheRequest(handler, "GET", "/api/workspaces", ""), 503, "no-store")
	redirect := cacheRequest(handler, "GET", "/api//workspaces", "")
	if redirect.Code < 300 || redirect.Code >= 400 || redirect.Header().Get("Location") != "/api/workspaces" {
		t.Fatalf("unexpected redirect: %d %v", redirect.Code, redirect.Header())
	}
	checkCache(t, redirect, redirect.Code, "no-store")
}

func TestStaticCache(t *testing.T) {
	handler, err := (&server{config: filepath.Join(t.TempDir(), "serve.json")}).httpHandler()
	if err != nil {
		t.Fatal(err)
	}
	index := cacheRequest(handler, "GET", "/", "")
	checkCache(t, index, 200, "no-store")
	for _, path := range []string{"/index.html", "/w/workspace/r/project1", "/assets/missing.js", "/api/unknown"} {
		response := cacheRequest(handler, "GET", path, "")
		checkCache(t, response, 200, "no-store")
		if response.Body.String() != index.Body.String() {
			t.Fatalf("unexpected fallback at %s", path)
		}
	}
	checkCache(t, cacheRequest(handler, "GET", "/api/workspaces", ""), 200, "no-store")
	checkCache(t, cacheRequest(handler, "DELETE", "/api/workspaces", ""), 405, "no-store")
	checkCache(t, cacheRequest(handler, "GET", "/workspace-icons/01-home-base.png", ""), 200, "public, no-cache")
	refs := regexp.MustCompile(`(?:src|href)="(/[^"]+)"`).FindAllStringSubmatch(index.Body.String(), -1)
	if len(refs) < 8 {
		t.Fatal("missing index assets")
	}
	for _, ref := range refs {
		path, version, _ := strings.Cut(ref[1], "?v=")
		t.Run(path, func(t *testing.T) {
			plain := cacheRequest(handler, "GET", path, "")
			checkCache(t, plain, 200, "public, no-cache")
			want := fmt.Sprintf("%x", sha256.Sum256(plain.Body.Bytes()))
			tag := `"` + want + `"`
			if version != want || plain.Header().Get("ETag") != tag {
				t.Fatalf("expected content fingerprint %s at %s", want, ref[1])
			}
			const immutable = "public, max-age=31536000, immutable"
			checkCache(t, cacheRequest(handler, "GET", ref[1], ""), 200, immutable)
			checkCache(t, cacheRequest(handler, "GET", ref[1]+"&v=other", ""), 200, "public, no-cache")
			for _, method := range []string{"GET", "HEAD"} {
				response := cacheRequest(handler, method, ref[1], `"other", W/`+tag)
				checkCache(t, response, 304, immutable)
				if response.Body.Len() != 0 || response.Header().Get("ETag") != tag {
					t.Fatal("invalid conditional response")
				}
			}
			head := cacheRequest(handler, "HEAD", path, "")
			checkCache(t, head, 200, "public, no-cache")
			if head.Body.Len() != 0 || head.Header().Get("ETag") != tag {
				t.Fatal("invalid HEAD response")
			}
			checkCache(t, cacheRequest(handler, "GET", path, tag), 304, "public, no-cache")
		})
	}
}

func TestStaticCacheUpgrade(t *testing.T) {
	build := func(content string) http.Handler {
		handler, err := newStaticHandler(fstest.MapFS{
			"index.html":    {Data: []byte(`<script src="/assets/app.js"></script>`)},
			"assets/app.js": {Data: []byte(content)},
		})
		if err != nil {
			t.Fatal(err)
		}
		return handler
	}
	before, after := build("first"), build("second")
	original := cacheRequest(before, "GET", "/assets/app.js", "")
	tag := original.Header().Get("ETag")
	oldPath := "/assets/app.js?v=" + strings.Trim(tag, `"`)
	if !strings.Contains(cacheRequest(before, "GET", "/", "").Body.String(), oldPath) ||
		strings.Contains(cacheRequest(after, "GET", "/", "").Body.String(), oldPath) {
		t.Fatal("index URL did not change on upgrade")
	}
	checkCache(t, cacheRequest(after, "GET", oldPath, tag), 200, "public, no-cache")
}
