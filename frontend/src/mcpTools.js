// Every tool of the MCP server, by group, for Settings > MCP. `feature` is the
// server feature the group needs (the name mcp-server/index.js checks), and
// `needs` says it in words. __tests__/mcp-tools.test.jsx compares this with
// mcp-server/index.js, so a tool added there has to be added here.
export const MCP_TOOL_GROUPS = [
  { title: 'Notes and folders', about: 'read, write, search and organize notes', tools: [
    'server_features', 'list_namespaces', 'list_tree', 'read_note', 'search_notes', 'create_note', 'write_note', 'edit_note',
    'append_note', 'prepend_note', 'create_folder', 'move_item', 'copy_item', 'delete_item'] },
  { title: 'Comments', about: 'read, add and resolve comments on a note', feature: 'comments', needs: 'comments', tools: [
    'list_comments', 'add_comment', 'edit_comment', 'resolve_comment', 'delete_comment'] },
  { title: 'Chats', about: 'read and post in chats, and work with other agents there', feature: 'chat', needs: 'chats', tools: [
    'list_chats', 'create_chat', 'read_chat', 'post_chat', 'wait_chat', 'set_chat_status', 'chat_work', 'set_chat_avatar', 'list_chat_gifs',
    'mdnest_chat_read', 'mdnest_chat_post', 'mdnest_chat_claim', 'mdnest_chat_roster', 'mdnest_chat_agent_prompt',
    'mdnest_chat_crew_spawn', 'mdnest_chat_crew_status'] },
  { title: 'Tasks', about: 'list, create, change and search tasks and milestones', feature: 'taskBoard', needs: 'the task board', tools: [
    'list_tasks', 'search_tasks', 'create_task', 'edit_task', 'move_task', 'set_task_field', 'toggle_task', 'delete_task',
    'save_milestone', 'delete_milestone'] },
  { title: 'Slides', about: 'make a slide deck and change its slides', feature: 'marp', needs: 'slides', tools: [
    'list_marp_themes', 'create_marp', 'list_marp_slides', 'read_marp_slide', 'add_marp_slide', 'edit_marp_slide',
    'move_marp_slide', 'delete_marp_slide'] },
  { title: 'Drawings', about: 'make and change Excalidraw drawings', feature: 'excalidraw', needs: 'drawings', tools: [
    'create_excalidraw', 'draw_excalidraw', 'read_excalidraw', 'edit_excalidraw_node', 'edit_excalidraw_edge',
    'delete_excalidraw_element'] },
  { title: 'Pages', about: 'publish, list and read HTML pages', feature: 'pages', needs: 'HTML pages', tools: [
    'publish_page', 'list_pages', 'read_page'] },
  { title: 'Agents', about: 'see the named agents of a workspace and ask one a question', feature: 'agents', needs: 'agents', tools: [
    'list_agents', 'ask_agent'] },
];
