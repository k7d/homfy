const shell = window.homfyShell;
const form = document.getElementById("settings") as HTMLFormElement;
const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const radios = (name: string) => [...form.querySelectorAll<HTMLInputElement>(`input[name="${name}"]`)];
const checked = (name: string) => radios(name).find((r) => r.checked)?.value;

let config: ShellConfig;
let serverChosen = false;

const scan = byId<HTMLButtonElement>("scan");
const remoteUrl = byId<HTMLInputElement>("remote-url");
const nearby = byId("nearby");

const markSelection = () => {
  const address = checked("mode") === "remote" ? remoteUrl.value.trim().replace(/^http:\/\//i, "") : "";
  for (const button of nearby.querySelectorAll("button")) {
    button.setAttribute("aria-pressed", String(button.value === address));
  }
};

const selectServer = (address: string) => {
  serverChosen = true;
  radios("mode").find((r) => r.value === "remote")!.checked = true;
  remoteUrl.value = address;
  showModeFields();
};

const discover = async () => {
  const status = byId("scan-status");
  byId("discovery").hidden = false;
  scan.hidden = true;
  status.textContent = "Looking for Homfy on your network…";
  nearby.replaceChildren();
  try {
    const servers = await shell.discoverServers();
    status.textContent = servers.length
      ? "Unverified servers on your network (HTTP)"
      : "No servers found on your network.";
    for (const { name, address } of servers) {
      const button = document.createElement("button");
      button.type = "button";
      button.value = address;
      const label = document.createElement("span");
      label.textContent = name;
      const detail = document.createElement("small");
      detail.textContent = address;
      button.append(label, detail);
      button.addEventListener("click", () => {
        selectServer(address);
        remoteUrl.focus();
      });
      nearby.append(button);
    }
    if (!config.configured && !serverChosen && servers.length) selectServer(servers[0].address);
    else markSelection();
  } catch {
    status.textContent = "Couldn’t search your network.";
  } finally {
    scan.hidden = false;
  }
};

// Only the address or home field of the chosen server mode is shown.
const showModeFields = () => {
  for (const el of form.querySelectorAll<HTMLElement>("[data-for]")) el.hidden = el.dataset.for !== checked("mode");
  if (checked("mode") === "remote" && byId("discovery").hidden) void discover();
  markSelection();
};

const init = async () => {
  const state = await shell.getState();
  config = state.config;
  if (state.platform !== "darwin") {
    byId("label-menubar").textContent = "System tray";
    byId("label-dock").textContent = "Taskbar";
    byId("label-none").firstChild!.textContent = "Neither ";
  }
  for (const r of radios("mode")) r.checked = r.value === config.mode;
  for (const r of radios("display")) r.checked = r.value === config.display;
  byId<HTMLInputElement>("home").value = config.home;
  remoteUrl.value = config.remoteUrl;
  byId<HTMLInputElement>("open-at-login").checked = config.openAtLogin;
  byId("version").textContent = `Version ${state.version}`;
  byId("install-cli").hidden = state.platform !== "darwin";
  if (!config.configured) void discover();
  showModeFields();
};

scan.addEventListener("click", discover);
remoteUrl.addEventListener("input", markSelection);
for (const r of radios("mode")) {
  r.addEventListener("click", () => {
    serverChosen = true;
  });
  r.addEventListener("change", showModeFields);
}
byId("home").addEventListener("focus", () => {
  serverChosen = true;
});

byId("choose-home").addEventListener("click", async () => {
  serverChosen = true;
  const dir = await shell.chooseHome();
  if (dir) byId<HTMLInputElement>("home").value = dir;
});

form.addEventListener("submit", async (e) => {
  e.preventDefault();
  const error = byId("error");
  error.hidden = true;
  const result = await shell.saveConfig({
    ...config,
    mode: checked("mode") as ShellConfig["mode"],
    display: checked("display") as Display,
    home: byId<HTMLInputElement>("home").value.trim(),
    remoteUrl: remoteUrl.value.trim(),
    openAtLogin: byId<HTMLInputElement>("open-at-login").checked,
  });
  if (result.error) {
    error.textContent = result.error;
    error.hidden = false;
  }
});

byId("quit").addEventListener("click", () => void shell.quit());
byId("install-cli").addEventListener("click", () => void shell.installCli());
byId("check-updates").addEventListener("click", () => void shell.checkForUpdates());
byId("open-log").addEventListener("click", () => void shell.openLog());

void init();
