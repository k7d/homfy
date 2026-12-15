const statusShell = window.homfyShell;
const el = (id: string) => document.getElementById(id)!;

// The main process reloads this page whenever the status changes.
const showStatus = async () => {
  const { status, config } = await statusShell.getState();
  el("log").hidden = config.mode === "remote";
  // A remote server that couldn't be reached is reported in the URL by the main process.
  const error = new URLSearchParams(location.search).get("error");
  el("title").textContent = error ? "Homfy isn't reachable" : status.title;
  el("message").textContent = error ?? status.message;
  const busy = status.busy && !error;
  el("spinner").hidden = !busy;
  el("buttons").hidden = busy;
};

el("retry").addEventListener("click", () => void statusShell.retry());
el("open-settings").addEventListener("click", () => void statusShell.openSettings());
el("log").addEventListener("click", () => void statusShell.openLog());

void showStatus();
