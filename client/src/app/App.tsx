import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type FormEvent } from "react";

type Workspace = { id: string; name: string; role: string };
type Project = { _id: string; id?: string; name: string; status: string; dueAt?: string };
type Task = {
  _id: string;
  title: string;
  status: string;
  priority: string;
  startAt?: string | null;
  dueAt?: string | null;
  assigneeIds?: string[];
};
type Page = "projects" | "clients" | "teams" | "project";
type ProjectView = "board" | "timeline" | "list";

const taskColumns = [
  { id: "backlog", title: "Backlog" },
  { id: "ready", title: "Ready" },
  { id: "in_progress", title: "In progress" },
  { id: "in_review", title: "In review" },
  { id: "blocked", title: "Blocked" },
  { id: "done", title: "Done" },
];

export default function App() {
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [user, setUser] = useState<{ displayName: string; email: string } | null>(null);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [workspaceId, setWorkspaceId] = useState("");
  const [projects, setProjects] = useState<Project[]>([]);
  const [clients, setClients] = useState<{ _id: string; name: string }[]>([]);
  const [teams, setTeams] = useState<{ _id: string; name: string }[]>([]);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [selectedProjectId, setSelectedProjectId] = useState("");
  const [page, setPage] = useState<Page>("projects");
  const [projectView, setProjectView] = useState<ProjectView>("board");
  const [authMode, setAuthMode] = useState<"login" | "register">("login");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [showProjectForm, setShowProjectForm] = useState(false);
  const [showTaskForm, setShowTaskForm] = useState(false);
  const refreshStarted = useRef(false);

  const request = useCallback(async <T,>(
    path: string,
    init: RequestInit = {},
  ): Promise<T> => {
    const response = await fetch(`/api/v1${path}`, {
      ...init,
      credentials: "include",
      headers: {
        ...(init.body ? { "Content-Type": "application/json" } : {}),
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
        ...init.headers,
      },
    });
    if (!response.ok) {
      const body = await response.json().catch(() => null) as { error?: { message?: string } } | null;
      throw new Error(body?.error?.message ?? `Request failed (${response.status})`);
    }
    if (response.status === 204) return undefined as T;
    return response.json() as Promise<T>;
  }, [accessToken]);

  const loadWorkspace = useCallback(async (token: string) => {
    const response = await fetch("/api/v1/auth/me", {
      credentials: "include",
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!response.ok) throw new Error("Your session has expired. Please sign in again.");
    const body = await response.json() as {
      user: { displayName: string; email: string };
      workspaces: Workspace[];
    };
    setUser(body.user);
    setWorkspaces(body.workspaces);
    if (body.workspaces.length > 0) setWorkspaceId(body.workspaces[0]!.id);
  }, []);

  useEffect(() => {
    if (refreshStarted.current) return;
    refreshStarted.current = true;
    void fetch("/api/v1/auth/refresh", { method: "POST", credentials: "include" })
      .then(async (response) => {
        if (!response.ok) return null;
        return response.json() as Promise<{ accessToken: string }>;
      })
      .then(async (session) => {
        if (!session) return;
        setAccessToken(session.accessToken);
        const response = await fetch("/api/v1/auth/me", {
          credentials: "include",
          headers: { Authorization: `Bearer ${session.accessToken}` },
        });
        if (!response.ok) throw new Error("Could not restore your session");
        const body = await response.json() as {
          user: { displayName: string; email: string };
          workspaces: Workspace[];
        };
        setUser(body.user);
        setWorkspaces(body.workspaces);
        if (body.workspaces.length > 0) setWorkspaceId(body.workspaces[0]!.id);
      })
      .catch(() => {
        setAccessToken(null);
      });
  }, []);

  const loadProjects = useCallback(async () => {
    if (!workspaceId) return;
    const body = await request<{ projects: Project[] }>(`/workspaces/${workspaceId}/projects`);
    setProjects(body.projects);
  }, [request, workspaceId]);

  const loadClients = useCallback(async () => {
    if (!workspaceId) return;
    const body = await request<{ clients: { _id: string; name: string }[] }>(`/workspaces/${workspaceId}/clients`);
    setClients(body.clients);
  }, [request, workspaceId]);

  const loadTeams = useCallback(async () => {
    if (!workspaceId) return;
    const body = await request<{ teams: { _id: string; name: string }[] }>(`/workspaces/${workspaceId}/teams`);
    setTeams(body.teams);
  }, [request, workspaceId]);

  const loadProjectTasks = useCallback(async (projectId: string) => {
    const body = await request<{ tasks: Task[] }>(`/projects/${projectId}/tasks`);
    setTasks(body.tasks);
  }, [request]);

  useEffect(() => {
    if (!accessToken || !workspaceId) return;
    setError("");
    void Promise.all([loadProjects(), loadClients(), loadTeams()])
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "Could not load workspace"));
  }, [accessToken, workspaceId, loadProjects, loadClients, loadTeams]);

  useEffect(() => {
    if (!selectedProjectId) return;
    void loadProjectTasks(selectedProjectId)
      .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "Could not load tasks"));
  }, [selectedProjectId, loadProjectTasks]);

  const currentWorkspace = workspaces.find((workspace) => workspace.id === workspaceId);
  const selectedProject = projects.find((project) => (project.id ?? project._id) === selectedProjectId);
  const canManage = currentWorkspace?.role === "workspace_owner" || currentWorkspace?.role === "workspace_admin";
  const sortedTasks = useMemo(
    () => [...tasks].sort((a, b) => (a.startAt ?? a.dueAt ?? "").localeCompare(b.startAt ?? b.dueAt ?? "")),
    [tasks],
  );

  async function submitAuth(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setError("");
    const form = new FormData(event.currentTarget);
    const payload = authMode === "register"
      ? {
          email: String(form.get("email")),
          password: String(form.get("password")),
          displayName: String(form.get("displayName")),
          workspaceName: String(form.get("workspaceName")),
        }
      : { email: String(form.get("email")), password: String(form.get("password")) };
    try {
      const body = await request<{ accessToken: string }>(`/auth/${authMode === "register" ? "register" : "login"}`, {
        method: "POST",
        body: JSON.stringify(payload),
      });
      setAccessToken(body.accessToken);
      await loadWorkspace(body.accessToken);
      setNotice("You're signed in.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Authentication failed");
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    try {
      await request("/auth/logout", { method: "POST" });
    } catch (cause) {
      setError(cause instanceof Error ? `Signed out locally; server session cleanup failed: ${cause.message}` : "Signed out locally; server session cleanup failed.");
    }
    setAccessToken(null);
    setUser(null);
    setWorkspaces([]);
    setProjects([]);
    setSelectedProjectId("");
    setTasks([]);
  }

  async function createProject(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!workspaceId) return;
    const form = new FormData(event.currentTarget);
    setBusy(true);
    try {
      await request(`/workspaces/${workspaceId}/projects`, {
        method: "POST",
        body: JSON.stringify({
          name: String(form.get("name")),
          description: String(form.get("description")),
          status: "planning",
          teamIds: teams.filter((team) => form.getAll("teamIds").includes(team._id)).map((team) => team._id),
        }),
      });
      setShowProjectForm(false);
      setNotice("Project created.");
      await loadProjects();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not create project");
    } finally {
      setBusy(false);
    }
  }

  async function createTask(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedProjectId) return;
    const form = new FormData(event.currentTarget);
    setBusy(true);
    try {
      await request(`/projects/${selectedProjectId}/tasks`, {
        method: "POST",
        body: JSON.stringify({
          title: String(form.get("title")),
          priority: String(form.get("priority")),
          status: "backlog",
          estimateHours: Number(form.get("estimateHours")),
          dueAt: form.get("dueAt") ? new Date(`${String(form.get("dueAt"))}T17:00:00`).toISOString() : null,
          teamId: form.get("teamId") || null,
          assigneeIds: [],
        }),
      });
      setShowTaskForm(false);
      setNotice("Task created.");
      await loadProjectTasks(selectedProjectId);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not create task");
    } finally {
      setBusy(false);
    }
  }

  async function changeTaskStatus(taskId: string, status: string) {
    const previous = tasks;
    setTasks((current) => current.map((task) => task._id === taskId ? { ...task, status } : task));
    try {
      await request(`/projects/${selectedProjectId}/tasks/${taskId}`, {
        method: "PATCH",
        body: JSON.stringify({ status }),
      });
    } catch (cause) {
      setTasks(previous);
      setError(cause instanceof Error ? cause.message : "Could not move task");
    }
  }

  function onTaskDrop(event: DragEvent<HTMLElement>, status: string) {
    event.preventDefault();
    const taskId = event.dataTransfer.getData("text/task-id");
    if (taskId) void changeTaskStatus(taskId, status);
  }

  async function createClient(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    try {
      await request(`/workspaces/${workspaceId}/clients`, {
        method: "POST",
        body: JSON.stringify({ name: String(form.get("name")) }),
      });
      formElement.reset();
      await loadClients();
      setNotice("Client added.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not add client");
    }
  }

  async function createTeam(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const formElement = event.currentTarget;
    const form = new FormData(formElement);
    try {
      await request(`/workspaces/${workspaceId}/teams`, {
        method: "POST",
        body: JSON.stringify({ name: String(form.get("name")), weeklyCapacityHours: Number(form.get("capacity")) || 40 }),
      });
      formElement.reset();
      await loadTeams();
      setNotice("Team added.");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not add team");
    }
  }

  if (!accessToken || !user) {
    return (
      <main className="app-shell auth-shell">
        <section className="auth-card" aria-labelledby="welcome-title">
          <div className="brand-mark">P</div>
          <p className="eyebrow">PROJECT MANAGEMENT, IN FLOW</p>
          <h1 id="welcome-title">Make great work happen.</h1>
          <p className="welcome-copy">
            Your projects, people, and production workflow — together in one place.
          </p>
          <form className="stack-form" onSubmit={submitAuth}>
            {authMode === "register" && (
              <>
                <label>Full name<input name="displayName" autoComplete="name" required maxLength={120} /></label>
                <label>Workspace name<input name="workspaceName" required maxLength={160} /></label>
              </>
            )}
            <label>Email<input name="email" type="email" autoComplete="email" required maxLength={254} /></label>
            <label>Password<input name="password" type="password" autoComplete={authMode === "login" ? "current-password" : "new-password"} required minLength={12} maxLength={128} /></label>
            {error && <p className="error-message" role="alert">{error}</p>}
            <button className="primary-button" disabled={busy}>{busy ? "Please wait…" : authMode === "register" ? "Create workspace" : "Sign in"}</button>
          </form>
          <p className="auth-switch">
            {authMode === "login" ? "New to ProjectFlow?" : "Already have an account?"}{" "}
            <button className="text-button" onClick={() => { setError(""); setAuthMode(authMode === "login" ? "register" : "login"); }}>
              {authMode === "login" ? "Create an account" : "Sign in"}
            </button>
          </p>
        </section>
      </main>
    );
  }

  return (
    <div className="workspace-shell">
      <aside className="sidebar">
        <a className="brand" href="#" onClick={(event) => { event.preventDefault(); setPage("projects"); setSelectedProjectId(""); }}>
          <span className="brand-mark">P</span><span>ProjectFlow</span>
        </a>
        <div className="workspace-picker">
          <label htmlFor="workspace-select">Workspace</label>
          <select id="workspace-select" value={workspaceId} onChange={(event) => setWorkspaceId(event.target.value)}>
            {workspaces.map((workspace) => <option key={workspace.id} value={workspace.id}>{workspace.name}</option>)}
          </select>
        </div>
        <nav className="side-nav" aria-label="Workspace navigation">
          <button className={page === "projects" && !selectedProjectId ? "active" : ""} onClick={() => { setPage("projects"); setSelectedProjectId(""); }}>▦ <span>Projects</span></button>
          <button className={page === "clients" ? "active" : ""} onClick={() => { setPage("clients"); setSelectedProjectId(""); }}>◉ <span>Clients</span></button>
          <button className={page === "teams" ? "active" : ""} onClick={() => { setPage("teams"); setSelectedProjectId(""); }}>♧ <span>Teams</span></button>
        </nav>
        <div className="sidebar-bottom">
          <div className="user-chip"><span className="avatar">{user.displayName.slice(0, 1).toUpperCase()}</span><span><strong>{user.displayName}</strong><small>{currentWorkspace?.role.replaceAll("_", " ")}</small></span></div>
          <button className="quiet-button" onClick={() => void signOut()}>Sign out</button>
        </div>
      </aside>

      <main className="main-panel">
        <header className="topbar">
          <div><span className="topbar-context">{currentWorkspace?.name ?? "Workspace"}</span><span className="breadcrumb-separator">/</span><span>{selectedProject?.name ?? (page === "clients" ? "Clients" : page === "teams" ? "Teams" : "Projects")}</span></div>
          <div className="topbar-actions"><span className="online-indicator">● Connected</span><span className="avatar">{user.displayName.slice(0, 1).toUpperCase()}</span></div>
        </header>
        {(error || notice) && <div className={`toast ${error ? "toast-error" : ""}`} role={error ? "alert" : "status"}>{error || notice}<button aria-label="Dismiss message" onClick={() => { setError(""); setNotice(""); }}>×</button></div>}

        {selectedProjectId ? (
          <section className="content-area">
            <button className="back-link" onClick={() => { setSelectedProjectId(""); setPage("projects"); }}>← All projects</button>
            <div className="page-heading">
              <div><p className="eyebrow">PROJECT WORKSPACE</p><h1>{selectedProject?.name ?? "Project"}</h1><p className="muted-copy">Plan work, track delivery, and keep every team aligned.</p></div>
              <button className="primary-button compact-button" onClick={() => setShowTaskForm(true)}>＋ Add task</button>
            </div>
            <div className="project-toolbar">
              <div className="view-tabs" role="tablist" aria-label="Project views">
                {(["board", "timeline", "list"] as const).map((view) => <button key={view} role="tab" aria-selected={projectView === view} className={projectView === view ? "selected" : ""} onClick={() => setProjectView(view)}>{view === "board" ? "Kanban" : view === "timeline" ? "Timeline" : "Task list"}</button>)}
              </div>
              <span className="task-count">{tasks.length} tasks</span>
            </div>
            {projectView === "board" && (
              <div className="kanban-board">
                {taskColumns.map((column) => (
                  <section className="kanban-column" key={column.id} onDragOver={(event) => event.preventDefault()} onDrop={(event) => onTaskDrop(event, column.id)}>
                    <header><span>{column.title}</span><span className="column-count">{tasks.filter((task) => task.status === column.id).length}</span></header>
                    <div className="column-cards">
                      {tasks.filter((task) => task.status === column.id).map((task) => (
                        <article className="task-card" key={task._id} draggable onDragStart={(event) => event.dataTransfer.setData("text/task-id", task._id)}>
                          <div className="task-card-top"><span className={`priority-dot priority-${task.priority}`} />{task.priority}<button className="more-button" aria-label={`Task ${task.title} options`}>···</button></div>
                          <h3>{task.title}</h3>
                          {task.dueAt && <p className="task-due">Due {new Date(task.dueAt).toLocaleDateString()}</p>}
                          <div className="task-card-footer"><span className="task-key">TASK</span><span className="avatar small-avatar">{task.assigneeIds?.length ?? 0}</span></div>
                        </article>
                      ))}
                    </div>
                  </section>
                ))}
              </div>
            )}
            {projectView === "timeline" && (
              <div className="timeline-panel">
                <div className="timeline-heading"><span>Task</span><span>Start</span><span>Due date</span><span>Schedule</span><span>Priority</span></div>
                {sortedTasks.map((task) => <div className="timeline-row" key={task._id}>
                  <strong>{task.title}</strong><span>{task.startAt ? new Date(task.startAt).toLocaleDateString() : "Unscheduled"}</span><span>{task.dueAt ? new Date(task.dueAt).toLocaleDateString() : "—"}</span>
                  <div className="timeline-track"><span className={`timeline-bar priority-${task.priority}`} style={{ width: task.status === "done" ? "100%" : task.status === "in_progress" ? "58%" : "28%" }} /></div><span className="priority-label">{task.priority}</span>
                </div>)}
                {tasks.length === 0 && <p className="empty-state">Add tasks to see your project timeline.</p>}
              </div>
            )}
            {projectView === "list" && (
              <div className="table-wrap"><table><thead><tr><th>Task</th><th>Status</th><th>Priority</th><th>Due</th><th>Assignees</th></tr></thead><tbody>
                {sortedTasks.map((task) => <tr key={task._id}><td><strong>{task.title}</strong></td><td><span className="status-pill">{task.status.replaceAll("_", " ")}</span></td><td>{task.priority}</td><td>{task.dueAt ? new Date(task.dueAt).toLocaleDateString() : "—"}</td><td>{task.assigneeIds?.length ?? 0}</td></tr>)}
              </tbody></table>{tasks.length === 0 && <p className="empty-state">No tasks yet.</p>}</div>
            )}
          </section>
        ) : page === "projects" ? (
          <section className="content-area">
            <div className="page-heading"><div><p className="eyebrow">OVERVIEW</p><h1>Projects</h1><p className="muted-copy">Your team’s active work, all in one place.</p></div>{canManage && <button className="primary-button compact-button" onClick={() => setShowProjectForm(true)}>＋ New project</button>}</div>
            <div className="summary-grid"><div className="summary-card"><span>All projects</span><strong>{projects.length}</strong><small>In this workspace</small></div><div className="summary-card"><span>Active</span><strong>{projects.filter((project) => project.status === "active").length}</strong><small>Currently underway</small></div><div className="summary-card"><span>Teams</span><strong>{teams.length}</strong><small>Ready to collaborate</small></div></div>
            <div className="section-heading"><h2>All projects</h2><span>{projects.length} total</span></div>
            {projects.length === 0 ? <div className="empty-card"><span className="empty-icon">▦</span><h2>Start your first project</h2><p>Create a project and bring your people and work together.</p>{canManage && <button className="primary-button" onClick={() => setShowProjectForm(true)}>Create a project</button>}</div> :
              <div className="project-grid">{projects.map((project) => <button className="project-card" key={project.id ?? project._id} onClick={() => { setSelectedProjectId(project.id ?? project._id); setPage("project"); }}>
                <div className="project-card-top"><span className="project-icon">P</span><span className={`status-pill status-${project.status}`}>{project.status.replaceAll("_", " ")}</span></div><h3>{project.name}</h3><p>{project.dueAt ? `Due ${new Date(project.dueAt).toLocaleDateString()}` : "No deadline set"}</p><div className="project-card-footer"><span>Open project</span><span>→</span></div>
              </button>)}</div>}
          </section>
        ) : page === "clients" ? (
          <section className="content-area"><div className="page-heading"><div><p className="eyebrow">RELATIONSHIPS</p><h1>Clients</h1><p className="muted-copy">Keep client organizations connected to their projects.</p></div></div>
            {canManage && <form className="inline-create" onSubmit={createClient}><label>Client name<input name="name" placeholder="e.g. Northstar Studio" required /></label><button className="primary-button compact-button">Add client</button></form>}
            <div className="table-wrap"><table><thead><tr><th>Client</th><th>Projects</th><th>Workspace</th></tr></thead><tbody>{clients.map((client) => <tr key={client._id}><td><strong>{client.name}</strong></td><td>{projects.filter((project) => (project as Project & { clientId?: string }).clientId === client._id).length}</td><td>{currentWorkspace?.name}</td></tr>)}</tbody></table>{clients.length === 0 && <p className="empty-state">No clients have been added.</p>}</div>
          </section>
        ) : (
          <section className="content-area"><div className="page-heading"><div><p className="eyebrow">PEOPLE & CAPACITY</p><h1>Teams</h1><p className="muted-copy">Organize the people delivering your projects.</p></div></div>
            {canManage && <form className="inline-create" onSubmit={createTeam}><label>Team name<input name="name" placeholder="e.g. Design" required /></label><label>Weekly capacity (hours)<input name="capacity" type="number" min="0" defaultValue="40" /></label><button className="primary-button compact-button">Add team</button></form>}
            <div className="team-grid">{teams.map((team, index) => <article className="team-card" key={team._id}><div className={`team-symbol team-symbol-${index % 4}`}>{team.name.slice(0, 1).toUpperCase()}</div><h3>{team.name}</h3><p>{projects.length} workspace projects</p><div className="team-card-footer"><span>Members</span><span className="avatar small-avatar">0</span></div></article>)}</div>
            {teams.length === 0 && <div className="empty-card"><span className="empty-icon">♧</span><h2>No teams yet</h2><p>Create a team to organize project delivery.</p></div>}
          </section>
        )}
      </main>

      {showProjectForm && <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setShowProjectForm(false); }}><section className="modal-card" role="dialog" aria-modal="true" aria-labelledby="new-project-title"><button className="modal-close" aria-label="Close dialog" onClick={() => setShowProjectForm(false)}>×</button><p className="eyebrow">PROJECT SETUP</p><h2 id="new-project-title">Create a project</h2><form className="stack-form" onSubmit={createProject}><label>Project name<input name="name" required maxLength={200} autoFocus /></label><label>Description<textarea name="description" rows={3} /></label><label>Project teams<select name="teamIds" multiple size={Math.min(teams.length || 2, 5)}>{teams.map((team) => <option key={team._id} value={team._id}>{team.name}</option>)}</select><small>Use Ctrl or Command to select multiple teams.</small></label><div className="modal-actions"><button type="button" className="secondary-button" onClick={() => setShowProjectForm(false)}>Cancel</button><button className="primary-button" disabled={busy}>{busy ? "Creating…" : "Create project"}</button></div></form></section></div>}
      {showTaskForm && <div className="modal-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setShowTaskForm(false); }}><section className="modal-card" role="dialog" aria-modal="true" aria-labelledby="new-task-title"><button className="modal-close" aria-label="Close dialog" onClick={() => setShowTaskForm(false)}>×</button><p className="eyebrow">PROJECT WORK</p><h2 id="new-task-title">Add a task</h2><form className="stack-form" onSubmit={createTask}><label>Task name<input name="title" required maxLength={200} autoFocus /></label><div className="form-row"><label>Priority<select name="priority"><option value="medium">Medium</option><option value="low">Low</option><option value="high">High</option><option value="critical">Critical</option></select></label><label>Estimate (hours)<input name="estimateHours" type="number" min="0" defaultValue="8" /></label></div><div className="form-row"><label>Team<select name="teamId"><option value="">Unassigned</option>{teams.map((team) => <option key={team._id} value={team._id}>{team.name}</option>)}</select></label><label>Due date<input name="dueAt" type="date" /></label></div><div className="modal-actions"><button type="button" className="secondary-button" onClick={() => setShowTaskForm(false)}>Cancel</button><button className="primary-button" disabled={busy}>{busy ? "Adding…" : "Add task"}</button></div></form></section></div>}
    </div>
  );
}
