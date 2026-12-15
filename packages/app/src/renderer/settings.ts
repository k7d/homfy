const shell = window.homfyShell;
const form = document.getElementById("settings") as HTMLFormElement;
const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const radios = (name: string) => [...form.querySelectorAll<HTMLInputElement>(`input[name="${name}"]`)];
const checked = (name: string) => radios(name).find((r) => r.checked)?.value;

let config: ShellConfig;

// Only the address or home field of the chosen server mode is shown.
const showModeFields = () => {
  for (const el of form.querySelectorAll<HTMLElement>("[data-for]")) el.hidden = el.dataset.for !== checked("mode");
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
  byId<HTMLInputElement>("remote-url").value = config.remoteUrl;
  byId<HTMLInputElement>("open-at-login").checked = config.openAtLogin;
  byId("version").textContent = `Version ${state.version}`;
  byId("install-cli").hidden = state.platform !== "darwin";
  showModeFields();
};

for (const r of radios("mode")) r.addEventListener("change", showModeFields);

byId("choose-home").addEventListener("click", async () => {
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
    remoteUrl: byId<HTMLInputElement>("remote-url").value.trim(),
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
