package handlers

import (
	"encoding/json"
	"io"
	"mime"
	"net/http"
	"path"
	"strings"

	"github.com/mdnest/mdnest/backend/middleware"
	"github.com/mdnest/mdnest/backend/storage"
)

type UploadHandler struct {
	access *PathAccess // nil in single-user mode
	store  storage.Storage
	perms  *middleware.PermissionChecker // nil in single mode
	// writerProxy, when set (git-native HA app replicas), forwards attachment
	// traffic (POST /api/upload, GET /api/files/) to the writer, which owns the
	// git tree — keeping binary bytes off the durability queue.
	writerProxy http.Handler
}

// SetPathAccess lets the handler say who already has access to what it creates.
func (h *UploadHandler) SetPathAccess(a *PathAccess) { h.access = a }

func NewUploadHandler(store storage.Storage, perms *middleware.PermissionChecker) *UploadHandler {
	return &UploadHandler{store: store, perms: perms}
}

// SetWriterProxy makes attachment upload/serve reverse-proxy to the writer.
// Used on stateless app replicas, which hold no attachment bytes locally.
func (h *UploadHandler) SetWriterProxy(p http.Handler) { h.writerProxy = p }

// gitKeepFile is the empty placeholder written to materialise a folder. Git
// cannot track an empty directory, and the HA app tier derives the tree from
// the Redis working set (which lists files only), so a bare directory would be
// invisible on the app replicas and never mirrored. The placeholder is a
// dotfile, so buildTree hides it from the tree.
const gitKeepFile = ".gitkeep"

// HandleFolder handles POST /api/folder?ns=...&path=...
func (h *UploadHandler) HandleFolder(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, `{"error":"method not allowed"}`, http.StatusMethodNotAllowed)
		return
	}
	ctx := r.Context()
	ns := RequireNamespaceStore(ctx, h.store, w, r)
	if ns == "" {
		return
	}
	relPath, ok := SafeRelPath(r.URL.Query().Get("path"))
	if !ok || relPath == "" {
		http.Error(w, `{"error":"invalid path"}`, http.StatusBadRequest)
		return
	}
	// Materialise the folder with an empty .gitkeep placeholder so it is durable
	// (committed + mirrored), visible on every app replica (it appears in the
	// working set), and hidden from the tree (dotfiles are filtered).
	already := h.access.onCreate(r, ns, relPath)
	if err := h.store.WriteFile(ctx, ns, path.Join(relPath, gitKeepFile), []byte{}); err != nil {
		http.Error(w, `{"error":"failed to create folder"}`, http.StatusInternalServerError)
		return
	}
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusCreated)
	json.NewEncoder(w).Encode(already.addTo(map[string]any{"status": "created"}))
}

// HandleUpload handles POST /api/upload?ns=...&path=...
func (h *UploadHandler) HandleUpload(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.Error(w, `{"error":"method not allowed"}`, http.StatusMethodNotAllowed)
		return
	}
	// App replicas don't persist attachment bytes: forward the upload to the
	// writer (which owns the git tree) rather than routing megabytes through the
	// durability queue. The writer re-checks write permission on the forwarded
	// request.
	if h.writerProxy != nil {
		h.writerProxy.ServeHTTP(w, r)
		return
	}
	ctx := r.Context()
	ns := RequireNamespaceStore(ctx, h.store, w, r)
	if ns == "" {
		return
	}
	reqRel, ok := SafeRelPath(r.URL.Query().Get("path"))
	if !ok {
		http.Error(w, `{"error":"invalid path"}`, http.StatusBadRequest)
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 32<<20) // 32MB hard limit
	if err := r.ParseMultipartForm(32 << 20); err != nil {
		http.Error(w, `{"error":"failed to parse multipart form"}`, http.StatusBadRequest)
		return
	}
	file, header, err := r.FormFile("file")
	if err != nil {
		http.Error(w, `{"error":"missing file field"}`, http.StatusBadRequest)
		return
	}
	defer file.Close()

	// Destination is the uploaded filename inside the requested directory.
	filename := path.Base(header.Filename)
	destRel, ok := SafeRelPath(path.Join(path.Dir(reqRel), filename))
	if !ok {
		http.Error(w, `{"error":"invalid upload destination"}`, http.StatusBadRequest)
		return
	}
	// The route middleware authorised ?path=, but the file lands in
	// dir(path)/<filename>, which can sit outside that grant (path=Shared
	// writes to the namespace root). Check the destination actually written.
	if h.perms != nil && !h.perms.CheckWrite(r, ns, "/"+destRel) {
		middleware.DenyJSON(w)
		return
	}

	// An upload replaces a file of the same name, so over a chat it is a
	// delete and takes the same right (chat_owner.go).
	if content, isChat := readChatFile(ctx, h.store, ns, destRel); isChat && !mayRemoveChat(r, ns, content) {
		chatJSONError(w, http.StatusForbidden, errChatOwnerOnly)
		return
	}

	if agentHandler(r) != nil {
		before, _ := h.store.ReadFile(ctx, ns, destRel)
		incoming, err := readAgentUpload(file)
		if err != nil {
			chatJSONError(w, 400, "failed to inspect upload")
			return
		}
		if !agentEditAllowed(w, r, ns, destRel, string(before), string(incoming)) {
			return
		}
	}
	already := h.access.onCreate(r, ns, destRel)
	if err := h.store.WriteFrom(ctx, ns, destRel, file, header.Size); err != nil {
		http.Error(w, `{"error":"failed to save file"}`, http.StatusInternalServerError)
		return
	}

	w.Header().Set("Content-Type", "application/json")
	json.NewEncoder(w).Encode(already.addTo(map[string]any{"url": destRel}))
}

// HandleServeFile serves files at /api/files/{namespace}/path/to/file
func (h *UploadHandler) HandleServeFile(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.Error(w, `{"error":"method not allowed"}`, http.StatusMethodNotAllowed)
		return
	}

	// Stateless app replicas hold no attachment bytes — those live on the
	// writer's git tree. Forward the (already authenticated) request to the
	// writer, which serves it with range/conditional-GET support and re-checks
	// the per-namespace read permission with the same forwarded credentials.
	if h.writerProxy != nil {
		h.writerProxy.ServeHTTP(w, r)
		return
	}

	fullPath := strings.TrimPrefix(r.URL.Path, "/api/files/")
	if fullPath == "" {
		http.Error(w, `{"error":"missing path"}`, http.StatusBadRequest)
		return
	}

	// First segment is namespace, rest is file path
	parts := strings.SplitN(fullPath, "/", 2)
	ns := parts[0]
	if !ValidNamespaceName(ns) {
		http.Error(w, `{"error":"invalid namespace"}`, http.StatusBadRequest)
		return
	}

	ctx := r.Context()
	if ok, err := h.store.NamespaceExists(ctx, ns); err != nil || !ok {
		http.Error(w, `{"error":"namespace not found"}`, http.StatusNotFound)
		return
	}

	if len(parts) < 2 || parts[1] == "" {
		http.Error(w, `{"error":"missing file path"}`, http.StatusBadRequest)
		return
	}

	relPath, ok := SafeRelPath(parts[1])
	if !ok {
		http.Error(w, `{"error":"invalid path"}`, http.StatusBadRequest)
		return
	}

	// Enforce the same per-namespace read permission as every other content
	// endpoint. Without this an authenticated user could fetch any file in any
	// namespace by guessing the URL (the /api/files/ route can't use the query
	// param middleware because the namespace lives in the path). Nil perms means
	// single-user mode, where all access is granted.
	if h.perms != nil && !h.perms.CheckRead(r, ns, "/"+relPath) {
		middleware.DenyJSON(w)
		return
	}

	// Always declare a type. Left unset, http.ServeContent sniffs the bytes,
	// so an extension-less file that starts with <html> would be served as
	// text/html, bypassing the extension-based sandbox below.
	ct := mime.TypeByExtension(path.Ext(relPath))
	if ct == "" {
		ct = "application/octet-stream"
	}
	w.Header().Set("Content-Type", ct)
	setServedFileSafetyHeaders(w, relPath, ct)

	// Prefer range/conditional-GET support when the backend can hand out a
	// seekable reader (local filesystem). This keeps browser image caching
	// (304s) and media seeking working, which a plain stream would break.
	// Backends that can only stream (object stores) fall back to a copy.
	if rr, ok := h.store.(storage.RangeReadable); ok {
		rs, info, err := rr.OpenSeek(ctx, ns, relPath)
		if err != nil {
			http.Error(w, `{"error":"file not found"}`, http.StatusNotFound)
			return
		}
		defer rs.Close()
		http.ServeContent(w, r, path.Base(relPath), info.ModTime, rs)
		return
	}

	rc, err := h.store.Open(ctx, ns, relPath)
	if err != nil {
		http.Error(w, `{"error":"file not found"}`, http.StatusNotFound)
		return
	}
	defer rc.Close()
	io.Copy(w, rc)
}

// activeFileExts are formats a browser will EXECUTE when the file is opened
// directly (not via <img>): an SVG can carry <script>, and so can HTML/XML.
// Served inline from mdnest's own origin, such a file could read the
// viewer's session token, and anyone who can write a note can create one.
var activeFileExts = map[string]bool{
	".svg": true, ".svgz": true, ".html": true, ".htm": true, ".xhtml": true,
	".xml": true, ".js": true, ".mjs": true,
}

// setServedFileSafetyHeaders: nosniff on every file, so a browser never
// guesses a type more powerful than the one we declared; and for active
// formats a CSP sandbox, which turns a directly opened file into an inert,
// script-less document in a unique origin. <img> rendering is unaffected
// (an image never runs scripts, and its own CSP does not apply there).
// "Active" is judged by the extension AND by the declared type, so an
// extension mapped to an HTML/XML/script type by the host's mime table is
// covered too.
func setServedFileSafetyHeaders(w http.ResponseWriter, relPath, contentType string) {
	w.Header().Set("X-Content-Type-Options", "nosniff")
	if activeFileExts[strings.ToLower(path.Ext(relPath))] || isActiveContentType(contentType) {
		w.Header().Set("Content-Security-Policy", "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox")
	}
}

// isActiveContentType reports whether a browser could run script in a
// document of this type: any HTML or XML flavour (XHTML, SVG, XSLT) and
// JavaScript.
func isActiveContentType(contentType string) bool {
	mt, _, err := mime.ParseMediaType(contentType)
	if err != nil {
		return true // unparseable: assume the worst
	}
	return strings.Contains(mt, "html") || strings.Contains(mt, "xml") ||
		strings.Contains(mt, "javascript") || strings.Contains(mt, "ecmascript")
}
