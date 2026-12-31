package main

import (
	"context"
	"net/http"

	"github.com/mdnest/mdnest/backend/handlers"
	"github.com/mdnest/mdnest/backend/middleware"
)

// contentRoutes holds everything the note-content routes are built from. It
// exists so the guard on each route (which permission check wraps which
// handler) is set in one function that a test can build with fake stores and
// call over HTTP, instead of being reachable only from main().
type contentRoutes struct {
	auth       func(http.Handler) http.Handler // authMiddleware.Wrap
	perms      *middleware.PermissionChecker   // nil in single mode
	invalidate func(http.Handler) http.Handler // search-cache + tree-changed on writes

	ns          *handlers.NamespaceHandler
	tree        *handlers.TreeHandler
	note        *handlers.NoteHandler
	history     *handlers.HistoryHandler
	attribution *handlers.AttributionHandler // nil without a DB
	comments    *handlers.CommentsHandler    // nil unless live collab is on
	upload      *handlers.UploadHandler
	move        *handlers.MoveHandler
	download    *handlers.DownloadHandler // GET /api/download (issue #114)
	transfer    *handlers.TransferHandler // POST /api/transfer (issue #114)
	search      *handlers.SearchHandler
	tasks       *handlers.TaskHandler
	team        http.Handler // nil unless multi mode with Postgres grants
	notesFirst  bool         // whether Notes First can be on here at all
	chat        *handlers.ChatHandler
	marpThemes  *handlers.MarpThemeHandler
	features    *handlers.FeatureSwitches // nil = every feature given here is on
	sync        *handlers.SyncHandler
	ws          *handlers.WSHandler // nil unless live collab is on
	restart     *handlers.RestartHandler
	approvals   *handlers.ApprovalHandler
	pages       *handlers.PagesHandler  // nil unless ENABLE_PAGES
	agents      *handlers.AgentsHandler // nil unless ENABLE_AGENTS
}

func registerContentRoutes(mux *http.ServeMux, c contentRoutes) {
	auth := c.auth
	perms := c.perms
	invalidateSearch := c.invalidate
	if perms != nil {
		// Attach the checker behind auth, so every handler that lists across a
		// namespace can filter per item (middleware.ReadFilterFor). Without it
		// a multi-mode listing serves nothing.
		auth = func(next http.Handler) http.Handler { return c.auth(perms.Attach(next)) }
	}

	// when answers 404, naming the feature that is off (handlers.FeatureOff),
	// while none of the named features is on. It is asked on every request, and before
	// auth, so a feature that is off has no surface at all.
	when := func(next http.Handler, keys ...string) http.Handler {
		if c.features == nil {
			return next
		}
		return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			for _, key := range keys {
				if c.features.On(key) {
					next.ServeHTTP(w, r)
					return
				}
			}
			handlers.FeatureOff(w, keys[0])
		})
	}

	if c.agents != nil {
		c.agents.SetExecution(c.chat, auth)
		attachedAuth := auth
		auth = func(next http.Handler) http.Handler { return attachedAuth(c.agents.Guard(next)) }
		mux.Handle("/api/agents", auth(invalidateSearch(http.HandlerFunc(c.agents.Handle))))
		mux.Handle("/api/agents/runner", auth(http.HandlerFunc(c.agents.HandleRunner)))
		mux.Handle("/api/agents/claim", auth(http.HandlerFunc(c.agents.HandleClaim)))
		mux.Handle("/api/agents/notes", auth(http.HandlerFunc(c.agents.HandleNotes)))
		mux.Handle("/api/agents/result", auth(invalidateSearch(http.HandlerFunc(c.agents.HandleResult))))
		mux.Handle("/api/agents/calls", auth(http.HandlerFunc(c.agents.HandleCalls)))
		mux.Handle("/api/agents/test", auth(http.HandlerFunc(c.agents.HandleTest)))
		mux.Handle("/api/agents/ask", auth(invalidateSearch(http.HandlerFunc(c.agents.HandleAsk))))
		mux.Handle("/api/agents/memory", auth(invalidateSearch(http.HandlerFunc(c.agents.HandleMemory))))
		mux.Handle("/api/agents/ask-chat", auth(invalidateSearch(http.HandlerFunc(c.agents.HandleAskChat))))
		mux.Handle("/api/agents/selection", auth(invalidateSearch(http.HandlerFunc(c.agents.HandleSelection))))
	}

	if c.notesFirst && c.chat != nil {
		// Both actions can append to a room. The handlers check the source
		// notes, destination and room audience separately.
		register := func(pattern string, fn http.HandlerFunc) {
			next := invalidateSearch(fn)
			if perms != nil {
				next = perms.RequireWrite(next)
			}
			mux.Handle("POST "+pattern, when(auth(next), handlers.FeatureNotesFirst))
		}
		register("/api/chat/decision", c.chat.HandleDecision)
		if c.agents != nil {
			register("/api/agents/guide", c.agents.HandleGuide)
			// Selecting a passage only needs read permission on its source.
			mux.Handle("POST /api/agents/selection-audience", when(auth(http.HandlerFunc(c.agents.HandleSelection)), handlers.FeatureNotesFirst))
		}
	}

	// Deleting a page handle (or a folder of them) also deletes the page,
	// unless another handle still names it (handlers/pages_handles.go).
	var noteHandler http.Handler = http.HandlerFunc(c.note.Handle)
	if c.pages != nil {
		noteHandler = c.pages.DeleteHook(noteHandler)
	}

	// Apply permission checks in multi mode, passthrough in single mode
	// Restarting the server is a system-wide action: superadmin-only in
	// multi mode. In single mode the one user already owns the server.
	if c.restart != nil {
		if perms != nil {
			mux.Handle("/api/admin/restart", auth(middleware.RequireSuperAdmin(http.HandlerFunc(c.restart.Handle))))
		} else {
			mux.Handle("/api/admin/restart", auth(http.HandlerFunc(c.restart.Handle)))
		}
	}

	// Feature switches: superadmin-only. The handler checks it too, so the
	// rule does not depend on this wiring.
	if c.features != nil {
		mux.Handle("/api/admin/features", auth(middleware.RequireSuperAdmin(http.HandlerFunc(c.features.Handle))))
	}
	// Shared slide themes. Everyone reads, the handler lets superadmins write.
	if c.marpThemes != nil {
		mux.Handle("/api/marp/themes", when(c.auth(http.HandlerFunc(c.marpThemes.Handle)), handlers.FeatureMarpThemes))
	}

	if perms != nil {
		mux.Handle("/api/namespaces", auth(http.HandlerFunc(c.ns.ListNamespaces)))
		mux.Handle("/api/tree", auth(perms.RequireNsAccess(http.HandlerFunc(c.tree.GetTree))))
		mux.Handle("/api/note", auth(perms.ReadWriteRouter(invalidateSearch(noteHandler))))
		// History, attribution and comments all concern ONE note, so each
		// needs read access to that note's path — not just some grant in the
		// namespace (grants can be path-scoped). note/at returns the note's
		// content at any commit, and comments may write the note's ID marker.
		mux.Handle("/api/note/history", auth(perms.RequireRead(http.HandlerFunc(c.history.HandleHistory))))
		mux.Handle("/api/note/at", auth(perms.RequireRead(http.HandlerFunc(c.history.HandleNoteAt))))
		mux.Handle("/api/note/unsaved", auth(perms.RequireRead(http.HandlerFunc(c.history.HandleUnsaved))))
		// Deleted notes: across the namespace, each name filtered like a
		// note the caller would read (middleware.ReadFilterFor).
		mux.Handle("/api/note/deleted", auth(perms.RequireNsAccess(http.HandlerFunc(c.history.HandleDeleted))))
		// Where a note that is gone went: the handler filters by access.
		mux.Handle("/api/note/moved", auth(perms.RequireNsAccess(http.HandlerFunc(c.history.HandleMoved))))
		if c.attribution != nil {
			mux.Handle("/api/note/attribution", auth(perms.RequireRead(http.HandlerFunc(c.attribution.HandleAttribution))))
		}
		if c.comments != nil {
			// Commenting is a reader's action: every method needs read on the note.
			mux.Handle("/api/comments", auth(perms.RequireRead(http.HandlerFunc(c.comments.Handle))))
		}
		mux.Handle("/api/folder", auth(perms.RequireWrite(invalidateSearch(http.HandlerFunc(c.upload.HandleFolder)))))
		mux.Handle("/api/upload", auth(perms.RequireWrite(invalidateSearch(http.HandlerFunc(c.upload.HandleUpload)))))
		mux.Handle("/api/move", auth(perms.RequireMove(invalidateSearch(http.HandlerFunc(c.move.HandleMove)))))
		// Path-scoped read, not RequireNsAccess: a grant on /Shared must not be
		// able to zip /Private. Grants cover everything below their path, and
		// the zip walk leaves out links, so the folder's check covers its files.
		mux.Handle("/api/download", auth(perms.RequireRead(http.HandlerFunc(c.download.HandleDownload))))
		// Two namespaces in the body: the handler checks both sides itself
		// (the checks are its required constructor arguments).
		mux.Handle("/api/transfer", auth(http.HandlerFunc(c.transfer.HandleTransfer)))
		// Search spans the namespace: it filters each hit by read access.
		mux.Handle("/api/search", auth(perms.RequireNsAccess(http.HandlerFunc(c.search.HandleSearch))))
		// Task aggregation: GET reads notes, PATCH rewrites a task line in a note,
		// so route by method (read vs write) and invalidate the search cache on
		// mutation just like /api/note.
		if c.tasks != nil {
			// The workspace view (GET without a path) opens for anyone with a
			// grant in the namespace and filters each task by its note, like search.
			mux.Handle("/api/tasks", when(auth(listOrNote(perms, invalidateSearch(http.HandlerFunc(c.tasks.HandleTasks)))), handlers.FeatureTaskBoard))
			// The column layout belongs to the whole namespace: reading it
			// follows ?path= like the board view, changing it needs write on
			// the namespace whatever ?path= names.
			mux.Handle("/api/board", when(auth(perms.ReadWriteRouter(requireNamespaceWriteToChange(perms, http.HandlerFunc(c.tasks.HandleBoard)))), handlers.FeatureTaskBoard))
			// Cross-namespace view: aggregates the caller's accessible namespaces.
			// Auth-only here — the handler self-filters via the namespace filter
			// and then each task by its note (ReadFilterFor), so it must not be
			// wrapped in the single-namespace RequireNsAccess.
			mux.Handle("/api/tasks/all", when(auth(http.HandlerFunc(c.tasks.HandleGlobalTasks)), handlers.FeatureTaskBoard))
		}
		// Namespace members for the task assignee picker and the private chat
		// member picker. Read-access gated: anyone who can see the namespace
		// may list who else is on it.
		if c.team != nil {
			mux.Handle("/api/namespace/users", when(auth(perms.RequireNsAccess(c.team)), handlers.FeatureTaskBoard, handlers.FeatureChat))
		}
		if c.chat != nil {
			// Read a chat = read the note; post or convert = write it.
			mux.Handle("/api/chat", when(auth(agentManualReplyRoute(c.agents, perms.ReadWriteRouter(invalidateSearch(http.HandlerFunc(c.chat.Handle))), invalidateSearch)), handlers.FeatureChat))
			mux.Handle("/api/chat/convert", when(auth(perms.RequireWrite(invalidateSearch(http.HandlerFunc(c.chat.HandleConvert)))), handlers.FeatureChat))
			// A status is presence, not content: same right as posting, and
			// nothing is written, so no search invalidation.
			mux.Handle("/api/chat/status", when(auth(perms.RequireWrite(http.HandlerFunc(c.chat.HandleStatus))), handlers.FeatureChat))
			mux.Handle("/api/chat/turn", when(auth(perms.RequireWrite(http.HandlerFunc(c.chat.HandleTurn))), handlers.FeatureChat))
			mux.Handle("/api/chat/agents", when(auth(perms.RequireWrite(http.HandlerFunc(c.chat.HandleAgents))), handlers.FeatureChat))
			mux.Handle("/api/chat/work", when(auth(perms.ReadWriteRouter(invalidateSearch(http.HandlerFunc(c.chat.HandleWork)))), handlers.FeatureChat))
			mux.Handle("/api/chat/stream", when(auth(perms.RequireRead(http.HandlerFunc(c.chat.HandleStream))), handlers.FeatureChat))
			// A name's color is display state, not note content: reading the
			// chat is enough, and the handler checks who owns the name.
			mux.Handle("/api/chat/colors", when(auth(perms.RequireRead(http.HandlerFunc(c.chat.HandleColors))), handlers.FeatureChat))
			mux.Handle("/api/chat/claim", when(auth(perms.RequireWrite(invalidateSearch(http.HandlerFunc(c.chat.HandleClaim)))), handlers.FeatureChat))
			mux.Handle("/api/chat/ack", when(auth(perms.RequireWrite(invalidateSearch(http.HandlerFunc(c.chat.HandleAck)))), handlers.FeatureChat))
			mux.Handle("/api/chat/stop", when(auth(perms.RequireWrite(invalidateSearch(http.HandlerFunc(c.chat.HandleStop)))), handlers.FeatureChat))
			mux.Handle("/api/chat/room", when(auth(perms.ReadWriteRouter(invalidateSearch(http.HandlerFunc(c.chat.HandleRoom)))), handlers.FeatureChat))
			// Cross-namespace: self-filters, like /api/tasks/all.
			mux.Handle("/api/chats", when(auth(http.HandlerFunc(c.chat.HandleList)), handlers.FeatureChat))
			// The chat image library: any access to the namespace may list it,
			// filtered to the images the user may read; /api/files checks again.
			mux.Handle("/api/chat/gifs", when(auth(perms.RequireNsAccess(http.HandlerFunc(c.chat.HandleGifs))), handlers.FeatureChat))
			mux.Handle(handlers.BuiltinGifRoute, when(http.HandlerFunc(handlers.HandleBuiltinGif), handlers.FeatureChat))
			// Private chat members (issue #127). Seeing the list is a reader's
			// right, changing it a writer's; the checker already refuses a
			// non-member of a private chat both.
			if c.chat.MembersEnabled() {
				mux.Handle("/api/chat/members", when(auth(perms.ReadWriteRouter(http.HandlerFunc(c.chat.HandleMembers))), handlers.FeatureChat))
			}
		}
		mux.Handle("/api/files/", auth(http.HandlerFunc(c.upload.HandleServeFile))) // files endpoint extracts ns from URL, handled differently
	} else {
		mux.Handle("/api/namespaces", auth(http.HandlerFunc(c.ns.ListNamespaces)))
		mux.Handle("/api/tree", auth(http.HandlerFunc(c.tree.GetTree)))
		mux.Handle("/api/note", auth(invalidateSearch(noteHandler)))
		// History endpoints work in single mode too — git-sync runs
		// orthogonally to AUTH_MODE.
		mux.Handle("/api/note/history", auth(http.HandlerFunc(c.history.HandleHistory)))
		mux.Handle("/api/note/at", auth(http.HandlerFunc(c.history.HandleNoteAt)))
		mux.Handle("/api/note/unsaved", auth(http.HandlerFunc(c.history.HandleUnsaved)))
		mux.Handle("/api/note/deleted", auth(http.HandlerFunc(c.history.HandleDeleted)))
		mux.Handle("/api/note/moved", auth(http.HandlerFunc(c.history.HandleMoved)))
		// /api/comments intentionally unregistered in single mode.
		mux.Handle("/api/folder", auth(invalidateSearch(http.HandlerFunc(c.upload.HandleFolder))))
		mux.Handle("/api/upload", auth(invalidateSearch(http.HandlerFunc(c.upload.HandleUpload))))
		mux.Handle("/api/move", auth(invalidateSearch(http.HandlerFunc(c.move.HandleMove))))
		mux.Handle("/api/download", auth(http.HandlerFunc(c.download.HandleDownload)))
		mux.Handle("/api/transfer", auth(http.HandlerFunc(c.transfer.HandleTransfer)))
		mux.Handle("/api/search", auth(http.HandlerFunc(c.search.HandleSearch)))
		if c.tasks != nil {
			mux.Handle("/api/tasks", when(auth(invalidateSearch(http.HandlerFunc(c.tasks.HandleTasks))), handlers.FeatureTaskBoard))
			mux.Handle("/api/board", when(auth(http.HandlerFunc(c.tasks.HandleBoard)), handlers.FeatureTaskBoard))
			// Single mode: one user owns every namespace, so the global view
			// aggregates them all (nil namespace filter).
			mux.Handle("/api/tasks/all", when(auth(http.HandlerFunc(c.tasks.HandleGlobalTasks)), handlers.FeatureTaskBoard))
		}
		if c.chat != nil {
			mux.Handle("/api/chat", when(auth(agentManualReplyRoute(c.agents, invalidateSearch(http.HandlerFunc(c.chat.Handle)), invalidateSearch)), handlers.FeatureChat))
			mux.Handle("/api/chat/convert", when(auth(invalidateSearch(http.HandlerFunc(c.chat.HandleConvert))), handlers.FeatureChat))
			mux.Handle("/api/chat/status", when(auth(http.HandlerFunc(c.chat.HandleStatus)), handlers.FeatureChat))
			mux.Handle("/api/chat/turn", when(auth(http.HandlerFunc(c.chat.HandleTurn)), handlers.FeatureChat))
			mux.Handle("/api/chat/agents", when(auth(http.HandlerFunc(c.chat.HandleAgents)), handlers.FeatureChat))
			mux.Handle("/api/chat/work", when(auth(invalidateSearch(http.HandlerFunc(c.chat.HandleWork))), handlers.FeatureChat))
			mux.Handle("/api/chat/stream", when(auth(http.HandlerFunc(c.chat.HandleStream)), handlers.FeatureChat))
			mux.Handle("/api/chat/colors", when(auth(http.HandlerFunc(c.chat.HandleColors)), handlers.FeatureChat))
			mux.Handle("/api/chat/claim", when(auth(invalidateSearch(http.HandlerFunc(c.chat.HandleClaim))), handlers.FeatureChat))
			mux.Handle("/api/chat/ack", when(auth(invalidateSearch(http.HandlerFunc(c.chat.HandleAck))), handlers.FeatureChat))
			mux.Handle("/api/chat/stop", when(auth(invalidateSearch(http.HandlerFunc(c.chat.HandleStop))), handlers.FeatureChat))
			mux.Handle("/api/chat/room", when(auth(invalidateSearch(http.HandlerFunc(c.chat.HandleRoom))), handlers.FeatureChat))
			mux.Handle("/api/chats", when(auth(http.HandlerFunc(c.chat.HandleList)), handlers.FeatureChat))
			mux.Handle("/api/chat/gifs", when(auth(http.HandlerFunc(c.chat.HandleGifs)), handlers.FeatureChat))
			mux.Handle(handlers.BuiltinGifRoute, when(http.HandlerFunc(handlers.HandleBuiltinGif), handlers.FeatureChat))
		}
		mux.Handle("/api/files/", auth(http.HandlerFunc(c.upload.HandleServeFile)))
	}

	// Agent approvals: not scoped to a namespace, so no namespace guard. The
	// handler serves each account only its own requests, and refuses a
	// decision made with an API token (handlers/approvals.go).
	if c.approvals != nil {
		mux.Handle("/api/approvals", when(auth(http.HandlerFunc(c.approvals.Handle)), handlers.FeatureApprovals))
		mux.Handle("/api/approvals/", when(auth(http.HandlerFunc(c.approvals.Handle)), handlers.FeatureApprovals))
	}

	// HTML pages. Each handler checks read or write on the page's HANDLE
	// path itself (a <name>.page.md note), in both modes; the unlinked list
	// and its delete need write on the namespace root.
	if c.pages != nil {
		// Publishing and deleting write a handle note: same cache and
		// tree-changed path as any other note write.
		mux.Handle("/api/pages", auth(invalidateSearch(http.HandlerFunc(c.pages.Handle))))
		mux.Handle("/api/pages/text", auth(http.HandlerFunc(c.pages.HandleText)))
		mux.Handle("/api/pages/archive", auth(http.HandlerFunc(c.pages.HandleArchive)))
		mux.Handle("/api/pages/export", auth(http.HandlerFunc(c.pages.HandleExport)))
		mux.Handle("/api/pages/import", auth(invalidateSearch(http.HandlerFunc(c.pages.HandleImport))))
		mux.Handle("/api/pages/pass", auth(http.HandlerFunc(c.pages.HandlePass)))
		mux.Handle("/api/pages/unlinked", auth(http.HandlerFunc(c.pages.HandleUnlinked)))
		// Page files on mdnest's own origin only in static mode (scripts
		// off). In script mode they are served by the pages listener alone.
		// No session auth: the pass in the path is the credential.
		if !c.pages.ScriptMode() {
			mux.HandleFunc("/api/pages/view/", c.pages.HandleStaticView)
		}
	}

	// Git sync endpoints (admin-only in multi mode, always allowed in single)
	if perms != nil {
		mux.Handle("/api/admin/sync", auth(middleware.RequireAdmin(http.HandlerFunc(c.sync.HandleSync))))
		// Status of one namespace's git mirror: only for users with access to
		// that namespace (the remote URL is redacted in the handler).
		mux.Handle("/api/admin/sync-status", auth(perms.RequireNsAccess(http.HandlerFunc(c.sync.HandleSyncStatus))))
	} else {
		mux.Handle("/api/admin/sync", auth(http.HandlerFunc(c.sync.HandleSync)))
		mux.Handle("/api/admin/sync-status", auth(http.HandlerFunc(c.sync.HandleSyncStatus)))
	}

	// WebSocket route for live collaboration (no auth middleware — JWT verified in handler)
	if c.ws != nil {
		mux.HandleFunc("/api/ws", c.ws.HandleWS)
	}
}

// connectSwitches tells the handlers about the live feature switches, and says
// what else happens when one changes. ownsTree is false on a stateless app
// replica, which leaves writing the starter theme to the writer.
func connectSwitches(c contentRoutes, ownsTree bool) {
	on := func(key string) func() bool { return func() bool { return c.features.On(key) } }
	c.chat.SetSwitches(on(handlers.FeatureChat), on(handlers.FeatureNotesFirst))
	c.features.OnChange(handlers.FeatureChat, func(on bool) {
		if !on {
			c.chat.WakeAll() // open streams end now
		}
	})
	c.features.SetWaiting(c.approvals.Waiting)
	c.features.OnChange(handlers.FeatureApprovals, func(on bool) {
		if !on {
			c.approvals.Reset()
		}
	})
	// The starter theme is written once, into an empty catalog.
	seed := func(on bool) {
		if on && ownsTree {
			c.marpThemes.SeedDefault(context.Background())
		}
	}
	seed(c.features.On(handlers.FeatureMarpThemes))
	c.features.OnChange(handlers.FeatureMarpThemes, seed)
}

// A one-use Manual call delegates only its reply. Ordinary chat posts still
// pass through the existing write router, including when the feature is off.
func agentManualReplyRoute(agents *handlers.AgentsHandler, next http.Handler, invalidate func(http.Handler) http.Handler) http.Handler {
	if agents == nil {
		return next
	}
	reply := invalidate(http.HandlerFunc(agents.HandleManualReply))
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost && r.Header.Get(handlers.AgentCallHeader) != "" {
			reply.ServeHTTP(w, r)
			return
		}
		next.ServeHTTP(w, r)
	})
}

// requireNamespaceWriteToChange lets reads through and requires write on the
// namespace root for anything else. For resources stored once per namespace
// (the task board's columns), where the ?path= a request names says nothing
// about what it changes.
func requireNamespaceWriteToChange(perms *middleware.PermissionChecker, next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet && r.Method != http.MethodHead {
			if ns := r.URL.Query().Get("ns"); ns != "" && !perms.CheckWrite(r, ns, "/") {
				middleware.DenyJSON(w)
				return
			}
		}
		next.ServeHTTP(w, r)
	})
}

// listOrNote guards an endpoint that lists a whole namespace when no ?path= is
// named and works on one note otherwise. The listing opens for anyone with a
// grant anywhere in the namespace, so its handler MUST filter each item
// (middleware.ReadFilterFor); every other request is checked on its path.
func listOrNote(perms *middleware.PermissionChecker, next http.Handler) http.Handler {
	list, note := perms.RequireNsAccess(next), perms.ReadWriteRouter(next)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if (r.Method == http.MethodGet || r.Method == http.MethodHead) && r.URL.Query().Get("path") == "" {
			list.ServeHTTP(w, r)
			return
		}
		note.ServeHTTP(w, r)
	})
}
